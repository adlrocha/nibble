# Session recovery runbook

How nibble tracks agent sessions, what survives a reboot/crash, and how to
get the right conversation back when more than one session exists for a repo.

## Where sessions live

Session transcripts are plain JSONL files on the **host**, bind-mounted into
every sandbox (except the Pi Roam copies), so they survive container stops,
host reboots, and crashes:

| Agent | Location |
|-------|----------|
| pi | `~/.pi/agent/sessions/<slug>/<timestamp>_<session-id>.jsonl` |
| omp (oh-my-pi) | `~/.omp/agent/sessions/<slug>/<timestamp>_<session-id>.jsonl` |
| Claude Code | `~/.claude/projects/<slug>/<session-id>.jsonl` |
| Pi Roam (a copy) | `~/.nibble/sessions/roam/<session-id>/<timestamp>_<session-id>.jsonl` |

`<slug>` is the container working directory with `/` replaced by `--` and
wrapped in dashes (e.g. `/nibble` → `--nibble--`).

**Nothing is ever deleted.** `--fresh` renames Claude's current transcript to
`.jsonl.bak`; pi/omp sessions simply stay on disk next to newer ones. omp's
storage maintenance (`omp gc`) is manual-only (dry-run unless `--apply`) and
*archives* cold sessions to `.jsonl.gz` instead of deleting them — nibble
reads those archives transparently, and resumes them by session ID.

### Pi Roam sessions

Pi Roam keeps its sessions in databases of its own. `install.sh` installs
Pi Roam when needed and adds the `nibble-sessions` plugin (`pi-roam/nibble-sessions/`),
which copies each conversation, except those only Claude Code answered, to the
folder above, in pi's session format, as it happens. So
`nibble session` lists, searches and reads them (`nibble session list --agent
roam` shows only them), `nibble web` and `nibble usage` include them, and so
does every backup.

- A chat that only Claude Code answered is not copied: nibble reads Claude's own
  transcript of it. The default backup leaves those out; `nibble backup
  --sessions` has them.
- A subagent's conversation gets a file of its own next to its session's,
  named `<session-id>-<conversation>`. Lists show that ID whole, and reading it
  needs it whole: a shorter one means the session.
- Sandboxes don't see the copies: the folder is empty in them, because it holds
  sessions from every repo. A sandbox made before this version still sees them
  until you make it again.
- Copying runs while a session is open. A session from before the plugin was
  installed is copied when it is next opened.
- The copy is one-way. Continue a session in Pi Roam, or start a pi session
  from it with the `pi --fork` command that `nibble session info` prints.
  The fork starts from the same context: what a compaction or reset left out in
  Pi Roam stays out. Restoring a nibble backup brings back the copies, not Pi Roam itself.
- Deleting a session in Pi Roam keeps its copy.
- `install.sh` also links `~/.config/pi/skills` to nibble's skills, so Pi Roam's
  agents can search past sessions and memory. If you already have that folder,
  it is left alone: link the skills you want into it, for example
  `ln -s ~/.nibble/skills/nibble-memory ~/.config/pi/skills/`.

### Recovering a session as a native Pi Roam conversation

Open the **Nibble sessions** app in Pi Roam. Search by title, summary or
transcript text, narrow the results by agent, and select a session to read its
summary and a bounded transcript preview. **Recover as a chat** creates
a new native session and opens it. If something could not be imported, the app
says what first, and its button then opens the chat. Where Pi has the session
as a chat already (its own, one of a Claude Code session, or one recovered
before), the button is **Open chat**. Recoveries made before nibble kept track
of them are not known, so those sessions offer to recover once more. Once a
chat is deleted, its session can be recovered again.

- Recovery works with pi, omp and Pi Roam's pi-format copies. Claude Code JSONL
  is converted on a best-effort basis, including its tool calls and results.
- The import follows the newest active transcript branch, so abandoned retries
  do not become extra turns. Compactions, context edits and tool-call/result
  pairs retain their model meaning. Malformed lines and context edits that can't
  be applied are skipped with a warning. Record types and message parts Pi has
  no place for are left out without one.
- When nibble knows the original host checkout, the new session works there.
  Recovery refuses to create a session if that checkout or the source transcript
  is missing. Otherwise it uses a scratch folder.
- The source JSONL is never modified. Recovery is a snapshot, not a two-way link.
  The existing copier writes the recovered Pi Roam session back into nibble's
  `roam` history under its new session ID.

For other API clients, `nibble session search --json` emits ranked session
records and `nibble session info <id> --json` emits one authoritative record,
including its transcript path and resolved host workspace. Search accepts the
usual query, `--repo` and `--limit` options.

## How nibble knows which session belongs to a sandbox

Each sandbox task in the nibble DB (`~/.nibble/tasks.db`) stores the session it
should resume:

- **pi / omp**: `pi_session_path` in the task context. Written:
  - eagerly, by the `nibble-memory` extension at every `session_start`
    (`nibble report session-path`) — this is the authoritative mapping;
  - at attach time, when a session is discovered or picked by hand;
  - shortly after spawn, by a best-effort background discovery.
- **Claude Code**: `claude_session_id`, written by the Stop hook
  (`nibble report session-id`).

`attach --btw` side sessions deliberately carry no `AGENT_TASK_ID`, so they
never overwrite the main session mapping — but they **are** kept on disk like
any other session.

## After a reboot or crash

If you work inside a `nibble mux` session, `nibble mux NAME` rebuilds its
agent tabs and resumes its Claude Code and pi agents (host and sandbox) in
one step; see [mux.md](mux.md). The steps below are the manual path for
sandboxes, and the only one for omp and Hermes agents.

1. Restart the containers:

   ```bash
   nibble sandbox resume --all
   ```

   (This also runs automatically at boot via `nibble-resume.service` when
   `loginctl enable-linger` is set.)

2. Re-attach:

   ```bash
   nibble sandbox attach <repo>            # or by task id
   nibble sandbox attach <repo> --omp      # omp (oh-my-pi) agent
   nibble sandbox attach <repo> --pi       # upstream pi agent
   ```

   Attach resumes the stored session for that task. If there is no stored
   mapping and several sessions exist for the repo, attach shows an
   interactive picker (title, date, size) instead of silently grabbing the
   newest file. Non-interactive callers keep the newest-wins behavior.

## When attach resumes the wrong conversation

Symptoms: you get a `--btw` side session or a session from before the crash
instead of your main conversation.

1. List what exists and what each task is linked to:

   ```bash
   nibble session list                     # the TASK column shows the link
   nibble session list --sandbox /path/to/repo
   ```

2. Read a candidate to confirm it's the one:

   ```bash
   nibble session read <session-id>
   ```

3. Attach to it explicitly — this also re-links the task so future attaches
   resume the same session:

   ```bash
   nibble sandbox attach <repo> --session <session-id>
   ```

## Resuming a session from the host (no sandbox)

`nibble session list` truncates session IDs to 8 characters for display (except
a Pi Roam subagent's), but
agents need the full ID to resume. Get it — plus a ready-to-paste resume
command for the session's agent — with:

```bash
nibble session info <id-or-prefix>     # e.g. nibble session info e1c337d3
```

Then run the printed command from the session's repo directory:
`claude --resume <full-id>`, `omp --resume <full-id>`, or
`pi --session <full-id>`. For a Pi Roam session it is `pi --fork <path>`, which
continues in a new pi session and leaves the copy alone. A too-short prefix is rejected with the list of
matching sessions instead of silently picking one.

## Backing sessions up

`nibble backup` archives nibble's own state (`~/.nibble`: task DB, memory).
Add `--sessions` to also archive every agent transcript
(`~/.pi/agent/sessions`, `~/.omp/agent/sessions`, `~/.claude/projects`) —
can be large:

```bash
nibble backup --sessions
```

The copies of Pi Roam's sessions are in `~/.nibble`, so every backup has them,
with or without `--sessions`.

`nibble import <zip>` restores `~/.nibble` (moving the current one aside) and
*merges* session transcripts back into `~/.pi`, `~/.omp` and `~/.claude` —
session files are immutable, so nothing existing is overwritten or deleted.

## Inspecting sessions without attaching

```bash
nibble session list                       # grouped by day, with titles
nibble session ui [query]                 # search and read: summaries, titles, transcripts
nibble session search --repo . [query]    # only sessions in this repo
nibble session info <id-or-prefix>        # full ID + resume command
nibble session read <id>                  # formatted transcript
nibble session read <id> --raw            # raw JSONL
nibble web                                # browser UI on :7878 (search + viewer)
```

## Troubleshooting

- **`nibble session list` shows no task link for a session you care about.**
  The mapping is only written when the agent runs with `AGENT_TASK_ID` set
  (normal attach) or when attach discovers/picks the session. Attach once
  with `--session <id>` to link it.
- **The stored session file is gone** (e.g. you deleted files by hand).
  Attach detects this, prints "stored session gone, re-discovering…", and
  falls back to the picker / newest session.
- **A crash left the newest file truncated.** Pick the previous session from
  the attach picker or `nibble session list`; truncated files still read
  fine up to the cut point.
- **Sandboxes don't come back after reboot at all.** Check
  `loginctl show-user $USER --property=Linger` (needs `Linger=yes`) and
  `systemctl --user status nibble-resume.service`.

## Searching all sessions

`nibble session ui` (or `nibble session search`, the same command) opens a
search over every claude, pi, omp and roam session on this machine. Type to
filter; each word must match the session somewhere.
Results are ranked by where the words appear: the session summary counts
most, then the title, then the transcript itself, with newer sessions first
on ties. The `S T B` badges on each row show which of the three matched.

Summaries and titles are matched fuzzily, so a typo such as `sesion` still
finds "session". Transcripts are matched as plain case-insensitive text and
only cover what you and the agent wrote, not tool output. The first run
reads every transcript (a few seconds for gigabytes of history) and caches
the text in `$XDG_CACHE_HOME/nibble/session-search.json` (default `~/.cache/nibble/`; owner-only, outside the sandbox-mounted `~/.nibble`); later runs only re-read
transcripts that changed. Results appear right away and the transcript
matches fill in while that runs.

| Key | Action |
| --- | --- |
| type / Backspace / Ctrl-W / Ctrl-U | edit the query (Ctrl-U clears it) |
| ↑ ↓ (Ctrl-P/N, Ctrl-K/J) | move through results |
| PgUp / PgDn | scroll the preview |
| Enter | read the whole transcript inside the search (see below) |
| Ctrl-R | quit and print the session's ID, path and resume command |
| Ctrl-O | read the transcript in `$PAGER`, then come back |
| Ctrl-F | narrow to the highlighted session's repo (and its subdirectories); again to clear it (back to the `--repo` set, if any) |
| Esc / Ctrl-C | quit |

Enter opens the session's transcript full screen, at the first line that
matches your query, with the query's words highlighted. Esc takes you back
to the results with the query and selection as they were.

| Key in the transcript | Action |
| --- | --- |
| ↑ ↓ (k / j) | scroll a line |
| PgUp / PgDn (Ctrl-B / Ctrl-F, Space down) | scroll a page |
| Ctrl-U / Ctrl-D | scroll half a page |
| g / G (Home / End) | go to the top or the end |
| n / N | jump to the next or previous line that matches the query |
| r / Ctrl-R | quit and print the session's resume command |
| Ctrl-O | open the transcript in `$PAGER` |
| Esc / q | back to the results |
| Ctrl-C | quit |

`--repo` (`-r`) limits the search to one repo's sessions, matched the same
way as `nibble session list --repo`: a path (`.`, `~/x`, relative) matches
that repo and its subdirectories, including its sandbox sessions, and any
other text matches the workspace path as a substring. The title shows the
repo being searched: `nibble session search -r . cron`. Inside the search,
Ctrl-F narrows to the highlighted session's repo without restarting, on
top of `--repo` when one was given. It narrows on the host repo nibble
knows for the session: the one its sandbox task records, or the
session's own folder when that is under your home directory (also when
the checkout was deleted since, such as a removed worktree). It does
nothing, and says why in the title, for a session with no known repo, a
sandbox session nibble cannot link to its task (its only known folder is
the container's, like `/nibble`), or a session started outside your home
directory. Use `--repo` for those.

When output is piped, it prints a ranked list instead, which suits scripts
and agents: `nibble session search cron slack | head`.
