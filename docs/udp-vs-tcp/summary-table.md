| Condition | Protocol | Received (runs 1, 2, 3) | Lost, average | Out of order | Duplicates | Average latency (ms) | 95th percentile latency (ms) | Worst latency (ms) | TCP retransmissions (runs 1, 2, 3) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| No added loss | UDP | 100, 100, 100 | 0.0 | 0 | 0 | 0.23 | 0.35 | 2.76 | not applicable |
| No added loss | TCP | 100, 100, 100 | 0.0 | 0 | 0 | 0.23 | 0.39 | 1.90 | 0, 0, 0 |
| 5% loss (client to server) | UDP | 96, 98, 93 | 4.3 | 0 | 0 | 0.26 | 0.40 | 2.58 | not applicable |
| 5% loss (client to server) | TCP | 100, 100, 100 | 0.0 | 0 | 0 | 16.65 | 121.00 | 218.31 | 5, 5, 5 |
| 20% loss (client to server) | UDP | 77, 81, 76 | 22.0 | 0 | 0 | 0.28 | 0.43 | 2.58 | not applicable |
| 20% loss (client to server) | TCP | 100, 100, 100 | 0.0 | 0 | 0 | 103.34 | 330.84 | 638.76 | 17, 13, 15 |
