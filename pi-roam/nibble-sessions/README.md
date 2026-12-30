# Nibble sessions for Pi Roam

This plugin has three jobs around one thing, the sessions nibble knows:

- copy every Pi Roam conversation into nibble's searchable, backed-up history, except those only Claude Code answered: nibble reads Claude's own transcripts;
- make Claude Code a model of Pi Roam, and its native sessions on This device ordinary chats;
- search nibble history in the Nibble sessions app and recover pi, omp and Claude Code transcripts as native Pi Roam conversations.

Recovery creates a new session in the original host checkout when nibble knows it, leaves the source transcript unchanged, and imports the newest active transcript branch into Durable. Compactions, context edits and tool-call/result pairs keep their model meaning. Claude Code conversion is best effort.

Claude's chats use only documented CLI commands. The plugin never reads
Anthropic credentials, calls a private endpoint, or bypasses permissions.

See [`docs/claude-roam.md`](../../docs/claude-roam.md) for the user flow and
limitations.

## Checks

```sh
(cd ../.. && cargo build --bin nibble)  # some tests run it
npm ci --ignore-scripts
npm run check
npm test
npm run test:page
```
