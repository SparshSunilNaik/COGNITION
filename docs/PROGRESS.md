# COGNITION — Progress Record

> Durable record for resuming work. Session started 2026-12-22 ~03:00 local time on the owner’s MacBook Air M4.

## Current milestone
Phase F/G — integration, hardening, visual refinement complete; real-model laboratory run in progress; release preparation next.

## Environment (verified)
- MacBook Air M4, 24 GB, macOS 27.2.1; Node 26.15.1 (native TS type stripping); npm 11; TypeScript 7.1.2; Swift 6.4 (CLT only)
- Ollama 0.40.25 — `qwen3:4b` (Q4_K_M, reasoning model, ~34 tok/s) and `nomic-embed-text`
- whisper.cpp 1.9.2 installed; **no speech model** (only a test stub) — not downloaded (needs owner consent)
- Playwright browsers cached (Chromium, WebKit)

## Completed
- **Server** (`apps/server`): node:http + node:sqlite; kernel with budgets/deadline (pauses during approvals)/cancellation; working memory with pinned constraints, versioned summaries; episodic/semantic memory with provenance, dedup, contradiction handling, review queue; hybrid FTS5 + embedding retrieval; attention selection records; rule-based + model planner; fail-closed tool gateway with approvals and idempotency; procedures registry; deterministic reflection + 1 retry; consolidation; objectives with pause/resume/cancel; guest isolation via per-guest DB files; local auth (claim codes, hashed sessions, CSRF, Host/Origin checks, CSP); backup/verify/restore; laboratory (16 tasks × 4 configs); Universal Brain MCP adapter (read-only, off by default).
- **Web** (`apps/web`): NUEVA design system; Chamfer wordmark; Interface (welcome, conversation, instrument margin, live trace, approvals, activity, model picker, depth, attachments, voice); Immersion; Architect (Cycles, Memory, Objectives, Tools, Laboratory, Models, System, Settings); ⌘K palette; guest dialogs; accessible dialogs.
- **Native app** (`apps/macos`): Swift/AppKit + WKWebView shell managing server lifecycle; icon; `build.sh` → 3.7 MB ad-hoc-signed bundle. Lifecycle verified (start, sign-in, quit → server SIGTERM).
- **Tests**: backend 141 (node:test, fixture provider); e2e 40 (20 journeys × Chromium + WebKit, incl. axe audits). `npm audit`: 0 vulnerabilities.
- **Docs**: README, architecture, subsystems, security, providers, guest mode, laboratory (method), performance (measured), accessibility, dependencies, skills, backup, troubleshooting, development, user guide, design, known limitations.

## Key decisions
1. No server framework (Hono 5 etc. unverifiable) — small auditable router on node:http.
2. Never send `think:false` to Ollama (leaks reasoning into content on 0.40.25); reasoning text is never displayed or stored.
3. Separate SQLite file per guest session — isolation is structural, not a WHERE clause.
4. Rule-based planner for unambiguous requests (saves a 10–25 s planning call on qwen3:4b).
5. Composer chamfer drawn on pseudo-element layers (clip-path on the container clipped its menus).
6. Third-party skills reviewed but not installed (one plugin exfiltrates API keys; another runs unpinned npx).

## In progress
- Real-model laboratory run `lab_0mxxvih7jcd22597f62ff` (qwen3:4b, A–D, 16 tasks, 1 rep) on the main instance (port 7099, default data dir). CLI log: scratchpad `lab-real-1.log`.

## Remaining
- Record lab results in `docs/LABORATORY.md`; overhead numbers into `docs/PERFORMANCE.md`
- `npm run test:real`; final real-model screenshots to `design/screenshots/final/`
- Release notes; push to GitHub; check CI; install app to `~/Applications`; launch clean final instance

## Known issues
See `docs/KNOWN_LIMITATIONS.md`.
