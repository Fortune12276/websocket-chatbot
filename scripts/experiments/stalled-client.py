#!/usr/bin/env python3
"""A chat client that joins and then never calls recv().

Used for two experiments:
  * flow control: with nothing reading, the kernel receive buffer fills, the
    client advertises a TCP window of 0, and the server has to stop sending
  * abrupt termination: with unread data still in the receive buffer, killing
    the process makes the kernel send RST instead of FIN

  python3 stalled-client.py HOST PORT NAME [--rcvbuf BYTES] [--kill-after SECONDS]
"""

import json
import os
import signal
import socket
import sys
import time

host, port, name = sys.argv[1], int(sys.argv[2]), sys.argv[3]
args = sys.argv[4:]
rcvbuf = int(args[args.index("--rcvbuf") + 1]) if "--rcvbuf" in args else None
kill_after = float(args[args.index("--kill-after") + 1]) if "--kill-after" in args else None

sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
if rcvbuf:
    # Must be set before connect() so the window advertised in the SYN uses it.
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, rcvbuf)
sock.connect((host, port))
local = "%s:%d" % sock.getsockname()
sock.sendall((json.dumps({"type": "join", "name": name}) + "\n").encode())
print(json.dumps({"name": name, "local": local, "rcvbuf": sock.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF)}), flush=True)

# From here on nothing is ever read. Pings from the server go unanswered too.
if kill_after is not None:
    time.sleep(kill_after)
    os.kill(os.getpid(), signal.SIGKILL)
while True:
    time.sleep(3600)
