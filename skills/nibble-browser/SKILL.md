---
name: nibble-browser
description: >-
  Control the user's Chromium browser via CDP to read pages and mail
  (such as Tuta webmail), extract content from tabs, click elements, run
  JavaScript, and navigate. Use for browser tasks; check
  ~/.nibble/browser-playbooks/<app>.md then references/apps/<app>.md for a
  distilled app playbook before exploring from scratch. Always use Chromium
  (not Brave) for agent browser tasks.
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

The `browser` script must be installed on the host by `./install.sh --browser`:
```bash
~/.local/bin/browser
```

If missing, run `./install.sh --browser` from the nibble repo root on the host.
Sandboxes receive the installed host script read-only at `/usr/local/bin/browser`,
which is on `PATH`, so `browser ...` works there too once the host install is done.

`curl` and `jq` are always available. On Linux, `websocat` is auto-installed by
the script on first WebSocket use; the download only supports Linux musl builds.
On macOS, install it yourself (for example `brew install websocat`). Sandboxes
install the Linux musl build inside the container when `websocat` is missing.

## Starting Chromium

**Always run `browser start` before any other command.** On the host it launches
Chromium in debug mode and is a no-op if Chromium is already running. In a
sandbox `/usr/local/bin/browser` only reaches the host CDP port and cannot launch
Chromium inside the container: Chromium must already be running on the host, so
`browser start` succeeds as a no-op only once `localhost:9222` is reachable. If
the host CDP port is not reachable from a sandbox, start Chromium on the host
first (host terminal `chromium-debug`, or run `browser start` in a host agent
session).

```bash
browser start
```

If Chromium is not installed:
```bash
sudo apt-get install -y chromium   # Linux (Debian/Ubuntu); chromium-browser on some distros
brew install --cask chromium      # macOS; then run Chromium.app or link its binary as chromium on PATH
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

Check for a playbook before exploring a named app from scratch, in this order:

1. `~/.nibble/browser-playbooks/<app>.md` — agent-distilled playbooks. This
   directory survives `./install.sh`, is shared by Claude Code, Pi and sandboxes,
   and is where distilled recipes accumulate.
2. `references/apps/<app>.md` relative to this skill directory — bundled recipes
   shipped by `./install.sh` (for example `references/apps/tuta.md`).

Use the lowercase app slug as the filename. If a playbook exists, follow its
recipe but re-check its anchors against the live DOM before acting. If neither
exists, explore from scratch, then distill what worked.

Distillation rules:

- After the first successful session on an app, write a draft playbook at
  `~/.nibble/browser-playbooks/<app>.md` (create the directory if needed) from
  `references/apps/_TEMPLATE.md` with `verified: 1`. Keep only the stable recipe:
  entry URL, login/session precondition, DOM anchors/selectors, extraction
  snippet and pitfalls.
- On the next session that follows the recipe successfully, bump `verified` to 2
  in that runtime file and refine any changed anchor. If the recipe fails, fix it
  and lower the count until re-proven.
- Never cache volatile values (counts, timestamps, message bodies, tokens,
  credentials, personal data) or selectors tied to a single mail/item; reference
  structural anchors instead.
- Treat `verified: 1` as a hint to confirm against the live page; trust a recipe
  once `verified` is 2 or higher.
- Do not edit the installed skill directory: `install.sh` replaces it on every
  install. When a runtime recipe proves stable and should ship to every agent,
  copy it into `skills/nibble-browser/references/apps/<app>.md` in the
  authoritative nibble checkout and open a PR.
- Add the app to the bundled index below when you promote a recipe into the repo.

| Bundled app | Playbook | Notes |
|-------------|----------|-------|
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

# 3. If the task names an app, check ~/.nibble/browser-playbooks/<app>.md first,
#    then references/apps/<app>.md.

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
- If `websocat` install fails (no internet, wrong arch), `page`/`eval`/`click`/`navigate`
  won't work. `tabs` needs only `curl` and `jq`, not `websocat` (nor `column`).
