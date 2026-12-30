<!-- nibble:global:begin -->
## Coding Behavior Guidelines

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

### 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

<!-- nibble:global:end -->

## Pi Roam plugin delivery

Every requested Pi Roam plugin is part of nibble's installed system, not a source-only side project:

- `pi-roam/` holds Pi Roam plugins only. `pi-extensions/` holds extensions of the `pi` terminal agent, a different program.
- Put each plugin in `pi-roam/<name>/`, with its development package and tests at that level and the installable plugin in `plugin/`. Keeping `node_modules` above `plugin/` lets Pi Roam build the installed sources.
- Wire it into `install_roam_plugin` and `remove_roam_plugin`, cover that delivery in `tests/install_test.sh`, and add its checks to the Development commands in `README.md`.
- Run the plugin's strict checks and tests, then install from this authoritative nibble checkout and apply the plugin to the running Pi. Do not stop at a passing test suite or an uninstalled source folder.

## Delivery loop

Every change lands through a pull request that iterates with the nibble-review reviewer until it approves, agent-authored changes included:

1. One branch per change. Implement with tests; run `cargo test`, `cargo clippy --all-targets -- -D warnings`, and `cargo fmt` before pushing (plus `tests/install_test.sh` when `install.sh` or `uninstall.sh` changed, `tests/browser_test.sh` when `scripts/browser.sh` changed — it needs node, and both `tests/claude_hooks_test.sh` and `tests/install_test.sh` when `scripts/setup-claude-hooks.sh` changed; the Pi Roam plugins' checks, listed in README.md, when `pi-roam/` changed). Also run `pytest -q tests/skills_sync_test.py` and `scripts/skills-lock.sh --check` (Python 3.10+ and pytest; see Development in README.md).
2. Commit, then loop with `nibble check` until nibble-review LGTMs **locally**, before every push. Resolve every finding here, not in CI. If it says the review did not run, that is not an LGTM: fix the cause or pick models that answer with `NIBBLE_REVIEW_MODELS`.
3. Push and open the PR ready for review — drafts skip the review entirely. The nibble-review action in CI gives the last review, so it should have nothing left to find.
4. Iterate with the nibble-review action until it LGTMs the **current head** and the `review` check is green. On a ⚠️ or ⛔ verdict, read every finding and resolve each one by fixing it or replying with evidence why it does not apply; never silently ignore one. Re-reviews trigger only on a push or an explicit `@nibble-review` comment — a reply alone never re-runs the reviewer. After a reply-only resolution, post `@nibble-review re-review` to request the re-review, and wait for it before concluding. Fixes go back through step 2 before they are pushed.
5. Hand off with `nibble land pr <number>` and do what it says. It merges what `.nibble/sdlc.toml` allows and otherwise tells you what is left or to call the user. Do not merge any other way, enable auto-merge, or push to `main`.
