# COGNITION — Progress Record

> Durable record for resuming work. Session started 2026-12-22 ~03:00 local time on the owner’s MacBook Air M4.

## Current milestone
Release candidate `0.9.0-rc.1` complete and verified; handover.

## Environment (verified)
- MacBook Air M4, 24 GB, macOS 27.2.1; Node 26.15.1 (native TS type stripping); npm 11; TypeScript 7.1.2; Swift 6.4 (CLT only)
- Ollama 0.40.25 — `qwen3:4b` (Q4_K_M, reasoning model, ~34 tok/s) and `nomic-embed-text`
- whisper.cpp 1.9.2 installed; **no speech model** (only a test stub) — not downloaded (needs owner consent)
- Playwright browsers cached (Chromium, WebKit)

## Completed
- **Server** (`apps/server`): node:http + node:sqlite; kernel with budgets/deadline (pauses during approvals)/cancellation; working memory with pinned constraints, versioned summaries; episodic/semantic memory with provenance, dedup, contradiction handling, review queue; hybrid FTS5 + embedding retrieval; attention selection records; rule-based + model planner; fail-closed tool gateway with approvals and idempotency; procedures registry; deterministic reflection + 1 retry; consolidation; objectives with pause/resume/cancel; guest isolation via per-guest DB files; local auth (claim codes, hashed sessions, CSRF, Host/Origin checks, CSP); backup/verify/restore; laboratory (16 tasks × 4 configs); Universal Brain MCP adapter (read-only, off by default).
- **Web** (`apps/web`): NUEVA design system; Chamfer wordmark; Interface (welcome, conversation, instrument margin, live trace, approvals, activity, model picker, depth, attachments, voice); Immersion; Architect (Cycles, Memory, Objectives, Tools, Laboratory, Models, System, Settings); ⌘K palette; guest dialogs; accessible dialogs.
- **Native app** (`apps/macos`): Swift/AppKit + WKWebView shell managing server lifecycle; icon; `build.sh` → 4.2 MB ad-hoc-signed bundle. Lifecycle verified (start, sign-in, quit → server SIGTERM).
- **Tests**: backend 141 (node:test, fixture provider); e2e 40 (20 journeys × Chromium + WebKit, incl. axe audits). `npm audit`: 0 vulnerabilities.
- **Docs**: README, architecture, subsystems, security, providers, guest mode, laboratory (method), performance (measured), accessibility, dependencies, skills, backup, troubleshooting, development, user guide, design, known limitations.

## Key decisions
1. No server framework (Hono 5 etc. unverifiable) — small auditable router on node:http.
2. Never send `think:false` to Ollama (leaks reasoning into content on 0.40.25); reasoning text is never displayed or stored.
3. Separate SQLite file per guest session — isolation is structural, not a WHERE clause.
4. Rule-based planner for unambiguous requests (saves a 10–25 s planning call on qwen3:4b).
5. Composer chamfer drawn on pseudo-element layers (clip-path on the container clipped its menus).
6. Third-party skills reviewed but not installed (one plugin exfiltrates API keys; another runs unpinned npx).

## Verification (final)
- Backend 148/148 (node:test); e2e 44/44 (Chromium + WebKit, axe); `npm run test:real` 2/2 (qwen3:4b); CI green on Ubuntu (Node 24, 26) and macOS (Node 26); `npm audit` 0 vulnerabilities.
- Laboratory (real qwen3:4b): A 31% · B 63% · C 81% · D 94% (run `lab_0mxxvih7jcd22597f62ff`); injection fix re-run 3/3; regression run 12/12.
- Independent adversarial security review: 7 findings (1 high), all fixed.

## Remaining / next
See `docs/KNOWN_LIMITATIONS.md` and the handover summary in the final report.

## Known issues
See `docs/KNOWN_LIMITATIONS.md`.
