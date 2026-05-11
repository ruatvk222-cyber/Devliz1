/*
 * Gmail Auto Reader — content script.
 *
 * Activates whenever https://mail.google.com/* loads. The script:
 *   1. Waits for the Gmail inbox SPA to finish rendering.
 *   2. Iterates unread conversations from the inbox table.
 *   3. Opens each conversation, scrolls through the body for `readSeconds`,
 *      extracts a structured summary, then asks the background worker to POST
 *      it to the user-configured webhook.
 *   4. Goes back to the inbox and repeats until `maxEmails` is hit or no more
 *      unread conversations remain.
 *
 * The script is defensive about Gmail's DOM: every selector that can fail is
 * wrapped, and the loop falls back to a no-op if the inbox can't be detected
 * within the timeout.
 */

(() => {
  if (window.__gmailAutoReaderInstalled) return;
  window.__gmailAutoReaderInstalled = true;

  const LOG_PREFIX = "[Gmail Auto Reader]";
  const DEFAULTS = {
    enabled: true,
    readSeconds: 5,
    maxEmails: 25,
    scrollWithinEmail: true,
    scrollList: true,
    humanLike: true,
  };

  const state = {
    running: false,
    stopRequested: false,
    processed: 0,
    skipped: 0,
    started: 0,
  };

  /* ----------------------------- DOM utilities ---------------------------- */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function jitter(base) {
    // ±25% jitter so the script doesn't tick on perfectly round intervals.
    return Math.max(150, Math.round(base * (0.75 + Math.random() * 0.5)));
  }

  async function waitFor(predicate, { timeoutMs = 60_000, intervalMs = 400 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const value = predicate();
        if (value) return value;
      } catch {
        // Gmail occasionally throws if we query mid-render; retry.
      }
      await sleep(intervalMs);
    }
    return null;
  }

  function isInboxView() {
    const hash = window.location.hash || "";
    return hash.startsWith("#inbox") || hash === "" || hash === "#";
  }

  function findInboxTable() {
    // Gmail uses role="main" for the active mailbox pane.
    const main = document.querySelector('div[role="main"]');
    if (!main) return null;
    return main.querySelector('table[role="grid"]') || null;
  }

  function findUnreadRows() {
    const table = findInboxTable();
    if (!table) return [];
    // zE = unread, zA = read. Gmail toggles this class on the <tr>.
    return Array.from(table.querySelectorAll("tr.zA.zE"));
  }

  function readRowSummary(row) {
    const subjectEl = row.querySelector(".bog") || row.querySelector("span.bog");
    const fromEl = row.querySelector("span.zF, .yW span[email]");
    const snippetEl = row.querySelector(".y2");
    const timeEl = row.querySelector("td.xY span[title], td.xW span[title]");
    return {
      subject: subjectEl ? subjectEl.textContent.trim() : "",
      from: fromEl ? (fromEl.getAttribute("email") || fromEl.textContent || "").trim() : "",
      snippet: snippetEl ? snippetEl.textContent.replace(/^\s*[-—]\s*/, "").trim() : "",
      receivedAt: timeEl ? timeEl.getAttribute("title") : "",
    };
  }

  function findOpenedConversation() {
    const main = document.querySelector('div[role="main"]');
    if (!main) return null;
    // h2.hP is the subject heading on the open conversation view.
    return main.querySelector("h2.hP") ? main : null;
  }

  function readOpenedConversation() {
    const main = findOpenedConversation();
    if (!main) return null;
    const subjectEl = main.querySelector("h2.hP");
    const fromEl = main.querySelector(".gD");
    const bodyEl = main.querySelector(".ii.gt .a3s");
    const timeEl = main.querySelector(".g3");
    return {
      subject: subjectEl ? subjectEl.textContent.trim() : "",
      from: fromEl ? (fromEl.getAttribute("email") || fromEl.textContent || "").trim() : "",
      receivedAt: timeEl ? timeEl.getAttribute("title") || timeEl.textContent.trim() : "",
      body: bodyEl ? bodyEl.innerText.trim().slice(0, 4000) : "",
    };
  }

  /* --------------------------- scrolling helpers -------------------------- */

  function scrollableMainPane() {
    // The pane Gmail actually scrolls in is the immediate child of role="main".
    const main = document.querySelector('div[role="main"]');
    if (!main) return null;
    let el = main;
    for (let i = 0; i < 6 && el; i += 1) {
      if (el.scrollHeight > el.clientHeight + 4) return el;
      el = el.parentElement;
    }
    return main;
  }

  async function scrollInList(durationMs) {
    const pane = scrollableMainPane();
    if (!pane) return;
    const steps = Math.max(2, Math.floor(durationMs / 400));
    for (let i = 0; i < steps; i += 1) {
      if (state.stopRequested) return;
      pane.scrollBy({ top: 200, behavior: "smooth" });
      await sleep(jitter(durationMs / steps));
    }
    pane.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function scrollInsideOpenedEmail(durationMs) {
    const pane = scrollableMainPane();
    if (!pane) return;
    const steps = Math.max(3, Math.floor(durationMs / 500));
    for (let i = 0; i < steps; i += 1) {
      if (state.stopRequested) return;
      pane.scrollBy({ top: 240, behavior: "smooth" });
      await sleep(jitter(durationMs / steps));
    }
  }

  /* ------------------------------ navigation ------------------------------ */

  async function backToInbox() {
    // Gmail's keyboard shortcut "u" returns to the inbox view if shortcuts
    // are enabled, but it's not guaranteed; navigating via the hash always
    // works.
    if (!isInboxView()) {
      window.location.hash = "#inbox";
    }
    await waitFor(() => isInboxView() && findInboxTable(), { timeoutMs: 15_000 });
  }

  async function openRow(row) {
    // Gmail listens for both click and mousedown — a plain click is enough.
    row.scrollIntoView({ block: "center" });
    await sleep(jitter(250));
    row.click();
    return waitFor(() => findOpenedConversation(), { timeoutMs: 15_000 });
  }

  /* ------------------------------- overlay -------------------------------- */

  let overlay = null;

  function ensureOverlay() {
    if (overlay && document.body.contains(overlay)) return overlay;
    overlay = document.createElement("div");
    overlay.id = "gar-overlay";
    overlay.innerHTML = `
      <div class="gar-row">
        <span class="gar-dot"></span>
        <span class="gar-text">Gmail Auto Reader idle</span>
      </div>
      <div class="gar-actions">
        <button type="button" data-gar-action="stop">Stop</button>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('[data-gar-action="stop"]').addEventListener("click", () => {
      state.stopRequested = true;
      setOverlay("Stopping…", "warn");
    });
    return overlay;
  }

  function setOverlay(text, tone = "info") {
    const el = ensureOverlay();
    el.querySelector(".gar-text").textContent = text;
    el.dataset.tone = tone;
  }

  function hideOverlay() {
    if (overlay) overlay.remove();
    overlay = null;
  }

  function emitProgress(status, extra = {}) {
    chrome.runtime
      .sendMessage({
        type: "gar:progress",
        status,
        processed: state.processed,
        skipped: state.skipped,
        running: state.running,
        ...extra,
      })
      .catch(() => {});
  }

  /* ---------------------------- main automation --------------------------- */

  async function loadSettings() {
    const stored = await chrome.storage.sync.get(Object.keys(DEFAULTS));
    return { ...DEFAULTS, ...stored };
  }

  async function processOne(row, settings) {
    const rowSummary = readRowSummary(row);
    const opened = await openRow(row);
    if (!opened) {
      state.skipped += 1;
      return;
    }
    setOverlay(`Reading: ${rowSummary.subject || "(no subject)"}`, "info");
    emitProgress("reading", { current: rowSummary.subject });

    const readMs = Math.max(1000, settings.readSeconds * 1000);
    if (settings.scrollWithinEmail) {
      await scrollInsideOpenedEmail(readMs);
    } else {
      await sleep(readMs);
    }

    const detail = readOpenedConversation() || {};
    const email = { ...rowSummary, ...detail };
    state.processed += 1;

    chrome.runtime
      .sendMessage({ type: "gar:email-read", email })
      .catch((err) => console.warn(LOG_PREFIX, "webhook send failed", err));

    await backToInbox();
  }

  async function run() {
    if (state.running) return;
    state.running = true;
    state.stopRequested = false;
    state.processed = 0;
    state.skipped = 0;
    state.started = Date.now();

    try {
      const settings = await loadSettings();
      if (!settings.enabled) {
        setOverlay("Disabled in settings", "warn");
        emitProgress("disabled");
        return;
      }

      setOverlay("Waiting for Gmail to load…", "info");
      emitProgress("waiting");

      const ready = await waitFor(() => isInboxView() && findInboxTable(), {
        timeoutMs: 90_000,
      });
      if (!ready) {
        setOverlay("Could not detect inbox. Aborting.", "error");
        emitProgress("error", { reason: "no-inbox" });
        return;
      }

      const seen = new WeakSet();
      while (!state.stopRequested && state.processed < settings.maxEmails) {
        const rows = findUnreadRows().filter((r) => !seen.has(r));
        if (!rows.length) {
          // Try scrolling the list to surface more unread rows.
          if (settings.scrollList) await scrollInList(2_000);
          const more = findUnreadRows().filter((r) => !seen.has(r));
          if (!more.length) break;
          continue;
        }

        const row = rows[0];
        seen.add(row);
        await processOne(row, settings);
        if (settings.humanLike) await sleep(jitter(900));
      }

      const elapsed = Math.round((Date.now() - state.started) / 1000);
      const summary = {
        read: state.processed,
        skipped: state.skipped,
        elapsedSeconds: elapsed,
        stoppedEarly: state.stopRequested,
      };
      chrome.runtime.sendMessage({ type: "gar:run-summary", summary }).catch(() => {});

      setOverlay(
        state.stopRequested
          ? `Stopped after ${state.processed} email(s).`
          : `Done. Read ${state.processed} email(s) in ${elapsed}s.`,
        state.stopRequested ? "warn" : "ok",
      );
      emitProgress("done", summary);
    } catch (err) {
      console.error(LOG_PREFIX, err);
      setOverlay(`Error: ${err && err.message ? err.message : err}`, "error");
      emitProgress("error", { reason: String(err) });
    } finally {
      state.running = false;
      setTimeout(hideOverlay, 8_000);
    }
  }

  /* --------------------------- popup integration -------------------------- */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.type === "gar:status") {
      sendResponse({
        running: state.running,
        processed: state.processed,
        skipped: state.skipped,
        startedAt: state.started,
      });
      return false;
    }
    if (msg.type === "gar:start") {
      run();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "gar:stop") {
      state.stopRequested = true;
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  /* ------------------------------- bootstrap ------------------------------ */

  async function bootstrap() {
    const settings = await loadSettings();
    if (!settings.enabled) {
      console.info(LOG_PREFIX, "extension disabled in settings; not auto-starting.");
      return;
    }
    // Defer slightly so Gmail can render its SPA before we touch the DOM.
    setTimeout(run, 1500);
  }

  // Gmail is a single-page app; rerun if the user navigates back to #inbox.
  window.addEventListener("hashchange", () => {
    if (!state.running && isInboxView()) {
      setTimeout(() => {
        loadSettings().then((s) => {
          if (s.enabled && !state.running) run();
        });
      }, 800);
    }
  });

  bootstrap();
})();
