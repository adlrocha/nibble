---
name: nibble-sdlc
description: How code changes ship in any repository that contains `.nibble/sdlc.toml`. Use for every feature, fix, refactor, or spec in such a repository, and whenever asked to drive a PR to LGTM with nibble-review. Covers checking the spec, building, running `nibble check` before pushing, looping on review findings, and letting `nibble land` merge or call the user.
---

# Nibble SDLC

Take a spec to a merged pull request without a person in the middle. Call the user only when this skill or `nibble land` says to. Where the repository's `AGENTS.md` is stricter, it wins.

A repository uses this flow when `.nibble/sdlc.toml` is on its default branch; `nibble sdlc install` puts it there, and nothing is added to `AGENTS.md`. When the user asks how the flow works or how to set it up, run `nibble sdlc runbook` and answer from it. Read the file: `[land] mode` says whether land merges (`enforce`), only reports (`shadow`), or is off.

## 1. Check the spec

Read the spec and the code it touches, then state what you will build, what you will not, and how you will know it works.

If a requirement is missing or can be read two ways, and the answer changes what you build, stop and ask. Otherwise go ahead and record your assumptions in the PR.

Keep the spec where the reviewer can check against it: a GitHub issue the PR closes, or the PR body. The reviewer can't see other trackers, so copy the acceptance criteria across.

## 2. Build

Use one branch per change, and keep the change small enough to review. Follow the repository's `AGENTS.md`. Add tests with the code, and run its lint, format, and test commands before pushing.

## 3. Check it before pushing

Commit, then run `nibble check`. It runs the repository's checks and nibble-review on your machine and prints the path of a report. It takes minutes, so run it in the background, and leave the checkout alone until it ends.

Write the planned pull request body to a file outside the repository and pass it with `--description`, so the review judges the change against the spec. On a stacked branch, pass `--base`.

Read the report and resolve everything in it. Fix a finding, or, when it is wrong, say why in the description file, which later becomes the pull request body. Commit and run it again until it exits 0. After the first run, the review covers only what changed since the last one, so later rounds are quick.

Do this before **every** push, also when the pull request is already open and the fix is small. Each push to a pull request that is ready for review starts a review on GitHub, which uses an allowance all repositories share. When it runs out, no pull request gets its review.

The advice in step 4 on findings that keep coming back applies here too.

Local reviews use the user's own subscriptions first, from `review_models` under `[check]` in `~/.nibble/config.toml`, so the shared allowance is left for GitHub. Without that setting they use the repository's models, which usually spend it.

If the review did not run, that is not an LGTM. The report says why. When a model's allowance is used up, name models of the user's other subscriptions and run it again:

```bash
NIBBLE_REVIEW_MODELS=zai/glm-5.4,kimi-coding/k3.1-pro nibble check
```

Each needs its provider's key in the environment, such as `ZAI_API_KEY` or `KIMI_API_KEY`. Only when none of them gives a review, ask a sub-agent with no knowledge of this session to review the diff against the spec, and say so in the pull request.

## 4. Open the PR and loop

Open the PR ready for review, because drafts skip the review. Then repeat until nibble-review LGTMs the current head and required checks are green:

- Read every finding and resolve each one, by fixing it (back through step 3 before the push) or by replying with evidence that it doesn't apply. The reviewer can be wrong, so a well-supported reply is a valid answer.
- Resolve each thread on GitHub once it is settled. Land doesn't merge over an open thread.
- A push triggers a re-review. A reply alone doesn't, so after a reply-only resolution post `@nibble-review re-review` and wait for the result.

There is no round limit, so don't stop on round count alone. Do look at what the rounds are telling you. When findings keep coming back in the same place, or each fix opens the next problem, stop patching and ask a sub-agent with no knowledge of this session whether they share one cause in the design:

- If a better design still meets the spec, build it and carry on. That needs no one.
- If it would change the spec, a public contract, or an earlier decision, call the user with the problem, the options, and the one you recommend.

For a finding you believe is wrong, reply with your evidence and carry on. Land's judge reads both sides.

## 5. Land

Run `nibble land pr <number>` from the repository and do what it says:

| It says | Do |
| --- | --- |
| `MERGED` | Report it and stop |
| `NOT READY` or `FIX FIRST` | Do the listed work, get a new LGTM, and run it again. If the judge is wrong, ask the user with both sides and stop |
| `CALL THE HUMAN` | Ask the user exactly what it lists, with the PR link, and stop |
| `WOULD MERGE` | Nothing merged. Report it and stop |
| An error | Check whether the PR is still open, then run it once more. If it fails again, tell the user and stop |

It runs a judge with the same agent and model as you. Don't pick another with `--agent` or `--model`, run it with `--dry-run`, brief it, or push an empty change to get a second opinion: a commit it has held stays held until the user merges it. Don't merge any other way, enable auto-merge, edit `.nibble/sdlc.toml` to get past it, or use `nibble land flag`. Flags are the user's.
