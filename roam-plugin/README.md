# Nibble sessions for Pi Roam

This plugin has two independent jobs:

- copy every Pi Roam conversation into nibble's searchable, backed-up history;
- list and control native Claude Code background sessions on This device.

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
