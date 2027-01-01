use super::*;
use crate::land::run::RealRunner;
use serde_json::json;
use std::sync::Mutex;

const PIN: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// Runs git and bash for real, and answers for GitHub and the reviewer.
struct Fake {
    /// The reviewer's answers in order, given the commit it was asked about.
    reviews: Mutex<Vec<Result<&'static str, &'static str>>>,
    calls: Mutex<Vec<Invocation>>,
    /// What the reviewer's checkout held while it ran.
    seen: Mutex<Vec<String>>,
    /// The report each review was told to continue from.
    continued: Mutex<Vec<Option<serde_json::Value>>>,
}

impl Runner for Fake {
    fn run(&self, invocation: &Invocation) -> Result<String> {
        self.calls.lock().unwrap().push(Invocation {
            // Kept, it would still hold a review place after the call.
            lock: None,
            ..invocation.clone()
        });
        let line = invocation.args.join(" ");
        match invocation.program.as_str() {
            "gh" if line.contains("auth token") => Ok("gh_token\n".to_string()),
            "gh" if line.contains("nameWithOwner") => Ok("o/r\n".to_string()),
            "gh" => Ok(format!("  uses: adlrocha/nibble-review@{PIN} # v1")),
            "node" if line.starts_with("-p") => Ok("node\n".to_string()),
            "node" => {
                assert!(invocation.lock.is_some(), "the reviewer holds no place");
                let workspace = PathBuf::from(value(invocation, "--workspace"));
                let previous = line.contains("--previous").then(|| {
                    let text = fs::read_to_string(value(invocation, "--previous")).unwrap();
                    serde_json::from_str(&text).unwrap()
                });
                self.continued.lock().unwrap().push(previous);
                self.seen
                    .lock()
                    .unwrap()
                    .push(fs::read_to_string(workspace.join("a.txt"))?);
                let sha = RealRunner.run(&Invocation {
                    dir: Some(workspace),
                    ..Invocation::new("git", &["rev-parse", "HEAD"])
                })?;
                match self.reviews.lock().unwrap().remove(0) {
                    Ok(verdict) => Ok(answer(verdict, sha.trim())),
                    Err(message) => bail!("{message}"),
                }
            }
            _ => RealRunner.run(invocation),
        }
    }
}

fn answer(verdict: &str, sha: &str) -> String {
    let findings = if verdict == "lgtm" { 0 } else { 2 };
    json!({"version": 1, "headSha": sha, "verdict": verdict, "model": "p/m",
        "findings": findings, "durationMs": 61_000, "report": "The review text.", "open": []})
    .to_string()
}

fn value(invocation: &Invocation, flag: &str) -> String {
    let at = invocation.args.iter().position(|arg| arg == flag);
    invocation.args[at.unwrap_or_else(|| panic!("no {flag}")) + 1].clone()
}

struct Setup {
    fake: Fake,
    home: tempfile::TempDir,
    env: BTreeMap<String, String>,
    review_models: Vec<String>,
}

fn git(dir: &Path, args: &[&str]) -> String {
    let printed = RealRunner.run(&Invocation {
        dir: Some(dir.to_path_buf()),
        ..Invocation::new("git", args)
    });
    printed.unwrap().trim().to_string()
}

impl Setup {
    /// A clone with one commit on a branch, and `config` as its settings.
    fn new(config: &str, reviews: &[Result<&'static str, &'static str>]) -> Setup {
        let home = tempfile::tempdir().unwrap();
        let (origin, work) = (home.path().join("origin"), home.path().join("work"));
        fs::create_dir_all(&origin).unwrap();
        git(&origin, &["init", "--quiet", "--initial-branch=main"]);
        let identity = |dir: &Path| {
            git(dir, &["config", "user.name", "T"]);
            git(dir, &["config", "user.email", "t@example.com"]);
            git(dir, &["config", "commit.gpgsign", "false"]);
        };
        identity(&origin);
        fs::create_dir_all(origin.join(".nibble")).unwrap();
        fs::write(origin.join(CONFIG_PATH), config).unwrap();
        fs::write(origin.join("a.txt"), "base\n").unwrap();
        git(&origin, &["add", "."]);
        git(&origin, &["commit", "--quiet", "-m", "base"]);
        git(home.path(), &["clone", "--quiet", "origin", "work"]);
        identity(&work);
        git(&work, &["switch", "--quiet", "-c", "topic"]);
        fs::write(work.join("a.txt"), "changed\n").unwrap();
        git(&work, &["commit", "--quiet", "-am", "change"]);

        let built = home.path().join("cache").join(PIN).join("dist/cli");
        fs::create_dir_all(&built).unwrap();
        fs::write(built.join("review.js"), "").unwrap();
        Setup {
            fake: Fake {
                reviews: Mutex::new(reviews.to_vec()),
                calls: Mutex::new(Vec::new()),
                seen: Mutex::new(Vec::new()),
                continued: Mutex::new(Vec::new()),
            },
            home,
            env: BTreeMap::from(
                [
                    ("PATH", "/bin"),
                    (OPENCODE_KEY_NAME, "key"),
                    ("AWS_SECRET_ACCESS_KEY", "other"),
                ]
                .map(|(name, value)| (name.to_string(), value.to_string())),
            ),
            review_models: Vec::new(),
        }
    }

    /// As git prints it: macOS reaches its temporary folder through a link.
    fn work(&self) -> PathBuf {
        self.home.path().canonicalize().unwrap().join("work")
    }

    fn run(&self) -> Result<(i32, String, String)> {
        self.run_with(&CheckArgs {
            base: None,
            title: None,
            description: None,
            full: false,
        })
    }

    /// The exit code, what was printed, and the report.
    fn run_with(&self, args: &CheckArgs) -> Result<(i32, String, String)> {
        let check = Check {
            runner: &self.fake,
            cache: self.home.path().join("cache"),
            turns: self.home.path().join("turns"),
            env: &self.env,
            review_models: self.review_models.clone(),
            dir: self.work(),
        };
        let mut out = Vec::new();
        let code = check.run(args, &mut out)?;
        let report = fs::read_to_string(self.work().join(".git/nibble/check/report.md"))?;
        Ok((code, String::from_utf8(out).unwrap(), report))
    }

    fn reviewed(&self) -> Vec<Invocation> {
        let calls = self.fake.calls.lock().unwrap();
        calls
            .iter()
            .filter(|call| call.program == "node" && call.args[0] != "-p")
            .cloned()
            .collect()
    }
}

const STEPS: &str = r#"
[land]
mode = "enforce"

[[check.step]]
name = "lint"
run = "echo linted"

[[check.step]]
name = "build"
run = "grep changed a.txt"
after = ["lint"]
"#;

#[test]
fn passing_steps_and_an_lgtm_pass_and_leave_the_checkout_clean() {
    let setup = Setup::new(STEPS, &[Ok("lgtm")]);
    let (code, out, report) = setup.run().unwrap();
    assert_eq!(code, DONE, "{report}");
    assert!(
        out.contains("- lint: passed") && out.contains("- nibble-review: LGTM"),
        "{out}"
    );
    assert!(out.contains("PASSED: read ") && out.contains("report.md"));
    assert!(
        out.ends_with("also when the pull request is open.\n"),
        "{out}"
    );
    assert!(report.starts_with("# nibble check: passed\n"), "{report}");
    assert!(report.contains("| nibble-review | LGTM | 61s |"));
    assert!(report.contains("The review text."));
    let log = setup.work().join(".git/nibble/check/lint.log");
    assert_eq!(fs::read_to_string(log).unwrap(), "linted\n");
    assert_eq!(git(&setup.work(), &["status", "--porcelain"]), "");
    let worktrees = git(&setup.work(), &["worktree", "list", "--porcelain"]);
    assert_eq!(worktrees.matches("worktree ").count(), 1, "{worktrees}");
}

#[test]
fn a_failed_step_shows_its_log_and_skips_what_needs_it_but_not_the_review() {
    let config = STEPS.replace("echo linted", "echo '```'; echo broken >&2; exit 3");
    let setup = Setup::new(&config, &[Ok("lgtm")]);
    let (code, _, report) = setup.run().unwrap();
    assert_eq!(code, KEEP_WORKING);
    assert!(
        report.contains("| lint | FAILED |") && report.contains("| build | skipped |"),
        "{report}"
    );
    // The fence is longer than any in the output, so the log can't close it.
    assert!(report.contains("````text\n```\nbroken\n````"), "{report}");
    assert!(report.contains("The review text."));
}

#[test]
fn a_whole_chain_after_a_failure_is_skipped() {
    let config = format!(
        "{}\n[[check.step]]\nname = \"ship\"\nrun = \"true\"\nafter = [\"build\"]\n",
        STEPS.replace("echo linted", "false")
    );
    let (_, _, report) = Setup::new(&config, &[Ok("lgtm")]).run().unwrap();
    assert_eq!(report.matches("| skipped |").count(), 2, "{report}");
}

#[test]
fn independent_steps_run_at_the_same_time() {
    // Each waits for the other's file, so one after the other would never finish.
    let step = |mine: &str, other: &str| {
        format!("[[check.step]]\nname = \"{mine}\"\ntimeout_minutes = 1\nrun = \"touch ../{mine}; until [ -e ../{other} ]; do sleep 0.01; done\"\n")
    };
    let config = format!("{}{}", step("one", "two"), step("two", "one"));
    assert_eq!(Setup::new(&config, &[Ok("lgtm")]).run().unwrap().0, DONE);
}

#[test]
fn a_review_waits_until_another_one_on_this_machine_finishes() {
    let setup = Setup::new(STEPS, &[Ok("lgtm")]);
    let turns = setup.home.path().join("turns");
    fs::create_dir_all(&turns).unwrap();
    let mut others: Vec<_> = (0..REVIEWS_AT_ONCE)
        .map(|place| try_lock_in(&turns, &format!("review-{place}")).unwrap())
        .collect();
    let (code, out, _) = thread::scope(|scope| {
        let check = scope.spawn(|| setup.run().unwrap());
        // The checks don't need the provider, so they finish while the review waits.
        let log = setup.work().join(".git/nibble/check/build.log");
        let deadline = Instant::now() + Duration::from_secs(30);
        while !log.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        thread::sleep(TURN_POLL);
        let (ran, waited) = (log.exists(), setup.reviewed().is_empty());
        // Freed before any assertion: a panic would wait for the check, and that for a place.
        others.pop();
        assert!(ran, "the checks never ran");
        assert!(waited, "the review did not wait");
        check.join().unwrap()
    });
    assert_eq!(code, DONE);
    assert!(out.contains("nibble-review: waiting for another"), "{out}");
}

#[test]
fn a_place_stays_taken_while_the_reviewer_outlives_the_check() {
    let turns = tempfile::tempdir().unwrap();
    let turn = try_lock_in(turns.path(), "review-0").unwrap().unwrap();
    // It returns at once and leaves a process behind, like a check that is killed.
    let left_behind = "sleep 1 <&0 >/dev/null 2>&1 &";
    RealRunner
        .run(&Invocation {
            lock: Some(Arc::new(turn)),
            ..Invocation::new("bash", &["-c", left_behind])
        })
        .unwrap();
    assert!(try_lock_in(turns.path(), "review-0").unwrap().is_none());
    let deadline = Instant::now() + Duration::from_secs(30);
    while try_lock_in(turns.path(), "review-0").unwrap().is_none() {
        assert!(Instant::now() < deadline, "the place was never freed");
        thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn requested_changes_fail_the_check() {
    for (verdict, label) in [
        ("request-changes", "CHANGES REQUESTED, 2 open"),
        ("block", "BLOCKED, 2 open"),
    ] {
        let (code, out, _) = Setup::new(STEPS, &[Ok(verdict)]).run().unwrap();
        assert_eq!(code, KEEP_WORKING);
        assert!(out.contains(label), "{out}");
        assert!(out.contains("\nDon't push yet: every push"), "{out}");
    }
}

#[test]
fn uncommitted_work_is_refused_before_anything_runs() {
    let setup = Setup::new(STEPS, &[]);
    fs::write(setup.work().join("new.txt"), "").unwrap();
    let error = setup.run().unwrap_err().to_string();
    assert!(
        error.contains("only commits are checked") && error.contains("new.txt"),
        "{error}"
    );
    assert!(setup.reviewed().is_empty());
}

#[test]
fn a_step_that_changes_files_fails_the_check() {
    let config = STEPS.replace("echo linted", "echo generated > gen.txt");
    let (code, _, report) = Setup::new(&config, &[Ok("lgtm")]).run().unwrap();
    assert_eq!(code, KEEP_WORKING);
    assert!(
        report.contains("The checkout changed") && report.contains("?? gen.txt"),
        "{report}"
    );
}

#[test]
fn a_commit_made_meanwhile_fails_the_check() {
    let config = STEPS.replace("echo linted", "git commit --quiet --allow-empty -m more");
    let (code, _, report) = Setup::new(&config, &[Ok("lgtm")]).run().unwrap();
    assert_eq!(code, KEEP_WORKING);
    assert!(report.contains("HEAD is now "), "{report}");
}

#[test]
fn the_review_sees_the_commit_and_only_its_own_credentials() {
    let config = format!("[check]\nreview_model = \"opencode-go/first\"\n{STEPS}")
        .replace("echo linted", "echo scribble > a.txt");
    let setup = Setup::new(&config, &[Ok("lgtm")]);
    fs::write(setup.home.path().join("body.md"), "Why").unwrap();
    let args = CheckArgs {
        base: Some("origin/main".to_string()),
        title: Some("Title".to_string()),
        description: Some(PathBuf::from("../body.md")),
        full: false,
    };
    setup.run_with(&args).unwrap();
    assert_eq!(*setup.fake.seen.lock().unwrap(), ["changed\n"]);
    let call = &setup.reviewed()[0];
    assert_eq!(value(call, "--repo"), "o/r");
    assert_eq!(value(call, "--base"), "origin/main");
    assert_eq!(value(call, "--head"), "topic");
    assert_eq!(value(call, "--title"), "Title");
    assert_eq!(
        fs::read_to_string(value(call, "--description")).unwrap(),
        "Why"
    );
    assert!(!call.args.contains(&"--publish".to_string()));
    let Env::Only(seen) = &call.env else {
        panic!("the reviewer inherits nothing")
    };
    assert_eq!(seen["REVIEW_MODEL"], "opencode-go/first");
    assert_eq!(seen["GH_TOKEN"], "gh_token");
    assert!(!seen.contains_key("AWS_SECRET_ACCESS_KEY"));
    assert!(seen["HOME"].contains("nibble-check-home-"), "{seen:?}");
    assert_eq!(seen["PATH"], "/bin");
}

#[test]
fn a_second_run_in_the_same_checkout_is_refused() {
    let setup = Setup::new(STEPS, &[Ok("lgtm")]);
    let state = setup.work().join(".git/nibble");
    fs::create_dir_all(&state).unwrap();
    let held = try_lock_in(&state, "check").unwrap();
    let error = setup.run().unwrap_err().to_string();
    assert!(error.contains("another `nibble check`"), "{error}");
    assert!(setup.reviewed().is_empty());
    drop(held);
}

#[test]
fn a_branch_that_changes_the_steps_says_so() {
    let setup = Setup::new(STEPS, &[Ok("lgtm"), Ok("lgtm")]);
    let note = "This branch changes the `[check]` table";
    assert!(!setup.run().unwrap().2.contains(note));
    let easier = STEPS.replace("grep changed a.txt", "true");
    fs::write(setup.work().join(CONFIG_PATH), easier).unwrap();
    git(&setup.work(), &["commit", "--quiet", "-am", "easier"]);
    let (_, _, report) = setup.run().unwrap();
    assert!(report.contains(note), "{report}");
}

#[test]
fn the_fallback_model_is_tried_once() {
    let config = format!(
        "[check]\nreview_model = \"opencode-go/first\"\nreview_fallback_model = \"opencode-go/second\"\n{STEPS}"
    );
    let setup = Setup::new(&config, &[Err("overloaded"), Ok("lgtm")]);
    assert_eq!(setup.run().unwrap().0, DONE);
    let models: Vec<String> = setup
        .reviewed()
        .iter()
        .map(|call| match &call.env {
            Env::Only(seen) => seen["REVIEW_MODEL"].clone(),
            Env::Inherit(_) => panic!("the reviewer inherits nothing"),
        })
        .collect();
    assert_eq!(models, ["opencode-go/first", "opencode-go/second"]);

    let setup = Setup::new(&config, &[Err("overloaded"), Err("down")]);
    let (code, _, report) = setup.run().unwrap();
    assert_eq!(code, KEEP_WORKING);
    assert!(
        report.contains("overloaded") && report.contains("down"),
        "{report}"
    );
}

#[test]
fn this_machine_can_name_its_own_models_and_each_gets_only_its_key() {
    let config = format!("[check]\nreview_model = \"opencode-go/first\"\n{STEPS}");
    let mut setup = Setup::new(&config, &[Err("overloaded"), Ok("lgtm")]);
    for (name, value) in [
        (MODELS_NAME, "deepseek/none, zai/glm, kimi-coding/k3"),
        ("ZAI_API_KEY", "zai key"),
        ("KIMI_API_KEY", "kimi key"),
    ] {
        setup.env.insert(name.to_string(), value.to_string());
    }
    assert_eq!(setup.run().unwrap().0, DONE);
    // The first model has no key here, so the next one is asked.
    let expected = [
        ("zai/glm", "ZAI_API_KEY", "zai key"),
        ("kimi-coding/k3", "KIMI_API_KEY", "kimi key"),
    ];
    let calls = setup.reviewed();
    assert_eq!(calls.len(), expected.len());
    for (call, (model, name, key)) in calls.iter().zip(expected) {
        let Env::Only(seen) = &call.env else {
            panic!("the reviewer inherits nothing")
        };
        assert_eq!(seen["REVIEW_MODEL"], model);
        assert_eq!(seen["API_KEY_ENV"], name);
        let keys: Vec<_> = seen
            .iter()
            .filter(|(name, _)| name.ends_with("_API_KEY"))
            .collect();
        assert_eq!(keys, [(&name.to_string(), &key.to_string())]);
    }
}

#[test]
fn the_users_setting_replaces_the_repositorys_models_and_the_variable_replaces_both() {
    let config = format!("[check]\nreview_model = \"opencode-go/first\"\n{STEPS}");
    let setting: crate::config::Config =
        toml::from_str("[check]\nreview_models = [\"kimi-coding/k3\", \"zai/glm\"]").unwrap();
    for (variable, expected) in [
        (None, vec!["kimi-coding/k3", "zai/glm"]),
        (Some(" , "), vec!["kimi-coding/k3", "zai/glm"]),
        (Some("zai/other"), vec!["zai/other"]),
    ] {
        // Every model fails, so a fallback to the repository's would show up here.
        let answers = vec![Err("overloaded"); expected.len()];
        let mut setup = Setup::new(&config, &answers);
        setup.review_models = setting.check.review_models.clone();
        for name in ["ZAI_API_KEY", "KIMI_API_KEY"] {
            setup.env.insert(name.to_string(), "key".to_string());
        }
        if let Some(models) = variable {
            setup
                .env
                .insert(MODELS_NAME.to_string(), models.to_string());
        }
        assert_eq!(setup.run().unwrap().0, KEEP_WORKING);
        let asked: Vec<String> = setup
            .reviewed()
            .iter()
            .map(|call| match &call.env {
                Env::Only(seen) => seen["REVIEW_MODEL"].clone(),
                Env::Inherit(_) => panic!("the reviewer inherits nothing"),
            })
            .collect();
        assert_eq!(asked, expected);
    }
}

#[test]
fn keys_are_read_under_the_names_pi_uses() {
    for (model, name) in [
        ("opencode-go/m", "OPENCODE_API_KEY"),
        ("google/m", "GEMINI_API_KEY"),
        ("moonshotai-cn/m", "MOONSHOT_API_KEY"),
        ("vercel-ai-gateway/zai/m", "AI_GATEWAY_API_KEY"),
        ("qwen-token-plan/m", "QWEN_TOKEN_PLAN_API_KEY"),
    ] {
        assert_eq!(key_name(model), name);
    }
}

#[test]
fn finished_lanes_survive_into_the_next_attempt_and_the_next_run() {
    let config = format!("[check]\nreview_fallback_model = \"opencode-go/second\"\n{STEPS}");
    let setup = Setup::new(&config, &[Err("overloaded"), Err("down"), Ok("lgtm")]);
    setup.run().unwrap();
    let kept = setup.work().join(".git/nibble/check-lanes/lane.json");
    fs::create_dir_all(kept.parent().unwrap()).unwrap();
    fs::write(&kept, "finished").unwrap();
    assert_eq!(fs::read_to_string(&kept).unwrap(), "finished");
    setup.run().unwrap();
    // A finished review leaves nothing for the next one to reuse.
    assert!(!kept.exists());
    let calls = setup.reviewed();
    assert_eq!(calls.len(), 3);
    for call in calls {
        let Env::Only(seen) = &call.env else {
            panic!("the reviewer inherits nothing")
        };
        assert_eq!(
            Path::new(&seen["NIBBLE_REVIEW_LANE_CACHE"]),
            kept.parent().unwrap()
        );
    }
}

#[test]
fn a_review_that_cannot_run_fails_the_check_and_says_why() {
    let old = Setup::new(STEPS, &[Err("review_runner: unknown option '--local'")]);
    let mut keyless = Setup::new(STEPS, &[]);
    keyless.env.remove(OPENCODE_KEY_NAME);
    let unknown = Setup::new(STEPS, &[Ok("maybe")]);
    for (setup, message) in [
        (old, "nibble sdlc install"),
        (keyless, "set OPENCODE_API_KEY"),
        (unknown, "no readable review"),
    ] {
        let (code, out, report) = setup.run().unwrap();
        assert_eq!(code, KEEP_WORKING);
        assert!(out.contains("nibble-review: no review"), "{out}");
        assert!(
            out.contains("\nDon't push yet: the review did not run"),
            "{out}"
        );
        assert!(out.contains(MODELS_NAME), "{out}");
        assert!(report.contains(message), "{report}");
    }
}

#[test]
fn an_answer_about_another_commit_or_version_is_refused() {
    let sha = "a".repeat(40);
    assert!(read_review(&answer("lgtm", &sha), &sha).is_ok());
    let error = read_review(&answer("lgtm", "other"), &sha).unwrap_err();
    assert!(error.to_string().contains("instead of"));
    let newer = answer("lgtm", &sha).replace("\"version\":1", "\"version\":2");
    let error = read_review(&newer, &sha).unwrap_err();
    assert!(error.to_string().contains("report version 2"));
}

#[test]
fn without_steps_only_the_review_runs_and_the_report_says_so() {
    let (code, _, report) = Setup::new("[land]\n", &[Ok("lgtm")]).run().unwrap();
    assert_eq!(code, DONE);
    assert!(report.contains("No steps are configured"), "{report}");
}

#[test]
fn a_step_over_its_time_says_so() {
    let setup = Setup::new(STEPS, &[]);
    let target = Target {
        root: setup.work(),
        output: setup.home.path().to_path_buf(),
        lanes: PathBuf::new(),
        reviews: PathBuf::new(),
        sha: String::new(),
        branch: String::new(),
        base: String::new(),
    };
    struct Slow;
    impl Runner for Slow {
        fn run(&self, _: &Invocation) -> Result<String> {
            Err(anyhow::Error::from(TimedOut(Duration::from_secs(60))).context("bash was stopped"))
        }
    }
    let check = Check {
        runner: &Slow,
        cache: PathBuf::new(),
        turns: PathBuf::new(),
        env: &setup.env,
        review_models: Vec::new(),
        dir: setup.work(),
    };
    let config = config::parse(STEPS).unwrap();
    let Outcome::Failed { why } = check.step(&target, &config.steps[0]).outcome else {
        panic!("a stopped step failed")
    };
    assert!(why.contains("longer than 1200s"), "{why}");
}

#[test]
fn a_step_that_prints_the_timeout_words_did_not_time_out() {
    let steps = "[[check.step]]\nname = \"slow\"\nrun = \"echo it took longer than 5s; exit 1\"\n";
    let setup = Setup::new(steps, &[Ok("lgtm")]);
    let (_, _, report) = setup.run().unwrap();
    assert!(report.contains("did not succeed."), "{report}");
    assert!(!report.contains("was stopped."), "{report}");
}

#[test]
fn bad_settings_are_refused_with_the_reason() {
    let step = |name: &str, rest: &str| {
        format!("[[check.step]]\nname = \"{name}\"\nrun = \"true\"\n{rest}\n")
    };
    for (text, message) in [
        (step("../x", ""), "may only use"),
        (step(" ", ""), "may only use"),
        (step("a", "timeout_minutes = 0"), "above zero"),
        (step("a", "after = [\"b\"]"), "isn't an earlier step"),
        (step("a", "after = [\"a\"]"), "isn't an earlier step"),
        (step("a b", "") + &step("a-b", ""), "share the log"),
        (step("a", "retries = 2"), "not valid"),
        ("[check]\nmodel = \"x\"\n".to_string(), "not valid"),
    ] {
        let error = format!("{:#}", config::parse(&text).unwrap_err());
        assert!(error.contains(message), "{text}: {error}");
    }
}

#[test]
fn step_names_that_differ_only_by_case_are_refused() {
    let steps = "[[check.step]]\nname = \"Test\"\nrun = \"true\"\n[[check.step]]\nname = \"test\"\nrun = \"true\"\n";
    let error = config::parse(steps).unwrap_err().to_string();
    assert!(error.contains("share the log of `test`"), "{error}");
}

#[test]
fn the_next_run_reviews_only_what_changed_since_the_last() {
    let setup = Setup::new(
        STEPS,
        &[Ok("request-changes"), Err("down"), Ok("lgtm"), Ok("lgtm")],
    );
    let head = || git(&setup.work(), &["rev-parse", "HEAD"]);
    let first = head();
    setup.run().unwrap();
    git(
        &setup.work(),
        &["commit", "--quiet", "--allow-empty", "-m", "fix"],
    );
    // A review that fails changes nothing about what the next one continues from.
    setup.run().unwrap();
    setup.run().unwrap();
    let args = CheckArgs {
        base: None,
        title: None,
        description: None,
        full: true,
    };
    setup.run_with(&args).unwrap();
    let continued = setup.fake.continued.lock().unwrap();
    let commits: Vec<_> = continued
        .iter()
        .map(|report| report.as_ref().map(|report| report["headSha"].clone()))
        .collect();
    assert_eq!(
        commits,
        [None, Some(json!(first)), Some(json!(first)), None]
    );
    assert_eq!(continued[1].as_ref().unwrap()["base"], "origin/main");
}

#[test]
fn a_follow_up_is_named_as_one() {
    let printed = answer("lgtm", "abc").replace("{", "{\"scope\":\"follow-up\",");
    let review = read_review(&printed, "abc").unwrap();
    assert_eq!(
        report::review_label(&review),
        "LGTM (only what changed since the last review)"
    );
}

#[test]
fn a_reviewer_too_old_to_follow_up_reviews_everything() {
    let old = Err("node failed: Unknown option '--previous'");
    let setup = Setup::new(STEPS, &[Ok("lgtm"), old, Ok("lgtm")]);
    setup.run().unwrap();
    let (code, _, report) = setup.run().unwrap();
    assert_eq!(code, DONE, "{report}");
    let continued = setup.fake.continued.lock().unwrap();
    let followed: Vec<_> = continued.iter().map(Option::is_some).collect();
    assert_eq!(followed, [false, true, false]);
}

#[test]
fn a_review_that_cannot_be_kept_still_counts() {
    let setup = Setup::new(STEPS, &[Ok("lgtm"), Ok("lgtm")]);
    let reviews = setup.work().join(".git/nibble/check-reviews");
    fs::create_dir_all(reviews.parent().unwrap()).unwrap();
    fs::write(&reviews, "a file where the folder should be").unwrap();
    for _ in 0..2 {
        let (code, _, report) = setup.run().unwrap();
        assert_eq!(code, DONE, "{report}");
    }
    let continued = setup.fake.continued.lock().unwrap();
    assert!(continued.iter().all(Option::is_none));
}
