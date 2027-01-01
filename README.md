# Nibble

> *In Futurama, Nibbler's species is tasked with protecting the universe from giant flying brains. Nibble is your orchestrator — keeping watch over the smaller agents so you don't have to.*

nibble is a control plane for the coding agents you run every day. Claude Code, omp, pi and Hermes, on the host or inside rootless Podman sandboxes, all show up in one place: you can see which agent needs you, jump to its pane, resume any past conversation, and keep agents working through quota resets.

What it aims for:

- **Every session is tracked.** Each agent launch gets a status row, whether it came from a wrapper, a sandbox attach, a bare `claude -p`, or a script.
- **No conversation is ever lost.** Transcripts are kept forever, can be resumed across agents and reboots, and can be archived with `nibble backup --sessions`.
- **Isolation when you want it.** One long-lived sandbox per repo, with the toolchain installed before you attach, so agents can run anything without touching the host.
- **Attention goes where it's needed.** `Alt a` in zellij lists the agents in your session, blocked ones first. One key focuses the right pane.
- **Spending is visible.** Token usage is tracked alongside the agents that drive it.

---

## Feature Inventory

| # | Feature | Status | Description |
|---|---------|--------|-------------|
| 1 | **Podman Sandboxes** | core | Per-repo rootless containers; repo mounted RW; `sleep infinity` PID 1; `podman exec` for attach |
| 2 | **Session Continuity** | core | Deterministic session UUID per repo; resume across detach/reboot; `--fresh` to start over |
| 3 | **Task DB** | core | SQLite backend tracking all tasks (sandboxed + non-sandboxed), states (running/completed/exited), session IDs |
| 4 | **Install script** | core | `install.sh` — one-command install and update (fetches the source when piped from `curl`), builds binary, installs Podman if absent, builds sandbox image, wires Claude hooks |
| 5 | **Claude Code hooks** | core | Stop hook → `nibble report session-id` + `nibble notify`; claude and omp wrappers register host-run agents as tasks at startup so `nibble agents` tracks them too |
| 6 | **Setup scripts** | dx | `.nibble/setup.sh` in any repo — auto-runs at spawn to install toolchain before first attach |
| 7 | **Git worktrees** | dx | `--branch` flag on spawn/attach/kill — creates/cleans up a worktree automatically per branch |
| 8 | **`--btw` sessions** | dx | `attach --btw` — side session that doesn't overwrite which session the main attach would continue (ad-hoc research, parallel work); kept on disk like any other |
| 9 | **Session retention** | core | Sessions are never deleted — `--fresh` only renames the current file to `.jsonl.bak`; Claude's own 30-day purge is disabled via `cleanupPeriodDays` |
| 10 | **Hermes Agent** | experimental | Singleton sandbox where you mount/unmount repos dynamically; `hermes gateway` as PID 1 |
| 11 | **Cron jobs** | scheduling | Prompts that run on a schedule, defined as files in the repo (`.nibble/cron/*.md`) so any machine that registers and approves them runs them. `nibble-cron.service` runs each as a fresh headless session in the repo's sandbox that ends with a structured report (status, findings with stable fingerprints); timeouts, per-repo secrets kept outside sandboxes, run history. New findings post a Slack card (via `nibble rc`) with Investigate, Fix → PR and Snooze buttons. See [docs/cron.md](docs/cron.md) |
| 12 | **Status line** | dx | Claude Code terminal status bar showing dir, branch, model, context %, 5h and 7d rate limit bars |
| 13 | **Health checks** | ops | `SandboxHealth` enum (Healthy/Degraded/Dead); `nibble prune` health-checks sandboxes — stopped → silent restart, unrestartable → exited, dead container → task pruned; manual (no periodic daemon since the listen daemon was removed) |
| 14 | **Auto-resume on reboot** | ops | systemd user service (`nibble-resume.service`) restarts containers after host reboot |
| 15 | **Inject** | ops | `nibble inject <id> <msg>` — send a message directly into any sandbox agent's session |
| 16 | **Web session inspector** | dx | `nibble web` — dark-mode browser UI (port 7878) for browsing/searching pi sessions, usage dashboard, conversation viewer; runs as `nibble-web.service`, Tailscale-reachable with token auth. See [docs/web.md](docs/web.md) |
| 17 | **omp (oh-my-pi) support** | core | `--pi` runs upstream pi, `--omp` runs omp. Tasks are stored as `omp` or `pi`, not collapsed. Sandboxes mount both `~/.pi` and `~/.omp`; sessions are format-compatible and cross-resumable. `scripts/migrate-pi-to-omp.sh` migrates host config |
| 18 | **Agent status panel** | core | `nibble status` live table fed by `nibble report status` hooks; traffic-light marks (`!` needs input, `●` working, `●` ready) with a width-aware legend, plus a dim per-agent topic line — the session's first prompt (`nibble report topic`, sent by the Claude UserPromptSubmit hook and the pi/omp `input` event; reset on `/clear`), falling back to the agent's zellij pane title when it says more than the repo name; `nibble agents` (zellij `Alt a`, floating) lists the agents whose panes are live in the current zellij session, and drops a row once its pane closes or returns to a shell; `1`-`9` then `a`-`z` (skipping `q`, which closes it) or `nibble goto` jumps focus to an agent's pane. Claude hooks (SessionStart → running, UserPromptSubmit/PreToolUse/PostToolUse/PostToolUseFailure → working, PreToolUse of AskUserQuestion/ExitPlanMode and PermissionRequest → blocked, SubagentStop → releases that subagent's block, Stop → idle, SessionEnd → exited; another agent's `working` never clears a block the main conversation or a subagent raised, while any report without `--by` (Stop, a new prompt, SessionEnd, …) clears every block) and the pi/omp extension (agent_start/settled/shutdown) report transitions. Every sandbox attach (including `--btw`) is its own tracked window task — concurrent windows on one sandbox never share or flap a row; the sandbox row mirrors the container. Status reports for unregistered IDs self-heal a placeholder row, so a lost `report start` can't make a session invisible. Launches without a wrapper (`claude -p`/`omp -p` in scripts, bare or `nibble sandbox bash` shells) are tracked too via a stable `claude-<session_id>` / `omp-<session_id>` task ID derived from the agent's own session — every session, host or sandbox, gets a row |
| 19 | **Session recovery** | core | Eager task→session mapping via extension-reported `session-path`; interactive picker when attach finds multiple sessions for a repo; `session list` shows task links; runbook in [docs/session-recovery.md](docs/session-recovery.md) |
| 20 | **Quota auto-continue** | ops | `nibble quota-watch` daemon detects subscription quota errors in claude/pi/omp transcripts, parks the task with a reset-time reason, and continues it automatically once the quota renews (zellij keystroke for live host panes, headless resume turn otherwise, sandbox containers restarted if down); `nibble-quota-watch.service`. See [docs/quota-watch.md](docs/quota-watch.md) |
| 21 | **Token usage tracking** | dx | `nibble usage scan/report/pricing` — per-message token counts from Claude Code, pi and omp transcripts, priced with a bundled table plus user overrides. See [docs/usage-tracking.md](docs/usage-tracking.md) |
| 22 | **Memory** | core | `nibble memory` — git-backed cross-session memories and lessons, captured by hooks and extensions and loadable as a context briefing. See [docs/memory.md](docs/memory.md) |
| 23 | **Backup / import** | ops | `nibble backup [--sessions]` zips all nibble state (optionally every pi/omp/claude transcript); `nibble import` restores `~/.nibble` (moving the current one aside) and merges transcripts back into `~/.pi`, `~/.omp` and `~/.claude`; a transcript that also exists in the backup is replaced by the backup copy |
| 24 | **zellij keybinds + vert** | dx | `nibble keybinds --install` adds `Alt a` (the agents in this session) and `Alt v` (`nibble vert` on the current repo) to your zellij config |
| 25 | **Local LLM models** | experimental | `nibble lm` lists and manages local model files |
| 26 | **Kimi backend** | experimental | `claude --kimi` (via the installed claude wrapper) points Claude Code at `KIMI_BASE_URL` / `KIMI_API_KEY` for that session |
| 27 | **Recoverable zellij sessions** | core | `nibble mux [name]` opens a named zellij session whose Claude Code and pi agents (host and sandbox) come back after a killed session, crash or reboot: a watcher records which agent is in which tab, and a gone session is rebuilt with each pane resuming its own conversation. See [docs/mux.md](docs/mux.md) |
| 28 | **Slack remote control** | experimental | `/nibble-rc` in a Claude Code, pi or omp session (host or sandbox) continues it from a Slack thread while it stays live in zellij: thread replies are typed into the pane, finished turns post their reply, Slack's stop button interrupts. `/nibble` in Slack starts a new session (host or sandbox, any repo) in a new tab of the `nibble mux` session (`rc.zellij_session`, default `main`). Disconnect leaves a session running; End session stops a host session started from Slack and closes its tab. `nibble-rc.service` holds the Socket Mode connection and also posts `nibble cron` report cards; tokens stay outside sandbox reach. Needs a Slack app you create once ([setup](#slack-remote-control-nibble-rc)). See [docs/rc.md](docs/rc.md) |
| 29 | **SDLC flow** | dx | `nibble sdlc` installs nibble-review and the delivery flow into one or more repos through a PR each (no `AGENTS.md` edits; agents follow the `nibble-sdlc` skill), and reports drift. `nibble land` then merges finished PRs the repo's policy allows, after a fresh judge agent reads them, and calls you for the rest. Start with `nibble sdlc runbook` or [docs/runbook.md](docs/runbook.md); details in [docs/sdlc.md](docs/sdlc.md) and [docs/land.md](docs/land.md) |
| 30 | **Pi Roam sessions and Claude Code chats** | core | Pi Roam and the `nibble-sessions` plugin install with nibble. Every Pi Roam conversation is copied to `~/.nibble/sessions/roam` for search, usage and backups, except those only Claude Code answered, which nibble reads from Claude's own transcripts. The Nibble sessions app searches that history and recovers pi, omp and Claude Code transcripts as native Pi Roam conversations. The plugin also makes Claude Code one of Pi Roam's models: its sessions, also those started in a terminal, are ordinary Pi chats, and its permission requests, plans and questions are answered there. **Chat unread** is installed too: a complete Unread rail section holds automatic unread responses and manually marked chats until they are opened or marked read. **Quick archive** shows an archive icon beside a session's ⋯ in the rail on hover. **App shortcuts** links to your apps from the top of the rail. **Pull requests** sorts the open pull requests of the repositories you had a session in by what they need from you, says what to check in each, sends what you want changed to one review chat per pull request, and merges on GitHub once you confirm. **Subscriptions** shows, from a button under Search, how much of each coding subscription is used, also on a phone. See [docs/pull-requests.md](docs/pull-requests.md), [docs/subscriptions.md](docs/subscriptions.md), [docs/claude-roam.md](docs/claude-roam.md) and [docs/session-recovery.md](docs/session-recovery.md#pi-roam-sessions) |
| 31 | **Link inbox for Pi Roam** | experimental | A Pi Roam plugin that replaces emailing links to yourself: paste a post, article or PDF link, Pi fetches it, summarizes it (models and prompts comparable), and keeps a Q&A thread per link. Installed with the other Pi Roam plugins. See [docs/link-inbox.md](docs/link-inbox.md) |

---

## Features

- **One view of every agent**: Claude Code, omp, pi and Hermes, on the host or sandboxed, in a single live status table and a zellij agents view
- **Podman Sandboxes**: Run agents in rootless containers — repo mounted read-write, ports exposed, full dev flexibility inside
- **Setup Scripts**: Drop a `.nibble/setup.sh` in any repo to auto-install its toolchain and dependencies at spawn time
- **Persistent Session Continuity**: Every repo gets a stable session UUID — re-attaching always resumes the same conversation
- **Sessions are never deleted**: every conversation (main, `--fresh`, `--btw`) stays on disk forever; Claude's built-in 30-day transcript purge is disabled
- **Quota auto-continue**: Tasks that hit a subscription limit are parked and resumed once the quota resets
- **Usage and cost visibility**: Token usage, in the CLI and the web inspector
- **Slack remote control**: Send a session to Slack with `/nibble-rc`, or start one from Slack, and carry on from your phone while it stays open in zellij
- **Auto-Resume**: Sandbox agents are tracked across host reboots
- **SQLite Backend**: Fast, reliable, concurrent-safe storage

## How it Works

```
┌─────────────────────────────────────────────────────────────────────┐
│                          HOST SYSTEM                                │
│                                                                     │
│  nibble CLI               SQLite DB                                 │
│  ─────────                ─────────                                 │
│  sandbox / kill           tasks.db                                  │
│  list / watch             container_state                           │
│  prune                    session_id                                │
│         │                                                           │
│         │ podman run                                                │
│         ▼                                                           │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │  Podman Container                                            │   │
│  │                                                              │   │
│  │  claude --resume <id>  ←── podman exec (attach)             │   │
│  │                                                              │   │
│  │  Stop hook → nibble report session-id                       │   │
│  │  /workspace  (repo mounted RW)                              │   │
│  └──────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────┘
```

**Hook flow**: Claude Code `Stop` hook → `nibble report session-id` + memory capture → async session summarization

## Installation

### Prerequisites

- Rust 1.91+ (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`)
- `jq` (`pacman -S jq` / `apt install jq` / `brew install jq`)
- Linux (tested on Arch Linux; macOS works for non-sandbox mode)
- `npm`, for nibble's Pi Roam plugin; also Node 26.15.1+ on a machine that does not have Pi Roam yet

Podman is installed automatically by `install.sh` if not present. Pi Roam is installed at the version tested by `pi-roam/nibble-sessions/package.json` when it is absent; an existing installation is left alone, with a warning when it is older. On Linux with user systemd, the installer creates and enables `pi-roam.service` and enables lingering so Pi Roam starts at boot before login. Nibble refreshes only units carrying its management marker; existing device-owned units are left unchanged, and device-specific networking or runtime settings belong in `pi-roam.service.d/*.conf`. Boot setup failures are reported without aborting the rest of the installation; Tailscale and other proxy setup remain device-specific. Uninstall stops and removes only a nibble-managed unit.

### Install

```bash
curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash
```

This clones the source to `~/.local/share/nibble/src` and runs its
`install.sh`, which builds the binary, installs Podman if needed and builds the
sandbox image (see below). Prompts, like the memory setup wizard, still read
from your terminal.

**To update,** run the same command again. It fetches the latest `main` into
that checkout and re-runs the install. The install is made to be repeated (it
is also how `./install.sh` upgrades): binaries, wrappers, skills, extensions
and services are replaced in place.

Options go through the pipe with `bash -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash -s -- --rebuild
```

| Option / env var                 | Default                       | Purpose                                   |
| -------------------------------- | ----------------------------- | ----------------------------------------- |
| `--ref REF` / `NIBBLE_REF`       | `main`                        | Branch or tag to install                  |
| `--rebuild`                      | —                             | Rebuild the sandbox image from scratch    |
| `--browser`                      | —                             | Set up the Chromium CDP integration       |
| `--recover ZIP`                  | —                             | Restore from a backup after installing    |
| `NIBBLE_SRC_DIR`                 | `~/.local/share/nibble/src`, or `$XDG_DATA_HOME/nibble/src` when that is set | Where the source is kept |
| `NIBBLE_REPO_URL`                | this repository on GitHub     | Repository to fetch from                  |
| `--no-pi-roam` / `NIBBLE_SKIP_PI_ROAM` | unset                   | Pass the flag, or set to `1`, to skip Pi Roam and its nibble plugins |
| `--no-vert` / `NIBBLE_SKIP_VERT` | unset                         | Pass the flag, or set to `1`, to skip installing or updating [vert](https://github.com/adlrocha/vert) |

`--ref` and `NIBBLE_REF` only apply to this one-command install; from a clone,
check out the ref you want instead. The installer only ever updates a
checkout it cloned itself, so pointing `NIBBLE_SRC_DIR` at a clone you work
in is refused rather than reset.

**To uninstall,** run `uninstall.sh` from the source checkout:
`bash ~/.local/share/nibble/src/uninstall.sh` by default (the directory from
the table above if you changed it), or `./uninstall.sh` in a clone. It also
deletes the checkout the one-command install created. vert stays, because it is
a tool of its own: delete `~/.local/bin/vert` if you don't want it.

**From a clone,** for development: `./install.sh` (same flags, except
`--ref`) builds and installs that checkout as it is. Don't mix the two on one
machine without care: whichever ran last is what's installed.

After install, add aliases to your shell if prompted:

```bash
# ~/.zshrc or ~/.bashrc
alias claude='~/.agent-tasks/wrappers/claude-wrapper'
```

What `install.sh` does:

0. When piped (`curl … | bash`): clones or updates the source in
   `~/.local/share/nibble/src` and runs that checkout's `install.sh`, which
   does the rest
1. Installs Podman if not present (apt / dnf / pacman / brew)
2. Builds release binaries with `cargo build --release`
3. Installs `nibble` to `~/.local/bin/`
4. Copies wrappers to `~/.agent-tasks/wrappers/`
5. Installs Claude Code hooks to `~/.claude/settings.json`
6. Installs or updates [vert](https://github.com/adlrocha/vert), unless told not to (`--no-vert`); if that fails it warns and goes on
7. Installs Pi Roam when needed and installs the `nibble-sessions` plugin, then starts or updates the server
8. Installs the Claude Code status line script (see [Status Line](#status-line))
9. Builds the sandbox image (`nibble-sandbox:latest`)
10. Enables `nibble-resume.service` (systemd user service, resumes agents on reboot)

---

## Sandbox Usage

### Start an agent

```bash
# Spawn a sandbox and attach immediately
nibble sandbox spawn /path/to/repo
nibble sandbox spawn /path/to/repo --task "Fix the authentication bug"

# Spawn without attaching (run in background)
nibble sandbox spawn /path/to/repo --task "Fix the authentication bug"

```

On first run the sandbox image is built (~2-3 min). Subsequent spawns are fast.
To rebuild the image (e.g. after upgrading nibble), re-run the installer with `--rebuild` (see [Install](#install)).

The container gets:

- Your repo mounted read-write at `/workspace`
- `ANTHROPIC_API_KEY` and other configured env vars forwarded from host
- Ports forwarded via host network (services on `:3000`, `:8080`, etc. are reachable from outside)
- Full privileged mode inside (install anything with `apt`, `npm`, `pip`, etc.)
- Dependency caches persisted across container restarts via host-mounted volumes:
  - `~/.npm`, `~/.npm-global` (Node)
  - `~/.cargo/registry`, `~/.cargo/git`, `~/.rustup` (Rust)

### Pre-installing dependencies with `.nibble/setup.sh`

By default the sandbox image is a bare node+claude environment. To have your project's toolchain and dependencies ready **before the first attach**, add a setup script to your repo:

```bash
mkdir -p .nibble
cat > .nibble/setup.sh << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

# Install build tools if missing
if ! command -v cc &>/dev/null; then
    sudo apt-get update -qq && sudo apt-get install -y -qq build-essential
fi

# Install your language toolchain and deps here, e.g. for Rust:
export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v rustup &>/dev/null; then
    curl -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --no-modify-path
fi
cd /workspace && cargo build
EOF
chmod +x .nibble/setup.sh
```

When nibble spawns a sandbox and finds `.nibble/setup.sh`, it runs the script inside the container (blocking, output streamed to your terminal) before handing off to Claude. By the time you attach, the toolchain is installed and the project is compiled.

The script runs once per container lifetime (at spawn). Because cargo/npm/rustup caches are bind-mounted from the host, subsequent spawns skip downloads and complete in seconds.

If no setup script is found, nibble prints a reminder:

```
Setup: ⚠️  No .nibble/setup.sh found — dependencies won't be pre-installed.
       Create .nibble/setup.sh in the repo to auto-install deps on spawn.
       (Ask Claude to write it for you once inside the sandbox.)
```

### List open sandboxes

```bash
nibble sandbox list
```

Output:

```
TASK ID              STARTED            STATUS       REPO
──────────────────────────────────────────────────────────────────────────────────────
a1b2c3d4             2026-03-13 09:12   healthy      /home/you/projects/myapp
```

### Attach to a running sandbox

Drop into an interactive Claude Code session inside the container. Detaching doesn't stop the container — you can re-attach any time.

```bash
# By repo path — most convenient from inside the repo
nibble sandbox attach .
nibble sandbox attach /path/to/repo

# By task ID or prefix
nibble sandbox attach <task-id>
nibble sandbox attach a1b2c3d4

# Start a fresh conversation instead of resuming
nibble sandbox attach . --fresh

# Ad-hoc side session that doesn't touch the main conversation
nibble sandbox attach . --btw
```

Detach with `exit` or `Ctrl+C`.

### Sandbox notes

When a sandbox spawns, nibble writes short notes on the environment (sudo, forwarded ports, the toolchain it detected, where skills live) to `/etc/nibble/sandbox.md` inside the container. `nibble sandbox attach` passes them to claude, pi and omp with `--append-system-prompt`.

The notes are never written to your repository, or to `~/.claude`, `~/.pi` or `~/.omp`, which are mounted from the host. The repository's own `AGENTS.md` and `CLAUDE.md` still apply as usual.

- **Refreshed on respawn.** `nibble sandbox spawn <repo>` rewrites the notes when it reuses a running sandbox, so re-run it after a toolchain change or an upgrade; no kill needed.
- **Headless turns get them too.** `nibble inject`, `nibble cron run` and quota-watch continue turns pass the notes like `attach` does. An agent you start by hand from `nibble sandbox bash` or nested inside another session doesn't get them; add `--append-system-prompt "$(cat /etc/nibble/sandbox.md)"` if you want them there.
- **Older repo files.** Older nibble versions wrote a `<!-- nibble-sandbox:begin -->` block into `AGENTS.md` and an `@../AGENTS.md` line into `.claude/CLAUDE.md`. Spawn warns while the block is still there; delete them by hand.

### Watch container logs

```bash
podman logs -f nibble-<timestamp>-<short-id>
```

### Kill a sandbox

```bash
# By repo path
nibble sandbox kill .
nibble sandbox kill /path/to/repo

# By task ID or prefix
nibble sandbox kill <task-id>

# Kill all sandboxes
nibble sandbox kill --all
```

Stops the container and marks the task as exited.

### Resume after reboot

Run automatically on login via systemd, or manually:

```bash
nibble sandbox resume --all
```

---

## Hermes Agent

Hermes Agent is a long-running coding agent with a gateway daemon. Unlike per-repo sandboxes, Hermes runs as a **singleton sandbox** where you dynamically mount/unmount the repos you want it to work on.

### Setup

```bash
# Build and install nibble (includes hermes image build on first use)
curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash

# Make sure ~/.hermes/ is configured with your LLM provider
hermes setup
```

### Start the Hermes sandbox

```bash
nibble hermes init
```

This spawns a Podman container with `hermes gateway` as PID 1. The gateway stays running in the background, and you can attach/detach from the CLI at any time.

### Mount repos

```bash
# Add a repo (container restarts to apply)
nibble hermes mount /path/to/my-project

# Add with a custom mount name
nibble hermes mount /path/to/my-project --name work-project

# Repos appear inside the container at /repos/<name>
```

Mounting requires a container restart. You'll be prompted to confirm — use `--yes` to skip the prompt:

```bash
nibble hermes mount /path/to/repo --yes
```

### Attach to the Hermes CLI

```bash
nibble hermes attach          # resume last session
nibble hermes attach --fresh  # start a new session
```

Auto-spawns the sandbox if it's not running.

### Unmount a repo

```bash
nibble hermes unmount /path/to/my-project
```

### Check status

```bash
nibble hermes list
```

Shows the sandbox status and all mounted repos.

### Stop the sandbox

```bash
nibble hermes kill
```

The sandbox stops but **mounted repos are preserved** in the database. Running `nibble hermes init` or `nibble hermes attach` again will re-spawn with all previously mounted repos.

### Security model

Only the repos you explicitly mount are accessible inside the container. No home directory is exposed. The Hermes agent runs as non-root (`node` user) with `--network host` to reach a local LLM.

---

## Monitoring

```bash
# Live agent status table (blocked 🔴 / running 🟢 / idle ⚪ / exited ⚫)
nibble status

# Auto-refreshing status — run it in a dedicated (zellij) pane
nibble status --watch

# The agents in this zellij session, read from its live panes, blocked
# first. Press a row key to jump to that agent; q or Esc closes it.
# Alt a opens it as a floating pane (nibble keybinds --install).
nibble agents

# Retire the always-on sidebar layout older versions installed (install.sh
# does this): backed up to *.nibble-bak and replaced with zellij's stock bars
nibble sidebar --uninstall

# Jump to the zellij pane hosting an agent (task ID or unique prefix)
nibble goto <task>
# Machine-readable output
nibble status --json

# Include recently exited tasks (dimmed)
nibble status --all

# List sandbox containers
nibble sandbox list

# Browse agent sessions (pi/omp/claude/roam)
nibble session list

# Search and read every session (summary, title and transcript), interactively
nibble session ui                # same as `nibble session search`
nibble session search --repo .   # only this repo's sessions

# Prune stale tasks (dead PIDs / gone containers → mark exited)
nibble prune
```

Status transitions are reported by the Claude Code hooks (UserPromptSubmit /
PreToolUse / PostToolUse / PostToolUseFailure → running, except PreToolUse of
AskUserQuestion → blocked "Question for you" and of ExitPlanMode → blocked
"Plan ready for review"; PermissionRequest → blocked with the pending tool;
SubagentStop → releases a block that subagent raised; Stop → idle;
SessionEnd → exited) and by the pi/omp extension events
(agent_start → running, agent_settled → completed, session_shutdown → exited).
Each tool hook says which agent it fired in (`--by main` or the subagent's
id); any report without `--by` (`SessionStart`, a new prompt, `Stop`,
`StopFailure`, `SessionEnd`, quota-watch) is for the whole session and
clears every block. Every agent's block is kept apart, and the row is blocked
while any one stands; otherwise it shows the main conversation's state, so a
subagent can neither hide a question the main conversation waits on nor make
an idle session look busy.
A blocked agent shows 🔴 with its attention reason at the top of the table —
that's your "look at me now" signal when steering several agents at once.

The `--watch` view is interactive: pressing `1`-`9` jumps zellij focus to the
pane hosting that agent (pane IDs are recorded by the wrappers at agent start
and by `sandbox attach`; cross-tab jumps work), and `q` quits.

Agent panes are named after their task title automatically (wrappers at
start, `sandbox attach` on re-attach), so the frame border tells you what
each agent is working on.

Requires zellij ≥ 0.42 for pane jumping (`zellij action focus-pane-id`).

### Recoverable zellij sessions (`nibble mux`)

Start your agents inside a nibble-managed zellij session and they come back
after you kill the session by mistake, zellij crashes, or the machine reboots:

```bash
nibble mux            # open the session named "main" (attach if it is running)
nibble mux work       # any other name
nibble mux work --show    # the recorded agents, per tab (flags any that can't come back)
nibble mux work --forget  # drop nibble's record (refused while it runs)
```

While the session runs, a background watcher records which agent is in which
tab. An agent you close drops out of the record; agents that die with the
session stay in it. When the session is gone, `nibble mux NAME` rebuilds those
tabs and each pane resumes its own conversation (Claude Code and pi, on the
host or in a sandbox), then drops to your shell when the agent exits; leaving
that shell closes the pane. Run
`nibble mux NAME` inside a session of that name to start recording it.

Only agent panes are rebuilt, and zellij's own saved copy of the session is
discarded when nibble rebuilds it. Rebuilt tabs get zellij's tab bar and
status bar, not your custom default layout. Details, including
what `--forget` does: [docs/mux.md](docs/mux.md).

### Slack remote control (`nibble rc`)

Carry on with your agents from Slack, on your phone or anywhere else, while
they keep running in zellij:

- **`/nibble-rc`** in a Claude Code, pi or omp session (host or sandbox)
  posts it to your DM with the nibble Slack app as a thread. Replies in the
  thread are typed into the session; each finished turn's reply comes back.
- **`/nibble`** in Slack (or any message to the app) starts a new session:
  pick host or sandbox, Claude Code or pi, and a repo. It opens in a new tab
  of the `main` zellij session and gets its own thread.
- **Disconnect** (on the session card, or `/nibble-rc stop`) stops the Slack
  side; the session keeps running. **End session**, only on host sessions
  started from Slack, stops the agent and closes its tab.

It is off until you set it up. Slack connects to nothing on your machine:
the daemon opens an outbound Socket Mode connection, and only your Slack
user can drive it. One-time setup (about five minutes, on a workspace where
you can install apps):

1. `./install.sh` (installs `/nibble-rc`, the hook, and `nibble-rc.service`).
2. <https://api.slack.com/apps> → *Create New App* → *From a manifest* →
   your workspace → paste the output of `nibble rc manifest`.
3. *Install App* → *Install to Workspace*; copy the *Bot User OAuth Token*
   (`xoxb-…`).
4. *Basic Information* → *App-Level Tokens* → generate one with scope
   `connections:write`; copy it (`xapp-…`).
5. In Slack: your profile → ⋮ → *Copy member ID*.
6. `nibble rc setup` (checks all three with Slack before saving), then
   `systemctl --user enable --now nibble-rc` and `nibble rc doctor`.

Full guide, privacy notes and troubleshooting: [docs/rc.md](docs/rc.md).

---

## Status Line

nibble installs a Claude Code status line that shows live context and quota information directly in your terminal.

```
📁 ~/projects/myapp   main  🤖 claude-sonnet-4-5  │ ctx ████████ 92%  │ 5h ██████░░ 74% ↺14:30  │ 7d ████░░░░ 48% ↺Thu 09:00
```

**Sections:**

| Section | Description |
|---------|-------------|
| `📁 dir` | Current working directory (tilde-shortened) |
| `branch` | Git branch name (yellow) |
| `🤖 model` | Active Claude model (magenta) |
| `ctx ████` | Context window remaining — bar turns orange <50%, red <20% |
| `5h ████` | 5-hour rate limit remaining, with reset time |
| `7d ████` | 7-day rate limit remaining, with reset time |

**Install behaviour:**

- The script is always copied to `~/.claude/statusline-command.sh` on each install or update (safe to upgrade)
- The `statusLine` key is added to `~/.claude/settings.json` only if one is **not already present** — existing custom status lines are left untouched
- To opt out: remove or replace the `statusLine` key in `~/.claude/settings.json` after install; future installs will not overwrite it

**Customise:** edit `~/.claude/statusline-command.sh` directly. The script reads Claude's JSON context on stdin and outputs ANSI-coloured text.

---

## How it works

### Sandbox model

Each repo gets **one long-lived container**. The container starts with `sleep infinity` as PID 1 and keeps running between sessions. Claude Code is launched transiently via `podman exec` on attach and exits when you detach — the container itself is unaffected.

If you try to spawn a sandbox for a repo that already has one, nibble re-attaches to the existing container instead.

### Session continuity

Every repo gets a **deterministic session UUID** derived from its canonical path. This means:

- Re-attaching to the same repo always resumes the same conversation — no matter how many times you detach and re-attach
- Container restarts after a reboot resume the same history

Session history is stored in `~/.claude/projects/<hash>/<uuid>.jsonl` on the host (mounted into the container), so it survives container recreation.

#### Starting fresh

```bash
# Back up the current session history and start a new conversation
nibble sandbox attach . --fresh
```

`--fresh` renames the current `.jsonl` to `.jsonl.bak` and starts Claude with a blank slate. The backup is never deleted — nibble keeps every session file forever, and Claude Code's own transcript cleanup is pinned to ~100 years (`cleanupPeriodDays` in `~/.claude/settings.json`, set by `scripts/setup-claude-hooks.sh`). The session UUID stays the same so re-attaches keep working without any DB changes.

### Container crash detection

If a container disappears unexpectedly (OOM, host kill, etc.), `nibble prune` detects it and deletes the task row — the session files live on the host mounts, so re-spawning the sandbox is always possible.

---

## Sandbox Security Model

Sandboxes use **rootless Podman** — containers run as your user, so even a full container escape grants no root access on the host. The goal is to protect your host from:

- Claude Code modifying files outside the repo
- Prompt injection attacks that could run arbitrary host commands
- Accidental `rm -rf` or other destructive operations on the host

Inside the container, agents have full privileges (install packages, run anything). This is intentional — it's a dev environment, and flexibility matters more than internal isolation.

Network is host-mode, so services started inside the container (e.g. `npm run dev` on port 3000) are immediately accessible on the host.

---

## Task States

| State | Meaning |
|-------|---------|
| **Running** | Agent is actively generating output |
| **Completed** | Agent finished, waiting for user input |
| **Exited** | Container stopped or process terminated |

---

## Command Reference

| Command | Purpose |
|---------|---------|
| `nibble status` | Live agent status table (blocked 🔴 / running 🟢 / idle ⚪ / exited ⚫) |
| `nibble status --watch` | Auto-refreshing status (for a dedicated pane) |
| `nibble status --json` | Machine-readable status output |
| `nibble agents` | The agents in this zellij session (blocked first); a row key jumps to one. `Alt a` opens it floating |
| `nibble sidebar --uninstall` | Retire the always-on sidebar layout older versions installed (backup kept); run by `install.sh` |
| `nibble goto <task>` | Jump zellij focus to the pane hosting an agent |
| `nibble mux [name]` | Open a named zellij session whose agents come back after a crash or reboot (`--show`, `--forget`) |
| `nibble keybinds --install` | Add zellij keybindings (Alt a: agents, Alt v: vert) to `config.kdl` (or `$ZELLIJ_CONFIG_FILE`); run by `install.sh` |
| `nibble keybinds --uninstall` | Remove nibble's section from the zellij config (bindings outside it are untouched) |
| `nibble vert` | Open vert on the current repo (the Alt v pane). `install.sh` installs vert; without it, this shows how to |
| `nibble sdlc install [owner/name…]` | Open a PR that installs or updates nibble-review and `land`, keeping the settings already there (`--dry-run`, `--yes`, `--ref`, `--main-is-staging`) |
| `nibble sdlc uninstall [owner/name…]` | Open a PR that removes the flow and keeps the reviewer (`--dry-run`, `--yes`, `--remove-reviewer`) |
| `nibble sdlc check [owner/name…]` | Report drift between the default branch and the expected setup |
| `nibble sdlc runbook [owner/name]` | Explain the flow and every setting, then show the repository's settings and what to set next |
| `nibble check` | Run the repo's checks and nibble-review on the committed branch before pushing, and write a report (`--base`, `--title`, `--description`). See [docs/check.md](docs/check.md) |
| `nibble land pr <n>` | Merge a finished PR if the repo's policy and a fresh judge allow it, or say who has to act (`--repo`, `--dry-run`, `--agent`, `--model`) |
| `nibble land queue` / `digest` | List your PRs waiting for you; list what merged since the last release, riskiest first |
| `nibble land flag <n> should-ask\|should-merge "<why>"` | Tell later judges land decided wrongly |
| `nibble land backtest <n…>` | Try a policy or risk map on past PRs, changing nothing (`--policy`, `--risk-map`) |
| `nibble prune` | Mark stale processes as exited |
| `nibble sandbox spawn <repo>` | Start a sandboxed agent |
| `nibble sandbox list` | List open sandboxes |
| `nibble sandbox attach <id>` | Attach to sandbox |
| `nibble sandbox kill <id>` | Stop sandbox |
| `nibble sandbox kill --all` | Stop all sandboxes |
| `nibble sandbox resume --all` | Resume agents after reboot |
| `nibble sandbox bash <repo>` | Open a bash shell inside a running sandbox |
| `nibble session list` | Browse/search agent sessions (pi/omp/claude/roam) |
| `nibble session ui` / `search [query] [--repo <repo>]` | Search every session (or one repo's) and read its transcript interactively; ranked list when piped |
| `nibble session info <id>` / `read <id>` | Show a session's transcript path and resume command, or print its transcript |
| `nibble inject <id> <msg>` | Send a message into a running sandbox agent |
| `nibble quota-watch` | Quota auto-continue daemon (`--once` for a single pass) |
| `nibble rc setup` / `doctor` / `manifest` | Store the Slack credentials, check the whole chain, print the Slack app manifest |
| `nibble rc start [task]` / `stop [task]` | Send a session to Slack or take it back (what `/nibble-rc` runs) |
| `nibble rc list` | Sessions sent to or started from Slack |
| `nibble rc daemon` | Slack remote-control daemon (`nibble-rc.service`) |
| `nibble web` | Web session inspector (port 7878, token auth) |
| `nibble usage scan` / `report` / `pricing` | Collect token usage, print aggregated cost, show the pricing table |
| `nibble memory <action>` | Search, write, load and sync cross-session memories and lessons |
| `nibble cron <action>` | Register repos and add, list, edit, stop, start, kill or run their scheduled jobs; manage job secrets ([docs/cron.md](docs/cron.md)) |
| `nibble backup [--sessions]` | Zip all nibble state (optionally every agent transcript) |
| `nibble import <zip>` | Restore a backup (current `~/.nibble` moved aside; transcripts merged, same-named ones replaced by the backup copy) |
| `nibble lm <action>` | List and manage local LLM model files |
| `nibble hermes init` | Start Hermes Agent sandbox (singleton) |
| `nibble hermes attach` | Attach to Hermes CLI (auto-spawns if needed) |
| `nibble hermes mount <path>` | Mount a repo into the Hermes sandbox |
| `nibble hermes unmount <path>` | Unmount a repo from the Hermes sandbox |
| `nibble hermes list` | Show Hermes sandbox status and mounted repos |
| `nibble hermes kill` | Stop Hermes sandbox (repos preserved) |
| `curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh \| bash` | Install / update (see [Install](#install)) |
| `… \| bash -s -- --rebuild` | Update and rebuild the sandbox image |

---

## Development

`nibble check` runs every check here, and needs [uv](https://docs.astral.sh/uv/) for the skill checks.

The skill checks need Python 3.10+ and pytest. Install pytest in your Python
environment with `python3 -m pip install 'pytest>=8,<9'`; use a virtual
environment if your system Python is externally managed.

```bash
cargo test               # unit and integration tests
tests/install_test.sh    # install.sh / uninstall.sh end-to-end (no real install)
tests/claude_hooks_test.sh  # Claude Code hooks report the right status (needs jq)
tests/browser_test.sh    # browser CDP script and PAGE_TEXT_JS fixture (needs node)
pytest -q tests/skills_sync_test.py  # skill sync and PR tests
(cargo build --bin nibble && cd pi-roam/nibble-sessions && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Pi Roam sessions and Claude Code chats (Node 26.15.1+)
(cd pi-roam/chat-unread && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Chat unread plugin
(cd pi-roam/link-inbox && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Link inbox plugin
(cd pi-roam/quick-archive && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Quick archive plugin
(cd pi-roam/pull-requests && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Pull requests plugin
(cd pi-roam/app-shortcuts && npm ci --ignore-scripts && npm run check && npm test)  # App shortcuts plugin
(cd pi-roam/subscriptions && npm ci --ignore-scripts && npm run check && npm test && npm run test:page)  # Subscriptions plugin
scripts/skills-lock.sh --check      # skill manifest drift
cargo build         # dev build
cargo build --release
```

### Project structure

```
src/
├── main.rs                  # CLI entry point, command handlers
├── cli/mod.rs               # clap argument definitions
├── models/task.rs           # Task, TaskStatus, SandboxType, SandboxConfig
├── db/mod.rs                # SQLite operations, schema migrations
├── sandbox/                 # Podman sandboxes, Hermes, git worktrees
├── sandbox_instructions/    # sandbox notes appended to the agent's system prompt
├── status.rs                # `nibble status` / `nibble agents` / `report status`
├── mux.rs                   # `nibble mux`: recoverable zellij sessions
├── lock.rs                  # Single-instance file locks (mux watcher, rc daemon)
├── session/                 # Session discovery, picker, transcript reading
├── quota_watch.rs           # Quota auto-continue daemon
├── pane_input.rs            # Typing into an agent's zellij pane (quota-watch, rc)
├── rc/                      # Slack remote control (`nibble rc`, `/nibble-rc`)
├── usage/                   # Token usage scanning, pricing, reports
├── memory/                  # Cross-session memory store and summarization
├── web/                     # Web session inspector
├── cron/                    # Scheduled jobs: repo job files, private state, secrets
├── backup.rs                # Backup / import
├── sdlc/                    # `nibble sdlc`: install and run the delivery flow
├── keybinds.rs, vert.rs     # zellij keybindings and the vert pane
├── lm/                      # Local LLM model files
├── agent_input.rs           # `nibble inject`
├── format.rs                # Display formatting helpers
└── config.rs                # TOML config loader
```

## License

Apache 2.0
