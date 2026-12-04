#!/usr/bin/env bash
# A small private test network on one Linux machine, built from network
# namespaces, so the TCP experiments never touch a real network.
#
#   client namespace          router namespace               this machine
#   (chat-client)             (chat-router)                  (the chat server)
#   c0 10.20.1.2  <------->  r0 10.20.1.1 | r1 10.20.2.1  <------->  s0 10.20.2.2
#
# Impairments are added inside the router, so a capture on c0 shows what the
# client really sent and a capture on s0 shows what reached the server:
#   - random packet loss with the iptables "statistic" match (this works on
#     kernels without the netem module; on a normal Ubuntu machine you can use
#     `tc qdisc add dev r1 root netem loss 10%` in the router instead)
#   - a slow link with the tc token bucket filter (tbf)
#
# Usage (needs root):
#   sudo bash scripts/experiments/lab.sh up
#   sudo bash scripts/experiments/lab.sh loss 10       # drop 10% of packets, both directions
#   sudo bash scripts/experiments/lab.sh loss-up 5     # drop 5%, client -> server only
#   sudo bash scripts/experiments/lab.sh cut           # drop everything ("cable pulled")
#   sudo bash scripts/experiments/lab.sh rate 1mbit    # limit both directions to 1 Mbit/s
#   sudo bash scripts/experiments/lab.sh clear         # remove all impairments
#   sudo bash scripts/experiments/lab.sh down

set -euo pipefail

CLIENT=chat-client
ROUTER=chat-router

offloads_off() {
  # Turn off segmentation offloads so captures show real wire-sized segments
  local ns_cmd=$1 dev=$2
  $ns_cmd ethtool -K "$dev" tso off gso off gro off >/dev/null 2>&1 || true
}

case "${1:-}" in
  up)
    ip netns add $CLIENT
    ip netns add $ROUTER

    ip link add c0 type veth peer name r0
    ip link set c0 netns $CLIENT
    ip link set r0 netns $ROUTER

    ip link add r1 type veth peer name s0
    ip link set r1 netns $ROUTER

    ip netns exec $CLIENT ip addr add 10.20.1.2/24 dev c0
    ip netns exec $CLIENT ip link set c0 up
    ip netns exec $CLIENT ip link set lo up
    ip netns exec $CLIENT ip route add default via 10.20.1.1

    ip netns exec $ROUTER ip addr add 10.20.1.1/24 dev r0
    ip netns exec $ROUTER ip addr add 10.20.2.1/24 dev r1
    ip netns exec $ROUTER ip link set r0 up
    ip netns exec $ROUTER ip link set r1 up
    ip netns exec $ROUTER sysctl -qw net.ipv4.ip_forward=1

    ip addr add 10.20.2.2/24 dev s0
    ip link set s0 up
    ip route add 10.20.1.0/24 via 10.20.2.1

    offloads_off "ip netns exec $CLIENT" c0
    offloads_off "ip netns exec $ROUTER" r0
    offloads_off "ip netns exec $ROUTER" r1
    offloads_off "" s0

    ip netns exec $CLIENT ping -c 1 -W 1 10.20.2.2 >/dev/null && echo "lab up: client 10.20.1.2 -> server 10.20.2.2"
    ;;
  loss)
    p=$(awk "BEGIN{print ${2}/100}")
    ip netns exec $ROUTER iptables -F FORWARD
    ip netns exec $ROUTER iptables -A FORWARD -i r0 -m statistic --mode random --probability "$p" -j DROP
    ip netns exec $ROUTER iptables -A FORWARD -i r1 -m statistic --mode random --probability "$p" -j DROP
    echo "dropping ${2}% of packets in both directions"
    ;;
  loss-up)
    p=$(awk "BEGIN{print ${2}/100}")
    ip netns exec $ROUTER iptables -F FORWARD
    ip netns exec $ROUTER iptables -A FORWARD -i r0 -m statistic --mode random --probability "$p" -j DROP
    echo "dropping ${2}% of packets client -> server only"
    ;;
  cut)
    ip netns exec $ROUTER iptables -F FORWARD
    ip netns exec $ROUTER iptables -A FORWARD -j DROP
    echo "all forwarding dropped (cable cut)"
    ;;
  rate)
    for dev in r0 r1; do
      ip netns exec $ROUTER tc qdisc replace dev $dev root tbf rate "${2}" burst 32kb latency 1000ms
    done
    echo "link limited to ${2} in both directions"
    ;;
  clear)
    ip netns exec $ROUTER iptables -F FORWARD
    for dev in r0 r1; do ip netns exec $ROUTER tc qdisc del dev $dev root 2>/dev/null || true; done
    echo "impairments cleared"
    ;;
  down)
    ip route del 10.20.1.0/24 via 10.20.2.1 2>/dev/null || true
    ip link del s0 2>/dev/null || true
    ip netns del $CLIENT 2>/dev/null || true
    ip netns del $ROUTER 2>/dev/null || true
    echo "lab down"
    ;;
  *)
    echo "usage: $0 up|loss PCT|loss-up PCT|cut|rate RATE|clear|down" >&2
    exit 1
    ;;
esac
