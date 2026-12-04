#!/usr/bin/env bash
# TCP vs UDP comparison on the namespace lab: 100 numbered messages per run,
# one every 10 ms, under three conditions (no loss, 5% loss, 20% loss on the
# client -> server path), three runs each. Raw results go to
# docs/udp-vs-tcp/results.csv and the TCP runs are captured as .pcap files.
#
#   sudo bash scripts/udp-compare/run-comparison.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/docs/udp-vs-tcp"
LAB="bash $ROOT/scripts/experiments/lab.sh"
IN_CLIENT="ip netns exec chat-client"
mkdir -p "$OUT"

$LAB down >/dev/null 2>&1 || true
$LAB up
trap '$LAB down >/dev/null 2>&1 || true' EXIT

echo "condition,loss_percent,protocol,run,sent,received,lost,duplicates,out_of_order,in_order,latency_min_ms,latency_avg_ms,latency_p50_ms,latency_p95_ms,latency_max_ms,tcp_retransmissions" >"$OUT/results.csv"

for cond in "baseline:0" "loss5:5" "loss20:20"; do
  name=${cond%%:*}
  pct=${cond##*:}
  if [[ $pct == 0 ]]; then $LAB clear >/dev/null; else $LAB loss-up "$pct" >/dev/null; fi
  for run in 1 2 3; do
    for proto in udp tcp; do
      port=$([[ $proto == udp ]] && echo 6000 || echo 6001)
      pcap="$OUT/${name}-${proto}-run${run}.pcap"
      $IN_CLIENT tcpdump -i c0 --immediate-mode -U -w "$pcap" "port $port" >/dev/null 2>&1 &
      CAP=$!
      node "$ROOT/scripts/udp-compare/receiver.js" --proto "$proto" --port "$port" --expect 100 --idle-ms 3000 >"$OUT/tmp.json" 2>/dev/null &
      RECV=$!
      sleep 0.8
      $IN_CLIENT node "$ROOT/scripts/udp-compare/sender.js" --proto "$proto" --host 10.20.2.2 --port "$port" --count 100 --interval 10 --size 100
      wait $RECV
      sleep 0.5
      kill -INT $CAP 2>/dev/null || true
      wait $CAP 2>/dev/null || true
      retrans=""
      if [[ $proto == tcp ]]; then retrans=$(tshark -r "$pcap" -Y "tcp.analysis.retransmission" 2>/dev/null | wc -l); else rm -f "$pcap"; fi
      node -e '
        const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        const [name, pct, run, retrans] = process.argv.slice(2);
        const l = r.latencyMs;
        console.log([name, pct, r.proto, run, r.expected, r.received, r.missing.length, r.duplicates, r.outOfOrder, r.inOrder, l.min, l.avg, l.p50, l.p95, l.max, retrans].join(","));
      ' "$OUT/tmp.json" "$name" "$pct" "$run" "$retrans" | tee -a "$OUT/results.csv"
    done
  done
done
rm -f "$OUT/tmp.json"
echo "Raw results: $OUT/results.csv"
