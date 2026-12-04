#!/usr/bin/env bash
# Runs the four compulsory TCP investigations on the private namespace lab
# (scripts/experiments/lab.sh) and saves packet captures plus text summaries
# to docs/experiments/.
#
#   sudo bash scripts/experiments/run-experiments.sh
#
# Needs: Linux, root, node, tcpdump, tshark, iptables, tc (iproute2), ethtool.
# Only run this on a machine you own: it creates network namespaces and drops
# or rate-limits packets inside them.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/docs/experiments"
LAB="bash $ROOT/scripts/experiments/lab.sh"
PROBE="node $ROOT/scripts/experiments/probe-client.js --host 10.20.2.2 --port 5000"
STALLED_CLIENT="python3 $ROOT/scripts/experiments/stalled-client.py 10.20.2.2 5000"
IN_CLIENT="ip netns exec chat-client"
SERVER_PID=""
mkdir -p "$OUT"

log() { echo -e "\n=== $*"; }

start_server() {
  stop_server
  env PORT=3000 TCP_PORT=5000 RATE_LIMIT_MAX=1000000 BOT_DELAY_MS=0 "$@" \
    node "$ROOT/server.js" >>"$OUT/server.log" 2>&1 &
  SERVER_PID=$!
  sleep 1
}
stop_server() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  SERVER_PID=""
}

CAP_PIDS=()
cap_start() { # name  where(server|client)
  local file="$OUT/$1.pcap"
  if [[ "$2" == client ]]; then
    $IN_CLIENT tcpdump -i c0 --immediate-mode -U -w "$file" "tcp port 5000" >/dev/null 2>&1 &
  else
    tcpdump -i s0 --immediate-mode -U -w "$file" "tcp port 5000" >/dev/null 2>&1 &
  fi
  CAP_PIDS+=($!)
  sleep 0.7
}
cap_stop() {
  sleep 1.2
  for p in "${CAP_PIDS[@]}"; do kill -INT "$p" 2>/dev/null || true; done
  for p in "${CAP_PIDS[@]}"; do wait "$p" 2>/dev/null || true; done
  CAP_PIDS=()
}

FIELDS=(-T fields -E header=y -E separator=$'\t' -e frame.number -e frame.time_relative -e ip.src -e tcp.srcport -e ip.dst -e tcp.dstport -e tcp.flags.str -e tcp.seq -e tcp.ack -e tcp.len -e tcp.window_size -e _ws.expert.message)

trap 'cap_stop; stop_server; $LAB clear >/dev/null 2>&1 || true' EXIT
export TZ=Africa/Lagos

$LAB down >/dev/null 2>&1 || true
$LAB up
: >"$OUT/server.log"

########################################################################
log "Experiment 1: connection establishment"
start_server
cap_start exp1-handshake server
$IN_CLIENT $PROBE --name Favour --rtt 3 --interval 200 --end normal >"$OUT/exp1-probe.json"
cap_stop
{
  echo "# Experiment 1: three-way handshake (capture point: server interface s0)"
  echo "## First three packets, relative sequence numbers"
  tshark -r "$OUT/exp1-handshake.pcap" -c 3 "${FIELDS[@]}"
  echo
  echo "## Same packets with raw (absolute) sequence/acknowledgment numbers and SYN options"
  tshark -r "$OUT/exp1-handshake.pcap" -c 3 -T fields -E header=y -E separator=$'\t' \
    -e frame.number -e tcp.flags.str -e tcp.seq_raw -e tcp.ack_raw -e tcp.options.mss_val \
    -e tcp.options.wscale.shift -e tcp.options.sack_perm -e tcp.window_size_value
  echo
  echo "## Whole conversation"
  tshark -r "$OUT/exp1-handshake.pcap" "${FIELDS[@]}"
} >"$OUT/exp1-summary.txt"
cat "$OUT/exp1-summary.txt" | head -12

########################################################################
log "Experiment 2: packet loss and retransmission"
cap_start exp2-baseline client
$IN_CLIENT $PROBE --name Baseline --rtt 100 --interval 50 --end normal >"$OUT/exp2-baseline-probe.json"
cap_stop
$LAB loss 10
cap_start exp2-loss-client client
cap_start exp2-loss-server server
$IN_CLIENT $PROBE --name Lossy --rtt 100 --interval 50 --wait 30000 --end normal >"$OUT/exp2-loss-probe.json"
cap_stop
$LAB clear
count() { tshark -r "$1" -Y "$2" 2>/dev/null | wc -l; }
{
  echo "# Experiment 2: 100 chat messages with 10% random packet loss in each direction (iptables statistic in the router)"
  echo
  echo "## Application result"
  echo "baseline: $(cat "$OUT/exp2-baseline-probe.json")"
  echo "10% loss: $(cat "$OUT/exp2-loss-probe.json")"
  echo
  echo "## TCP analysis of the client-side capture (c0)"
  for f in exp2-baseline exp2-loss-client; do
    echo "$f: packets=$(count "$OUT/$f.pcap" "tcp") retransmissions=$(count "$OUT/$f.pcap" "tcp.analysis.retransmission") fast_retransmissions=$(count "$OUT/$f.pcap" "tcp.analysis.fast_retransmission") duplicate_acks=$(count "$OUT/$f.pcap" "tcp.analysis.duplicate_ack") out_of_order=$(count "$OUT/$f.pcap" "tcp.analysis.out_of_order") sack_blocks=$(count "$OUT/$f.pcap" "tcp.options.sack_le")"
  done
  echo "exp2-loss-server: lost_segment_markers=$(count "$OUT/exp2-loss-server.pcap" "tcp.analysis.lost_segment") retransmissions_seen_at_server=$(count "$OUT/exp2-loss-server.pcap" "tcp.analysis.retransmission")"
  echo
  echo "## First retransmissions in the client-side capture"
  tshark -r "$OUT/exp2-loss-client.pcap" -Y "tcp.analysis.retransmission || tcp.analysis.duplicate_ack || tcp.analysis.out_of_order" "${FIELDS[@]}" | head -21
} >"$OUT/exp2-summary.txt"
sed -n '1,12p' "$OUT/exp2-summary.txt"

########################################################################
log "Experiment 3: connection termination"
cap_start exp3a-normal server
$IN_CLIENT $PROBE --name NormalExit --end normal --hold 500 >/dev/null
cap_stop

cap_start exp3b-killed server
$IN_CLIENT $PROBE --name KilledProcess --end kill --hold 500 >/dev/null || true
cap_stop

cap_start exp3c-killed-unread server
# This client never reads. Over 100 KB of chat arrives for it, then it is killed
# with data still unread in its kernel receive buffer.
$IN_CLIENT $STALLED_CLIENT KilledUnread --kill-after 2.5 >/dev/null &
VICTIM=$!
sleep 0.8
$IN_CLIENT $PROBE --name Talker --flood 200 --size 450 --hold 300 --end normal >/dev/null
wait $VICTIM 2>/dev/null || true
cap_stop

start_server HEARTBEAT_MS=5000
cap_start exp3d-network-cut server
$IN_CLIENT $PROBE --name CableCut --end hang >/dev/null &
VICTIM=$!
sleep 1
CUT_AT=$(date +%s.%N)
$LAB cut
echo "network cut at $(date -d @"$CUT_AT" +%T.%N | cut -c1-12)" >>"$OUT/server.log"
sleep 14
$LAB clear
cap_stop
kill $VICTIM 2>/dev/null || true
{
  echo "# Experiment 3: normal disconnect vs abrupt termination (capture point: server interface s0)"
  for f in exp3a-normal exp3b-killed exp3c-killed-unread; do
    echo
    echo "## $f: every FIN or RST packet, plus the last packet"
    tshark -r "$OUT/$f.pcap" -Y "tcp.flags.fin==1 || tcp.flags.reset==1" "${FIELDS[@]}"
    tshark -r "$OUT/$f.pcap" "${FIELDS[@]}" | tail -1
  done
  echo
  echo "## exp3d-network-cut: everything after the last successful exchange (cut happens ~1 s into the capture)"
  tshark -r "$OUT/exp3d-network-cut.pcap" -Y "frame.time_relative > 1.0" "${FIELDS[@]}"
  echo
  echo "## Server log lines for these clients"
  grep -E "NormalExit|KilledProcess|KilledUnread|CableCut|network cut" "$OUT/server.log"
} >"$OUT/exp3-summary.txt"
grep -A3 "Server log" "$OUT/exp3-summary.txt" | head

########################################################################
log "Experiment 4: flow control and performance"
start_server
for cond in baseline ratelimit; do
  if [[ $cond == ratelimit ]]; then $LAB rate 1mbit; fi
  cap_start "exp4-$cond" server
  $IN_CLIENT $PROBE --name "Rtt-$cond" --rtt 200 --interval 20 --end normal >"$OUT/exp4-$cond-rtt.json"
  $IN_CLIENT $PROBE --name "Bulk-$cond" --bulk 2000 --size 400 --end normal >"$OUT/exp4-$cond-bulk.json"
  cap_stop
  $LAB clear
done

# Receive window under pressure: a client with a 4 KB receive buffer that
# never reads, while another client sends a steady stream to the room.
start_server HEARTBEAT_MS=600000
cap_start exp4-zerowindow server
$IN_CLIENT $STALLED_CLIENT Stalled --rcvbuf 4096 >"$OUT/exp4-stalled.json" &
STALLED=$!
sleep 1
# Paced at one message every 2 ms (~250 KB/s), slow enough that a reading
# client would keep up, so any build-up is caused by the stalled reader.
node "$ROOT/scripts/experiments/probe-client.js" --host 127.0.0.1 --port 5000 --name Flooder --flood 4000 --interval 2 --size 450 --hold 2000 --end normal >/dev/null
sleep 1
cap_stop
kill $STALLED 2>/dev/null || true
{
  echo "# Experiment 4: latency, throughput and receive window (capture point: server interface s0)"
  for cond in baseline ratelimit; do
    echo
    echo "## $cond"
    echo "rtt:  $(cat "$OUT/exp4-$cond-rtt.json")"
    echo "bulk: $(cat "$OUT/exp4-$cond-bulk.json")"
    echo "client advertised window (bytes, scaled): $(tshark -r "$OUT/exp4-$cond.pcap" -Y "ip.src==10.20.1.2 && tcp.flags.syn==0" -T fields -e tcp.window_size | sort -n | awk 'NR==1{min=$1} {a[NR]=$1} END{print "min="min" median="a[int(NR/2)+1]" max="a[NR]}')"
  done
  echo
  echo "## zero-window run (client with SO_RCVBUF 4096 that never reads; flooder sends 4000 x 450-byte messages, one every 2 ms)"
  echo "zero_window=$(count "$OUT/exp4-zerowindow.pcap" "tcp.analysis.zero_window") zero_window_probes=$(count "$OUT/exp4-zerowindow.pcap" "tcp.analysis.zero_window_probe") window_full=$(count "$OUT/exp4-zerowindow.pcap" "tcp.analysis.window_full") window_updates=$(count "$OUT/exp4-zerowindow.pcap" "tcp.analysis.window_update")"
  echo
  echo "## Window advertised by the stalled client over time (every 10th of its ACKs, then the last 5)"
  tshark -r "$OUT/exp4-zerowindow.pcap" -Y "ip.src==10.20.1.2" -T fields -e frame.time_relative -e tcp.window_size -e _ws.expert.message | awk 'NR%10==1'
  echo "..."
  tshark -r "$OUT/exp4-zerowindow.pcap" -Y "ip.src==10.20.1.2" -T fields -e frame.time_relative -e tcp.window_size -e _ws.expert.message | tail -5
  echo
  echo "## First zero-window packets"
  tshark -r "$OUT/exp4-zerowindow.pcap" -Y "tcp.analysis.zero_window || tcp.analysis.zero_window_probe || tcp.analysis.window_full" "${FIELDS[@]}" | head -12
  echo
  echo "## Server log"
  grep -E "Stalled|Flooder" "$OUT/server.log" | tail -4
} >"$OUT/exp4-summary.txt"
grep -E "^(rtt|bulk|zero_window)" "$OUT/exp4-summary.txt"

stop_server
$LAB down
echo -e "\nAll captures and summaries are in $OUT"
