// pm2 process file. pm2 keeps the app running in the background, restarts it
// if it crashes, and starts it again when the EC2 instance reboots.
//   Start or reload:  pm2 startOrReload deploy/ecosystem.config.cjs
//   Logs:             pm2 logs websocket-chatbot

const path = require("path");

module.exports = {
  apps: [
    {
      name: "websocket-chatbot",
      script: "server.js",
      cwd: path.join(__dirname, ".."),
      env: {
        NODE_ENV: "production",
        PORT: 3000, // HTTP + WebSocket
        HOST: "127.0.0.1", // only Nginx on this machine can reach the web port
        TCP_PORT: 5000, // raw TCP for terminal clients (newline-delimited JSON)
        TCP_HOST: "0.0.0.0", // reachable from outside; open 5000/TCP in the security group
      },
      max_memory_restart: "200M",
      time: true, // timestamps in pm2 logs
    },
  ],
};
