#!/usr/bin/env node
"use strict";

// Live demonstration of message framing over raw TCP.
//
//   node scripts/framing-demo.js [host] [port]
//
// It opens a TCP connection and deliberately sends messages in awkward ways:
//   1. one message split into three writes, with pauses in between
//   2. two whole messages glued together in a single write
//   3. a message whose UTF-8 bytes are cut in the middle of a character
//   4. a malformed line, to show the server rejects it and keeps going
// Watch a browser window or tcp-client.js at the same time: every message
// arrives whole and in order, and the server log shows the rejected line.

const net = require("net");
const { LineDecoder, encodeFrame } = require("../src/framing");

const HOST = process.argv[2] || "127.0.0.1";
const PORT = Number(process.argv[3]) || 5000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const socket = net.createConnection({ host: HOST, port: PORT });
socket.setNoDelay(true); // so each write goes out as its own TCP segment
const decoder = new LineDecoder();

socket.on("data", (chunk) => {
  for (const line of decoder.push(chunk)) {
    const msg = JSON.parse(line);
    if (msg.type === "ping") socket.write(encodeFrame({ type: "pong" }));
    if (msg.type === "message" && msg.from.name === "FramingDemo") console.log(`  server echoed back: "${msg.text}"`);
    if (msg.type === "error") console.log(`  server replied with an error: "${msg.message}"`);
  }
});

socket.on("connect", async () => {
  console.log(`Connected ${socket.localAddress}:${socket.localPort} -> ${HOST}:${PORT}`);
  socket.write(encodeFrame({ type: "join", name: "FramingDemo" }));
  await pause(300);

  console.log("\n1. One message split across three TCP writes (300 ms apart)");
  const frame = encodeFrame({ type: "message", text: "This message was sent in three pieces" });
  const third = Math.ceil(frame.length / 3);
  for (let i = 0; i < 3; i++) {
    const piece = frame.slice(i * third, (i + 1) * third);
    console.log(`  write ${i + 1}: ${JSON.stringify(piece)}`);
    socket.write(piece);
    await pause(300);
  }
  await pause(300);

  console.log("\n2. Two messages combined in one TCP write");
  const both = encodeFrame({ type: "message", text: "First of two in one write" }) + encodeFrame({ type: "message", text: "Second of two in one write" });
  console.log(`  write: ${JSON.stringify(both)}`);
  socket.write(both);
  await pause(600);

  console.log("\n3. A multi-byte character cut between two writes");
  const bytes = Buffer.from(encodeFrame({ type: "message", text: "Ẹ káàbọ̀ (Yoruba welcome) and ₦500" }), "utf8");
  const cut = bytes.indexOf(Buffer.from("₦", "utf8")) + 1; // splits ₦ (3 bytes) after its first byte
  console.log(`  write 1: ${cut} bytes (ends in the middle of "₦"), write 2: ${bytes.length - cut} bytes`);
  socket.write(bytes.subarray(0, cut));
  await pause(300);
  socket.write(bytes.subarray(cut));
  await pause(600);

  console.log("\n4. A malformed line");
  socket.write("this is not json\n");
  await pause(400);

  console.log("\nDone. Closing with FIN.");
  socket.end();
});

socket.on("close", () => process.exit(0));
socket.on("error", (err) => {
  console.error(`Could not connect: ${err.message}`);
  process.exit(1);
});
