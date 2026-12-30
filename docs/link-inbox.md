# Link inbox

A personal read-later inbox that replaces emailing links to yourself: paste a post, article or PDF
link (with an optional note), and Pi fetches its content, summarizes it, and keeps a Q&A thread per
link so you can dig deeper.

- App with a Home tile: capture box, list newest first, search, Open/Archived tabs.
- A thing per link: the fetched source, its eight newest summaries, each with its model and prompt version
  (re-summarize to compare models or prompts; mark one the default), and a thread of follow-up questions answered
  with the content, summary and earlier turns in context. The model picker in a link's detail chooses the model of its
  next summary and answers, without changing the settings.
- **Archive**, also on a link's row in the left sidebar, keeps the link with its summaries and thread. **Delete** asks
  first and is permanent.
- Fetching: X/Twitter posts through the public FxTwitter API (text, author, quoted post, community
  note), web pages as readable text, PDFs with `pdftotext`. If FxTwitter cannot read a protected post,
  the fetch falls back to your logged-in nibble Chromium. This needs the browser integration installed
  with `./install.sh --browser` (which provides `~/.local/bin/browser`) and X signed in. **Fetch full thread**
  appears on every X post read through FxTwitter, and reads its replies through that browser.
- Settings (Global → Link inbox settings): which model summarizes and answers (none: your Session
  defaults' model), and the summary prompt.
- Agent tools (`adlrocha__link_inbox__link`): read, save, summarize, ask and archive on links a session's
  agents may use. Saves go to the owner's Global inbox.

Private to the Pi's owners. Only the saved sites, FxTwitter (for X posts) and your model provider are contacted.
Its names start with `adlrocha.link-inbox`, not `nibble.`: links saved before it joined nibble are stored under them.

`./install.sh` installs it with nibble's other Pi Roam plugins. The copy in
`~/.config/pi/plugins/link-inbox` is replaced at every install, so change the sources in `pi-roam/link-inbox/plugin`
and run `./install.sh` again. Its checks are in the README's Development section.
