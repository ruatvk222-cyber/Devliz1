/*
 * Gmail Auto Reader — background service worker.
 *
 * Responsibilities:
 *   - Hold default settings and seed them on install.
 *   - Forward read-email events from content.js to the user-configured webhook.
 *   - Expose a "test webhook" channel for the options page.
 *   - Expose progress events to the popup via runtime messaging.
 *   - Open the options page on first install so the user can configure things.
 */

const DEFAULTS = Object.freeze({
  enabled: true,
  webhookUrl: "http://127.0.0.1:8787/inbox",
  webhookHeaders: "",
  readSeconds: 5,
  maxEmails: 25,
  scrollWithinEmail: true,
  scrollList: true,
  notifyOnComplete: true,
  humanLike: true,
});

/** Settings keys the popup / options pages may write. */
const SETTING_KEYS = Object.keys(DEFAULTS);

/* ------------------------------ install / boot ----------------------------- */

chrome.runtime.onInstalled.addListener(async (details) => {
  const stored = await chrome.storage.sync.get(SETTING_KEYS);
  const patch = {};
  for (const key of SETTING_KEYS) {
    if (stored[key] === undefined) patch[key] = DEFAULTS[key];
  }
  if (Object.keys(patch).length > 0) {
    await chrome.storage.sync.set(patch);
  }
  if (details.reason === "install") {
    try {
      await chrome.runtime.openOptionsPage();
    } catch (err) {
      console.warn("[GAR] could not open options page on install:", err);
    }
  }
});

/* ------------------------------ webhook layer ------------------------------ */

/**
 * Parse the user-provided header blob ("Key: Value" per line) into an object.
 * Empty / malformed lines are silently skipped.
 */
function parseHeaders(raw) {
  const out = { "Content-Type": "application/json" };
  if (!raw || typeof raw !== "string") return out;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

async function postWebhook(payload) {
  const cfg = await chrome.storage.sync.get(["webhookUrl", "webhookHeaders"]);
  const url = (cfg.webhookUrl || "").trim();
  if (!url) {
    return { ok: false, status: 0, error: "webhook URL not configured" };
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, status: 0, error: `invalid webhook URL: ${url}` };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { ok: false, status: 0, error: `unsupported protocol: ${parsedUrl.protocol}` };
  }
  const headers = parseHeaders(cfg.webhookHeaders);
  const body = JSON.stringify({
    source: "gmail-auto-reader",
    sentAt: new Date().toISOString(),
    ...payload,
  });
  try {
    const res = await fetch(url, { method: "POST", headers, body });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, body: text.slice(0, 512) };
  } catch (err) {
    return { ok: false, status: 0, error: String(err && err.message ? err.message : err) };
  }
}

/* --------------------------------- routing -------------------------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  switch (msg.type) {
    case "gar:email-read": {
      postWebhook({ event: "email-read", email: msg.email }).then((result) => {
        chrome.runtime.sendMessage({ type: "gar:webhook-result", result }).catch(() => {});
        sendResponse(result);
      });
      return true; // async
    }
    case "gar:run-summary": {
      postWebhook({ event: "run-summary", summary: msg.summary }).then(async (result) => {
        const settings = await chrome.storage.sync.get(["notifyOnComplete"]);
        if (settings.notifyOnComplete) {
          chrome.notifications
            .create({
              type: "basic",
              iconUrl: "icons/icon-128.png",
              title: "Gmail Auto Reader",
              message: `Read ${msg.summary?.read ?? 0} email(s). Webhook: ${result.ok ? "ok" : "failed"}`,
            })
            .catch(() => {});
        }
        sendResponse(result);
      });
      return true;
    }
    case "gar:test-webhook": {
      postWebhook({ event: "test", note: "Hello from Gmail Auto Reader options page." }).then(
        (result) => sendResponse(result),
      );
      return true;
    }
    case "gar:progress": {
      // Fan-out so the popup (if open) can update its status line.
      chrome.runtime.sendMessage(msg).catch(() => {});
      return false;
    }
    case "gar:get-defaults": {
      sendResponse({ defaults: DEFAULTS });
      return false;
    }
    default:
      return false;
  }
});
