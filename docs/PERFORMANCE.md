# Performance

All numbers below were **measured** on the primary machine — MacBook Air M4 (fanless), 24 GB, macOS 27.2.1, Node 26.15.1 — on 2026-12-22. Scripts: `design/perf/` (server, retrieval, rendering). Model inference latency is reported separately from COGNITION’s own overhead.

## Server
| Metric | Result |
| --- | --- |
| Cold start (fresh data dir: migrations, seeding, listen) | **133 ms** to first healthy response |
| Warm start (existing data dir) | **142–152 ms** (3 runs) |
| Idle memory (RSS, 10 s average after start) | **122 MB** |
| Idle CPU (10 × 1 s samples) | **0.0 %** — no polling, no timers beyond a 10-minute maintenance tick |
| Native app bundle | 3.7 MB (+ the system Node runtime) |

## Memory retrieval (lexical FTS5 + attention selection, in process)
| Memories | Insert (per memory) | p50 | p95 | max |
| --- | --- | --- | --- | --- |
| 1,000 | 0.11 ms | **0.52 ms** | 0.80 ms | 3.4 ms |
| 5,000 | 0.09 ms | **2.04 ms** | 2.62 ms | 3.1 ms |

Semantic search adds one local embedding call for the query (Ollama `nomic-embed-text`), measured inside cycles as `retrievalMs` (see the laboratory results).

## Cognitive orchestration overhead
COGNITION’s own work per cycle (`usage.overheadMs` = total − model inference − tool time), real model `qwen3:4b`:
- First real-model checks: **8 ms** (direct greeting) and **18 ms** (deliberate: planning, calculator, verification, consolidation).
- Laboratory run, 64 real cycles (mean time outside model inference and tools, *including* retrieval/embedding): A 1 ms · B 491 ms · C 71 ms · D 66 ms. Without retrieval the kernel’s own bookkeeping is single-digit milliseconds; the embedding call dominates what remains.

Model inference dominates every response: `qwen3:4b` is a reasoning model that generates ~200–900 reasoning tokens before answering at ~34 tokens/s on this machine, so typical answers take 6–40 s. The interface reports this honestly as “Reasoning — N tokens”. The rule-based planner removes the planning model call (≈ 10–25 s) for unambiguous arithmetic, date and memory requests.

## Client
| Metric | Result |
| --- | --- |
| Initial JS (gzip) | 87 KB core; Markdown/KaTeX/highlight.js lazy chunk 162 KB; each Architect tab lazy |
| Open a 400-message conversation (Markdown, code, tables) | **358 ms** first open (includes lazy chunk load), **95–104 ms** warm |
| Scrolling that conversation | frame time p50 16.7 ms, p95 18.0 ms, max 18.7 ms (≈ 60 fps) |
| JS heap with 400 messages | 31.6 MB; 10.5 k DOM nodes |
| Streaming | text deltas coalesced to one store update per animation frame; only the streaming turn re-renders |

Rendering strategy: `content-visibility: auto` on conversation turns instead of a virtualization library; no continuous animation (the signal-line sweep runs only while a cycle is actually running); *Low power* mode removes backdrop blur and atmospheric gradients; reduced motion removes all transitions.
