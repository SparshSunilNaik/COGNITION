# Release notes

## 1.0.0 — first release (2026-12-22)

COGNITION is a local-first, browser-based **external cognitive architecture**. A small language model runs on your own computer; memory, attention, planning, permissioned tools, verification and consolidation live outside it, in deterministic code you can inspect. With this release the project enters **maintenance mode**: no further feature work is planned.

### Product
- **Interface** for everyday conversation: streaming answers that you can stop with Esc, Markdown with code, tables and maths, text attachments, model switching and the ⌘K palette. A live trace shows each step of the cycle only when a real event arrives, and an instrument margin beside every answer records its depth, memories used, actions taken, time and model.
- **Immersion** (⌘⇧F) shows the latest exchange full screen. **Architect** (⌘⇧E) has cycle timelines, context composition, the memory explorer, objectives, tools, the laboratory, models, diagnostics and settings.
- **Guest mode**: a friend gets a temporary workspace with its own database file. Your sessions are signed out, and coming back requires your passphrase.
- **Backup and recovery**: checksummed snapshots, verification, and a restore that moves current data aside instead of deleting it; memory export and import.

### Cognitive architecture
Every message runs one bounded, cancellable cycle: depth decision → memory retrieval → planning → permissioned tools → context assembly → response → verification → consolidation. Budgets cap it at 4 model calls and 5 tool calls, with a 240 s deadline that pauses while COGNITION waits for your approval. Every event is recorded.
- **Memory**:
  - *Working memory*: pinned standing instructions and versioned summaries.
  - *Episodic and semantic memory*: provenance, de-duplication, contradiction handling and a review queue.
  - *Procedural memory*: a registry of procedures that ships with built-in ones; proposed procedures stay inactive until you activate them. These are literal recordings, not generalised skills.
  - *Retrieval*: full-text (FTS5/BM25) and local-embedding search fused by rank. Only memories with strong evidence enter the context, and instruction-like sentences in retrieved text are removed first.
- **Planning and tools**:
  - Unambiguous requests (arithmetic, dates, "remember that…") are planned by rules; other requests get a model plan constrained to a JSON schema.
  - Tools run through a fail-closed gateway: an exact big-integer calculator, clock, calendar, memory and a sandboxed folder for files. Anything that writes asks you first.
- **Verification**: deterministic checks, with one corrective retry.

### NUEVA / 2099 identity
The Chamfer wordmark (the word is the identity: no logo), with colour carrying meaning — Solar for action, Ion for memory. There is no permanent sidebar and no invented metrics.

### Local-first privacy
- COGNITION binds only to `127.0.0.1` and accepts only model servers on the same machine.
- It makes no telemetry, update or remote-font requests.
- Every request carries a per-session key, in addition to the cookie.
- Host, Origin and Fetch-Metadata checks and a strict Content-Security-Policy are applied.
- Data lives in one folder (`~/Library/Application Support/COGNITION` on macOS).

### Public showcase and interactive demonstration
https://sparshsunilnaik.github.io/COGNITION/
- The product site, with COGNITION's real web client running in the browser against a simulated backend inside the page.
- Answers are **recordings** of a real `qwen3:4b` run with a fictional user, or **scripted**, and are labelled as such. Nothing is live AI.
- Arithmetic, dates and "remember that…" requests run COGNITION's real rules, calculator and calendar in the browser.
- No API request reaches a network, and the demonstration never contacts a COGNITION server.

### Installation and usage
Requirements: Node.js ≥ 24, [Ollama](https://ollama.com), a modern browser.
```bash
ollama pull qwen3:4b && ollama pull nomic-embed-text   # the second is optional (semantic memory search)
git clone https://github.com/SparshSunilNaik/COGNITION.git && cd COGNITION
npm install && npm run build
npm run up        # start in the background and open http://127.0.0.1:7099
npm run status    # is it running?
npm run stop      # stop it gracefully
```
`npm start -- --open` runs it in the foreground instead. Only one instance runs at a time.

### How each part is verified

| Capability | Implemented | Automated tests | With a real model (`qwen3:4b`) | Status |
| --- | --- | --- | --- | --- |
| Conversation, streaming, stop, Markdown, modes | ✓ | ✓ end-to-end (Chromium, WebKit) | ✓ `test:real`, demo recordings | Supported |
| Depth decision, rules planner, calculator, calendar | ✓ | ✓ | ✓ `test:real` (arithmetic via calculator), laboratory | Supported |
| Model planner (JSON plans) | ✓ | ✓ (fixture provider) | Often fails with `qwen3:4b`: it spends its budget reasoning and returns no plan, so the cycle answers directly | Experimental |
| Memory retrieval and attention | ✓ | ✓ | ✓ laboratory (recall 4/4 with memory, 0/4 without) | Supported |
| Consolidation, contradiction handling | ✓ | ✓ | Partially (laboratory) | Supported, pattern-based and conservative |
| Procedural memory | ✓ | ✓ | — | Experimental (literal recordings) |
| Prompt-injection mitigation | ✓ | ✓ | ✓ re-test passed 3/3 after the fix | A mitigation, not a guarantee |
| Approvals and tool gateway | ✓ | ✓ | ✓ demo recordings (approve and decline) | Supported |
| Guest isolation, authentication, request keys | ✓ | ✓ (including an adversarial review) | n/a | Supported |
| Backup, verification, restore | ✓ | ✓ | n/a | Supported |
| Lifecycle (`up`, `status`, `stop`, single instance) | ✓ | ✓ | n/a | Supported |
| Laboratory | ✓ | ✓ (fixture provider) | ✓ one run, 64 cycles | Preliminary results |
| Accessibility | ✓ | ✓ axe WCAG 2.1 AA (app and site) | n/a | Manual screen-reader pass not done |
| Public showcase and demonstration | ✓ | ✓ local build and deployed site, Chromium and WebKit | Recordings only | Supported |
| Read-aloud (system voices) | ✓ | — | n/a | Implemented, not automatically tested |
| Voice input (local whisper.cpp) | ✓ | Endpoint validation only (loopback URLs) | — (no speech model installed) | Unverified, outside 1.0 scope |
| MLX, LM Studio, other OpenAI-compatible servers | ✓ | Endpoint validation only (loopback URLs) | — | Unverified, outside 1.0 scope |
| Universal Brain (MCP, read-only) | ✓ | ✓ against a fake MCP server | — | Unverified live, outside 1.0 scope |
| Platforms | — | — | — | Verified on macOS (Apple silicon); Linux by CI only; Windows unverified |

### Preliminary experimental results
Same model (`qwen3:4b`), same 16 deterministically scored tasks, one run per configuration, temperature 0:

| Configuration | Tasks passed | Mean time per task |
| --- | --- | --- |
| Model alone | 31% | 72 s |
| + memory | 63% | 64 s |
| + planning and tools | 81% | 31 s |
| Full architecture | 94% | 28 s |

These results are **preliminary**: one model, one repetition, and tasks written alongside the architecture. They show each subsystem doing its job on these tasks. They are not evidence that the architecture improves intelligence across arbitrary models or tasks. Method and full results: `docs/LABORATORY.md`.

### Release verification (on the release code)
- Server tests 153/153 (node:test); app end-to-end 44/44 (Chromium and WebKit, including axe accessibility audits); real-model tests 2/2 with Ollama `qwen3:4b`; `npm audit` 0 vulnerabilities.
- Showcase and demonstration: 58 passed (31 in Chromium, 27 in WebKit, plus 4 Chromium-only checks skipped there), against the local build and against the deployed site. The checks cover the `/COGNITION/` base path, links, six viewport sizes, reduced motion, axe, keyboard use, demonstration isolation (no API request or other origin on the wire) and a scan of every published file for personal data and secrets.
- Security audit for this release: local probes confirmed loopback-only binding, 401 without a session, 421 for a foreign Host header and 403 for cross-site writes. All 19 defects from earlier reviews are fixed with regression tests; no critical or high-severity issue is open.

### Accepted limitations
The owner accepted these for 1.0; they are documented, not resolved. Voice input setup and microphone selection; live MLX/LM Studio and Universal Brain verification; Windows verification; a manual VoiceOver pass; further laboratory experiments; model planning with `qwen3:4b`. Full list: `docs/KNOWN_LIMITATIONS.md`. No license has been chosen; all rights are reserved by the author.

## 0.9.0-rc.2 — web-only, public showcase (2026-12-22)

COGNITION is now **exclusively a browser-based application**. Still a release candidate: the v1.0 blockers listed under *Not yet verified* below are unchanged.

### Changed
- **The native macOS app has been removed** — the Swift/AppKit wrapper (`apps/macos`), its build script, icon, ad-hoc signing and the esbuild server bundle. The browser is the only interface, at `http://127.0.0.1:7099`. User data in `~/Library/Application Support/COGNITION` is untouched.
- New lifecycle commands: `npm run up` (start in the background if needed, then sign in in the browser), `npm run status`, `npm run stop` (graceful). `npm start -- --open` still runs it in the foreground. A lock file plus a health check prevent duplicate instances; a stale lock from a crashed process, or one naming an unrelated process, is ignored.
- Fixed: on shutdown the server could exit before closing its databases and releasing its lock file.

### Added
- **Public showcase and interactive demonstration** at https://sparshsunilnaik.github.io/COGNITION/ (`site/`, deployed by `.github/workflows/pages.yml`). The demonstration runs COGNITION's real web client against a simulated backend that lives entirely in the page: recorded responses from a real `qwen3:4b` run (synthetic user data), plus COGNITION's real depth decision, rules planner, calculator and approval flow running in the browser with scripted wording. It makes no network requests and never connects to anyone's COGNITION.

### Verification
- See `docs/PROGRESS.md` for the test results of this release.

## 0.9.0-rc.1 — release candidate (2026-12-22)

First complete build of COGNITION, produced in one autonomous engineering session. Labelled a **release candidate**, not 1.0: the core product is functional and verified on the primary machine, but some v1.0 criteria are not yet met (see *Not yet verified*).

### Highlights
- **Conversational interface** in the NUEVA / 2099 design language: Chamfer wordmark, instrument margin, live cognitive trace driven by real kernel events, streaming with stop (Esc), Markdown/code/tables/LaTeX, text attachments, model switching, ⌘K palette.
- **Three modes**: Interface, Immersion (⌘⇧F), Architect (⌘⇧E).
- **Cognitive kernel**: bounded cycles (budgets, deadline that pauses for human approval, cancellation, persisted events), adaptive depth, rule-based + model planning, fail-closed tool gateway with approvals and idempotency, deterministic reflection with one corrective retry, controlled consolidation, versioned working-memory summaries, pinned standing instructions.
- **Memory**: episodic + semantic with provenance, dedup, contradiction handling, review queue, hybrid FTS5 + embedding retrieval, inspectable attention selection, export/import.
- **Laboratory**: 16 deterministically scored tasks × 4 configurations; real-model results for `qwen3:4b` in `docs/LABORATORY.md`.
- **Guest mode** with per-session database files and server-side enforcement.
- **Security**: loopback-only, Host/Origin/Fetch-Metadata checks, hashed sessions, CSRF, strict CSP, secret refusal, untrusted-data fencing, sandboxed files.
- **Native macOS app** (Swift/AppKit + WKWebView, 4.2 MB) managing the local server lifecycle.

### Verification
- Backend: 148 tests (node:test, fixture provider) — pass.
- End-to-end: 44 tests (22 journeys × Chromium + WebKit, including axe accessibility audits) — pass.
- Real model (Ollama `qwen3:4b`): `npm run test:real` 2/2 pass; laboratory run (64 cycles) + targeted re-runs — see `docs/LABORATORY.md`.
- CI (GitHub Actions): Ubuntu Node 24, Ubuntu Node 26, macOS Node 26, dependency audit.
- Independent adversarial security review: 7 findings (1 high) — all fixed with regression tests (`docs/SECURITY.md`).
- `npm audit`: 0 vulnerabilities. Measured performance in `docs/PERFORMANCE.md`.

### Not yet verified
- Windows/Linux (only CI runners, if green); OpenAI-compatible providers against a live server; speech-to-text with a real whisper model (plumbing verified up to the local endpoint); manual VoiceOver pass; laboratory repetitions > 1 and models other than `qwen3:4b`.

### Upgrade / data
First release — no migrations from earlier versions. Data lives in `~/Library/Application Support/COGNITION`; see `docs/BACKUP_RECOVERY.md`.
