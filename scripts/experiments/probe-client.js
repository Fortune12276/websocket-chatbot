#!/usr/bin/env node
"use strict";

// Scripted TCP chat client for the experiments. It speaks the same
// newline-delimited JSON protocol as tcp-client.js but runs without a human.
//
//   node probe-client.js --host 10.20.2.2 --port 5000 --name Probe [mode] [--end how]
//
// Modes:
//   --rtt N --interval MS   send N numbered messages, time each one until the
//                           server's broadcast of it comes back (round-trip time)
//   --bulk N --size BYTES   send N messages back to back and time until the last
//                           echo arrives (throughput)
//   --stall                 join, then stop reading from the socket
//   --flood N --size BYTES  send N messages, ignore echoes (--interval MS paces
//                           them; without it they go out as fast as possible)
// How the connection ends (--end):
//   normal       socket.end(): a FIN, the polite TCP close (default)
//   kill         the process kills itself with SIGKILL; the OS closes the socket
//   kill-unread  stop reading first so data sits unread in the kernel, then SIGKILL
//   hang         keep the socket open and do nothing (for "network cut" tests)
// --hold MS waits that long before ending. The result is printed as one JSON line.

const net = require("net");
const { LineDecoder, encodeFrame } = require("../../src/framing");

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
};

const HOST = opt("host", "10.20.2.2");
const PORT = Number(opt("port", 5000));
const NAME = opt("name", `Probe${process.pid}`);
const END = opt("end", "normal");
const HOLD = Number(opt("hold", 0));
const now = () => Number(process.hrtime.bigint()) / 1e6; // ms, monotonic
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const socket = net.createConnection({ host: HOST, port: PORT });
socket.setNoDelay(true);
const decoder = new LineDecoder({ maxLineBytes: 1 << 20 });
const waiting = new Map(); // text -> send time
const echoes = []; // { seq, rtt }
let onWelcome;
let onEcho = () => {};

socket.on("data", (chunk) => {
  for (const line of decoder.push(chunk)) {
    const msg = JSON.parse(line);
    if (msg.type === "ping") socket.write(encodeFrame({ type: "pong" }));
    if (msg.type === "welcome" && onWelcome) onWelcome(msg);
    if (msg.type === "message" && msg.from.name === NAME && waiting.has(msg.text)) {
      const sentAt = waiting.get(msg.text);
      waiting.delete(msg.text);
      echoes.push({ seq: Number(msg.text.split("#")[1].split(" ")[0]), rtt: now() - sentAt });
      onEcho();
    }
  }
});

socket.on("error", (err) => {
  console.error(`[probe ${NAME}] socket error: ${err.message}`);
});

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const round = (x) => Math.round(x * 100) / 100;
  return {
    min: round(sorted[0]),
    avg: round(values.reduce((a, b) => a + b, 0) / values.length),
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted[sorted.length - 1]),
  };
}

function orderReport(count) {
  const seqs = echoes.map((e) => e.seq);
  const inOrder = seqs.every((s, i) => i === 0 || s > seqs[i - 1]);
  const missing = [];
  for (let i = 1; i <= count; i++) if (!seqs.includes(i)) missing.push(i);
  return { received: seqs.length, inOrder, missing };
}

async function finish(result) {
  if (result) console.log(JSON.stringify({ name: NAME, local: `${socket.localAddress}:${socket.localPort}`, ...result }));
  if (HOLD) await pause(HOLD);
  switch (END) {
    case "kill":
      process.kill(process.pid, "SIGKILL");
      break;
    case "kill-unread":
      socket.pause(); // stop reading: whatever arrives now stays in the kernel buffer
      await pause(Number(opt("unread-wait", 1500)));
      process.kill(process.pid, "SIGKILL");
      break;
    case "hang":
      setInterval(() => {}, 1 << 30); // keep the process (and socket) alive
      socket.on("close", () => {
        console.log(JSON.stringify({ name: NAME, event: "socket closed by peer or timeout" }));
        process.exit(0);
      });
      break;
    default:
      socket.end();
      socket.on("close", () => process.exit(0));
  }
}

socket.on("connect", async () => {
  socket.write(encodeFrame({ type: "join", name: NAME }));
  await new Promise((r) => (onWelcome = r));

  if (opt("rtt")) {
    const count = Number(opt("rtt"));
    const interval = Number(opt("interval", 20));
    for (let i = 1; i <= count; i++) {
      const text = `probe #${i} ${"·".repeat(10)}`;
      waiting.set(text, now());
      socket.write(encodeFrame({ type: "message", text }));
      await pause(interval);
    }
    const deadline = now() + Number(opt("wait", 15000));
    while (echoes.length < count && now() < deadline) await pause(20);
    return finish({ mode: "rtt", sent: count, ...orderReport(count), rttMs: stats(echoes.map((e) => e.rtt)) });
  }

  if (opt("bulk")) {
    const count = Number(opt("bulk"));
    const size = Number(opt("size", 400));
    const pad = "x".repeat(Math.max(0, size - 20));
    const start = now();
    const done = new Promise((r) => (onEcho = () => echoes.length === count && r()));
    for (let i = 1; i <= count; i++) {
      const text = `bulk #${i} ${pad}`.slice(0, 500);
      waiting.set(text, now());
      socket.write(encodeFrame({ type: "message", text }));
    }
    await Promise.race([done, pause(Number(opt("wait", 30000)))]);
    const seconds = (now() - start) / 1000;
    const payloadBytes = count * size;
    return finish({
      mode: "bulk",
      sent: count,
      messageBytes: size,
      ...orderReport(count),
      seconds: Math.round(seconds * 1000) / 1000,
      messagesPerSecond: Math.round(echoes.length / seconds),
      payloadKBps: Math.round(payloadBytes / 1024 / seconds),
    });
  }

  if (opt("flood")) {
    const count = Number(opt("flood"));
    const pad = "y".repeat(Number(opt("size", 450)));
    const interval = Number(opt("interval", 0));
    for (let i = 1; i <= count; i++) {
      socket.write(encodeFrame({ type: "message", text: pad }));
      if (interval) await pause(interval);
    }
    return finish({ mode: "flood", sent: count });
  }

  if (opt("stall")) {
    socket.pause();
    console.log(JSON.stringify({ name: NAME, mode: "stall", local: `${socket.localAddress}:${socket.localPort}` }));
    socket.on("close", () => {
      console.log(JSON.stringify({ name: NAME, event: "closed by server" }));
      process.exit(0);
    });
    return;
  }

  finish({ mode: "join-only" });
});
