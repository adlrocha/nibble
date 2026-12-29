# Chat unread

A Pi Roam plugin for chats that need a later look. **Mark unread** in any session row's menu adds a per-person unread
mark and puts the session in the rail's **Unread** section with the standard unread dot. Opening the chat clears the
mark and removes that row. **Mark read** does the same without opening it.

The normal automatic unread state is unchanged. Manual marks are private to each signed-in person and synchronize
through Pi Roam's `MyMarks` store.

## Development

Requires Node 26.15.1 or newer.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
