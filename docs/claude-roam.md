# Claude Code in Pi Roam

The `nibble-sessions` plugin makes Claude Code one of Pi Roam's models. A chat
on that model is an ordinary Pi chat: rename, pin, search, archive, delete and
unread work as in every other chat. Claude Code does the work itself, in a
native background session on this machine (`claude --bg`), with its own
sign-in, settings, tools and `CLAUDE.md`.

## Use

- **Start.** Choose **New**, pick a folder, pick **Claude Code** (or its Fable,
  Opus, Sonnet or Haiku) as the model, and write. Claude Code
  starts no background session in the home folder, nor in one it doesn't trust.
  The chat then asks where to work, with the folders Claude used last, moves
  there and goes on with your message. To use a folder Claude doesn't trust
  yet, open `claude` there once first.
- **Go on.** Write in the chat. A message sent while Claude works reaches it in
  the same turn. **Stop** interrupts the turn and leaves the session as it is.
- **Answer.** When Claude asks for permission, about its plan, or a question of
  its own, the chat shows a card, and the Inbox lists it. The terminal's own
  dialog stays open too, and the first answer counts.
- **Sessions from a terminal.** Background sessions and open terminals show up
  as chats, with the recent part of their history. What was there before counts
  as read; later answers show as unread. A turn typed in the terminal appears
  in the chat.
- **Archive** leaves the native session alone. **Delete** stops a background
  session and takes it off Claude's list. Its transcript stays on disk, and a
  session open in a terminal is never closed.

The model provider's page in Pi's settings has the permission mode of new
sessions, and whether sessions from a terminal are shown. The mode that never
asks is not offered there.

Pi makes the first model it finds the default of new chats. So that this is not
Claude Code without your say, it is offered once this Pi has a model of another
provider. To use Pi with Claude Code alone, turn on **Offer Claude Code without
another provider** on that page.

## Limits

- Text only: pictures and files attached in Pi do not reach Claude.
- A session open in a terminal takes messages and **Stop** from Pi only when it
  runs in zellij, on Linux. What Claude asks can be answered from Pi in any
  terminal.
- A running session keeps its model and permission mode. Picking another model
  in a chat restarts its session with the same conversation, at the next message
  sent while Claude is idle. Whenever a stopped session is started again, it
  takes the permission mode set then. One open in a terminal keeps its own.
- A question too long to show whole is left to the terminal, so nobody allows
  what they can't read.
- A session whose worktree has work that isn't committed stays on Claude's list
  when its chat is deleted.
- Claude joining a long chat with another model gets its newest part only.
- Only sessions on This device are shown.

## How it works

| Part | File |
| --- | --- |
| The model and its settings | `claude-server.ts`, `claude-contract.ts` |
| A turn: type, follow the transcript, stream | `claude-engine.ts`, `claude-turn.ts` |
| A step of Claude's, and what it asks | `claude-step.ts`, `claude-steps.ts` |
| The folder a chat works in | `claude-folder.ts` |
| Chats of sessions from a terminal | `claude-mirror.ts`, `claude-history.ts` |
| The official CLI | `claude-cli.ts` |
| Claude's transcript (JSONL) | `claude-log.ts` |

Everything goes through the official CLI (`claude --bg`, `attach`, `stop`,
`rm`, `agents --json`) and its transcripts. The plugin never reads Claude's
credentials or its private job files.

Questions reach Pi through a second `PermissionRequest` hook, which
`scripts/setup-claude-hooks.sh` installs. It writes what Claude asks into
`$XDG_RUNTIME_DIR/nibble-claude-asks` (`$TMPDIR` on a Mac; the user's alone) and
waits for the answer. It does nothing when that folder is missing (no Pi Roam, a sandbox) or
for `claude -p`, so scripts never wait for a person. Without the hook, chats
work but questions show only in the terminal.

Conversations that only Claude answered are not copied to
`~/.nibble/sessions/roam`: nibble reads Claude's own transcripts already.

## Who may use it

Every owner of this Pi can direct Claude Code on this machine, with the
machine user's Claude sign-in. Only owners and admins can answer what Claude
asks. A person you let write in one of these chats directs Claude too, and
what Claude does without asking follows the permission mode, so share them
only with somebody you would let use this machine. Stay the only owner:
Anthropic's terms do not allow sharing an account, and the owner decides what
Claude may run here.

## Tests

`cargo build --bin nibble` in the repository, then
`npm run check && npm test && npm run test:page` in `pi-roam/nibble-sessions/`. They use a
throwaway Pi and a stand-in `claude` (`test/fake-claude.mjs`), so they never
touch real sessions or spend tokens.
