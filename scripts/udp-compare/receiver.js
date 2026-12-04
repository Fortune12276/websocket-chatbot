#!/usr/bin/env node
"use strict";

// Receiver for the TCP vs UDP comparison (separate from the chat app).
//
//   node receiver.js --proto udp|tcp --port 6000 [--expect 100] [--idle-ms 3000]
//
// Records every numbered message it gets: which ones arrived, duplicates,
// arrivals out of order, and one-way latency. Sender and receiver run on the
// same machine (in different network namespaces), so they share one
// monotonic clock and one-way latency can be measured directly.
// Prints one JSON line when done.

const dgram = require("dgram");
const net = require("net");
const { LineDecoder } = require("../../src/framing");

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const PROTO = opt("proto", "udp");
const PORT = Number(opt("port", PROTO === "udp" ? 6000 : 6001));
const EXPECT = Number(opt("expect", 100));
const IDLE_MS = Number(opt("idle-ms", 3000));

const arrivals = []; // seq numbers in arrival order
const latencies = [];
let idleTimer = null;
let firstAt = null;

const nowNs = () => process.hrtime.bigint();

function record(text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (firstAt === null) firstAt = nowNs();
  arrivals.push(msg.seq);
  latencies.push(Number(nowNs() - BigInt(msg.sentNs)) / 1e6);
  clearTimeout(idleTimer);
  idleTimer = setTimeout(report, IDLE_MS);
}

function report() {
  const unique = new Set(arrivals);
  let outOfOrder = 0;
  let highest = 0;
  for (const s of arrivals) {
    if (s < highest) outOfOrder++;
    highest = Math.max(highest, s);
  }
  const missing = [];
  for (let i = 1; i <= EXPECT; i++) if (!unique.has(i)) missing.push(i);
  const sorted = [...latencies].sort((a, b) => a - b);
  const pct = (p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 100) / 100 : null);
  console.log(
    JSON.stringify({
      proto: PROTO,
      expected: EXPECT,
      received: unique.size,
      duplicates: arrivals.length - unique.size,
      missing,
      outOfOrder,
      inOrder: outOfOrder === 0,
      latencyMs: {
        min: pct(0),
        avg: sorted.length ? Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) / 100 : null,
        p50: pct(0.5),
        p95: pct(0.95),
        max: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : null,
      },
    }),
  );
  process.exit(0);
}

if (PROTO === "udp") {
  const sock = dgram.createSocket("udp4");
  sock.on("message", (buf) => record(buf.toString("utf8"))); // one datagram = one message
  sock.bind(PORT, () => console.error(`[receiver] UDP listening on ${PORT}`));
} else {
  const server = net.createServer((socket) => {
    const decoder = new LineDecoder();
    socket.on("data", (chunk) => decoder.push(chunk).forEach(record));
    socket.on("end", () => setTimeout(report, 200)); // sender finished cleanly
  });
  server.listen(PORT, () => console.error(`[receiver] TCP listening on ${PORT}`));
}

// Safety net: report even if nothing arrives at all
setTimeout(report, 60000).unref();
