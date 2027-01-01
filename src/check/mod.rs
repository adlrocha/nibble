//! `nibble check`: what CI and nibble-review would say about the committed
//! branch, before it is pushed.
//!
//! The repository's own checks run in its checkout, in parallel where they
//! can. nibble-review runs beside them, at the commit the default branch pins
//! and in a throwaway worktree, so neither disturbs the other. The result is a
//! report inside the git directory, where it can't be committed. GitHub runs
//! both again after the push; this only makes that run the last one.

mod config;
mod previous;
mod report;
#[cfg(test)]
mod tests;

use crate::cli::CheckArgs;
use crate::land::github::GitHub;
use crate::land::run::{Env, Invocation, RealRunner, Runner, TimedOut};
use crate::lock::{try_lock_in, InstanceLock};
use anyhow::{bail, Context, Result};
use config::{Config, Step};
use previous::Previous;
use report::{review_label, step_label, Outcome, Report, Review, StepResult};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

/// Exit codes the calling agent can act on, the same as `nibble land`'s.
const DONE: i32 = 0;
const KEEP_WORKING: i32 = 11;

const CONFIG_PATH: &str = ".nibble/sdlc.toml";
/// The key of the reviewer's own default model.
const OPENCODE_KEY_NAME: &str = "OPENCODE_API_KEY";
/// Models for this run, first to last, instead of the user's setting and the repository's.
const MODELS_NAME: &str = "NIBBLE_REVIEW_MODELS";
/// The version of nibble-review's local report this nibble reads.
const REVIEW_VERSION: u32 = 1;
/// The time one model gets, as in the action.
const REVIEW_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Lets the reviewer give up by itself first, and say why.
const REVIEW_DEADLINE_SECONDS: &str = "1740";
/// Fetching a large base may be slow.
const FETCH_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Reviews that run at once on this machine, whatever the repository. The model provider
/// limits requests per account: two reviews fit with short waits, and four made it turn
/// agents away until their review failed.
const REVIEWS_AT_ONCE: usize = 2;
/// How often a waiting review looks for a free place.
const TURN_POLL: Duration = Duration::from_millis(500);
/// Sends everything a step prints to its log, then runs it.
const STEP_PRELUDE: &str = "exec >\"$NIBBLE_CHECK_LOG\" 2>&1\n";

/// Entry point for `nibble check`; returns the process exit code.
pub(crate) fn cmd_check(args: &CheckArgs) -> Result<i32> {
    let env: BTreeMap<String, String> = std::env::vars().collect();
    let check = Check {
        runner: &RealRunner,
        cache: crate::land::reviewers_dir()?,
        turns: crate::land::turns_dir()?,
        env: &env,
        review_models: crate::config::load()?.check.review_models,
        dir: std::env::current_dir().context("no current directory")?,
    };
    check.run(args, &mut std::io::stdout())
}

/// How many steps a repository's settings list, or why they can't be read.
pub(crate) fn steps(settings: &str) -> Result<usize> {
    Ok(config::parse(settings)?.steps.len())
}

struct Check<'a> {
    runner: &'a (dyn Runner + Sync),
    /// Built reviewers, shared with land.
    cache: PathBuf,
    /// One lock per review that may run at once on this machine.
    turns: PathBuf,
    env: &'a BTreeMap<String, String>,
    /// The user's own review models, from `~/.nibble/config.toml`.
    review_models: Vec<String>,
    dir: PathBuf,
}

/// The commit under test and where things live.
struct Target {
    root: PathBuf,
    /// Reports and logs, inside the git directory.
    output: PathBuf,
    /// Lanes a failed review finished, for the next attempt at the same commit.
    lanes: PathBuf,
    /// The last review of each branch.
    reviews: PathBuf,
    sha: String,
    branch: String,
    base: String,
}

/// A worktree that disappears with this value.
struct Worktree<'a> {
    check: &'a Check<'a>,
    root: &'a Path,
    /// Held for its cleanup of whatever git leaves behind.
    _parent: tempfile::TempDir,
    path: PathBuf,
}

impl Drop for Worktree<'_> {
    fn drop(&mut self) {
        let path = self.path.display().to_string();
        // Anything left is pruned by git once the folder is gone.
        let _ = self
            .check
            .git(self.root, &["worktree", "remove", "--force", &path]);
    }
}

/// What happens while a check runs.
enum Event {
    /// Other reviews hold every place.
    Queued,
    Step(usize, StepResult),
    Review(Result<Review, String>),
}

impl Check<'_> {
    fn run(&self, args: &CheckArgs, out: &mut dyn Write) -> Result<i32> {
        let target = self.target(args)?;
        let text = match fs::read_to_string(target.root.join(CONFIG_PATH)) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => {
                return Err(error).with_context(|| format!("failed to read {CONFIG_PATH}"))
            }
        };
        let config = config::parse(&text)?;
        let state = target.output.parent().unwrap_or(&target.output);
        fs::create_dir_all(state)
            .with_context(|| format!("failed to create {}", state.display()))?;
        let Some(_running) = try_lock_in(state, "check")? else {
            bail!("another `nibble check` is running in this checkout; wait for its report");
        };
        if target.output.exists() {
            // Only this command writes here, and an old log must not pass for a new one.
            fs::remove_dir_all(&target.output)
                .with_context(|| format!("failed to clear {}", target.output.display()))?;
        }
        fs::create_dir_all(&target.output)
            .with_context(|| format!("failed to create {}", target.output.display()))?;
        writeln!(
            out,
            "Checking {} on {} against {}.",
            target.sha, target.branch, target.base
        )?;

        let (steps, review) = self.execute(&target, &config, args, out)?;
        let report = Report {
            moved: self.moved(&target)?,
            own_settings: self.settings_changed(&target, &config),
            sha: target.sha,
            branch: target.branch,
            base: target.base,
            steps,
            review,
        };
        let path = target.output.join("report.md");
        fs::write(&path, report.markdown())
            .with_context(|| format!("failed to write {}", path.display()))?;
        let (word, code) = if report.passed() {
            ("PASSED", DONE)
        } else {
            ("FAILED", KEEP_WORKING)
        };
        writeln!(out, "{word}: read {}\n{}", path.display(), report.next())?;
        Ok(code)
    }

    fn git(&self, dir: &Path, args: &[&str]) -> Result<String> {
        let printed = self.runner.run(&Invocation {
            dir: Some(dir.to_path_buf()),
            timeout: FETCH_TIMEOUT,
            ..Invocation::new("git", args)
        })?;
        Ok(printed.trim().to_string())
    }

    /// Settles which commit is checked, against what, and refuses uncommitted work.
    fn target(&self, args: &CheckArgs) -> Result<Target> {
        let root = PathBuf::from(
            self.git(&self.dir, &["rev-parse", "--show-toplevel"])
                .context("run `nibble check` inside a repository")?,
        );
        let dirty = self.git(&root, &["status", "--porcelain"])?;
        if !dirty.is_empty() {
            bail!("commit or stash these first, because only commits are checked:\n{dirty}");
        }
        let base = match &args.base {
            Some(base) => base.clone(),
            None => self
                .git(
                    &root,
                    &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
                )
                .context("origin's default branch is unknown; pass --base, or run `git remote set-head origin --auto`")?,
        };
        if let Some(branch) = base.strip_prefix("origin/") {
            self.git(&root, &["fetch", "--quiet", "origin", branch])
                .with_context(|| format!("failed to update {base}"))?;
        }
        let output = self.git(&root, &["rev-parse", "--git-path", "nibble/check"])?;
        // Beside the output, because each run clears that.
        let lanes = self.git(&root, &["rev-parse", "--git-path", "nibble/check-lanes"])?;
        let reviews = self.git(&root, &["rev-parse", "--git-path", "nibble/check-reviews"])?;
        Ok(Target {
            output: root.join(output),
            reviews: root.join(reviews),
            lanes: root.join(lanes),
            sha: self.git(&root, &["rev-parse", "HEAD"])?,
            branch: self.git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?,
            base,
            root,
        })
    }

    /// Whether the branch brings its own `[check]` table instead of the base's.
    fn settings_changed(&self, target: &Target, config: &Config) -> bool {
        let file = format!("{}:{CONFIG_PATH}", target.base);
        let base = self
            .git(&target.root, &["show", &file])
            .and_then(|text| config::parse(&text));
        // Without a readable table on the base, whatever ran is the branch's own.
        base.map_or(!config.steps.is_empty(), |base| base != *config)
    }

    /// Says what changed since the run started, if anything did.
    fn moved(&self, target: &Target) -> Result<Option<String>> {
        let sha = self.git(&target.root, &["rev-parse", "HEAD"])?;
        if sha != target.sha {
            return Ok(Some(format!("HEAD is now {sha}.")));
        }
        let dirty = self.git(&target.root, &["status", "--porcelain"])?;
        Ok((!dirty.is_empty())
            .then(|| format!("A step or an edit left these uncommitted:\n\n```text\n{dirty}\n```")))
    }

    /// Runs the review and every step, each as early as it can.
    fn execute(
        &self,
        target: &Target,
        config: &Config,
        args: &CheckArgs,
        out: &mut dyn Write,
    ) -> Result<(Vec<StepResult>, Result<Review, String>)> {
        thread::scope(|scope| {
            let (sender, events) = mpsc::channel();
            let reviewer = sender.clone();
            scope.spawn(move || {
                let review = self
                    .review(target, config, args, || {
                        // As below: nobody listens once printing failed.
                        let _ = reviewer.send(Event::Queued);
                    })
                    .map_err(|error| format!("{error:#}"));
                // The receiver only goes away when printing failed, and then nobody waits.
                let _ = reviewer.send(Event::Review(review));
            });

            let mut waiting: Vec<(usize, &Step)> = config.steps.iter().enumerate().collect();
            let mut results: Vec<Option<StepResult>> = vec![None; config.steps.len()];
            let mut passed: HashMap<&str, bool> = HashMap::new();
            let mut review = None;
            loop {
                let mut later = Vec::new();
                for (index, step) in std::mem::take(&mut waiting) {
                    let needs: Vec<Option<&bool>> = step
                        .after
                        .iter()
                        .map(|name| passed.get(name.as_str()))
                        .collect();
                    if needs.contains(&Some(&false)) {
                        // Steps only wait for earlier ones, so one pass settles a whole chain.
                        passed.insert(&step.name, false);
                        writeln!(out, "- {}: skipped", step.name)?;
                        results[index] = Some(StepResult {
                            name: step.name.clone(),
                            outcome: Outcome::Skipped,
                            took: Duration::ZERO,
                            log: target.output.join(step.log()),
                        });
                    } else if needs.contains(&None) {
                        later.push((index, step));
                    } else {
                        let sender = sender.clone();
                        scope.spawn(move || {
                            let _ = sender.send(Event::Step(index, self.step(target, step)));
                        });
                    }
                }
                waiting = later;
                if review.is_some() && results.iter().all(Option::is_some) {
                    break;
                }
                match events.recv().context("a check stopped without a result")? {
                    Event::Step(index, result) => {
                        writeln!(
                            out,
                            "- {}: {} ({}s)",
                            result.name,
                            step_label(&result.outcome),
                            result.took.as_secs()
                        )?;
                        passed.insert(&config.steps[index].name, result.outcome == Outcome::Passed);
                        results[index] = Some(result);
                    }
                    Event::Queued => {
                        writeln!(out, "- nibble-review: waiting for another review to finish")?;
                    }
                    Event::Review(result) => {
                        let label = result
                            .as_ref()
                            .map_or_else(|_| "no review".to_string(), review_label);
                        writeln!(out, "- nibble-review: {label}")?;
                        review = Some(result);
                    }
                }
            }
            let review = review.context("the review stopped without a result")?;
            Ok((results.into_iter().flatten().collect(), review))
        })
    }

    fn step(&self, target: &Target, step: &Step) -> StepResult {
        let log = target.output.join(step.log());
        let started = Instant::now();
        let ran = self.runner.run(&Invocation {
            env: Env::Inherit(BTreeMap::from([(
                "NIBBLE_CHECK_LOG".to_string(),
                log.display().to_string(),
            )])),
            dir: Some(target.root.clone()),
            timeout: step.timeout(),
            ..Invocation::new("bash", &["-c", &format!("{STEP_PRELUDE}{}", step.run)])
        });
        StepResult {
            name: step.name.clone(),
            outcome: match ran {
                Ok(_) => Outcome::Passed,
                Err(error) if error.is::<TimedOut>() => Outcome::Failed {
                    why: format!(
                        "It took longer than {}s and was stopped.",
                        step.timeout().as_secs()
                    ),
                },
                Err(_) => Outcome::Failed {
                    why: format!("`{}` did not succeed.", step.run.trim()),
                },
            },
            took: started.elapsed(),
            log,
        }
    }

    /// Waits for one of the machine's review places. The reviewer holds it too, so killing
    /// the check doesn't free a place whose review is still running.
    fn turn(&self, queued: impl FnOnce()) -> Result<InstanceLock> {
        fs::create_dir_all(&self.turns)
            .with_context(|| format!("failed to create {}", self.turns.display()))?;
        let mut queued = Some(queued);
        loop {
            for place in 0..REVIEWS_AT_ONCE {
                if let Some(turn) = try_lock_in(&self.turns, &format!("review-{place}"))? {
                    return Ok(turn);
                }
            }
            if let Some(queued) = queued.take() {
                queued();
            }
            thread::sleep(TURN_POLL);
        }
    }

    /// The models to try, in order. `None` is the reviewer's own default.
    fn models(&self, config: &Config) -> Vec<Option<String>> {
        let named = self.env.get(MODELS_NAME).map(String::as_str).unwrap_or("");
        let configured = self.review_models.iter().map(String::as_str);
        for own in [
            named.split(',').collect::<Vec<_>>(),
            configured.collect::<Vec<_>>(),
        ] {
            let own: Vec<Option<String>> = own
                .into_iter()
                .map(str::trim)
                .filter(|model| !model.is_empty())
                .map(|model| Some(model.to_string()))
                .collect();
            if !own.is_empty() {
                return own;
            }
        }
        std::iter::once(config.review_model.clone())
            .chain(config.review_fallback_model.clone().map(Some))
            .collect()
    }

    /// The variable that holds the key of a model's provider, and the key.
    fn key(&self, model: Option<&str>) -> Result<(String, &str)> {
        let name = model.map_or_else(|| OPENCODE_KEY_NAME.to_string(), key_name);
        let key = self
            .env
            .get(&name)
            .filter(|key| !key.trim().is_empty())
            .with_context(|| format!("set {name} to review locally"))?;
        Ok((name, key))
    }

    /// Reviews the commit with the reviewer CI would use, trying the next model if one fails.
    fn review(
        &self,
        target: &Target,
        config: &Config,
        args: &CheckArgs,
        queued: impl FnOnce(),
    ) -> Result<Review> {
        let models = self.models(config);
        // Before the slow part, when no model could run at all.
        if models
            .iter()
            .all(|model| self.key(model.as_deref()).is_err())
        {
            self.key(models[0].as_deref())?;
        }
        let github = GitHub {
            runner: self.runner,
            cache: self.cache.clone(),
            env: self.env,
        };
        let repo = github.repository(None)?;
        let script = github.reviewer(&repo, "review")?;
        // Last, so that building the reviewer never holds a place.
        let turn = Arc::new(self.turn(queued)?);
        let token = self
            .runner
            .run(&Invocation::new("gh", &["auth", "token"]))?;
        let worktree = self.worktree(target)?;
        // A home of its own: the reviewer has no use for the credentials in yours.
        let home = tempfile::Builder::new()
            .prefix("nibble-check-home-")
            .tempdir()
            .context("failed to create a home for the reviewer")?;
        let home = home.path().display().to_string();
        // Found here, because a version manager's `node` needs the real home to work.
        let node = self
            .runner
            .run(&Invocation::new("node", &["-p", "process.execPath"]))
            .context("nibble-review needs Node.js")?;
        let node = node.trim().to_string();
        let path = [
            Path::new(&node)
                .parent()
                .map(|dir| dir.display().to_string()),
            self.env.get("PATH").cloned(),
        ]
        .into_iter()
        .flatten()
        .filter(|dir| !dir.is_empty())
        .collect::<Vec<_>>()
        .join(":");

        let mut command = vec![
            script.display().to_string(),
            "--local".to_string(),
            "--repo".to_string(),
            repo.clone(),
            "--base".to_string(),
            target.base.clone(),
            "--head".to_string(),
            target.branch.clone(),
            "--workspace".to_string(),
            worktree.path.display().to_string(),
        ];
        if let Some(title) = &args.title {
            command.extend(["--title".to_string(), title.clone()]);
        }
        if let Some(description) = &args.description {
            let path = self.dir.join(description);
            command.extend(["--description".to_string(), path.display().to_string()]);
        }
        let previous = Previous::new(&target.reviews, &target.branch, &target.base);
        let continued: Vec<String> = previous
            .usable()
            .filter(|_| !args.full)
            .map(|path| vec!["--previous".to_string(), path.display().to_string()])
            .unwrap_or_default();
        // The reviewer signs these, uses them only for the same commit and description,
        // and this command drops them once a review is done.
        let lanes = target.lanes.display().to_string();
        let attempt = |model: Option<&str>| {
            let (key_name, key) = self.key(model)?;
            let mut extra = vec![
                ("GH_TOKEN", token.trim()),
                (key_name.as_str(), key),
                ("API_KEY_ENV", key_name.as_str()),
                ("NIBBLE_REVIEW_DEADLINE_SECONDS", REVIEW_DEADLINE_SECONDS),
                ("NIBBLE_REVIEW_LANE_CACHE", lanes.as_str()),
                ("HOME", home.as_str()),
                ("PATH", path.as_str()),
            ];
            if let Some(model) = model {
                extra.push(("REVIEW_MODEL", model));
            }
            let run = |flags: &[String]| {
                self.runner.run(&Invocation {
                    program: node.clone(),
                    args: [command.as_slice(), flags].concat(),
                    stdin: None,
                    lock: Some(Arc::clone(&turn)),
                    env: Env::Only(github.tool_env(&extra)),
                    dir: None,
                    timeout: REVIEW_TIMEOUT,
                })
            };
            let printed = match run(&continued) {
                // The pin moved back to a release that only does full reviews.
                Err(error) if is_unknown_option(&error, "--previous") => run(&[]),
                printed => printed,
            }?;
            Ok((read_review(&printed, &target.sha)?, printed))
        };
        let mut failures = Vec::new();
        let mut done = None;
        for model in &models {
            match attempt(model.as_deref()) {
                Ok(answer) => {
                    done = Some(answer);
                    break;
                }
                Err(error) if is_unknown_option(&error, "--local") => {
                    bail!("{repo} pins a nibble-review that can't review locally; run `nibble sdlc install`")
                }
                Err(error) => {
                    let failure = format!(
                        "{}: {error:#}",
                        model.as_deref().unwrap_or("the default model")
                    );
                    // Said even when a later model reviews, so a broken one is noticed.
                    eprintln!("nibble check: no review from {failure}");
                    failures.push(failure);
                }
            }
        }
        let Some((review, printed)) = done else {
            bail!("no model gave a review\n{}", failures.join("\n"))
        };
        if let Err(error) = previous.save(&printed) {
            // The review itself is done; the next one continues from an older one or starts over.
            eprintln!("nibble check: this review can't be continued next time: {error:#}");
        }
        if target.lanes.exists() {
            // Finished: the next review of this commit is a fresh one.
            fs::remove_dir_all(&target.lanes)
                .with_context(|| format!("failed to clear {}", target.lanes.display()))?;
        }
        Ok(review)
    }

    /// Checks the commit out where no step or edit can touch it.
    fn worktree<'a>(&'a self, target: &'a Target) -> Result<Worktree<'a>> {
        let parent = tempfile::Builder::new()
            .prefix("nibble-check-")
            .tempdir()
            .context("failed to create a folder for the review")?;
        let path = parent.path().join("review");
        self.git(
            &target.root,
            &[
                // The repository's hooks set up a working checkout; this one is only read.
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "--quiet",
                "--detach",
                &path.display().to_string(),
                &target.sha,
            ],
        )?;
        Ok(Worktree {
            check: self,
            root: &target.root,
            _parent: parent,
            path,
        })
    }
}

/// The variable pi reads a provider's key from, for a model written as `provider/model`.
fn key_name(model: &str) -> String {
    let provider = model.split('/').next().unwrap_or(model);
    match provider {
        "opencode-go" => OPENCODE_KEY_NAME.to_string(),
        "kimi-coding" => "KIMI_API_KEY".to_string(),
        "moonshotai" | "moonshotai-cn" => "MOONSHOT_API_KEY".to_string(),
        "google" => "GEMINI_API_KEY".to_string(),
        "vercel-ai-gateway" => "AI_GATEWAY_API_KEY".to_string(),
        other => format!("{}_API_KEY", other.to_uppercase().replace('-', "_")),
    }
}

/// Whether the pinned reviewer is too old to know `option`.
fn is_unknown_option(error: &anyhow::Error, option: &str) -> bool {
    format!("{error:#}")
        .to_lowercase()
        .contains(&format!("unknown option '{option}'"))
}

/// Reads the reviewer's answer, refusing one about another commit.
fn read_review(printed: &str, sha: &str) -> Result<Review> {
    let review: Review =
        serde_json::from_str(printed).context("nibble-review printed no readable review")?;
    if review.version != REVIEW_VERSION {
        bail!(
            "nibble-review printed report version {}, and this nibble reads {REVIEW_VERSION}",
            review.version
        );
    }
    if review.head_sha != sha {
        bail!(
            "nibble-review reviewed {} instead of {sha}",
            review.head_sha
        );
    }
    Ok(review)
}
