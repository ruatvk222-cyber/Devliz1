/*
 * Gmail Auto Reader — popup script.
 *
 * Shows the current run state and lets the user start/stop the loop or send
 * a test webhook to verify the connection.
 */

const els = {
  version: document.getElementById("version"),
  status: document.getElementById("status-text"),
  processed: document.getElementById("status-processed"),
  webhook: document.getElementById("status-webhook"),
  start: document.getElementById("btn-start"),
  stop: document.getElementById("btn-stop"),
  options: document.getElementById("btn-options"),
  test: document.getElementById("btn-test"),
  footer: document.getElementById("last-result"),
};

function setFooter(text, tone = "") {
  els.footer.textContent = text;
  els.footer.className = `footer ${tone}`;
}

async function activeGmailTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true,
    url: "https://mail.google.com/*",
  });
  return tabs[0] || null;
}

async function refreshStatus() {
  const cfg = await chrome.storage.sync.get(["webhookUrl"]);
  els.webhook.textContent = cfg.webhookUrl ? cfg.webhookUrl : "(not configured)";

  const tab = await activeGmailTab();
  if (!tab) {
    els.status.textContent = "Open Gmail to start";
    els.processed.textContent = "0";
    els.start.disabled = true;
    els.stop.disabled = true;
    return;
  }
  els.start.disabled = false;
  els.stop.disabled = false;
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, { type: "gar:status" });
    if (reply) {
      els.status.textContent = reply.running ? "Running" : "Idle";
      els.processed.textContent = String(reply.processed || 0);
    }
  } catch {
    els.status.textContent = "Loading Gmail…";
  }
}

els.start.addEventListener("click", async () => {
  const tab = await activeGmailTab();
  if (!tab) return;
  await chrome.tabs.sendMessage(tab.id, { type: "gar:start" }).catch(() => {});
  setFooter("Started.", "ok");
  refreshStatus();
});

els.stop.addEventListener("click", async () => {
  const tab = await activeGmailTab();
  if (!tab) return;
  await chrome.tabs.sendMessage(tab.id, { type: "gar:stop" }).catch(() => {});
  setFooter("Stop requested.", "");
  refreshStatus();
});

els.options.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

els.test.addEventListener("click", async () => {
  setFooter("Sending test webhook…");
  els.test.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "gar:test-webhook" });
    if (result?.ok) {
      setFooter(`OK — HTTP ${result.status}`, "ok");
    } else {
      setFooter(`Failed — ${result?.error || `HTTP ${result?.status ?? "?"}`}`, "err");
    }
  } catch (err) {
    setFooter(`Failed — ${err && err.message ? err.message : err}`, "err");
  } finally {
    els.test.disabled = false;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "gar:progress") {
    els.status.textContent = msg.status === "reading" ? `Reading: ${msg.current ?? ""}` : msg.status;
    if (typeof msg.processed === "number") els.processed.textContent = String(msg.processed);
  }
  if (msg.type === "gar:webhook-result") {
    if (msg.result?.ok) setFooter(`Webhook ok — HTTP ${msg.result.status}`, "ok");
    else setFooter(`Webhook failed — ${msg.result?.error ?? msg.result?.status}`, "err");
  }
});

(function init() {
  const v = chrome.runtime.getManifest().version;
  els.version.textContent = `v${v}`;
  refreshStatus();
  setInterval(refreshStatus, 2000);
})();
