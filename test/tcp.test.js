"use strict";

// End-to-end tests for the raw TCP interface: real TCP sockets, real
// WebSocket clients, one shared chat room.

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const WebSocket = require("ws");
const { createChatServer } = require("../src/app");
const { LineDecoder, encodeFrame } = require("../src/framing");

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(t, options = {}) {
  const chat = createChatServer({ botDelayMs: 0, log: false, ...options });
  await new Promise((r) => chat.server.listen(0, "127.0.0.1", r));
  await new Promise((r) => chat.tcpServer.listen(0, "127.0.0.1", r));
  t.after(() => chat.close());
  return {
    chat,
    wsUrl: `ws://127.0.0.1:${chat.server.address().port}/ws`,
    tcpPort: chat.tcpServer.address().port,
  };
}

// Inbox helper shared by both client kinds.
function makeInbox() {
  const inbox = [];
  const waiters = [];
  return {
    inbox,
    deliver(msg) {
      const i = waiters.findIndex((w) => w.match(msg));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
      else inbox.push(msg);
    },
    next(match, timeoutMs = 2000) {
      const i = inbox.findIndex(match);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for a message")), timeoutMs);
        waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
  };
}

function tcpConnect(port, { answerPings = true } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const decoder = new LineDecoder();
    const box = makeInbox();
    socket.on("data", (chunk) => {
      for (const line of decoder.push(chunk)) {
        const msg = JSON.parse(line);
        if (msg.type === "ping" && answerPings) socket.write(encodeFrame({ type: "pong" }));
        box.deliver(msg);
      }
    });
    socket.once("connect", () =>
      resolve({
        socket,
        ...box,
        send: (obj) => socket.write(encodeFrame(obj)),
        closed: () => new Promise((r) => (socket.destroyed ? r() : socket.once("close", r))),
      }),
    );
    socket.once("error", reject);
  });
}

function wsConnect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const box = makeInbox();
    ws.on("message", (data) => box.deliver(JSON.parse(data.toString())));
    ws.once("open", () => resolve({ ws, ...box, send: (obj) => ws.send(JSON.stringify(obj)) }));
    ws.once("error", reject);
  });
}

async function joinTcp(port, name) {
  const c = await tcpConnect(port);
  c.send({ type: "join", name });
  c.welcome = await c.next((m) => m.type === "welcome");
  return c;
}

async function joinWs(url, name) {
  const c = await wsConnect(url);
  c.send({ type: "join", name });
  c.welcome = await c.next((m) => m.type === "welcome");
  return c;
}

const textIs = (text) => (m) => m.type === "message" && m.text === text;

test("a terminal (TCP) user and a browser (WebSocket) user chat in the same room", async (t) => {
  const { wsUrl, tcpPort } = await startServer(t);
  const terminal = await joinTcp(tcpPort, "Favour");
  const browser = await joinWs(wsUrl, "Tobi");

  await terminal.next((m) => m.type === "system" && m.text === "Tobi joined the chat");

  terminal.send({ type: "message", text: "Hello from a raw TCP socket" });
  assert.equal((await browser.next(textIs("Hello from a raw TCP socket"))).from.name, "Favour");

  browser.send({ type: "message", text: "Hello from a WebSocket" });
  assert.equal((await terminal.next(textIs("Hello from a WebSocket"))).from.name, "Tobi");
});

test("a message split across several TCP writes arrives once and whole", async (t) => {
  const { wsUrl, tcpPort } = await startServer(t);
  const terminal = await joinTcp(tcpPort, "Favour");
  const browser = await joinWs(wsUrl, "Tobi");

  const frame = Buffer.from(encodeFrame({ type: "message", text: "sent one byte at a time" }));
  for (const byte of frame) {
    terminal.socket.write(Buffer.from([byte]));
    await pause(1);
  }
  const got = await browser.next(textIs("sent one byte at a time"));
  assert.equal(got.from.name, "Favour");
  await pause(50);
  assert.equal(browser.inbox.filter((m) => m.type === "message" && m.from.name === "Favour").length, 0);
});

test("two messages combined in one TCP write are both handled, in order", async (t) => {
  const { wsUrl, tcpPort } = await startServer(t);
  const terminal = await joinTcp(tcpPort, "Favour");
  const browser = await joinWs(wsUrl, "Tobi");

  terminal.socket.write(
    encodeFrame({ type: "message", text: "first" }) + encodeFrame({ type: "message", text: "second" }),
  );
  const a = await browser.next((m) => m.type === "message" && m.from.name === "Favour");
  const b = await browser.next((m) => m.type === "message" && m.from.name === "Favour");
  assert.deepEqual([a.text, b.text], ["first", "second"]);
});

test("malformed input gets an error and the connection keeps working", async (t) => {
  const { tcpPort } = await startServer(t);
  const terminal = await joinTcp(tcpPort, "Favour");

  terminal.socket.write("this is not json\n");
  assert.match((await terminal.next((m) => m.type === "error")).message, /valid JSON/);

  terminal.socket.write('{"type":"message"}\n');
  assert.match((await terminal.next((m) => m.type === "error")).message, /needs text/);

  terminal.send({ type: "message", text: "still here" });
  await terminal.next(textIs("still here"));
});

test("a TCP line over 4 KB is refused and the connection closed", async (t) => {
  const { tcpPort } = await startServer(t);
  const terminal = await tcpConnect(tcpPort);
  terminal.socket.write("z".repeat(5000));
  assert.match((await terminal.next((m) => m.type === "error")).message, /bigger than 4096 bytes/);
  await terminal.closed();
});

test("three clients: one drops and reconnects while the other two keep chatting", async (t) => {
  const { wsUrl, tcpPort } = await startServer(t);
  const favour = await joinWs(wsUrl, "Favour");
  const tobi = await joinWs(wsUrl, "Tobi");
  let chioma = await joinTcp(tcpPort, "Chioma");
  assert.deepEqual(chioma.welcome.users.map((u) => u.name), ["Ada", "Favour", "Tobi", "Chioma"]);

  // Chioma's connection dies abruptly (no FIN, the socket is just destroyed)
  chioma.socket.destroy();
  await favour.next((m) => m.type === "system" && m.text === "Chioma left the chat");

  // The other two carry on while she is away
  favour.send({ type: "message", text: "Chioma dropped, are you still there?" });
  await tobi.next(textIs("Chioma dropped, are you still there?"));
  tobi.send({ type: "message", text: "Yes, still connected" });
  await favour.next(textIs("Yes, still connected"));

  // She reconnects on a new TCP connection and sees what she missed
  chioma = await joinTcp(tcpPort, "Chioma");
  assert.equal(chioma.welcome.you.name, "Chioma");
  const missed = chioma.welcome.history.map((m) => m.text);
  assert.ok(missed.includes("Chioma dropped, are you still there?"));
  assert.ok(missed.includes("Yes, still connected"));
  await tobi.next((m) => m.type === "system" && m.text === "Chioma joined the chat");

  chioma.send({ type: "message", text: "I'm back" });
  await favour.next(textIs("I'm back"));
  await tobi.next(textIs("I'm back"));
});

test("a normal TCP disconnect (FIN) removes the user straight away", async (t) => {
  const { wsUrl, tcpPort } = await startServer(t);
  const favour = await joinWs(wsUrl, "Favour");
  const terminal = await joinTcp(tcpPort, "Chioma");
  terminal.socket.end(); // FIN
  await favour.next((m) => m.type === "system" && m.text === "Chioma left the chat");
});

test("a TCP client that stops answering pings is disconnected by the heartbeat", async (t) => {
  const { tcpPort } = await startServer(t, { heartbeatMs: 50 });
  const silent = await tcpConnect(tcpPort, { answerPings: false });
  silent.send({ type: "join", name: "Silent" });
  await silent.next((m) => m.type === "ping");
  await silent.closed();
});

test("a client that stops reading is cut off once too much data is queued for it", () => {
  // A fake socket stands in for a client whose connection has stalled: its
  // kernel buffers are full, so data is piling up in the server process.
  const { EventEmitter } = require("events");
  const { ChatRoom } = require("../src/chat");
  const room = new ChatRoom({ log: false, botDelayMs: 0, maxBufferedBytes: 1024 * 1024 });

  const fake = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    sent: 0,
    terminated: false,
    send() { this.sent++; },
    ping() {},
    close() {},
    terminate() { this.terminated = true; },
  });
  room.handleConnection(fake, { transport: "tcp", address: "test" });
  fake.emit("message", Buffer.from(JSON.stringify({ type: "join", name: "Stalled" })), false);
  assert.equal(fake.terminated, false);

  fake.bufferedAmount = 2 * 1024 * 1024; // 2 MB stuck in the queue
  room.broadcastSystem("anyone there?");
  assert.equal(fake.terminated, true);
  room.shutdown();
});
