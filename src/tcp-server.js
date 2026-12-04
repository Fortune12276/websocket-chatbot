"use strict";

// Raw TCP interface to the same chat room the browsers use.
//
// A terminal client (tcp-client.js, or even netcat) connects straight to this
// port with a plain TCP socket and speaks newline-delimited JSON. Each
// connection is wrapped in a TcpConnection, which gives it the same small
// interface a `ws` WebSocket has (send, ping, close, terminate, readyState and
// "message"/"pong"/"close" events), so ChatRoom doesn't need to know which
// kind of client it is talking to.

const net = require("net");
const { EventEmitter } = require("events");
const { LineDecoder, FrameTooLargeError, encodeFrame } = require("./framing");

const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

class TcpConnection extends EventEmitter {
  constructor(socket, { maxLineBytes = 4096 } = {}) {
    super();
    this.socket = socket;
    this.readyState = OPEN;
    this.decoder = new LineDecoder({ maxLineBytes });

    // Chat messages are small. Nagle's algorithm would hold a small segment
    // back while an earlier one is unacknowledged; turning it off sends each
    // message as soon as it is written.
    socket.setNoDelay(true);

    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("end", () => {
      // The client sent FIN (a normal disconnect). Node answers with our own
      // FIN automatically because allowHalfOpen is false.
      this.readyState = CLOSING;
    });
    socket.on("close", () => {
      this.readyState = CLOSED;
      this.emit("close");
    });
    socket.on("error", (err) => this.emit("error", err));
  }

  onData(chunk) {
    let lines;
    try {
      lines = this.decoder.push(chunk);
    } catch (err) {
      if (err instanceof FrameTooLargeError) {
        this.emit("error", err);
        this.send(JSON.stringify({ type: "error", message: err.message }));
        this.socket.end();
        this.readyState = CLOSING;
        return;
      }
      throw err;
    }

    for (const line of lines) {
      if (isPong(line)) this.emit("pong");
      else this.emit("message", Buffer.from(line, "utf8"), false);
    }
  }

  // Same signature as ws: send(text). Adds the newline that ends the frame.
  send(text) {
    if (this.readyState !== OPEN) return;
    this.socket.write(encodeFrame(text));
  }

  // TCP has no built-in ping message, so the heartbeat is an
  // application-level {"type":"ping"} that the client must answer with
  // {"type":"pong"}.
  ping() {
    this.send(JSON.stringify({ type: "ping" }));
  }

  close(code = 1000, reason = "") {
    if (this.readyState !== OPEN) return;
    this.send(JSON.stringify({ type: "bye", code, reason }));
    this.readyState = CLOSING;
    this.socket.end(); // FIN after the queued data
    // If the peer never finishes the close (it stopped reading), drop it.
    setTimeout(() => this.socket.destroy(), 2000).unref();
  }

  terminate() {
    this.readyState = CLOSED;
    this.socket.destroy();
  }

  // Bytes queued in Node that the kernel hasn't accepted yet. ws exposes the
  // same idea as `bufferedAmount`, which ChatRoom uses to spot slow clients.
  get bufferedAmount() {
    return this.socket.writableLength;
  }
}

function isPong(line) {
  if (!line.includes("pong")) return false;
  try {
    return JSON.parse(line).type === "pong";
  } catch {
    return false;
  }
}

function createTcpServer(room, { maxLineBytes = 4096 } = {}) {
  return net.createServer((socket) => {
    const connection = new TcpConnection(socket, { maxLineBytes });
    room.handleConnection(connection, {
      transport: "tcp",
      address: `${socket.remoteAddress}:${socket.remotePort}`,
    });
  });
}

module.exports = { createTcpServer, TcpConnection };
