#!/usr/bin/env node
"use strict";

// Sender for the TCP vs UDP comparison.
//
//   node sender.js --proto udp|tcp --host 10.20.2.2 --port 6000 [--count 100] [--interval 10] [--size 100]
//
// Sends `count` numbered messages, one every `interval` ms. Each message is
// {"seq":n,"sentNs":"<monotonic clock>","pad":"..."}. UDP sends one datagram
// per message; TCP sends newline-delimited JSON over one connection.

const dgram = require("dgram");
const net = require("net");
const { encodeFrame } = require("../../src/framing");

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const PROTO = opt("proto", "udp");
const HOST = opt("host", "10.20.2.2");
const PORT = Number(opt("port", PROTO === "udp" ? 6000 : 6001));
const COUNT = Number(opt("count", 100));
const INTERVAL = Number(opt("interval", 10));
const PAD = "p".repeat(Math.max(0, Number(opt("size", 100)) - 50));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const message = (seq) => JSON.stringify({ seq, sentNs: process.hrtime.bigint().toString(), pad: PAD });

async function sendUdp() {
  const sock = dgram.createSocket("udp4");
  for (let seq = 1; seq <= COUNT; seq++) {
    sock.send(message(seq), PORT, HOST); // fire and forget: no ACK, no retry
    await pause(INTERVAL);
  }
  sock.close();
}

async function sendTcp() {
  const socket = net.createConnection({ host: HOST, port: PORT });
  socket.setNoDelay(true);
  await new Promise((r) => socket.once("connect", r));
  for (let seq = 1; seq <= COUNT; seq++) {
    socket.write(encodeFrame(message(seq)));
    await pause(INTERVAL);
  }
  socket.end(); // the kernel keeps retransmitting anything unacknowledged
  await new Promise((r) => socket.once("close", r));
}

(PROTO === "udp" ? sendUdp() : sendTcp()).then(() => process.exit(0));
