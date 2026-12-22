# Known limitations

Honest list, as of `1.0.0`. The owner accepted these limitations for the 1.0 release; they are documented, not resolved. Voice input setup and microphone selection, live MLX/LM Studio verification, live Universal Brain integration, Windows verification, a manual VoiceOver pass and further laboratory experiments are outside the 1.0 scope.

## Verification status
- **Platform:** verified on macOS 27.2 (Apple Silicon, M4) only. Linux and Windows are *expected* to run the server and web client (portable Node + SQLite, no native modules) but have **not** been verified; the CI workflow includes Ubuntu runners whose results are the only evidence. The Windows 11 laptop in the brief was not accessed.
- **Models:** real end-to-end verification used Ollama `qwen3:4b` (Q4_K_M) and `nomic-embed-text` only. The OpenAI-compatible adapter (MLX, LM Studio, llama.cpp) is implemented to the published API but was **not** exercised against a live server — none was installed.
- **Screen readers:** automated axe audits pass; a manual VoiceOver pass by a person has not been done.
- **Laboratory:** one repetition per (task × configuration) on one model; results are indicative, not statistically conclusive.

## Product limitations
- **Voice input** needs a local whisper.cpp server and a speech model you download yourself; none is bundled or downloaded automatically. The COGNITION side of the path (push-to-talk capture → 16 kHz WAV → local endpoint, with clear errors) is verified; a full transcription round-trip is not, because no real speech model is installed (the bundled whisper.cpp test stub hangs during Metal initialisation). Microphone **device selection** is not implemented — the system default input is used. Read-aloud uses on-device system voices and works out of the box.
- **Attachments** are text only (the installed model is text-only); images and PDFs are rejected with an explanation.
- **Reasoning latency:** `qwen3:4b` reasons before answering (often 6–40 s per answer on a MacBook Air). Non-reasoning models respond faster.
- **Planning** is sequential and bounded (≤ 5 steps); steps don’t pass outputs to one another. Learned procedures are literal recordings, not generalised.
- **Model planning with `qwen3:4b`** often fails: the model spends its output budget reasoning and returns no JSON plan (observed twice while recording the public demo, e.g. “Work it out step by step: I ride 42 km at 18 km/h, then 30 km at 24 km/h…”). The cycle then records `plan.rejected` and answers directly. Unambiguous requests (arithmetic, dates, “remember that…”) are planned by rules and are unaffected.
- **Fact extraction** for consolidation and contradiction detection is pattern-based and conservative: it misses many implicit facts by design.
- **Prompt-injection resistance** relies partly on the model respecting the data/instruction separation; the architecture guarantees only that injected text cannot grant permissions, bypass approvals or change settings.
- **Universal Brain** integration was tested against a fake MCP server; it was not connected to the owner’s real Universal Brain (the MCP server failed to connect in this session and its data was intentionally left untouched).
- **Oversized chunked uploads** (no Content-Length) are cut by a connection reset rather than a 413 response.
- **Multi-window:** two browser windows on the same conversation both receive the stream, but only one cycle per conversation can run at a time (the second send is refused with a clear message).
- No license has been chosen for the repository.

## Public demonstration (GitHub Pages)
- It is **not live AI**. Answers are either recordings of one real `qwen3:4b` run (replayed about three times faster, with the original timings shown) or fixed templates. Typed requests that need a language model get an honest “no model is running” answer.
- Only arithmetic, dates, “remember that …” and recall of what you stored are worked out live (by COGNITION's real rules, calculator and calendar, in the browser). Retrieval there is plain word overlap — the real hybrid FTS5 + embedding retrieval needs SQLite and a model.
- Settings, guest mode, backups, experiments, imports, voice input and attachments are disabled and say so. Demo memories live only until the page is closed or reloaded.
- Recordings reflect one run: answers include the model's own quirks (an emoji, a date taken from a memory's timestamp).
