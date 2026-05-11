/*
 * Gmail Auto Reader — options page script.
 *
 * Loads/saves the user-configurable settings and exposes a "send test
 * webhook" action.
 */

const FIELDS = [
  { id: "enabled", type: "checkbox" },
  { id: "readSeconds", type: "number" },
  { id: "maxEmails", type: "number" },
  { id: "scrollWithinEmail", type: "checkbox" },
  { id: "scrollList", type: "checkbox" },
  { id: "humanLike", type: "checkbox" },
  { id: "notifyOnComplete", type: "checkbox" },
  { id: "webhookUrl", type: "text" },
  { id: "webhookHeaders", type: "text" },
];

function readField(field) {
  const el = document.getElementById(field.id);
  if (field.type === "checkbox") return el.checked;
  if (field.type === "number") return Number(el.value);
  return el.value;
}

function writeField(field, value) {
  const el = document.getElementById(field.id);
  if (field.type === "checkbox") el.checked = Boolean(value);
  else el.value = value == null ? "" : value;
}

async function load() {
  const { defaults } = await chrome.runtime.sendMessage({ type: "gar:get-defaults" });
  const stored = await chrome.storage.sync.get(Object.keys(defaults));
  for (const field of FIELDS) {
    const fallback = defaults[field.id];
    const value = stored[field.id] === undefined ? fallback : stored[field.id];
    writeField(field, value);
  }
}

async function save(evt) {
  evt.preventDefault();
  const patch = {};
  for (const field of FIELDS) patch[field.id] = readField(field);
  await chrome.storage.sync.set(patch);
  const result = document.getElementById("save-result");
  result.textContent = "Saved.";
  result.className = "muted ok";
  setTimeout(() => {
    result.textContent = "";
    result.className = "muted";
  }, 2500);
}

async function reset() {
  const { defaults } = await chrome.runtime.sendMessage({ type: "gar:get-defaults" });
  await chrome.storage.sync.set(defaults);
  await load();
  const result = document.getElementById("save-result");
  result.textContent = "Defaults restored.";
  result.className = "muted ok";
  setTimeout(() => {
    result.textContent = "";
    result.className = "muted";
  }, 2500);
}

async function test() {
  const result = document.getElementById("test-result");
  result.textContent = "Sending…";
  result.className = "muted";
  // Make sure the URL the background sees matches what's typed right now,
  // even if the user hasn't hit Save.
  await chrome.storage.sync.set({
    webhookUrl: document.getElementById("webhookUrl").value,
    webhookHeaders: document.getElementById("webhookHeaders").value,
  });
  const reply = await chrome.runtime.sendMessage({ type: "gar:test-webhook" });
  if (reply?.ok) {
    result.textContent = `OK — HTTP ${reply.status}`;
    result.className = "muted ok";
  } else {
    result.textContent = `Failed — ${reply?.error || `HTTP ${reply?.status ?? "?"}`}`;
    result.className = "muted err";
  }
}

document.getElementById("form").addEventListener("submit", save);
document.getElementById("btn-reset").addEventListener("click", reset);
document.getElementById("btn-test").addEventListener("click", test);

load();
