# Pull requests

The open pull requests of the repositories you work in, by what they need from you: check them with vert, send comments to an agent, and merge.
How to use it, what it reads and who sees it: [docs/pull-requests.md](https://github.com/adlrocha/nibble/blob/main/docs/pull-requests.md).

It needs [vert](https://github.com/adlrocha/vert), nibble and `gh` on the server's `PATH`. Nibble's installer installs the first two. `gh` has to be signed in, and merges as you.

## Development

Requires Node 26.15.1 or newer. In `pi-roam/pull-requests`:

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
