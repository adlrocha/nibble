//! End to end: the `nibble report status` calls the Claude Code hooks make
//! (see scripts/setup-claude-hooks.sh) run against the real binary, and the
//! row `nibble status --json` shows is what the user would see.

use std::path::Path;
use std::process::Command;

fn nibble(home: &Path, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_nibble"))
        .args(args)
        .env("HOME", home)
        .env_remove("ZELLIJ")
        .env_remove("ZELLIJ_SESSION_NAME")
        .env_remove("ZELLIJ_PANE_ID")
        .output()
        .expect("run nibble")
}

/// Send one hook report; the hooks swallow failures, so fail loudly here.
fn report(home: &Path, args: &[&str]) {
    let mut all = vec!["report", "status", "t"];
    all.extend_from_slice(args);
    let out = nibble(home, &all);
    assert!(
        out.status.success(),
        "nibble {all:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// The row's `(state, attention_reason)` as `nibble status --json` shows it.
fn row(home: &Path) -> (String, Option<String>) {
    let out = nibble(home, &["status", "--json", "--all"]);
    let rows: serde_json::Value = serde_json::from_slice(&out.stdout).expect("status json");
    let t = rows
        .as_array()
        .and_then(|r| r.iter().find(|r| r["task_id"] == "t"))
        .expect("row t");
    (
        t["state"].as_str().unwrap_or_default().to_string(),
        t["attention_reason"].as_str().map(str::to_string),
    )
}

#[test]
fn hook_reports_keep_each_agents_block_apart() {
    let home = tempfile::TempDir::new().unwrap();
    let home = home.path();
    let blocked = |why: &str| ("blocked".to_string(), Some(why.to_string()));

    report(home, &["working"]);
    report(
        home,
        &["blocked", "--message", "Question for you", "--by", "main"],
    );
    report(home, &["working", "--by", "a1"]);
    assert_eq!(row(home), blocked("Question for you"), "a subagent's work");

    report(
        home,
        &[
            "blocked",
            "--message",
            "Permission required: Bash",
            "--by",
            "a1",
        ],
    );
    assert_eq!(row(home), blocked("Permission required: Bash"));
    report(home, &["released", "--by", "a1"]);
    assert_eq!(row(home), blocked("Question for you"), "a1 ended");

    report(home, &["working", "--by", "main"]);
    assert_eq!(row(home).1, None, "answered");

    // The turn ends; a background subagent blocks, then ends.
    report(home, &["idle"]);
    report(
        home,
        &[
            "blocked",
            "--message",
            "Permission required: Edit",
            "--by",
            "a2",
        ],
    );
    report(home, &["released", "--by", "a2"]);
    let (state, reason) = row(home);
    assert_ne!(state, "running", "an ended turn stays idle");
    assert_eq!(reason, None);

    let bogus = nibble(home, &["report", "status", "t", "bogus"]);
    assert!(!bogus.status.success());
}
