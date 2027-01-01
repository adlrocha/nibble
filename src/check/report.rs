//! The Markdown report an agent works through.

use serde::Deserialize;
use std::fmt::Write;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Lines of a failed step's log shown in the report.
const TAIL_LINES: usize = 60;

/// Most of a log read to find them, so a runaway step can't exhaust memory.
const TAIL_BYTES: u64 = 64 * 1024;

/// How one step ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Outcome {
    Passed,
    Failed {
        why: String,
    },
    /// A step it runs after didn't pass.
    Skipped,
}

#[derive(Debug, Clone)]
pub(super) struct StepResult {
    pub name: String,
    pub outcome: Outcome,
    pub took: Duration,
    pub log: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Verdict {
    Lgtm,
    RequestChanges,
    Block,
}

/// How much of the branch a review covered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Scope {
    /// Also what a reviewer that says nothing did.
    #[default]
    Full,
    FollowUp,
}

/// What nibble-review prints for a local run.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    pub version: u32,
    pub head_sha: String,
    pub verdict: Verdict,
    #[serde(default)]
    pub scope: Scope,
    pub model: String,
    pub findings: usize,
    pub duration_ms: u64,
    pub report: String,
}

/// Everything one run found out about one commit.
pub(super) struct Report {
    pub sha: String,
    pub branch: String,
    pub base: String,
    pub steps: Vec<StepResult>,
    pub review: Result<Review, String>,
    /// Why the result may not hold for `sha`, when the checkout moved meanwhile.
    pub moved: Option<String>,
    /// Whether the branch changes what gets checked.
    pub own_settings: bool,
}

impl Report {
    pub(super) fn passed(&self) -> bool {
        self.moved.is_none()
            && self
                .steps
                .iter()
                .all(|step| step.outcome == Outcome::Passed)
            && matches!(&self.review, Ok(review) if review.verdict == Verdict::Lgtm)
    }

    /// What to do now. Printed by every completed run, so it also reaches an agent that loaded the
    /// skill long ago.
    pub(super) fn next(&self) -> &'static str {
        if self.passed() {
            "You can push this commit. Run this again before every later push, also when the pull request is open."
        } else if self.review.is_err() {
            "Don't push yet: the review did not run, and that is not an LGTM. If a model's allowance is used up, name models of your other subscriptions in NIBBLE_REVIEW_MODELS and run this again. If none of them can review, ask a sub-agent with no knowledge of this session to review the diff, and say so in the pull request."
        } else {
            "Don't push yet: every push to an open pull request starts a review on GitHub. Fix what the report says, commit, and run this again until it passes."
        }
    }

    pub(super) fn markdown(&self) -> String {
        let verdict = if self.passed() { "passed" } else { "failed" };
        let mut text = format!(
            "# nibble check: {verdict}\n\nCommit {} on {}, against {}.\n\n| Check | Result | Time |\n| --- | --- | --- |\n",
            self.sha, self.branch, self.base
        );
        for step in &self.steps {
            row(&mut text, &step.name, step_label(&step.outcome), step.took);
        }
        let (label, took) = match &self.review {
            Ok(review) => (
                review_label(review),
                Duration::from_millis(review.duration_ms),
            ),
            Err(_) => ("no review".to_string(), Duration::ZERO),
        };
        row(&mut text, "nibble-review", &label, took);
        if self.steps.is_empty() {
            text.push_str("\nNo steps are configured: `.nibble/sdlc.toml` has no `[[check.step]]`, so only the review ran.\n");
        }
        if self.own_settings {
            text.push_str("\nThis branch changes the `[check]` table, so these are its own steps, not the base branch's. Make sure they still match what CI requires.\n");
        }
        if let Some(moved) = &self.moved {
            let _ = write!(text, "\n## The checkout changed while this ran\n\n{moved}\n\nCommit or undo this, then run it again: the results above may not describe any commit.\n");
        }
        for step in &self.steps {
            if let Outcome::Failed { why } = &step.outcome {
                let _ = write!(
                    text,
                    "\n## {} failed\n\n{why}\n\nFull log: `{}`\n\n{}",
                    step.name,
                    step.log.display(),
                    fenced(&tail(&step.log))
                );
            }
        }
        match &self.review {
            Ok(review) => {
                let _ = write!(
                    text,
                    "\n## {} by {}\n\n{}\n",
                    match review.scope {
                        Scope::Full => "Review",
                        Scope::FollowUp => "Follow-up review",
                    },
                    review.model,
                    review.report.trim()
                );
            }
            Err(error) => {
                let _ = write!(text, "\n## The review did not run\n\n{}", fenced(error));
            }
        }
        text
    }
}

pub(super) fn step_label(outcome: &Outcome) -> &'static str {
    match outcome {
        Outcome::Passed => "passed",
        Outcome::Failed { .. } => "FAILED",
        Outcome::Skipped => "skipped",
    }
}

pub(super) fn review_label(review: &Review) -> String {
    let verdict = match (review.verdict, review.findings) {
        (Verdict::Lgtm, 0) => "LGTM".to_string(),
        (Verdict::Lgtm, count) => format!("LGTM, {count} optional"),
        (Verdict::RequestChanges, count) => format!("CHANGES REQUESTED, {count} open"),
        (Verdict::Block, count) => format!("BLOCKED, {count} open"),
    };
    match review.scope {
        Scope::Full => verdict,
        Scope::FollowUp => format!("{verdict} (only what changed since the last review)"),
    }
}

fn row(text: &mut String, name: &str, result: &str, took: Duration) {
    let _ = writeln!(text, "| {name} | {result} | {}s |", took.as_secs());
}

/// The end of a log, where the failure usually is.
fn tail(log: &Path) -> String {
    let Ok(bytes) = last_bytes(log) else {
        return "(no output)".to_string();
    };
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
}

/// The last `TAIL_BYTES` of a file, or all of a shorter one.
fn last_bytes(log: &Path) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(log)?;
    let start = file.metadata()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    // Limited too, in case something is still writing to it.
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Fences text with more backticks than it holds, so output can't end the block.
fn fenced(text: &str) -> String {
    let longest = text
        .split(|c| c != '`')
        .map(str::len)
        .max()
        .unwrap_or_default();
    let fence = "`".repeat(longest.max(2) + 1);
    format!("{fence}text\n{}\n{fence}\n", text.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tail_of_a_huge_log_is_read_from_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("huge.log");
        // Sparse: 8 GiB that would exhaust memory if it were read whole.
        let mut file = File::create(&log).unwrap();
        file.set_len(8 << 30).unwrap();
        file.seek(SeekFrom::End(0)).unwrap();
        std::io::Write::write_all(&mut file, b"\nsecond to last\nthe failure\n").unwrap();
        assert!(tail(&log).ends_with("second to last\nthe failure"));
        assert_eq!(last_bytes(&log).unwrap().len() as u64, TAIL_BYTES);
    }

    #[test]
    fn a_short_log_is_shown_whole_and_a_missing_one_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("short.log");
        std::fs::write(&log, "one\ntwo\n").unwrap();
        assert_eq!(tail(&log), "one\ntwo");
        assert_eq!(tail(&dir.path().join("none.log")), "(no output)");
    }
}
