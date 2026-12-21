---
verified: 1
app: Tuta webmail
---

# Tuta webmail

## Entry and login

- Login URL: `https://app.tuta.com/login` (reachable via `https://app.tuta.com`;
  `mail.tuta.com` and `tuta.mail.com` have no DNS records).
- Session precondition: the Chromium debug profile (`~/.nibble/chromium-profile`)
  must already hold the Tuta session. If tabs show the login page, navigate the
  tab to the login URL and ask the user to sign in in the visible Chromium
  window, then re-check tabs. The agent never handles the password or 2FA.
- After login the tab URL is `https://app.tuta.com/mail/<mailbox-id>/...`.

## Task recipes

### Read the latest inbox message

1. `browser tabs` and confirm the tab URL is under
   `https://app.tuta.com/mail/<mailbox-id>/`.
2. Inbox rows are `li.list-row`, in display order (sender, time, subject). The
   first row is the latest message in the current inbox view. Capture its text
   before clicking: opening a message marks it read and removes that row, so
   `li.list-row` indices shift.
3. Click the first row:
   `browser eval <tab> 'document.querySelectorAll("li.list-row")[0].click()'`
   Wait 2–4 seconds for the mail view to render.
4. Read header and body with `browser page <tab>`; the header text includes
   sender, recipient, date and subject. Mail bodies render inside the shadow
   root of `div.mail-body`. To target the body directly:
   ```js
   (() => {
     const host = [...document.querySelectorAll("*")].find(
       (e) => e.shadowRoot && e.classList.contains("mail-body")
     );
     if (!host) return "(no mail body)";
     const body = host.shadowRoot.querySelector("div");
     return body ? body.innerText.trim() : "";
   })()
   ```
5. The opened mail URL is
   `https://app.tuta.com/mail/<mailbox-id>/<mail-id>?mail`.

## Stable anchors

- Inbox list rows: `li.list-row`
- Mail body host: `div.mail-body` with an attached shadow root
- Shadow-root children: `STYLE` then `DIV`; the `DIV.innerText` is the readable
  mail body

## Pitfalls

- `document.body.innerText` omits shadow-root bodies; `browser page` includes
  them, or use the targeted snippet above.
- Shadow roots cannot be cloned (`cloneNode` throws on `ShadowRoot`), and
  `shadowRoot.textContent` includes the stylesheet CSS. Read the child `DIV`'s
  `innerText` instead.
- Inbox counts and row positions are volatile; opening a message changes them.
- Sending, deleting, or replying changes state — confirm with the user first.

## Never cached

Inbox counts, timestamps, message bodies, mail IDs, credentials, and selectors
tied to a single message.
