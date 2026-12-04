# Ada Chat: a multi-user TCP chat with a bot

Ada Chat is a real-time chat room for several users at once, with a bot called Ada in the room. People can join from a web browser, which talks to the server over a WebSocket, or from a terminal client that opens a plain TCP socket to the server. Both kinds of client end up in the same room and see each other's messages straight away.

It was built for the Data Communication and Networking assignment on the TCP/IP transport layer, so the repository also contains the packet captures, test scripts and measurements for the four TCP experiments and the TCP vs UDP comparison.

The server is Node.js. It's deployed on an AWS EC2 instance, with Nginx in front for the web side.

**Live deployment** (fill in after deploying):
- Browser: `http://<ec2-public-ip>`
- Terminal: `node tcp-client.js <ec2-public-ip> 5000`

![Two users chatting with Ada](docs/screenshots/02-favour-view.png)

## Features

- Group chat for any number of users, with usernames (2 to 20 characters, duplicates get a number added)
- Two ways in, one room: browsers use WebSockets on port 80; the terminal client uses raw TCP on port 5000 with newline-delimited JSON
- Explicit message framing on the raw TCP side: `LineDecoder` rebuilds messages that arrive split across several TCP reads or several to one read, including multi-byte UTF-8 characters cut in half
- Ada, a rule-based bot. `@ada` questions get a public answer; slash commands like `/help` get a private one. She explains TCP, UDP, ports, sockets and handshakes, does arithmetic and tells jokes
- Join and leave notices, a live list of who's online, typing notices in the browser, and the last 50 messages for anyone who joins late
- Clean disconnects, crashed clients and dead network links are all handled: FIN and RST close the user straight away, and a 30-second ping/pong heartbeat removes clients that vanish without either
- Input checks on everything: valid JSON objects only, known message types, messages up to 500 characters, frames up to 4 KB, at most 8 messages per 5 seconds per user
- A client that stops reading is disconnected once 1 MB is queued for it, so one stuck user can't eat the server's memory
- Server logs for every connect, join, rejected message, leave, timeout and error, with the client's IP address and port
- 40 automated tests, including split and combined TCP reads and three clients with one reconnecting

## How it works

![Application architecture](docs/app-architecture.png)

The browser loads the page over HTTP, then `client.js` opens a WebSocket to `/ws`. That request starts as HTTP with an `Upgrade: websocket` header; the server answers `101 Switching Protocols`, and from then on the same TCP connection carries WebSocket frames in both directions. The `ws` library does the WebSocket framing.

The terminal client skips HTTP and WebSockets completely. It opens a TCP connection to port 5000 and writes one JSON object per line. TCP is a byte stream, so the server can't assume one `data` event is one message. `src/framing.js` keeps the bytes that haven't reached a newline yet and only hands complete lines to the chat code. Newlines inside a chat message don't break this, because `JSON.stringify` writes them as the two characters `\n`.

Each connection, of either kind, is handed to the `ChatRoom` in `src/chat.js` through the same small interface (`send`, `ping`, `close`, `terminate`, and `message`/`pong`/`close` events). `ChatRoom` checks the message, then either broadcasts it to everyone or, for slash commands, unicasts a reply to the sender. If the message mentions `@ada`, the bot works out an answer and the server broadcasts it.

![Cloud deployment](docs/architecture.png)

On EC2, Nginx listens on port 80 and forwards web traffic to the Node app on `127.0.0.1:3000`. The raw TCP port 5000 is served by the Node app directly. The security group opens 80 and 5000 to everyone and 22 only to my IP; port 3000 stays closed, and the app binds it to the loopback address anyway.

## Project layout

```
websocket-chatbot/
├── server.js                  entry point: reads settings from env vars, starts both servers
├── tcp-client.js              terminal chat client (raw TCP, NDJSON)
├── src/
│   ├── app.js                 HTTP + WebSocket server and raw TCP server around one ChatRoom
│   ├── tcp-server.js          net.Server and the TcpConnection adapter
│   ├── framing.js             LineDecoder / encodeFrame: newline-delimited JSON framing
│   ├── chat.js                ChatRoom: users, broadcast/unicast, history, rate limit, heartbeat, logs
│   ├── protocol.js            validates every message a client sends
│   ├── bot.js                 Ada's rules, answers and slash commands
│   └── calc.js                safe arithmetic parser (no eval)
├── public/                    browser client: index.html, style.css, client.js
├── test/                      40 tests: framing, bot, WebSocket server, raw TCP server
├── scripts/
│   ├── framing-demo.js        live demo: split, combined and malformed messages over TCP
│   ├── experiments/           namespace test network, the four TCP experiments, figure builder
│   └── udp-compare/           separate UDP and TCP sender/receiver for the comparison
├── deploy/                    EC2 setup script, Nginx config, pm2 config
└── docs/
    ├── app-architecture.png   application architecture diagram
    ├── architecture.png       cloud deployment diagram (sources in docs/diagrams/)
    ├── connection-lifecycle.png
    ├── experiments/           .pcap captures, summaries and annotated figures for experiments 1 to 4
    ├── udp-vs-tcp/            raw results.csv, summary table and TCP captures
    └── screenshots/
```

## Running it locally

You need Node.js 20 or newer (22 LTS recommended) and git.

```bash
git clone https://github.com/Fortune12276/websocket-chatbot.git
cd websocket-chatbot
npm install
npm start
```

The server prints the two ports it listens on:

```
[chat] HTTP + WebSocket listening on http://0.0.0.0:3000 (WebSocket path /ws)
[chat] raw TCP listening on 0.0.0.0:5000 (newline-delimited JSON)
```

- Browser: open <http://localhost:3000>, pick a name and join. A second tab or a private window gives you a second user.
- Terminal: in another terminal run `node tcp-client.js 127.0.0.1 5000 --name Tobi`. Type a message and press Enter; `/quit` leaves with a clean TCP close.
- Add `--debug-framing` to the terminal client to see how many bytes each TCP read held and how many complete messages came out of it.
- `node scripts/framing-demo.js` sends a message in three pieces, two messages in one write, a UTF-8 character cut in half and a malformed line, so you can watch the server cope with each.

You can even chat with plain netcat: `nc 127.0.0.1 5000`, then type `{"type":"join","name":"Nc"}` and press Enter.

### Settings

Everything comes from environment variables. There are no passwords, keys or other secrets in this project.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | TCP port for HTTP and WebSocket |
| `HOST` | `0.0.0.0` | Address the web port binds to. On EC2 it's `127.0.0.1`, so only Nginx can reach it |
| `TCP_PORT` | `5000` | TCP port for terminal clients |
| `TCP_HOST` | `0.0.0.0` | Address the raw TCP port binds to |
| `HEARTBEAT_MS` | `30000` | How often the server pings every client |
| `RATE_LIMIT_MAX` | `8` | Messages allowed per user per 5 seconds (raised only for the experiments) |
| `BOT_TIMEZONE` | `Africa/Lagos` | Time zone Ada uses for `/time` |

### Changing the listening port

Locally: `TCP_PORT=6000 PORT=8080 npm start`, then `node tcp-client.js 127.0.0.1 6000`.

On EC2: change `TCP_PORT` in `deploy/ecosystem.config.cjs`, run `pm2 restart deploy/ecosystem.config.cjs --update-env`, and add an inbound rule for the new port in the security group (remove the old one). If you change the web port, change `proxy_pass` in the Nginx config to match and reload Nginx.

## Testing

```bash
npm test
```

40 tests run with Node's built-in test runner:

- **framing:** one message split across three reads, byte-by-byte delivery, two messages in one read, a read that ends one message and starts the next, a UTF-8 character split between reads, newlines inside text, CRLF, oversized lines
- **raw TCP server:** a terminal user and a browser user in the same room, split writes and combined writes end to end, malformed input answered with an error while the connection keeps working, oversized lines closing the connection, a normal FIN disconnect, the heartbeat removing a client that ignores pings, the slow-client guard
- **three clients with a reconnect:** two browser users keep chatting while a terminal user's connection is destroyed; she reconnects on a new connection and gets the messages she missed
- **WebSocket server:** joining, broadcasting, typing notices, public and private bot replies, reply order, duplicate names, bad input, 4 KB frame limit, leaving, history, rate limiting, `/nick`, heartbeat
- **bot and calculator:** answers, maths, commands

GitHub Actions runs the same tests on every push.

## Message protocol

Every message is a JSON object with a `type` field. Browsers send each one as a WebSocket text frame. Terminal clients send each one as a single line ending in `\n` (newline-delimited JSON).

From client to server:

| type | fields | meaning |
|---|---|---|
| `join` | `name` | join the room with this display name |
| `message` | `text` | chat message, or a command if it starts with `/` |
| `typing` | `isTyping` | started or stopped typing (browser only) |
| `pong` | | answer to a server `ping` (raw TCP only; WebSockets have built-in ping/pong frames) |

From server to client:

| type | fields | meaning |
|---|---|---|
| `welcome` | `you`, `users`, `history`, `maxLength` | join accepted |
| `join_error` | `message` | name rejected, try another |
| `message` | `id`, `from`, `text`, `ts`, `private?` | chat message from a user or from Ada |
| `system` | `id`, `text`, `ts` | someone joined, left or changed name |
| `users` | `users` | updated list of who's online |
| `typing` | `user`, `isTyping` | someone started or stopped typing |
| `renamed` | `you` | your `/nick` worked |
| `error` | `message` | your last message was rejected (the connection stays open) |
| `ping` | | heartbeat check (raw TCP only); reply with `pong` |
| `bye` | `code`, `reason` | the server is closing the connection |

Example exchange on the raw TCP port, one line per message:

```
→ {"type":"join","name":"Chioma"}
← {"type":"welcome","you":{"id":"3f1c9a2b","name":"Chioma","isBot":false},"users":[...],"history":[...],"maxLength":500}
→ {"type":"message","text":"@ada what is a port?"}
← {"type":"message","id":"...","from":{"id":"3f1c9a2b","name":"Chioma","isBot":false},"text":"@ada what is a port?","ts":1764373484000}
← {"type":"message","id":"...","from":{"id":"bot","name":"Ada","isBot":true},"text":"A port is a 16-bit number...","ts":1764373484600}
```

## TCP experiments and the UDP comparison

Everything needed to repeat the four TCP investigations and the TCP vs UDP comparison is in `scripts/`. The results from my runs are in `docs/experiments/` and `docs/udp-vs-tcp/`.

The scripts build a small private network on one Linux machine out of network namespaces: a client namespace (10.20.1.2), a router namespace in the middle, and the server on the host (10.20.2.2). Packet loss and rate limits are applied inside the router, so nothing touches a real network. Run them only on a machine you own.

```bash
sudo apt-get install -y tcpdump tshark iptables iproute2 ethtool
sudo bash scripts/experiments/run-experiments.sh     # experiments 1-4, ~2 minutes
python3 scripts/experiments/make-figures.py          # annotated figures from the captures
sudo bash scripts/udp-compare/run-comparison.sh      # 100 numbered messages x 3 conditions x 3 runs
```

| Experiment | What it does | Output |
|---|---|---|
| 1. Connection establishment | captures SYN, SYN-ACK, ACK with IPs, ports and sequence numbers | `exp1-handshake.pcap`, `exp1-summary.txt`, `fig-exp1-handshake.png` |
| 2. Loss and retransmission | 100 chat messages with 10% random loss each way | `exp2-*.pcap`, `exp2-summary.txt`, `fig-exp2-retransmission.png` |
| 3. Termination | normal close, killed process, killed with unread data (RST), network cut | `exp3*.pcap`, `exp3-summary.txt`, `fig-exp3-termination.png` |
| 4. Flow control and performance | RTT and throughput with and without a 1 Mbit/s limit; a reader that stops reading (zero window) | `exp4-*.pcap`, `exp4-summary.txt`, `fig-exp4-zero-window.png` |
| TCP vs UDP | 100 numbered messages, no loss / 5% / 20% loss | `docs/udp-vs-tcp/results.csv`, `summary-table.md` |

Packet loss uses the iptables `statistic` match because the test machine's kernel had no `netem` module. On a normal Ubuntu install `tc qdisc add dev r1 root netem loss 10%` inside the router namespace does the same job.

To capture against the deployed server instead, run Wireshark on your laptop with the filter `tcp.port == 5000` (or `tcp.port == 80`) and connect with the terminal client or a browser.

## Deploying to AWS EC2

This takes about 15 minutes.

### 0. Check costs and set a budget alert first

1. In **Billing and Cost Management → Budgets**, choose **Create budget → Use a template → Zero spend budget** and enter your email. You get an email as soon as anything costs money.
2. AWS counts credits as negative cost by default, so a zero-spend budget can stay quiet while credits are being used up. Also create a **Monthly cost budget** of, say, $5, and turn off **Include credits** in its advanced options.
3. Use an instance type marked **Free tier eligible** (`t3.micro`).

### 1. Launch an instance

1. Open **EC2 → Launch instance**. Name it `websocket-chatbot`.
2. Choose **Ubuntu Server 24.04 LTS** and **t3.micro**.
3. Create a key pair (`.pem`) and keep the file safe. Never commit it.
4. Under **Network settings → Edit**, set the security group's inbound rules:

| Type | Port | Source | Why |
|---|---|---|---|
| SSH | 22 | My IP | administration only |
| HTTP | 80 | 0.0.0.0/0 | browser clients |
| Custom TCP | 5000 | 0.0.0.0/0 | terminal clients |

5. Launch, wait for **Running**, and copy the **Public IPv4 address**.

### 2. Connect and deploy

```bash
chmod 400 chatbot-key.pem
ssh -i chatbot-key.pem ubuntu@<public-ip>

git clone https://github.com/Fortune12276/websocket-chatbot.git
cd websocket-chatbot
bash deploy/ec2-setup.sh
```

PowerShell on Windows 10/11 has `ssh` built in; **Connect → EC2 Instance Connect** in the console also works.

The script installs Node.js 22, Nginx and pm2, installs the dependencies, starts the app with pm2 (and registers it to start again after a reboot), installs the Nginx config, and checks `/health` through both Node and Nginx and that port 5000 answers. It prints both connection details at the end.

### 3. Connect as users

- Browser: `http://<public-ip>` (health check: `http://<public-ip>/health`)
- Terminal, from your laptop: `node tcp-client.js <public-ip> 5000 --name Tobi` (needs Node.js and this repo; or `nc <public-ip> 5000`)

### Start, restart, stop, update

```bash
pm2 status                                   # is it running?
pm2 logs websocket-chatbot                   # connect/join/leave/error lines with client IP:port
pm2 restart websocket-chatbot                # restart
pm2 stop websocket-chatbot                   # stop the app (instance keeps running)
cd ~/websocket-chatbot && git pull && bash deploy/ec2-setup.sh   # deploy a new version
sudo nginx -t && sudo systemctl reload nginx # after editing the Nginx config
```

pm2 keeps log files in `~/.pm2/logs/`. Stopping and starting the instance gives it a new public IP; attach an Elastic IP if the address must stay the same (it is charged while the instance is stopped).

### Clean up when the assignment is done

1. **EC2 → Instances → Terminate** the instance. Its root volume is deleted with it.
2. Release any Elastic IP you allocated.
3. Delete the security group and the key pair if you don't need them.
4. Check **Billing → Bills** the next day that nothing is still running.

### Cost estimate

Running 24 hours a day in eu-west-1 (Ireland), on-demand prices:

| Item | Price | Per 30 days |
|---|---|---|
| t3.micro instance | about $0.0114 per hour | about $8.30 |
| Public IPv4 address | $0.005 per hour | about $3.60 |
| 8 GB gp3 disk | about $0.09 per GB-month | about $0.70 |
| Data out | small chat traffic, well under the free allowance | about $0 |
| **Total** | | **about $12.60 a month**, or about $3 for one week |

On an account created after July 15, 2025 this comes out of the free-tier credits ($100 at sign-up, up to $100 more), so it costs nothing as long as the credits last. Free-plan accounts expire after six months or when the credits run out.

### TLS

The deployment does not use TLS: the web side is plain HTTP and `ws://`, and port 5000 is plain TCP. Anyone on the network path could read the messages. That's acceptable for a class demo with made-up chat content, but it is a real limitation. A free trusted certificate normally needs a domain name, and this deployment only has an EC2 IP address. With a domain, `sudo certbot --nginx -d chat.example.com` adds HTTPS to Nginx and `client.js` switches to `wss://` by itself. The raw TCP port would need its own TLS layer (Node's `tls` module) and a matching client.

## Deploying to Azure App Service (alternative)

App Service only exposes HTTP and HTTPS, so on Azure only the browser side works; the raw TCP port needs an Azure VM instead (same steps as EC2, with a network security group in place of the AWS security group).

1. Sign up for **Azure for Students** with your school email.
2. Create a **Web App**: Publish **Code**, Runtime **Node 22 LTS**, OS **Linux**, plan **B1**.
3. In **Deployment Center**, connect GitHub and pick this repo.
4. In **Configuration → General settings**, make sure **Web sockets** is **On**.
5. Open `https://<app-name>.azurewebsites.net`.

## Troubleshooting a failed connection

| Symptom | Likely cause | How to check |
|---|---|---|
| `ECONNREFUSED` / "connection refused" straight away | the packet reached the machine but nothing listens on that port (app down, wrong port) | on the server: `ss -ltnp \| grep -E '3000\|5000\|:80'`, `pm2 status` |
| Connection hangs, then times out | a firewall dropped the SYN (security group rule missing) or the IP is wrong | `nc -vz <ip> 5000` from your laptop; on the server `sudo tcpdump -ni any tcp port 5000` shows whether SYNs arrive |
| Page loads but the status says "Disconnected" | WebSocket handshake failing at Nginx | check the `/ws` block passes `Upgrade` and `Connection`; without them Express answers `404` instead of `101` |
| 502 Bad Gateway | Nginx is up, Node isn't | `pm2 logs websocket-chatbot` |
| A user stays in the list after their Wi-Fi dropped | no FIN or RST ever arrived | expected: the heartbeat removes them within 30 to 60 seconds |

## Recording the demo

1. Show the address bar with the EC2 public IP, then `/health`.
2. Open the app in two browser windows and join a terminal client to `<ip>:5000`: three users.
3. Send messages in every direction. Ask `@ada TCP vs UDP` and show it in all three. Type `/help` in one window and show the others don't see it.
4. Run the terminal client with `--debug-framing` to show reads and messages, or run `scripts/framing-demo.js` against the server.
5. Close the terminal client with `/quit` (FIN, "left the chat" appears at once), then reconnect it and show it receives the recent history.
6. Open DevTools → Network → WS to show the `101 Switching Protocols` status and the JSON frames.
7. SSH in and run `pm2 logs websocket-chatbot` to show connect, join and leave lines with client IP addresses and ports.

## Author

Eze Favour Somtochukwu, Department of Computer Science, Veritas University, Abuja.
