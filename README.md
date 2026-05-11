# Gmail Auto Reader

A Chromium (Manifest V3) browser extension that **automatically detects, reads
and scrolls through unread emails in Gmail** as soon as `https://mail.google.com/`
is opened, then forwards each email to a webhook of your choice (your own
backend, a Zapier/Make/n8n catch-hook, an n8n self-hosted endpoint, etc.).

> ⚠️ This extension is for personal automation. Gmail's Terms of Service apply
> to your account; use responsibly and only on accounts you own.

## Features

- 🔁 **Auto-start on Gmail load** — runs the moment Gmail finishes booting,
  no clicks required.
- 📨 **Unread detection** — iterates only over conversations marked unread by
  Gmail (`tr.zA.zE`), so already-read mail is left alone.
- 📜 **Two scrolling modes** — scrolls the inbox list to surface more unread
  rows, and scrolls inside each opened email while "reading" it.
- 🌐 **Configurable webhook** — `POST`s a JSON payload per email + a summary
  payload at the end of each run. Custom headers supported (e.g. `Authorization:
  Bearer …`).
- 🛑 **Pause/Stop** — floating overlay in Gmail + toolbar popup, both can stop
  the current run.
- ⚙️ **Options page** — reading time, max emails per run, scroll behaviour,
  human-like delays, desktop notification on completion.
- 🧪 **Bundled test server** — a tiny Node script in `test-server/` that
  receives webhook calls and logs them, so you can verify the connection end
  to end without any external service.

## Repository layout

```
extension/                  # The Chrome extension (load this directory unpacked)
├── manifest.json           # MV3 manifest
├── background.js           # Service worker — webhook delivery, message routing
├── content.js              # Auto-detect / open / scroll / read loop
├── content.css             # Status overlay shown inside Gmail
├── popup.html / .css / .js # Toolbar popup
├── options.html / .css / .js # Settings page
└── icons/                  # 16 / 48 / 128 px PNG icons

test-server/                # Optional local webhook receiver
├── server.js
└── package.json
```

## Installing the extension (Chrome / Edge / Brave / any Chromium browser)

1. Open `chrome://extensions/`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked**.
4. Select the `extension/` folder from this repo.
5. The extension's icon will appear in the toolbar; click it once to open the
   popup, or right-click → **Options** to configure it.

On first install, the **Options** page opens automatically so you can set the
webhook URL.

## Configuring the webhook

Open **Options** (right-click the toolbar icon → *Options*, or click *Open
settings* in the popup).

- **Webhook URL** — any `http(s)` endpoint. Default: `http://127.0.0.1:8787/inbox`
  (matches the bundled test server).
- **Custom headers** — one per line, `Key: Value`. Useful for bearer tokens.
- **Reading time per email (seconds)** — how long the extension dwells on each
  open email before closing it.
- **Max emails per run** — hard cap so a noisy inbox doesn't loop forever.
- **Scroll within email** — scroll through the message body during the dwell.
- **Scroll inbox list** — scroll the inbox to surface more unread rows.
- **Human-like delays** — adds small randomized pauses between actions.
- **Notify on completion** — shows a desktop notification when a run finishes.

Click **Send test webhook** to confirm the configured endpoint is reachable
*before* opening Gmail.

## Verifying the connection locally

A zero-dependency Node webhook receiver is included for end-to-end testing:

```bash
node test-server/server.js
# Gmail Auto Reader test webhook listening on http://127.0.0.1:8787
```

Then in the extension options:

- Webhook URL: `http://127.0.0.1:8787/inbox`
- Click **Send test webhook** → should say `OK — HTTP 200`.

When you open Gmail, the terminal running the test server logs one line per
email it receives, e.g.:

```
{"n":1,"at":"2026-05-11T08:30:00.000Z","path":"/inbox","event":"email-read","subject":"Welcome to GitHub","from":"noreply@github.com"}
{"n":2,"at":"2026-05-11T08:30:07.000Z","path":"/inbox","event":"run-summary","read":3}
```

Full payloads are also appended to `test-server/received.log`.

### Webhook payload

```jsonc
// per email
{
  "source": "gmail-auto-reader",
  "sentAt": "2026-05-11T08:30:00.000Z",
  "event": "email-read",
  "email": {
    "subject": "Welcome to GitHub",
    "from": "noreply@github.com",
    "snippet": "Hi there! Thanks for signing up...",
    "receivedAt": "Sat, May 10, 2026 at 9:14 PM",
    "body": "first 4 KB of the rendered message body"
  }
}

// once per run
{
  "source": "gmail-auto-reader",
  "sentAt": "2026-05-11T08:30:07.000Z",
  "event": "run-summary",
  "summary": {
    "read": 3,
    "skipped": 0,
    "elapsedSeconds": 21,
    "stoppedEarly": false
  }
}
```

## Local end-to-end test recipe

1. `node test-server/server.js` — leave running in a terminal.
2. Chrome → `chrome://extensions/` → enable Developer mode → **Load unpacked**
   → pick `extension/`.
3. The Options page opens automatically. Confirm:
   - Webhook URL is `http://127.0.0.1:8787/inbox`
   - Click **Send test webhook** → expect `OK — HTTP 200` and a log line in
     the terminal with `"event":"test"`.
4. Open https://mail.google.com/ in the same browser profile. Sign in if
   needed.
5. Wait a moment. A pill-shaped overlay should appear in the lower-right of
   Gmail saying **"Waiting for Gmail to load…"** then **"Reading: <subject>"**
   as it walks unread conversations. The test-server terminal should log one
   JSON line per email.
6. To stop the run early, click **Stop** on the overlay or in the toolbar
   popup.

## How it works

- The content script (`content.js`) is matched against `https://mail.google.com/*`
  and runs at `document_idle`. It waits up to 90 s for Gmail's inbox grid to
  finish rendering (`div[role="main"] table[role="grid"]`), then iterates
  unread rows (`tr.zA.zE`).
- For each unread row it captures a quick summary (subject, from, snippet,
  received-at), clicks the row to open the conversation, waits for the
  conversation view (`h2.hP`), optionally scrolls through the body for
  *readSeconds* seconds, extracts a fuller view (subject, from, received-at,
  first 4 KB of the rendered body) and asks the background worker to POST it.
- The background service worker (`background.js`) handles all network calls.
  It reads the configured URL/headers from `chrome.storage.sync` per request,
  so changing the webhook URL takes effect immediately for the next email
  without reloading the page.
- A `hashchange` listener re-runs the loop if the user navigates back to
  `#inbox` after the first run completed.

## Limitations

- Targets Gmail's standard web UI. Workspace tenants with the legacy "Basic
  HTML" view or significant DOM customizations may need selector tweaks.
- Reading an email in Gmail marks it as read (this is Gmail's behaviour, not
  the extension's). The extension does **not** delete, archive, label or
  reply.
- Authentication to the webhook is whatever you put in the custom headers
  (e.g. a bearer token). The extension never reads or transmits your Gmail
  credentials.

## License

MIT
