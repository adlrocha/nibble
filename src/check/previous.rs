//! The last review of each branch, so the next one only covers what changed since.

use anyhow::{Context, Result};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Added to the reviewer's report: a review only carries over to the same base.
const BASE_KEY: &str = "base";
/// What a reviewer that can follow up lists in its report.
const OPEN_KEY: &str = "open";
/// What git calls a checkout that is on no branch.
const NO_BRANCH: &str = "HEAD";

/// Where one branch's last review is kept.
pub(super) struct Previous {
    path: Option<PathBuf>,
    base: String,
}

impl Previous {
    /// Without a branch there is no name to keep a review under, so none is.
    pub(super) fn new(dir: &Path, branch: &str, base: &str) -> Previous {
        Previous {
            path: (branch != NO_BRANCH).then(|| dir.join(file_name(branch))),
            base: base.to_string(),
        }
    }

    /// The last review, when there is one against this base that a follow-up can continue.
    pub(super) fn usable(&self) -> Option<&Path> {
        let path = self.path.as_deref()?;
        // Unreadable means a full review, which is always safe.
        let kept: Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
        let continues = kept.get(OPEN_KEY).is_some_and(Value::is_array)
            && kept.get(BASE_KEY).and_then(Value::as_str) == Some(&self.base);
        continues.then_some(path)
    }

    /// Keeps the report the reviewer printed.
    pub(super) fn save(&self, printed: &str) -> Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let mut report: Value =
            serde_json::from_str(printed).context("nibble-review printed no readable review")?;
        report[BASE_KEY] = Value::String(self.base.clone());
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)
                .with_context(|| format!("failed to create {}", dir.display()))?;
        }
        fs::write(path, report.to_string())
            .with_context(|| format!("failed to write {}", path.display()))
    }
}

/// One flat file per branch. `%` is escaped too, so two branches never share one.
fn file_name(branch: &str) -> String {
    format!("{}.json", branch.replace('%', "%25").replace('/', "%2F"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORT: &str = r#"{"headSha":"abc","open":[]}"#;

    #[test]
    fn a_review_carries_over_to_the_same_branch_and_base_only() {
        let dir = tempfile::tempdir().unwrap();
        let topic = Previous::new(dir.path(), "feat/topic", "origin/main");
        assert!(topic.usable().is_none());
        topic.save(REPORT).unwrap();
        let kept: Value =
            serde_json::from_str(&fs::read_to_string(topic.usable().unwrap()).unwrap()).unwrap();
        assert_eq!(kept["headSha"], "abc");
        for (branch, base) in [
            ("feat/topic", "origin/other"),
            ("feat%2Ftopic", "origin/main"),
            ("other", "origin/main"),
        ] {
            assert!(Previous::new(dir.path(), branch, base).usable().is_none());
        }
    }

    #[test]
    fn a_detached_checkout_keeps_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let detached = Previous::new(dir.path(), "HEAD", "origin/main");
        detached.save(REPORT).unwrap();
        assert!(detached.usable().is_none());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_broken_file_or_an_older_reviewer_means_a_full_review() {
        let dir = tempfile::tempdir().unwrap();
        let previous = Previous::new(dir.path(), "topic", "origin/main");
        previous.save(r#"{"headSha":"abc"}"#).unwrap();
        assert!(previous.usable().is_none());
        fs::write(dir.path().join("topic.json"), "{").unwrap();
        assert!(previous.usable().is_none());
        assert!(previous.save("not json").is_err());
    }
}
