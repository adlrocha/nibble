# Chat unread

The rail's **Unread** section is a complete list of automatic unread responses and chats marked unread by hand, with
the standard unread dot. Opening a chat clears both kinds and removes that row. **Mark read** does the same without
opening it. **Mark unread** adds a per-person manual marker to a chat that is already read.

Automatic unread responses use Pi Roam's normal read timestamps. Manual marks are private to each signed-in person
and synchronize through Pi Roam's `MyMarks` store.

## Development

Requires Node 26.15.1 or newer.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
