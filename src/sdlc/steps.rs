//! The `[check]` table `nibble sdlc install` proposes for `nibble check`.
//!
//! Steps come from what the default branch holds. They are a starting point
//! for the PR: a table that is already there is never changed.

use super::{read_default, Repo, Shell, CONFIG_PATH};
use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fmt::Write;

/// npm scripts worth running, in the order they are listed.
const SCRIPTS: [&str; 5] = ["lint", "typecheck", "format:check", "test", "build"];
/// Lockfiles and the package manager each belongs to. npm without one.
const MANAGERS: [(&str, &str); 4] = [
    ("pnpm-lock.yaml", "pnpm"),
    ("yarn.lock", "yarn"),
    ("bun.lock", "bun"),
    ("bun.lockb", "bun"),
];
/// The script `npm init` writes, which always fails.
const NO_TEST: &str = "no test specified";

const HEADER: &str = "
# Checks `nibble check` runs before a push, beside a local nibble-review.
# Mirror what CI requires. Steps run at the same time unless `after` names earlier ones.
[check]
# Tried when the first model gives no review. The action's own default.
review_fallback_model = \"opencode-go/minimax-m3\"
";
const EXAMPLE: &str = "# [[check.step]]
# name = \"test\"
# run = \"make test\"
";

#[derive(Debug, PartialEq)]
struct Proposed {
    name: String,
    run: String,
    after: Option<&'static str>,
}

impl Proposed {
    fn new(name: &str, run: &str) -> Proposed {
        Proposed {
            name: name.to_string(),
            run: run.to_string(),
            after: None,
        }
    }
}

#[derive(Deserialize)]
struct Package {
    #[serde(default)]
    scripts: BTreeMap<String, String>,
}

/// Whether the settings already say what to check.
pub(super) fn configured(config: &str) -> Result<bool> {
    let table: toml::Table =
        toml::from_str(config).with_context(|| format!("invalid {CONFIG_PATH}"))?;
    Ok(table.contains_key("check"))
}

/// Adds the table to the end of the settings, or returns them as they are.
pub(super) fn ensure(shell: &dyn Shell, repo: &Repo, config: &str) -> Result<String> {
    if configured(config)? {
        return Ok(config.to_string());
    }
    let steps = detect(shell, repo)?;
    let mut text = format!("{}\n{HEADER}", config.trim_end());
    if steps.is_empty() {
        text.push_str(EXAMPLE);
    }
    for step in steps {
        let _ = write!(
            text,
            "\n[[check.step]]\nname = \"{}\"\nrun = \"{}\"\n",
            step.name, step.run
        );
        if let Some(after) = step.after {
            let _ = writeln!(text, "after = [\"{after}\"]");
        }
    }
    Ok(text)
}

/// Finds the usual commands of each toolchain at the repository root.
fn detect(shell: &dyn Shell, repo: &Repo) -> Result<Vec<Proposed>> {
    let mut steps = Vec::new();
    if let Some(text) = read_default(shell, repo, "package.json")? {
        let package: Package =
            serde_json::from_str(&text).context("package.json is not valid JSON")?;
        steps.extend(scripts(&package, manager(shell, repo)?));
    }
    if read_default(shell, repo, "Cargo.toml")?.is_some() {
        steps.extend([
            Proposed::new("cargo fmt", "cargo fmt --check"),
            Proposed::new("clippy", "cargo clippy --all-targets -- -D warnings"),
            Proposed::new("cargo test", "cargo test"),
        ]);
    }
    if read_default(shell, repo, "go.mod")?.is_some() {
        steps.extend([
            Proposed::new("go vet", "go vet ./..."),
            Proposed::new("go test", "go test ./..."),
        ]);
    }
    if let Some(text) = read_default(shell, repo, "pyproject.toml")? {
        for (tool, run) in [("ruff", "ruff check ."), ("pytest", "pytest -q")] {
            if text.contains(tool) {
                steps.push(Proposed::new(tool, run));
            }
        }
    }
    Ok(steps)
}

fn manager(shell: &dyn Shell, repo: &Repo) -> Result<&'static str> {
    for (lockfile, manager) in MANAGERS {
        if read_default(shell, repo, lockfile)?.is_some() {
            return Ok(manager);
        }
    }
    Ok("npm")
}

fn scripts(package: &Package, manager: &str) -> Vec<Proposed> {
    let has = |name: &str| {
        package
            .scripts
            .get(name)
            .is_some_and(|script| !script.contains(NO_TEST))
    };
    SCRIPTS
        .into_iter()
        .filter(|name| has(name))
        .map(|name| Proposed {
            // Step names can't hold a colon.
            name: name.replace(':', " "),
            run: format!("{manager} run {name}"),
            // Tests often build first, and two builds at once would overwrite each other.
            after: (name == "build" && has("test")).then_some("test"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::tests::{repo, tree};
    use super::*;

    fn proposed(files: &[(&str, &str)]) -> String {
        ensure(&tree(files), &repo(), "[land]\n").unwrap()
    }

    #[test]
    fn existing_settings_are_kept_and_the_table_is_added_once() {
        let own = "# mine\n[land]\nmode = \"enforce\" # on\n\n[land.ask_when]\nmoney = \"x\"";
        let shell = tree(&[("Cargo.toml", "[package]")]);
        let once = ensure(&shell, &repo(), own).unwrap();
        assert!(once.starts_with(own), "{once}");
        assert_eq!(crate::check::steps(&once).unwrap(), 3);
        assert_eq!(ensure(&shell, &repo(), &once).unwrap(), once);
    }

    #[test]
    fn a_table_that_is_there_is_never_changed() {
        for own in [
            "[check]\n",
            "[[check.step]]\nname = \"mine\"\nrun = \"true\"\n",
            "[check]\nreview_model = \"p/m\"",
        ] {
            let shell = tree(&[("Cargo.toml", "[package]")]);
            assert_eq!(ensure(&shell, &repo(), own).unwrap(), own);
        }
    }

    #[test]
    fn npm_scripts_become_steps_of_the_repositorys_package_manager() {
        let package =
            r#"{"scripts": {"build": "b", "test": "t", "format:check": "f", "dev": "d"}}"#;
        let text = proposed(&[("package.json", package), ("pnpm-lock.yaml", "x")]);
        assert_eq!(crate::check::steps(&text).unwrap(), 3);
        assert!(text.contains("name = \"format check\"\nrun = \"pnpm run format:check\"\n"));
        assert!(text.contains("run = \"pnpm run build\"\nafter = [\"test\"]\n"));
        assert!(!text.contains("dev"));
        assert!(proposed(&[("package.json", package)]).contains("npm run test"));
    }

    #[test]
    fn a_build_waits_for_nothing_when_there_are_no_tests() {
        let package = r#"{"scripts": {"build": "b", "test": "echo no test specified && exit 1"}}"#;
        let text = proposed(&[("package.json", package)]);
        assert_eq!(crate::check::steps(&text).unwrap(), 1);
        assert!(!text.contains("after = ["), "{text}");
    }

    #[test]
    fn every_toolchain_at_the_root_is_covered() {
        let text = proposed(&[
            ("package.json", r#"{"scripts": {"test": "t"}}"#),
            ("Cargo.toml", "[package]"),
            ("go.mod", "module x"),
            ("pyproject.toml", "[tool.ruff]\n[tool.pytest]\n"),
        ]);
        assert_eq!(crate::check::steps(&text).unwrap(), 8);
    }

    #[test]
    fn an_unknown_toolchain_gets_a_valid_table_with_an_example() {
        let text = proposed(&[]);
        assert_eq!(crate::check::steps(&text).unwrap(), 0);
        assert!(text.contains("# [[check.step]]") && configured(&text).unwrap());
    }

    #[test]
    fn broken_files_stop_the_install_with_their_name() {
        let error = ensure(&tree(&[]), &repo(), "[land").unwrap_err();
        assert!(error.to_string().contains(CONFIG_PATH));
        let error = ensure(&tree(&[("package.json", "{")]), &repo(), "").unwrap_err();
        assert!(error.to_string().contains("package.json"));
    }
}
