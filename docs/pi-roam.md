# Pi Roam and its plugins

Nibble installs [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) and the plugins in
`pi-roam/plugins/` on every machine, as part of `./install.sh`. Skip that step with
`./install.sh --no-pi-roam`, or run it alone with `scripts/install-pi-roam.sh`.

The installer:

1. installs the `pi-roam` CLI with npm if it is missing (Node 26.15.1+ is required),
2. warns if `pdftotext` (poppler) is missing — PDF links need it,
3. syncs each `pi-roam/plugins/<name>/` into `${XDG_CONFIG_HOME:-~/.config}/pi/plugins/<name>/` on Linux
   (`~/.config/pi/plugins/<name>/` on macOS), using sources only: no `node_modules`, no test tooling, no
   build output; files deleted upstream are deleted here too,
4. checks `pi-roam status` and runs `pi-roam apply` when a Pi is running, so the plugins load without a
   restart; an apply failure is reported rather than mistaken for no running Pi.

Node/npm and `rsync` are prerequisites for these steps. Missing tools or a failed npm install produce a warning
and let the rest of nibble's install continue; they do not silently abort it.

It never starts or restarts a server and never touches a Pi's data. Start your Pi with `pi-roam`
the first time, sign in, and the plugins are there.

## Link inbox (`pi-roam/plugins/link-inbox`)

A personal read-later inbox that replaces emailing links to yourself: paste a post, article or PDF
link (with an optional note), and Pi fetches its content, summarizes it, and keeps a Q&A thread per
link so you can dig deeper.

- App with a Home tile: capture box, list newest first, search, Open/Archived tabs.
- A thing per link: fetched source, every summary with its model and prompt version (re-summarize to
  compare models or prompts; mark one the default), and a thread of follow-up questions answered with
  the content, summary and earlier turns in context.
- Fetching: X/Twitter posts through the public FxTwitter API (text, author, quoted post, community
  note), web pages as readable text, PDFs with `pdftotext`. If FxTwitter cannot read a protected post,
  the fetch falls back to your logged-in nibble Chromium. This needs the browser integration installed
  with `./install.sh --browser` (which provides `~/.local/bin/browser`) and X signed in. **Fetch full thread**
  appears when FxTwitter says a post has a reply chain and reads it through that browser.
- Settings (Global → Link inbox settings): which model summarizes and answers (none: your Session
  defaults' model), and the summary prompt.
- Agent tools (`adlrocha__link_inbox__link`): read, save, summarize, ask and archive on links a session's
  agents may use. Saves go to the owner's Global inbox.

Private to the Pi's owners. See `pi-roam/plugins/link-inbox/README.md` for details.

### Developing

```sh
# Strict TypeScript + Biome, fetch/model/worker units, server behaviour and real Chromium components:
tests/pi_roam_link_inbox_test.sh

# Or, inside pi-roam/plugins/link-inbox, run npm run check / npm test / npm run test:page individually.
# CHROMIUM_BIN=/usr/bin/chromium may be needed for the component tests.
```

The install script's behaviour (sync, exclusions, CLI install, best-effort apply) is covered by
`tests/pi_roam_install_test.sh`.

To try changes on your own Pi, run `scripts/install-pi-roam.sh` again after editing, or point
`~/.config/pi/plugins/link-inbox` at the checkout with a symlink and run `pi-roam apply`.
