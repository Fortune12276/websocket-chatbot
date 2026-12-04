"use strict";

const { createChatServer } = require("./src/app");

// All settings come from environment variables, so the same code runs on a
// laptop, on EC2 and in the experiments without edits. No secrets are needed.
const PORT = Number(process.env.PORT) || 3000; // HTTP + WebSocket
// 0.0.0.0 accepts connections on every interface. On EC2 the pm2 config sets
// HOST=127.0.0.1 so only Nginx (on the same machine) can reach the web port.
const HOST = process.env.HOST || "0.0.0.0";
const TCP_PORT = Number(process.env.TCP_PORT) || 5000; // raw TCP, NDJSON framing
const TCP_HOST = process.env.TCP_HOST || "0.0.0.0";

const options = {};
if (process.env.HEARTBEAT_MS) options.heartbeatMs = Number(process.env.HEARTBEAT_MS);
if (process.env.RATE_LIMIT_MAX) options.rateLimitMax = Number(process.env.RATE_LIMIT_MAX);
if (process.env.BOT_DELAY_MS) options.botDelayMs = Number(process.env.BOT_DELAY_MS);

const chat = createChatServer(options);

chat.server.listen(PORT, HOST, () => {
  console.log(`[chat] HTTP + WebSocket listening on http://${HOST}:${PORT} (WebSocket path /ws)`);
});
chat.tcpServer.listen(TCP_PORT, TCP_HOST, () => {
  console.log(`[chat] raw TCP listening on ${TCP_HOST}:${TCP_PORT} (newline-delimited JSON)`);
});

for (const s of [chat.server, chat.tcpServer]) {
  s.on("error", (err) => {
    console.error(`[chat] could not listen: ${err.message}`);
    process.exit(1);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log(`[chat] ${signal} received, closing connections`);
    await chat.close();
    process.exit(0);
  });
}
