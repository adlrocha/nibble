# nibble check

`nibble check` runs a repository's own checks and nibble-review on your committed branch, before you push. Fix what it reports, commit, and run it again until it passes. Then push once. Do the same before every later push to the pull request.

Each push to a pull request that is ready for review starts a review on GitHub, and those reviews share one allowance across repositories. The last line of a completed run says whether to push.

GitHub still runs CI and nibble-review on the pull request, and `nibble land` only trusts those. A local pass makes that run likely to be the only one. It doesn't replace it.

```bash
nibble check                                   # against origin's default branch
nibble check --description /tmp/pr-body.md     # review against the planned pull request body
nibble check --base origin/claude/first-part   # for a stacked branch
nibble check --full                            # review the whole branch again
```

| Exit code | Meaning |
| --- | --- |
| 0 | Every step passed and the review is an LGTM |
| 11 | Something needs fixing. The report says what |
| 1 | It could not start, for example with uncommitted work |

## The report

The report is `nibble/check/report.md` inside the git directory, so it can't be committed, and each worktree has its own. The command prints the path. It holds a table of results, the end of the log of each failed step, and the full review with every finding under its file and line. Complete logs are beside it. Each run replaces the last. The last review of each branch is kept in `nibble/check-reviews`, for the next run to continue from.

## Configure the steps

Steps live in `.nibble/sdlc.toml`, read from the checkout:

```toml
[check]
review_model = "opencode-go/deepseek-v4.1-flash"      # default: the reviewer's own
review_fallback_model = "opencode-go/glm-5.3-flash"   # tried once if the first gives no review

[[check.step]]
name = "lint"
run = "npm run lint"

[[check.step]]
name = "build"
run = "npm run build"

[[check.step]]
name = "no debug code in the build"
run = "! grep -r DEBUG_ONLY .build"
after = ["build"]
timeout_minutes = 5
```

- `run` is a bash command, started from the repository root with your environment.
- Steps run at the same time unless `after` names earlier steps. When one of those fails, the step is skipped. Steps that share a database or a build folder need an `after`.
- `timeout_minutes` defaults to 20.

`nibble sdlc install` adds this table to a repository that has none, with steps guessed from its files, and never changes one that is there. `nibble sdlc check` says when it is missing.

The steps come from your checkout, so a branch can add a check and run it. The report says when a branch changes them.

Mirror what CI requires. With no steps, only the review runs, and the report says so.

## What it does

1. Refuses to run twice at once in one checkout, and refuses uncommitted work, because it would check something that isn't what you push.
2. Fetches the base branch and compares from where your branch left it.
3. Runs the steps in your checkout. The review runs beside them in a temporary worktree of the same commit, so a build can't change files under it.
4. Fails if the checkout changed in the meantime, such as generated files nobody committed.

The review uses the nibble-review commit the default branch's workflow pins, like `nibble land`. It needs a release with local review; `nibble sdlc install` moves the pin.

Two local reviews run at once on one machine, across all repositories, because the model provider limits requests per account. A third waits for its turn, and its checks run meanwhile. Reviews on GitHub use the same account and are not counted.

If the model provider fails partway, the parts of the review that finished are kept. A fallback model of the same provider, or the next `nibble check` of the same commit and description, only runs the rest. A model of another provider starts over, because the parts are signed with the provider's key.

The first review of a branch covers all of it. After that, one reviewer reads only what changed since the last review, and checks whether each open finding was dealt with. A finding it says nothing about stays open. This is much faster, and the report says when a review was a follow-up.

The whole branch is reviewed again when you pass `--full`, when the base is another one, when git can't compare the two commits, or when the change since is over 80,000 characters. A pinned nibble-review older than v1.4.0 can't follow up, so it always reviews everything; `nibble sdlc install` moves the pin. The full review on GitHub is still the last gate.

### Models on your machine

Local reviews can use your own subscriptions, so that the one GitHub reviews with is left for GitHub. Name the models once in `~/.nibble/config.toml`, and every `nibble check` on this machine uses them instead of the repository's. They are tried in order until one gives a review:

```toml
[check]
review_models = ["kimi-coding/k3.1-pro", "zai/glm-5.4"]
```

`NIBBLE_REVIEW_MODELS` replaces that list for one run:

```bash
NIBBLE_REVIEW_MODELS=zai/glm-5.4 nibble check
```

With neither, the models in the repository's `[check]` table are used.

A review that did not run is not an LGTM, and the check fails. The usual reason is a model whose allowance is used up.

A model is written as `provider/model`, from pi's built-in list (`pi --list-models`). Providers that need more than a key, such as Azure, don't work. Models you added to pi's `models.json` don't work, because the reviewer doesn't read your pi settings. GitHub keeps using the models in the workflow.

To answer a finding instead of fixing it, write the reason in the description file.

## Requirements

- An authenticated `gh`, to find the repository and read the issues the description closes.
- Node.js and npm, to build the pinned reviewer the first time and run it. nibble-review's `package.json` says which Node.js version it needs.
- The key of each model's provider: `OPENCODE_API_KEY` for `opencode-go`, `ZAI_API_KEY` for `zai`, `KIMI_API_KEY` for `kimi-coding`. When pi reads several names for one provider, use the one that matches the provider, such as `QWEN_TOKEN_PLAN_API_KEY` for `qwen-token-plan`. A model without its key is skipped. The reviewer gets only the key of the model it runs, your `gh` token to read issues, and basics such as `PATH` and proxy settings. Its home is a temporary folder, so it isn't pointed at the credentials in yours. The token is your own and can write; the reviewer refuses every write in a local review. It never writes to GitHub.
