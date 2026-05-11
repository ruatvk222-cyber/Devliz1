#!/usr/bin/env node
/*
 * Tiny zero-dependency webhook receiver for local testing of the Gmail Auto
 * Reader extension.
 *
 * Usage:
 *   node test-server/server.js [--port 8787]
 *
 * Then in the extension options, set:
 *   Webhook URL: http://127.0.0.1:8787/inbox
 *
 * Every POST is logged to stdout and appended to test-server/received.log
 * (relative to CWD).
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const MOCK_GMAIL_PATH = path.join(__dirname, "mock-gmail.html");

const args = process.argv.slice(2);
const portArg = args.indexOf("--port");
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.PORT || 8787);
const LOG_PATH = path.join(process.cwd(), "test-server", "received.log");

let counter = 0;

function appendLog(line) {
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, line + "\n", "utf8");
  } catch (err) {
    console.warn("could not write log:", err.message);
  }
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, received: counter }));
    return;
  }

  if (req.method === "GET" && (req.url === "/mock-gmail" || req.url.startsWith("/mock-gmail?"))) {
    try {
      const html = fs.readFileSync(MOCK_GMAIL_PATH, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("mock-gmail.html missing: " + err.message);
    }
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "text/plain" });
    res.end("Method Not Allowed");
    return;
  }

  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    counter += 1;
    const raw = Buffer.concat(chunks).toString("utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { _raw: raw };
    }
    const summary = {
      n: counter,
      at: new Date().toISOString(),
      path: req.url,
      event: parsed.event,
      subject: parsed.email?.subject,
      from: parsed.email?.from,
      read: parsed.summary?.read,
    };
    console.log(JSON.stringify(summary));
    appendLog(JSON.stringify({ ...summary, payload: parsed }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, n: counter }));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Gmail Auto Reader test webhook listening on http://127.0.0.1:${PORT}`);
  console.log(`  POST /inbox  → logs payload and replies 200`);
  console.log(`  GET  /health → returns { ok: true, received: N }`);
  console.log(`  log file: ${LOG_PATH}`);
});

const shutdown = () => {
  console.log("\nshutting down");
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
