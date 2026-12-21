---
name: nibble-browser
description: Control the user's Chromium browser via CDP to read pages and mail
  (such as Tuta webmail), extract content from tabs, click elements, run
  JavaScript, and navigate. Use for browser tasks; check
  references/apps/<app>.md for a distilled app playbook before exploring from
  scratch. Always use Chromium (not Brave) for agent browser tasks.
---

# Browser Control Skill

Interact with the user's Chromium browser via the Chrome DevTools Protocol (CDP).
Chromium runs with a persistent profile at `~/.nibble/chromium-profile`, shared
across all sandboxes. Brave is the user's personal browser — never touch it.

## Security Rules

- Only access tabs you were explicitly asked to interact with.
- Do not speculatively read tab content to gather context.
- Do not call `eval` or `click` without a clear task reason — these execute code
  in the user's browser session.
- Sensitive content that appears in page output (passwords, tokens, private data)
  must not be logged, stored, or summarised beyond what the task requires.
- Prefer read-only actions first. Confirm with the user before actions that
  change state outside the request (sending, deleting, submitting forms,
  navigating away from the page the task is about).
- The agent never handles login credentials. Navigate to the login page and ask
  the user to sign in in the visible Chromium window.

## Prerequisites

The `browser` script must be installed:
```bash
~/.local/bin/browser
```

If missing, run `./install.sh --browser` from the nibble repo root on the host.

`curl` and `jq` are always available. `websocat` is auto-installed by the script
on first WebSocket use.

## Starting Chromium

**Always run `browser start` before any other command.** It is a no-op if
Chromium is already running in debug mode — safe to call every time.

```bash
browser start
```

If Chromium is not installed:
```bash
sudo apt-get install -y chromium   # or chromium-browser on some distros
```

The user can also launch it manually from their host terminal using the alias
installed by `./install.sh --browser`:
```bash
chromium-debug   # alias for: chromium --remote-debugging-port=9222 --user-data-dir=~/.nibble/chromium-profile
```

## Commands Reference

```bash
# List open tabs — always do this first to get tab IDs
browser tabs

# Get the visible text of a tab (body plus shadow-root text), readable prose
browser page <id>

# Run JavaScript in a tab and get the return value
browser eval <id> 'document.title'
browser eval <id> 'JSON.stringify(window.__SOME_STATE__)'

# Click an element by CSS selector
browser click <id> 'button.submit'
browser click <id> '#login-form input[type=submit]'

# Navigate a tab to a URL
browser navigate <id> 'https://example.com'

# Stop the debug Chromium instance
browser stop
```

Tab `<id>` is the **NUM** column from `browser tabs` (1-based integer). You can
also pass the raw CDP targetId string if you have it.

`page`, `eval`, and `click` exit non-zero with `error: ...` on protocol errors or
JavaScript exceptions; `navigate` exits non-zero when CDP returns `errorText`
(for example `net::ERR_NAME_NOT_RESOLVED`). Treat any non-zero exit as failure and
check the tab state before continuing. Single-page apps render asynchronously —
wait 2–4 seconds after a click or navigation before reading.

## App playbooks

Before exploring a named app from scratch, read `references/apps/<app>.md` (lower
app slug; for example `references/apps/tuta.md`). If a playbook exists, follow
its recipe but re-check its anchors against the live DOM before acting. If none
exists, explore from scratch, then distill what worked.

Distillation rules:

- After the first successful session on an app, write a draft playbook at
  `references/apps/<app>.md` from `references/apps/_TEMPLATE.md` with
  `verified: 1`. Keep only the stable recipe: entry URL, login/session
  precondition, DOM anchors/selectors, extraction snippet and pitfalls.
- On the next session that follows the recipe successfully, bump `verified: 2`
  and refine any changed anchor. If the recipe fails, fix it and lower the count
  until re-proven.
- Never cache volatile values (counts, timestamps, message bodies, tokens,
  credentials, personal data) or selectors tied to a single mail/item; reference
  structural anchors instead.
- Treat `verified: 1` as a hint to confirm against the live page; trust a recipe
  once `verified` is 2 or higher.
- Add the app to the index below when its playbook is created.

| App | Playbook | Notes |
|-----|----------|-------|
| Tuta webmail | `references/apps/tuta.md` | `app.tuta.com` login; inbox rows and shadow-DOM mail body |

## Typical Flow

```bash
# 1. Ensure Chromium is running
browser start

# 2. See what's open
browser tabs
# NUM  ID        TITLE              URL
# 1    abc123    GitHub             https://github.com/...
# 2    def456    My App — Dev       http://localhost:3000/...

# 3. Check references/apps/<app>.md if the task names an app.

# 4. Read a page (includes shadow-root text such as mail bodies)
browser page 2

# 5. Interact
browser click 2 'button[data-action=refresh]'
browser eval 2 'document.querySelector(".result").innerText'

# 6. Navigate
browser navigate 1 'https://github.com/pulls'
```

## Error Handling

- `browser start` waits up to 5 seconds for the CDP port to become reachable.
  If it times out, Chromium may have crashed — check with `browser tabs`.
- `browser page` / `browser eval` will fail if the tab ID is wrong. Always run
  `browser tabs` first to verify IDs.
- If `websocat` install fails (no internet, wrong arch), `eval`/`click`/`navigate`
  won't work. Read-only operations (`tabs`, `page`) still need `websocat`.
