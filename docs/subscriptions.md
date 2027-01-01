# Subscriptions

The **Subscriptions** button is under Search in Pi Roam's coding rail, and in the drawer on a phone. It lists each coding subscription with how much of every window is used and when it resets. Only plans with usage windows are listed, not prepaid balances. When a plan has nothing left, the button says so: "Subscriptions · 1 used up". Only the owner sees it. It installs with nibble.

## Where the numbers come from

Omarchy's agents panel asks the providers and keeps one record per agent in `~/.local/state/omarchy/agents/usage/` (under `$XDG_STATE_HOME` when that is set). The plugin only reads those files. It asks no provider, and reads no key or sign-in. Account names and emails in the records are not sent to the page.

The Omarchy shell refreshes the records every 15 minutes, and more often near a limit. Each subscription says when it was last checked, so an old number is easy to spot. An open page reads the records again every minute.

Without Omarchy there are no records and no button.

## What the messages mean

| You see | Do |
| --- | --- |
| Sign-in expired | Sign in to that agent again in a terminal, for example `grok login` |
| Waiting for auth, for Kimi | Omarchy's shell can't see `KIMI_API_KEY`. Export it in a file in `~/.config/uwsm/env.d/`, then log in to the desktop again |
| has reset since the last check | The window started over and Omarchy has not asked since. Wait for the next refresh |
| "Checked" hours ago | The Omarchy shell isn't running, or the provider didn't answer. Run `omarchy agent usage-update` |
| Couldn't read a file | The record is damaged. Omarchy writes it again at its next refresh |
