"use strict";

// The chat room: keeps track of who is connected, passes messages around and
// lets the bot answer. One ChatRoom serves every WebSocket connection.

const crypto = require("crypto");
const WebSocket = require("ws");
const { parseClientMessage, validateName, MAX_TEXT_LENGTH } = require("./protocol");
const bot = require("./bot");

const DEFAULTS = {
  botDelayMs: 600, // short pause so the bot's "typing..." indicator is visible
  historyLimit: 50, // public messages kept in memory for people who join later
  rateLimitMax: 8, // at most 8 messages...
  rateLimitWindowMs: 5000, // ...every 5 seconds per user
  maxBufferedBytes: 1024 * 1024, // a client that falls 1 MB behind is cut off
  log: true,
};

const newId = () => crypto.randomUUID();
const publicUser = (client) => ({ id: client.id, name: client.name, isBot: false });

class ChatRoom {
  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.clients = new Map(); // WebSocket -> client record
    this.history = [];
    this.timers = new Set();
  }

  get onlineCount() {
    let count = 0;
    for (const client of this.clients.values()) if (client.name) count++;
    return count;
  }

  // ---- connection lifecycle -------------------------------------------------

  // `socket` is either a ws WebSocket (browsers) or a TcpConnection (terminal
  // clients). Both have the same send/ping/close/terminate methods and emit
  // "message", "pong" and "close", so the rest of the room treats them alike.
  handleConnection(socket, { transport = "ws", address = "unknown" } = {}) {
    const client = {
      id: crypto.randomUUID().slice(0, 8),
      name: null, // set once the client sends a valid "join"
      socket,
      transport,
      address,
      alive: true,
      recent: [], // timestamps of recent messages, for rate limiting
    };
    this.clients.set(socket, client);
    this.log(`connect ${transport} ${address}`);

    socket.on("pong", () => {
      client.alive = true;
    });
    socket.on("message", (data, isBinary) => this.handleRaw(client, data, isBinary));
    socket.on("close", () => this.handleClose(client));
    socket.on("error", (err) => this.log(`error ${this.who(client)}: ${err.message}`));
  }

  handleClose(client) {
    this.clients.delete(client.socket);
    if (!client.name) {
      this.log(`close ${client.transport} ${client.address} (never joined)`);
      return;
    }
    this.broadcast({ type: "typing", user: publicUser(client), isTyping: false });
    this.broadcastSystem(`${client.name} left the chat`);
    this.broadcastUsers();
    this.log(`leave ${this.who(client)}`);
  }

  // Called on a timer. TCP alone can take a very long time to notice that a
  // phone lost signal or a laptop went to sleep, so the server sends a
  // WebSocket ping every interval. Anyone who didn't answer the previous ping
  // with a pong is treated as gone and their socket is closed.
  heartbeat() {
    for (const client of this.clients.values()) {
      if (!client.alive) {
        this.log(`timeout ${this.who(client)}: no pong since the last ping, terminating`);
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      try {
        client.socket.ping();
      } catch {
        // socket already closing; the close handler will clean up
      }
    }
  }

  shutdown() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const client of this.clients.values()) {
      client.socket.close(1001, "Server shutting down");
    }
  }

  // ---- incoming messages ----------------------------------------------------

  handleRaw(client, data, isBinary) {
    if (isBinary) return this.sendError(client, "Binary frames aren't supported. Send JSON text.");

    const parsed = parseClientMessage(data.toString("utf8"));
    if (parsed.error) {
      this.log(`reject ${this.who(client)}: ${parsed.error}`);
      return this.sendError(client, parsed.error);
    }
    const msg = parsed.value;

    if (msg.type === "join") return this.handleJoin(client, msg.name);
    if (!client.name) return this.sendError(client, "Send a join message with your name first.");

    if (msg.type === "typing") {
      return this.broadcast({ type: "typing", user: publicUser(client), isTyping: msg.isTyping }, client);
    }

    if (msg.type === "message") {
      if (this.isRateLimited(client)) {
        return this.sendError(client, "You're sending messages too fast. Slow down a little.");
      }
      return msg.text.startsWith("/") ? this.handleCommand(client, msg.text) : this.handleChat(client, msg.text);
    }
  }

  handleJoin(client, rawName) {
    if (client.name) return this.sendError(client, "You've already joined.");

    const check = validateName(rawName);
    if (check.error) return this.send(client, { type: "join_error", message: check.error });

    client.name = this.uniqueName(check.value);
    this.send(client, {
      type: "welcome",
      you: publicUser(client),
      users: this.userList(),
      history: this.history,
      maxLength: MAX_TEXT_LENGTH,
    });
    this.broadcastSystem(`${client.name} joined the chat`);
    this.broadcastUsers();
    this.log(`join  ${this.who(client)}`);

    this.botSay(
      `Welcome, ${client.name}! Chat with everyone here, mention me with @ada, or type /help to see what I can do.`,
      { to: client },
    );
  }

  // A normal chat message goes to everyone (broadcast).
  handleChat(client, text) {
    const message = { type: "message", id: newId(), from: publicUser(client), text, ts: Date.now() };
    this.remember(message);
    this.broadcast(message);

    if (bot.isMentioned(text)) {
      this.botSay(bot.reply(text, this.botContext(client)));
    }
  }

  // A slash command only goes back to the person who typed it (unicast).
  handleCommand(client, text) {
    this.send(client, {
      type: "message",
      id: newId(),
      from: publicUser(client),
      text,
      ts: Date.now(),
      private: true,
    });

    const result = bot.command(text, this.botContext(client));
    if (result.action === "nick") return this.rename(client, result.name);
    if (result.action === "clear") return; // the browser clears its own screen
    this.botSay(result.reply, { to: client });
  }

  rename(client, rawName) {
    const check = validateName(rawName);
    if (check.error) return this.botSay(check.error, { to: client });
    if (check.value === client.name) return this.botSay("That's already your name.", { to: client });

    const oldName = client.name;
    client.name = null; // so uniqueName() doesn't count this user's old name as taken
    client.name = this.uniqueName(check.value);

    this.send(client, { type: "renamed", you: publicUser(client) });
    this.broadcastSystem(`${oldName} is now ${client.name}`);
    this.broadcastUsers();
  }

  // ---- bot ------------------------------------------------------------------

  botContext(client) {
    return {
      userName: client.name,
      users: this.userList().filter((u) => !u.isBot).map((u) => u.name),
      random: this.options.random,
    };
  }

  // Shows "Ada is typing..." then sends her message. With `to` set, only that
  // user sees it; otherwise it goes to the whole room and into history.
  botSay(text, { to = null } = {}) {
    const startTyping = { type: "typing", user: bot.BOT, isTyping: true };
    const stopTyping = { type: "typing", user: bot.BOT, isTyping: false };

    if (to) this.send(to, startTyping);
    else this.broadcast(startTyping);

    // Every reply waits the same fixed delay. Timers with equal delays fire in
    // the order they were set, so Ada's answers come out in the same order as
    // the questions (a reply-length-based delay could let a short answer
    // overtake a long one).
    this.later(() => {
      const message = { type: "message", id: newId(), from: bot.BOT, text, ts: Date.now() };
      if (to) {
        message.private = true;
        this.send(to, stopTyping);
        this.send(to, message);
      } else {
        this.broadcast(stopTyping);
        this.remember(message);
        this.broadcast(message);
      }
    }, this.options.botDelayMs);
  }

  // ---- helpers --------------------------------------------------------------

  later(fn, ms) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  isRateLimited(client) {
    const now = Date.now();
    client.recent = client.recent.filter((t) => now - t < this.options.rateLimitWindowMs);
    if (client.recent.length >= this.options.rateLimitMax) return true;
    client.recent.push(now);
    return false;
  }

  uniqueName(base) {
    const taken = new Set();
    for (const c of this.clients.values()) if (c.name) taken.add(c.name.toLowerCase());
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) {
      const candidate = `${base} ${n}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  userList() {
    const users = [bot.BOT];
    for (const c of this.clients.values()) if (c.name) users.push(publicUser(c));
    return users;
  }

  remember(message) {
    this.history.push(message);
    if (this.history.length > this.options.historyLimit) this.history.shift();
  }

  send(client, payload) {
    this.deliver(client, JSON.stringify(payload));
  }

  // Writes one frame to one client. If a client has stopped reading (frozen
  // tab, stalled network), its unsent data piles up in this process. Past
  // maxBufferedBytes the client is disconnected instead of letting server
  // memory grow without limit.
  deliver(client, frame) {
    const socket = client.socket;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > this.options.maxBufferedBytes) {
      this.log(`slow  ${this.who(client)}: ${socket.bufferedAmount} bytes waiting, disconnecting`);
      socket.terminate();
      return;
    }
    socket.send(frame);
  }

  sendError(client, message) {
    this.send(client, { type: "error", message });
  }

  // Sends to everyone who has joined, except `except` if given. The payload is
  // turned into JSON once and the same text frame goes to every socket.
  broadcast(payload, except = null) {
    const frame = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      if (c.name && c !== except) this.deliver(c, frame);
    }
  }

  broadcastSystem(text) {
    this.broadcast({ type: "system", id: newId(), text, ts: Date.now() });
  }

  broadcastUsers() {
    this.broadcast({ type: "users", users: this.userList() });
  }

  who(client) {
    return `${client.name || "(no name)"} [${client.transport} ${client.address}]`;
  }

  log(line) {
    if (this.options.log) console.log(`[chat] ${new Date().toISOString()} ${line}`);
  }
}

module.exports = { ChatRoom };
