# Test log

Automated tests: `npm test`, 40 of 40 passing (full output in `test-output.txt`).
Manual and lab tests: run on 28 to 29 November 2026 on a Linux test machine (Node.js 22).
Cloud tests: to be filled in from the live EC2 deployment.

| ID | Area | Test | How | Expected | Actual | Result |
|---|---|---|---|---|---|---|
| T01 | Simultaneous users | Two browser users exchange messages | automated (server.test.js) and manual, two browser windows | each sees the other's messages instantly | as expected | Pass |
| T02 | Simultaneous users | Three users at once: two browsers and one phone-sized window | manual (Favour, Tobi, Chioma) | all three see messages, joins and the user list | as expected (screenshots 02 to 05) | Pass |
| T03 | Simultaneous users | Browser user and terminal (raw TCP) user in the same room | automated (tcp.test.js) and manual with tcp-client.js | messages cross between WebSocket and TCP clients | as expected | Pass |
| T04 | Reconnect | Three clients; the terminal client's socket is destroyed, the other two keep chatting, then it reconnects | automated (tcp.test.js) | others see "left the chat", keep chatting; reconnected user gets the missed messages in history | as expected | Pass |
| T05 | Reconnect | Browser auto-reconnect after the server restarts | scripted browser: stop and start the server with a tab open | status shows "Retrying", then reconnects and rejoins with the same name | "Disconnected. Retrying in 2s…", then "Reconnected to the server" | Pass |
| T05b | Reconnect | Terminal client auto-reconnect after the server restarts | tcp-client.js running while the server is stopped and started | server's "bye" shown; client retries after 1 s and 2 s, then rejoins | rejoined on a new connection (local port 60324 before, 49476 after) | Pass |
| T06 | Disconnect | Clean close (FIN) from a terminal client | automated, and experiment 3a capture | user removed at once, others told | removed 0.5 ms after FIN | Pass |
| T07 | Disconnect | Client process killed (SIGKILL) | experiment 3b | kernel closes with FIN; user removed at once | FIN seen; removed at once | Pass |
| T08 | Disconnect | Client killed with unread data | experiment 3c | RST; server logs ECONNRESET and removes user | as expected | Pass |
| T09 | Disconnect | Network cut, no FIN or RST | experiment 3d (heartbeat 5 s) | heartbeat removes the user within 2 intervals | removed 7.4 s after the cut | Pass |
| T10 | Disconnect | Client ignores pings | automated (both transports) | connection terminated by heartbeat | as expected | Pass |
| T11 | Framing | One message split across three TCP writes | automated; scripts/framing-demo.js | one whole message arrives | as expected | Pass |
| T12 | Framing | One message written one byte at a time | automated | exactly one message | as expected | Pass |
| T13 | Framing | Two messages combined in one TCP write | automated; framing-demo.js | two messages, in order | as expected | Pass |
| T14 | Framing | UTF-8 character (₦) cut between two writes | automated; framing-demo.js | text rebuilt correctly | "₦500" intact | Pass |
| T15 | Framing | Newline inside message text | automated | still one message (JSON escapes it) | as expected | Pass |
| T16 | Malformed input | Non-JSON line over TCP | automated; framing-demo.js | error reply, logged, connection stays open | as expected; server log shows "reject" line | Pass |
| T17 | Malformed input | Message before joining, unknown type, missing text | automated | error reply for each, no crash | as expected | Pass |
| T18 | Malformed input | Reserved name "Ada", name with symbols, duplicate name | automated | rejected / rejected / renamed "favour 2" | as expected | Pass |
| T19 | Malformed input | Message over 500 characters | automated | error reply | as expected | Pass |
| T20 | Malformed input | WebSocket frame over 4 KB; TCP line over 4 KB | automated | WebSocket closed with 1009; TCP error then close | as expected | Pass |
| T21 | Abuse | 4 messages with the limit set to 3 per 5 s | automated | 4th rejected | as expected | Pass |
| T22 | Abuse | Client stops reading while the room is busy | automated (fake socket) and experiment 4 | disconnected once 1 MB is queued | disconnected after 4.3 s at 1,048,892 bytes | Pass |
| T23 | Bot | @ada questions, maths, commands, privacy of command replies | automated | public answer to all, private reply only to sender, replies in question order | as expected | Pass |
| T24 | Proxy | WebSocket through Nginx with the deploy config | manual on test machine | 101 Switching Protocols, bot answers | as expected | Pass |
| T25 | Proxy | Nginx without Upgrade/Connection headers | manual (negative test) | handshake fails | 404 Not Found | Pass (failure reproduced) |
| T26 | Deployment script | deploy/ec2-setup.sh on a clean Ubuntu copy, run twice | manual (systemd stubbed) | app on 127.0.0.1:3000, Nginx on 80, TCP on 5000, second run reloads | as expected | Pass |
| C01 | Cloud access | Browser at http://&lt;ec2-ip&gt; from two devices | fill in after deploying | both users chat | | |
| C02 | Cloud access | Terminal client to &lt;ec2-ip&gt;:5000 from a laptop | fill in after deploying | joins and chats with browser users | | |
| C03 | Cloud access | /health through the public IP | fill in after deploying | {"status":"ok",...} | | |
| C04 | Cloud access | Port 3000 from outside | `nc -vz <ec2-ip> 3000` | times out (blocked by security group) | | |
| C05 | Cloud access | Disconnect and reconnect a client on the live server | fill in after deploying | "left", then "joined" with history | | |
