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
- **Fetching**: X/Twitter posts through the public FxTwitter API (text, author, quoted post, community note); web
  pages as readable text; PDFs with `pdftotext` (must be installed); protected posts and full threads through your
  logged-in nibble Chromium (`~/.local/bin/browser`, read-only) when you ask for them.
- **Summaries**: automatic after each save. Every summary records its model and prompt version; Re-summarize adds
  another beside it so you can compare models or prompt changes. One summary can be marked the default.
- **Settings** (the seeded `Link inbox` settings thing): which model summarizes and answers (none: your Session
  defaults' model), and the summary prompt.
- **Agent tools** (`adlrocha__link_inbox__link`): read, save, summarize and ask on links you give a session's agents.

Private: the inbox object admits only the Pi's owners. Links live in Global; share a link thing if you ever want to.

No reminders, no voice notes, no external service besides the fetched sites and the model providers you already use.
