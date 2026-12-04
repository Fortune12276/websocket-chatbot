"use strict";

// End-to-end tests: each test starts a real server on a random port and
// connects real WebSocket clients to it, the same way browsers do.

const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { createChatServer } = require("../src/app");

async function startServer(t, options = {}) {
  const chat = createChatServer({ botDelayMs: 0, log: false, ...options });
  await new Promise((resolve) => chat.server.listen(0, "127.0.0.1", resolve));
  const { port } = chat.server.address();
  t.after(() => chat.close());
  return { chat, wsUrl: `ws://127.0.0.1:${port}/ws`, httpUrl: `http://127.0.0.1:${port}` };
}

// A test client that stores every message it receives, so a test can wait
// for "the next message that looks like X" without caring about order.
function connect(url, wsOptions) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOptions);
    const inbox = [];
    const waiters = [];

    const client = {
      ws,
      inbox,
      send(payload) {
        ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
      },
      next(match, timeoutMs = 2000) {
        const index = inbox.findIndex(match);
        if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error("Timed out waiting for a message")), timeoutMs);
          waiters.push({ match, resolve: (msg) => { clearTimeout(timer); res(msg); } });
        });
      },
      closed() {
        return new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) res();
          else ws.once("close", res);
        });
      },
    };

    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      const index = waiters.findIndex((w) => w.match(msg));
      if (index >= 0) waiters.splice(index, 1)[0].resolve(msg);
      else inbox.push(msg);
    });
    ws.once("open", () => resolve(client));
    ws.once("error", reject);
  });
}

async function join(url, name) {
  const client = await connect(url);
  client.send({ type: "join", name });
  client.welcome = await client.next((m) => m.type === "welcome" || m.type === "join_error");
  return client;
}

const byType = (type) => (m) => m.type === type;
const botSays = (pattern) => (m) => m.type === "message" && m.from.isBot && pattern.test(m.text);

test("GET /health reports the server is up", async (t) => {
  const { httpUrl } = await startServer(t);
  const res = await fetch(`${httpUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
});

test("the chat page is served over HTTP", async (t) => {
  const { httpUrl } = await startServer(t);
  const res = await fetch(httpUrl);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Ada Chat/);
});

test("two users can join and chat with each other", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  assert.equal(tobi.welcome.type, "welcome");
  const names = tobi.welcome.users.map((u) => u.name);
  assert.deepEqual(names, ["Ada", "Favour", "Tobi"]);

  await favour.next((m) => m.type === "system" && m.text === "Tobi joined the chat");

  favour.send({ type: "message", text: "Hello Tobi!" });
  const received = await tobi.next((m) => m.type === "message" && m.text === "Hello Tobi!");
  assert.equal(received.from.name, "Favour");
  assert.equal(received.private, undefined);

  tobi.send({ type: "message", text: "Hi Favour" });
  const reply = await favour.next((m) => m.type === "message" && m.text === "Hi Favour");
  assert.equal(reply.from.name, "Tobi");
});

test("typing indicators reach other users but not the sender", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  favour.send({ type: "typing", isTyping: true });
  const typing = await tobi.next((m) => m.type === "typing" && m.user.name === "Favour");
  assert.equal(typing.isTyping, true);

  // send a marker message; if Favour had received her own typing event it would arrive before this
  favour.send({ type: "message", text: "marker" });
  await favour.next((m) => m.text === "marker");
  assert.equal(favour.inbox.some((m) => m.type === "typing" && m.user.name === "Favour"), false);
});

test("mentioning @ada gets a bot reply that everyone sees", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  favour.send({ type: "message", text: "@ada what is a websocket?" });
  const forFavour = await favour.next(botSays(/101 Switching Protocols/));
  const forTobi = await tobi.next(botSays(/101 Switching Protocols/));
  assert.equal(forFavour.id, forTobi.id);
  assert.equal(forTobi.private, undefined);
});

test("bot answers come back in the order the questions were asked", async (t) => {
  const { wsUrl } = await startServer(t, { botDelayMs: 30 });
  const favour = await join(wsUrl, "Favour");
  await favour.next(botSays(/Welcome, Favour/));

  favour.send({ type: "message", text: "@ada tcp vs udp" }); // long answer
  favour.send({ type: "message", text: "@ada 2 + 2" }); // short answer
  const first = await favour.next((m) => m.type === "message" && m.from.isBot);
  const second = await favour.next((m) => m.type === "message" && m.from.isBot);
  assert.match(first.text, /TCP vs UDP/);
  assert.equal(second.text, "2 + 2 = 4");
});

test("slash command replies are private to the sender", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  favour.send({ type: "message", text: "/help" });
  const help = await favour.next(botSays(/Here's what I can do/));
  assert.equal(help.private, true);

  // Marker: once Tobi sees this, anything public sent before it has arrived too.
  favour.send({ type: "message", text: "marker" });
  await tobi.next((m) => m.text === "marker");
  const leaked = tobi.inbox.filter(
    (m) => m.type === "message" && (/Here's what I can do/.test(m.text) || (m.from.name === "Favour" && m.text === "/help")),
  );
  assert.deepEqual(leaked, []);
});

test("duplicate names get a number added", async (t) => {
  const { wsUrl } = await startServer(t);
  await join(wsUrl, "Favour");
  const second = await join(wsUrl, "favour");
  assert.equal(second.welcome.you.name, "favour 2");
});

test("bad input is rejected with a clear error", async (t) => {
  const { wsUrl } = await startServer(t);

  const stranger = await connect(wsUrl);
  stranger.send({ type: "message", text: "hi" });
  assert.match((await stranger.next(byType("error"))).message, /join message/);

  stranger.send("this is not json");
  assert.match((await stranger.next(byType("error"))).message, /valid JSON/);

  stranger.send({ type: "join", name: "Ada" });
  assert.match((await stranger.next(byType("join_error"))).message, /reserved/);

  stranger.send({ type: "join", name: "<script>" });
  assert.match((await stranger.next(byType("join_error"))).message, /can only contain/);

  const favour = await join(wsUrl, "Favour");
  favour.send({ type: "message", text: "x".repeat(501) });
  assert.match((await favour.next(byType("error"))).message, /longer than 500/);

  favour.send({ type: "dance" });
  assert.match((await favour.next(byType("error"))).message, /Unknown message type/);
});

test("frames bigger than 4 KB close the connection", async (t) => {
  const { wsUrl } = await startServer(t);
  const client = await connect(wsUrl);
  const closed = new Promise((resolve) => client.ws.once("close", (code) => resolve(code)));
  client.send({ type: "message", text: "y".repeat(5000) });
  assert.equal(await closed, 1009); // 1009 = "message too big"
});

test("leaving tells everyone else", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  tobi.ws.close();
  await favour.next((m) => m.type === "system" && m.text === "Tobi left the chat");
  const users = await favour.next((m) => m.type === "users" && !m.users.some((u) => u.name === "Tobi"));
  assert.deepEqual(users.users.map((u) => u.name), ["Ada", "Favour"]);
});

test("people who join later see recent history", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  favour.send({ type: "message", text: "first" });
  favour.send({ type: "message", text: "second" });
  await favour.next((m) => m.text === "second");

  const late = await join(wsUrl, "Late");
  const texts = late.welcome.history.map((m) => m.text);
  assert.deepEqual(texts.slice(-2), ["first", "second"]);
});

test("rate limiting stops message floods", async (t) => {
  const { wsUrl } = await startServer(t, { rateLimitMax: 3 });
  const favour = await join(wsUrl, "Favour");
  for (let i = 0; i < 4; i++) favour.send({ type: "message", text: `msg ${i}` });
  assert.match((await favour.next(byType("error"))).message, /too fast/);
});

test("/nick renames a user and tells the room", async (t) => {
  const { wsUrl } = await startServer(t);
  const favour = await join(wsUrl, "Favour");
  const tobi = await join(wsUrl, "Tobi");

  favour.send({ type: "message", text: "/nick Somto" });
  const renamed = await favour.next(byType("renamed"));
  assert.equal(renamed.you.name, "Somto");
  await tobi.next((m) => m.type === "system" && m.text === "Favour is now Somto");
});

test("heartbeat closes connections that stop answering pings", async (t) => {
  const { wsUrl } = await startServer(t, { heartbeatMs: 50 });
  // autoPong: false makes this client ignore pings, like a phone that lost signal
  const silent = await connect(wsUrl, { autoPong: false });
  await silent.closed();
  assert.equal(silent.ws.readyState, WebSocket.CLOSED);
});
