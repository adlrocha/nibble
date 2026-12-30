# Quick archive

Hover a session in the coding rail, or reach it with the keyboard, and an archive icon shows beside its ⋯. One click
archives the session without a question. The rail's **Archive** section restores it.

It runs the same Archive as the row's menu: it shows only where you may archive the session, and archiving the open
session takes you to its parent. Projects and other places have no icon, because archiving one takes everything inside
it. Phones have no hover, so nothing changes there.

Pi Roam has no slot beside ⋯. The plugin finds the row by the `data-coding-row` and `data-coding-more` attributes of Pi
Roam's built-in row (`row-line.ts`). If a Pi Roam update renames them the icon stops showing and the row's menu still
works. The page test runs against the real rail and fails when that happens.

## Development

Requires Node 26.15.1 or newer.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
