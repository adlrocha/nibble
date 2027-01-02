# Subscriptions

A **Subscriptions** button under Search in the coding rail, and in the phone's drawer. It lists every coding
subscription of this machine with how much of each window is used and when it resets. Only the owner sees it. What it
reads and what its messages mean: [docs/subscriptions.md](https://github.com/adlrocha/nibble/blob/main/docs/subscriptions.md).

## Development

Requires Node 26.15.1 or newer. In `pi-roam/subscriptions`:

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
