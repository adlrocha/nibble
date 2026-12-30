# Nibble sessions for Pi Roam

This plugin has three independent jobs:

- copy every Pi Roam conversation into nibble's searchable, backed-up history;
- list and control native Claude Code background sessions on This device;
- search nibble history in the Nibble sessions app and recover pi, omp and Claude Code transcripts as native Pi Roam conversations.

Recovery creates a new session in the original host checkout when nibble knows it, leaves the source transcript unchanged, and imports the newest active transcript branch into Durable. Compactions, context edits and tool-call/result pairs keep their model meaning. Claude Code conversion is best effort.

The Claude dashboard uses only documented CLI commands. It never reads
Anthropic credentials, calls a private endpoint, or bypasses permissions.
Active replies and permission prompts use the official attached terminal.

See [`docs/claude-roam.md`](../docs/claude-roam.md) for the user flow and
limitations.

## Checks

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:page
```
