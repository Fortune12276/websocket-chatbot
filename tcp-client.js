#!/usr/bin/env node
"use strict";

// Terminal chat client that talks to the server over a plain TCP socket.
//
//   node tcp-client.js [host] [port] [--name Favour] [--debug-framing]
//
// Defaults: host 127.0.0.1, port 5000. Every message on the wire is one JSON
// object followed by a newline. With --debug-framing the client prints how
// many bytes each TCP read contained and how many complete messages the
// framing code got out of it, which makes split and combined reads visible.

const net = require("net");
const readline = require("readline");
const { LineDecoder, encodeFrame } = require("./src/framing");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--name"));

const HOST = positional[0] || "127.0.0.1";
const PORT = Number(positional[1]) || 5000;
const DEBUG = flag("--debug-framing");
let name = option("--name") || "";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let socket = null;
let joined = false;
let quitting = false;
let retries = 0;

function print(line) {
  readline.clearLine(process.stdout, 0);
  readline.cursorTo(process.stdout, 0);
  console.log(line);
  rl.prompt(true);
}

const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function send(payload) {
  if (socket && !socket.destroyed) socket.write(encodeFrame(payload));
}

function connect() {
  print(`Connecting to ${HOST}:${PORT} over TCP...`);
  socket = net.createConnection({ host: HOST, port: PORT });
  socket.setNoDelay(true);
  const decoder = new LineDecoder({ maxLineBytes: 64 * 1024 });

  socket.on("connect", () => {
    retries = 0;
    print(`Connected. Local socket ${socket.localAddress}:${socket.localPort} -> server ${socket.remoteAddress}:${socket.remotePort}`);
    if (name) send({ type: "join", name });
    else askName();
  });

  socket.on("data", (chunk) => {
    const lines = decoder.push(chunk);
    if (DEBUG) {
      print(`  [framing] read ${chunk.length} bytes -> ${lines.length} complete message(s), ${decoder.bufferedBytes} bytes waiting for a newline`);
    }
    for (const line of lines) {
      try {
        handle(JSON.parse(line));
      } catch {
        print(`(could not parse: ${line.slice(0, 80)})`);
      }
    }
  });

  socket.on("error", (err) => print(`Socket error: ${err.message}`));

  socket.on("close", (hadError) => {
    joined = false;
    if (quitting) {
      console.log("Disconnected. Bye!");
      process.exit(0);
    }
    const delay = Math.min(1000 * 2 ** retries, 15000);
    retries++;
    print(`Connection closed${hadError ? " with an error" : ""}. Reconnecting in ${delay / 1000}s...`);
    setTimeout(connect, delay);
  });
}

function askName() {
  rl.question("Display name: ", (answer) => {
    name = answer.trim();
    send({ type: "join", name });
  });
}

function handle(msg) {
  switch (msg.type) {
    case "ping":
      send({ type: "pong" }); // heartbeat: prove this client is still alive
      break;
    case "welcome":
      joined = true;
      name = msg.you.name;
      rl.setPrompt(`${name}> `);
      print(`Joined as ${name}. Online: ${msg.users.map((u) => u.name).join(", ")}`);
      for (const m of msg.history) handle(m);
      print("Type a message and press Enter. @ada asks the bot, /help lists commands, /quit leaves.");
      break;
    case "join_error":
      print(`Name rejected: ${msg.message}`);
      askName();
      break;
    case "message": {
      const who = msg.from.isBot ? `${msg.from.name} (bot)` : msg.from.name;
      const tag = msg.private ? " [only you]" : "";
      print(`[${time(msg.ts)}] ${who}${tag}: ${msg.text}`);
      break;
    }
    case "system":
      print(`* ${msg.text}`);
      break;
    case "renamed":
      name = msg.you.name;
      rl.setPrompt(`${name}> `);
      break;
    case "error":
      print(`! ${msg.message}`);
      break;
    case "bye":
      print(`Server closed the connection: ${msg.reason || msg.code}`);
      break;
    default:
      break; // users, typing: not shown in the terminal
  }
}

rl.on("line", (line) => {
  const text = line.trim();
  if (!text || !joined) return rl.prompt();
  if (text === "/quit") {
    quitting = true;
    socket.end(); // sends FIN: a clean TCP close
    return;
  }
  send({ type: "message", text });
  rl.prompt();
});

rl.on("SIGINT", () => {
  quitting = true;
  if (socket) socket.end();
  else process.exit(0);
});

connect();
