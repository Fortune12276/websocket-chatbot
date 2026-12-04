"use strict";

// Builds the three listening pieces and wires them to one ChatRoom:
//   - an HTTP server (Express) for the web page and /health
//   - a WebSocket server on the same HTTP port, path /ws, for browsers
//   - a raw TCP server on its own port for terminal clients (NDJSON framing)
// A browser user and a terminal user end up in the same room and can chat.

const http = require("http");
const path = require("path");
const express = require("express");
const { WebSocketServer } = require("ws");
const { ChatRoom } = require("./chat");
const { createTcpServer } = require("./tcp-server");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
const MAX_FRAME_BYTES = 4 * 1024;

function createChatServer(options = {}) {
  const room = new ChatRoom(options);

  const app = express();
  app.disable("x-powered-by");
  app.use(express.static(PUBLIC_DIR));
  app.get("/health", (req, res) => {
    res.json({
      status: "ok",
      uptimeSeconds: Math.round(process.uptime()),
      onlineUsers: room.onlineCount,
      openConnections: room.clients.size,
    });
  });

  const server = http.createServer(app);

  // maxPayload caps a single WebSocket frame at 4 KB, so nobody can push a
  // huge message into the server's memory. The TCP side has the same limit.
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: MAX_FRAME_BYTES });
  wss.on("connection", (socket, request) => {
    // Behind Nginx the TCP peer is Nginx itself, so the real client address
    // comes from the X-Forwarded-For header Nginx adds.
    const forwarded = request.headers["x-forwarded-for"];
    const address = forwarded
      ? forwarded.split(",")[0].trim()
      : `${request.socket.remoteAddress}:${request.socket.remotePort}`;
    room.handleConnection(socket, { transport: "ws", address });
  });

  const tcpServer = createTcpServer(room, { maxLineBytes: MAX_FRAME_BYTES });

  const heartbeat = setInterval(() => room.heartbeat(), options.heartbeatMs ?? 30_000);
  heartbeat.unref();

  async function close() {
    clearInterval(heartbeat);
    room.shutdown();
    await new Promise((resolve) => wss.close(() => resolve()));
    await Promise.all(
      [server, tcpServer].map(
        (s) =>
          new Promise((resolve) => {
            if (!s.listening) return resolve();
            s.close(() => resolve());
            s.closeAllConnections?.();
          }),
      ),
    );
  }

  return { app, server, wss, tcpServer, room, close };
}

module.exports = { createChatServer };
