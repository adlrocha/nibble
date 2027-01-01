# App shortcuts

An **Apps** section at the top of the coding rail with a link to each of your apps: Coding, Nibble sessions, Pull
requests, Link inbox and any other app a plugin adds. Coding comes first. Each link opens the
app at its start, whatever chat is open.

The section shows every app Pi Roam's own app switcher lists, except Home, which the Pi mark below the rail opens. Only
Coding has a rail. From another app, go back with the browser or with Pi Roam's app switcher.

Show me around is not in the section. To take it off Home too, turn its plugin off with
`pi-roam plugin off pi.onboarding`; `pi-roam plugin on pi.onboarding` brings it back.

## Development

Requires Node 26.15.1 or newer.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
