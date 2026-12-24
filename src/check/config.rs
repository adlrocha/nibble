//! The `[check]` table of `.nibble/sdlc.toml`.

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::collections::HashSet;
use std::time::Duration;

/// The other tables belong to land.
#[derive(Deserialize, Default)]
struct File {
    #[serde(default)]
    check: Config,
}

/// What `nibble check` runs in one repository.
#[derive(Debug, PartialEq, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Config {
    /// Model that reviews. The reviewer's own default without it.
    pub review_model: Option<String>,
    /// Model tried once when the first produces no review.
    pub review_fallback_model: Option<String>,
    #[serde(default, rename = "step")]
    pub steps: Vec<Step>,
}

/// One command, run with bash from the repository root.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Step {
    pub name: String,
    pub run: String,
    /// Steps that must pass first. Everything else runs at the same time.
    #[serde(default)]
    pub after: Vec<String>,
    #[serde(default = "default_minutes")]
    timeout_minutes: u64,
}

fn default_minutes() -> u64 {
    20
}

impl Step {
    pub(super) fn timeout(&self) -> Duration {
        Duration::from_secs(self.timeout_minutes * 60)
    }

    /// The step's log file name, in lowercase because some file systems ignore case.
    pub(super) fn log(&self) -> String {
        format!("{}.log", self.name.replace(' ', "-").to_lowercase())
    }
}

/// Reads and validates the table. A file without one has no steps.
pub(super) fn parse(text: &str) -> Result<Config> {
    let config = toml::from_str::<File>(text)
        .context("`.nibble/sdlc.toml` is not valid")?
        .check;
    let mut names = HashSet::new();
    let mut logs = HashSet::new();
    for step in &config.steps {
        let name = &step.name;
        let plain = |c: char| c.is_ascii_alphanumeric() || " -_".contains(c);
        if name.trim().is_empty() || !name.chars().all(plain) {
            bail!("step name `{name}` may only use letters, digits, spaces, `-` and `_`");
        }
        if step.timeout_minutes == 0 {
            bail!("step `{name}` needs a timeout above zero");
        }
        // Only earlier steps, so steps can never wait for each other.
        if let Some(missing) = step.after.iter().find(|after| !names.contains(*after)) {
            bail!("step `{name}` runs after `{missing}`, which isn't an earlier step");
        }
        if !logs.insert(step.log()) {
            bail!("two steps would share the log of `{name}`");
        }
        names.insert(name.clone());
    }
    Ok(config)
}
