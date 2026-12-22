# Release notes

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
