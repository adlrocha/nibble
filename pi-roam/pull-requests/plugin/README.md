# Pull requests

The open pull requests of the repositories you work in: read their diffs, have an agent explain them, and send your line comments to one review chat per pull request.
How to use it, what it reads and who sees it: [docs/pull-requests.md](https://github.com/adlrocha/nibble/blob/main/docs/pull-requests.md).

It needs [vert](https://github.com/adlrocha/vert) and nibble on the server's `PATH`. Nibble's installer installs both.

## Development

Requires Node 26.15.1 or newer. In `pi-roam/pull-requests`:

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
