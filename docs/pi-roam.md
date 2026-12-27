# Pi Roam and its plugins

Nibble installs [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) and the plugins in
`pi-roam/plugins/` on every machine, as part of `./install.sh`. Skip that step with
`./install.sh --no-pi-roam`, or run it alone with `scripts/install-pi-roam.sh`.

The installer:

1. installs the `pi-roam` CLI with npm if it is missing (Node 26+ is required),
2. warns if `pdftotext` (poppler) is missing — PDF links need it,
3. syncs each `pi-roam/plugins/<name>/` into `~/.config/pi/plugins/<name>/` (sources only: no
   `node_modules`, no test tooling, no build output; files deleted upstream are deleted here too),
4. runs `pi-roam apply` when a Pi is running, so the plugins load without a restart.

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
  note), web pages as readable text, PDFs with `pdftotext`. Protected posts and full threads can be
  read through your logged-in nibble Chromium (`browser start`, X signed in) with **Fetch full thread**.
- Settings (Global → Link inbox settings): which model summarizes and answers (none: your Session
  defaults' model), and the summary prompt.
- Agent tools (`adlrocha__link_inbox__link`): read, save, summarize and ask on links a session's
  agents may use.

Private to the Pi's owners. See `pi-roam/plugins/link-inbox/README.md` for details.

### Developing

```sh
cd pi-roam/plugins/link-inbox
npm install
npm run check        # strict TypeScript
npm test             # fetch helpers + server behaviour
npm run test:page    # component tests in Chromium (CHROMIUM_BIN=/usr/bin/chromium if needed)
```

The install script's behaviour (sync, exclusions, CLI install, best-effort apply) is covered by
`tests/pi_roam_install_test.sh`.

To try changes on your own Pi, run `scripts/install-pi-roam.sh` again after editing, or point
`~/.config/pi/plugins/link-inbox` at the checkout with a symlink and run `pi-roam apply`.
