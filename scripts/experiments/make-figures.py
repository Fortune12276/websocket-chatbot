#!/usr/bin/env python3
"""Builds annotated packet-list figures from the experiment captures.

Reads the .pcap files with tshark (the same dissector Wireshark uses), lays
the chosen packets out like Wireshark's packet list, marks the important
rows and writes PNGs to docs/experiments/fig-*.png.

  python3 scripts/experiments/make-figures.py
Needs tshark and Python Playwright with a Chromium/Chrome browser.
"""

import html
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
EXP = ROOT / "docs" / "experiments"
CHROME = "/usr/bin/google-chrome"

FIELDS = ["frame.number", "frame.time_relative", "ip.src", "ip.dst", "_ws.col.protocol", "frame.len", "_ws.col.info"]


def packets(pcap, display_filter):
    cmd = ["tshark", "-r", str(EXP / pcap), "-Y", display_filter, "-T", "fields", "-E", "separator=\t"]
    for f in FIELDS:
        cmd += ["-e", f]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    rows = []
    for line in out.strip().splitlines():
        no, t, src, dst, proto, length, info = line.split("\t")
        rows.append({"no": int(no), "t": float(t), "src": src, "dst": dst, "proto": proto, "len": length, "info": info})
    return rows


def raw(pcap, frame, field):
    cmd = ["tshark", "-r", str(EXP / pcap), "-Y", f"frame.number=={frame}", "-T", "fields", "-e", field]
    return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.strip()


CSS = """
body{margin:0;background:#fff;font-family:'Segoe UI','Liberation Sans','DejaVu Sans',Arial,sans-serif;color:#102a43}
.fig{width:1500px;padding:22px 26px 26px}
h1{font-size:22px;margin:0 0 4px} .sub{color:#627d98;font-size:14px;margin-bottom:14px}
.block{margin-bottom:16px} .block h2{font-size:15px;margin:10px 0 6px;color:#334e68}
table{border-collapse:collapse;width:100%;font-family:'DejaVu Sans Mono','Liberation Mono',monospace;font-size:13px}
th{background:#e8edf2;text-align:left;padding:5px 8px;border-bottom:1px solid #bcccdc;font-family:'Segoe UI','Liberation Sans',Arial,sans-serif;font-size:12px;color:#334e68}
td{padding:4px 8px;border-bottom:1px solid #eef2f6;white-space:nowrap}
td.info{white-space:normal}
tr.gap td{color:#9fb3c8;text-align:center;padding:2px}
tr.c-syn td{background:#e6f4ea} tr.c-fin td{background:#e8eefc} tr.c-rst td{background:#fde2e2}
tr.c-bad td{background:#fff1d6} tr.c-zero td{background:#fde2e2}
.badge{display:inline-block;min-width:20px;height:20px;line-height:20px;border-radius:10px;background:#d64545;color:#fff;
       font:700 12px 'Segoe UI',Arial,sans-serif;text-align:center;margin-right:6px}
.notes{margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px 22px;font-size:14.5px;line-height:1.45}
.note{display:flex;gap:6px} .note .badge{flex:none;margin-top:1px}
.legend{font-size:12px;color:#627d98;margin-top:10px}
"""


def table(rows, marks, classes):
    out = ["<table><tr><th style='width:46px'>No.</th><th style='width:90px'>Time (s)</th><th style='width:110px'>Source</th>"
           "<th style='width:110px'>Destination</th><th style='width:60px'>Proto</th><th style='width:50px'>Len</th><th>Info</th></tr>"]
    prev = None
    for r in rows:
        if prev is not None and r["no"] != prev + 1:
            out.append("<tr class='gap'><td colspan='7'>⋯</td></tr>")
        prev = r["no"]
        badge = f"<span class='badge'>{marks[r['no']]}</span>" if r["no"] in marks else ""
        cls = classes.get(r["no"], "")
        out.append(
            f"<tr class='{cls}'><td>{badge}{r['no']}</td><td>{r['t']:.6f}</td><td>{r['src']}</td><td>{r['dst']}</td>"
            f"<td>{r['proto']}</td><td>{r['len']}</td><td class='info'>{html.escape(r['info'])}</td></tr>"
        )
    out.append("</table>")
    return "".join(out)


def notes(items):
    return "<div class='notes'>" + "".join(
        f"<div class='note'><span class='badge'>{i}</span><div>{text}</div></div>" for i, text in items
    ) + "</div>"


def page(title, sub, body):
    return f"<html><head><style>{CSS}</style></head><body><div class='fig'><h1>{title}</h1><div class='sub'>{sub}</div>{body}</div></body></html>"


figures = {}

# ---- Experiment 1 ---------------------------------------------------------
p = "exp1-handshake.pcap"
rows = packets(p, "frame.number <= 6")
syn_seq, synack_seq = raw(p, 1, "tcp.seq_raw"), raw(p, 2, "tcp.seq_raw")
synack_ack, ack_ack = raw(p, 2, "tcp.ack_raw"), raw(p, 3, "tcp.ack_raw")
cport = raw(p, 1, "tcp.srcport")
figures["fig-exp1-handshake.png"] = page(
    "Experiment 1: TCP three-way handshake",
    f"{p} · captured on the server interface s0 · client 10.20.1.2 (namespace chat-client) → server 10.20.2.2 port 5000",
    table(rows, {1: 1, 2: 2, 3: 3, 4: 4}, {1: "c-syn", 2: "c-syn", 3: "c-syn"})
    + notes([
        (1, f"<b>SYN</b> from the client's ephemeral port <b>{cport}</b> to the server's listening port <b>5000</b>. "
            f"Initial sequence number (raw) <b>{syn_seq}</b>, shown as relative 0. Options: MSS 1460, SACK permitted, window scale ×1024."),
        (2, f"<b>SYN-ACK</b> from the server. Its own initial sequence number is <b>{synack_seq}</b>; "
            f"Ack = <b>{synack_ack}</b>, i.e. the client's ISN + 1 (the SYN uses up one sequence number)."),
        (3, f"<b>ACK</b> from the client: Ack = <b>{ack_ack}</b> (server ISN + 1). Both sides now know each other's starting sequence number; the connection is ESTABLISHED."),
        (4, "First data on the new connection: the chat client's <code>{\"type\":\"join\"...}</code> line, Len = bytes of JSON plus the terminating newline."),
    ]),
)

# ---- Experiment 2 ---------------------------------------------------------
p = "exp2-loss-client.pcap"
first_retx = packets(p, "tcp.analysis.retransmission && tcp.len > 0")
rto = [r for r in first_retx]
# the SYN retry plus the first data retransmission chain that backs off
pick = {1, 2}
dup = packets(p, "tcp.analysis.duplicate_ack")
if dup:
    pick |= {dup[0]["no"], dup[0]["no"] + 1}
chain = {}
for r in first_retx:
    seq = raw(p, r["no"], "tcp.seq")
    chain.setdefault(seq, []).append(r["no"])
longest = max(chain.values(), key=len) if chain else []
if longest:
    pick |= set(range(longest[0] - 1, longest[-1] + 1))
rows = [r for r in packets(p, "frame.number <= 400") if r["no"] in pick]
marks, classes = {}, {}
marks[2] = 1; classes[2] = "c-bad"
if dup:
    marks[dup[0]["no"]] = 2; classes[dup[0]["no"]] = "c-bad"; classes[dup[0]["no"] + 1] = "c-bad"
if longest:
    marks[longest[0]] = 3
    for n in longest:
        classes[n] = "c-bad"
    marks[longest[-1]] = 4
gaps = []
if len(longest) >= 2:
    times = [next(r["t"] for r in rows if r["no"] == n) for n in longest]
    gaps = [f"{(b - a) * 1000:.0f} ms" for a, b in zip(times, times[1:])]
summary = (EXP / "exp2-summary.txt").read_text().splitlines()
app = [l for l in summary if l.startswith("10% loss")][0]
figures["fig-exp2-retransmission.png"] = page(
    "Experiment 2: packet loss and retransmission (10% random loss each way)",
    f"{p} · captured on the client interface c0, before the lossy router · 100 chat messages, all delivered in order",
    table(rows, marks, classes)
    + notes([
        (1, "Even the <b>SYN</b> was dropped. With no SYN-ACK the client's kernel retried after its initial 1-second retransmission timeout."),
        (2, "A <b>duplicate ACK</b>: the receiver got a later segment but not the one before it, so it repeats the last in-order acknowledgment (with a SACK block naming what it did get). The missing segment follows as a retransmission/out-of-order segment."),
        (3, "A chat message that was lost and is <b>retransmitted</b> with the same sequence number. Nothing in the app resends it; the kernel does."),
        (4, "When the retransmission is lost as well, the timer doubles each time (exponential backoff): " + (", ".join(gaps) if gaps else "") + " between attempts. The message still arrives, just late."),
    ])
    + "<div class='legend'>Application view of the same run: {received} of {sent} messages delivered, all in order; round-trip time median {p50} ms, 95th percentile {p95} ms, worst {max} ms (baseline worst: {bmax} ms).</div>".format(
        **{k: v for k, v in __import__("json").loads(app.split(": ", 1)[1]).items() if k in ("received", "sent", "inOrder")},
        **__import__("json").loads(app.split(": ", 1)[1])["rttMs"],
        bmax=__import__("json").loads([l for l in summary if l.startswith("baseline")][0].split(": ", 1)[1])["rttMs"]["max"],
    ),
)

# ---- Experiment 3 ---------------------------------------------------------
p_a, p_c, p_d = "exp3a-normal.pcap", "exp3c-killed-unread.pcap", "exp3d-network-cut.pcap"
fin_rows = packets(p_a, "tcp.flags.fin==1")
fin_rows = packets(p_a, f"frame.number >= {fin_rows[0]['no']}")
rst = packets(p_c, "tcp.flags.reset==1")
victim_port = raw(p_c, rst[0]["no"], "tcp.srcport")
rst_rows = packets(p_c, f"tcp.port=={victim_port} && frame.number >= {rst[0]['no'] - 2} && frame.number <= {rst[0]['no']}")
cut_rows = packets(p_d, "frame.time_relative > 1.0")
body = (
    "<div class='block'><h2>(a) Normal disconnect: client calls socket.end()</h2>"
    + table(fin_rows, {fin_rows[0]["no"]: 1}, {r["no"]: "c-fin" for r in fin_rows})
    + "</div><div class='block'><h2>(b) Abrupt termination: process killed while over 100 KB sat unread in its receive buffer</h2>"
    + table(rst_rows, {rst[0]["no"]: 2}, {rst[0]["no"]: "c-rst"})
    + "</div><div class='block'><h2>(c) Network cut (all packets dropped in the router): no FIN, no RST</h2>"
    + table(cut_rows, {cut_rows[0]["no"]: 3, cut_rows[-1]["no"]: 4}, {r["no"]: "c-bad" for r in cut_rows})
    + "</div>"
    + notes([
        (1, "<b>FIN → FIN → ACK.</b> The client sends FIN; the server's Node socket gets 'end', sends its own FIN, and the client ACKs it. The server logged <i>leave</i> 0.5 ms later. Killing the process with no unread data looks exactly the same: the kernel closes the socket with a FIN."),
        (2, "<b>RST.</b> Closing a socket that still has unread data makes Linux reset the connection instead of closing it politely. The server's read fails with <code>ECONNRESET</code>; ChatRoom logs the error and removes the user straight away."),
        (3, "After the cut the server sends its 16-byte heartbeat <code>{\"type\":\"ping\"}</code>. No ACK can come back."),
        (4, "The kernel keeps retransmitting with doubling gaps (0.2, 0.2, 0.4, 0.8, 1.7, 3.4 s). TCP alone would keep trying for many minutes; the app's heartbeat (5 s in this test, 30 s in production) gave up after 7.4 s and freed the user."),
    ])
)
figures["fig-exp3-termination.png"] = page(
    "Experiment 3: normal disconnect vs abrupt termination",
    "captured on the server interface s0 · server 10.20.2.2:5000",
    body,
)

# ---- Experiment 4 ---------------------------------------------------------
p = "exp4-zerowindow.pcap"
full = packets(p, "tcp.analysis.window_full")
zero = packets(p, "tcp.analysis.zero_window")
start = full[0]["no"]
rows = packets(p, f"frame.number >= {start} && frame.number <= {zero[-1]['no']}")
classes = {r["no"]: "c-zero" for r in zero}
for r in full:
    classes[r["no"]] = "c-bad"
probes = [r for r in rows if "Keep-Alive" in r["info"]]
marks = {full[0]["no"]: 1, zero[0]["no"]: 2}
if probes:
    marks[probes[0]["no"]] = 3
    marks[probes[-1]["no"]] = 4
log = [l for l in (EXP / "exp4-summary.txt").read_text().splitlines() if "slow" in l]
figures["fig-exp4-zero-window.png"] = page(
    "Experiment 4: flow control, a receiver that stops reading",
    f"{p} · client 10.20.1.2 with a 4 KB receive buffer that never calls recv() · another user sends 450-byte messages every 2 ms",
    table(rows, marks, classes)
    + notes([
        (1, "The server has filled the whole window the client advertised (<b>Window Full</b>), so its kernel must stop sending."),
        (2, "The client's ACK advertises <b>Win=0</b>: its receive buffer is full because the program isn't reading. This is TCP flow control protecting the receiver."),
        (3, "The server sends <b>zero-window probes</b> (Wireshark calls them Keep-Alive because they repeat the last byte) at growing intervals; each answer still says Win=0."),
        (4, "Meanwhile new chat messages pile up in the server process. About 4.3 s after the flood began the queue for this client passed 1 MB and ChatRoom cut it off (<code>"
            + html.escape(log[0].split("Z ", 1)[1] if log else "") + "</code>). The later probes come from the kernel: the app has closed the socket, but its FIN can't be sent into a zero window, so the orphaned connection keeps probing until the kernel's own timers give up."),
    ]),
)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    pg = browser.new_page(viewport={"width": 1500, "height": 800}, device_scale_factor=1.5)
    for name, content in figures.items():
        pg.set_content(content)
        pg.locator(".fig").screenshot(path=str(EXP / name))
        print("wrote", EXP / name)
    browser.close()
