# Link inbox

A personal read-later inbox inside Pi Roam: paste a link of a post, article or PDF (with an optional note on why
you're saving it), and Pi fetches its content, summarizes it, and keeps a Q&A thread per link so you can dig deeper.
Replaces emailing links to yourself.

## What it adds

- **Link inbox app** (Home tile and the app switcher): a capture box, the list of saved links newest first, search,
  and Open/Archived tabs.
- **A thing per link** (`adlrocha.link-inbox.link`): its URL and note, the fetched source text, every summary (with
  the model and prompt version that made it), and its Q&A thread. Open one for the detail: summaries side by side,
  a preferred summary, follow-up questions answered in context, source editing, archive.
- **Left sidebar**: Archive on a saved link's row moves it to Archived without deleting its content or thread.
  Delete stays a separate confirmed action.
- **Fetching**: X/Twitter posts through the public FxTwitter API (text, author, quoted post, community note); web
  pages as readable text; PDFs with `pdftotext` (must be installed). A protected post FxTwitter cannot read falls
  back to your logged-in nibble Chromium (`~/.local/bin/browser`, read-only), installed with `./install.sh --browser`.
  Fetch full thread appears on every X post read through FxTwitter, and reads its replies through that browser.
- **Summaries**: automatic after each save. Every summary records its model and prompt version; Re-summarize adds
  another beside it so you can compare models or prompt changes. A link keeps its eight newest summaries. One can be
  marked the default.
- **Settings** (the seeded `Link inbox` settings thing): which model summarizes and answers (none: your Session
  defaults' model), and the summary prompt.
- **Agent tools** (`adlrocha__link_inbox__link`): read, save, summarize, ask and archive on links you give a
  session's agents. Saves go to the owner's Global inbox.

Private: the inbox object admits only the Pi's owners. Links live in Global; share a link thing if you ever want to.

No reminders, no voice notes, no external service besides the fetched sites, FxTwitter for X posts, and the model providers you already use.
