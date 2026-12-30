# Native Claude Code in Pi Roam

The `nibble-sessions` Pi Roam plugin lists the Claude Code background sessions
on this machine in Coding's left rail. Claude Code owns its processes,
conversations, authentication and permission decisions. Pi Roam supplies the
dashboard; nibble continues to index and back up the same transcripts.

## Start and continue a session

Choose **New Claude session** below Search, enter an absolute project folder
and the first prompt. A name is optional. Starting runs `claude --bg` in that
folder, without changing permission settings or reading any credentials.

A row shows the native session's state. Open it for the conversation view:

- The transcript is a read-only, version-tolerant view of Claude's JSONL.
- **Send and resume** is available for completed, failed and stopped sessions.
  It runs `claude --bg --resume <session-id>` with the composed prompt.
- **Stop session** runs `claude stop <id>`. The conversation stays on disk.
- **Open terminal** attaches the official `claude attach <id>` interface.

Claude Code 2.1.357 has no supported captured-output command that sends a
follow-up into an already-running native background session. For that reason,
active replies and permission prompts belong in the attached terminal. The
plugin refuses to resume an active or unknown session rather than risk making
a copy or a second writer.

## Discovery and history

Discovery runs `claude agents --json --all`. It does not read Claude's private
job state. Removing a native session outside Pi removes its Pi wrapper on a
later poll; Pi never runs `claude rm` or deletes the transcript.

The JSONL reader follows the newest main conversation branch, tolerates
partial writes and unknown records, and is used only for presentation. It does
not decide whether a session is active.

Existing nibble session search, memory, usage and backups keep working. The
one-way copier that stores Pi Roam conversations under
`~/.nibble/sessions/roam` is unchanged.

## Installation and requirements

`install.sh` installs `@earendil-works/pi-roam` at the version pinned in
`roam-plugin/package.json` when `pi-roam` is absent. Node 26.15.1+ and npm are
required for that case. An existing Pi Roam installation is left alone. The
plugin and its production dependencies are installed into Pi Roam's family
plugin folder and the server is applied or started. Set `NIBBLE_SKIP_PI_ROAM=1` to skip both steps.

The attached terminal needs This device's pi-env daemon. Without it, use
`claude agents` and `claude attach <id>` in a normal terminal. No systemd unit
or network listener is added for the dashboard.

## Read, unread and archive

Claude sessions use the same automatic read-at and manual unread marks as Pi
chats. The Claude Unread section includes new final answers and input-needed
turns; opening a session advances its read mark and clears its manual mark.
The rail no longer shows Stopped, Ready or Needs input as text.

Archive removes only the Pi dashboard wrapper and stores an archived record.
It never stops Claude, deletes a transcript, or touches a worktree. Restore
recreates one keyed wrapper for the same Claude UUID after archive removal has
settled.

Legacy fixed wrappers from the initial dashboard implementation remain in Pi's
local data, but their old kind is no longer registered or displayed. Native
Claude history is the source of truth. New keyed wrappers deliberately start
with fresh read/unread state rather than carrying marks across thing IDs.

This release controls native sessions on This device. It does not migrate
nibble's existing zellij or sandbox runtimes, start remote sessions, or drive
other agent vendors.
