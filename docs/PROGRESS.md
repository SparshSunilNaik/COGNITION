# COGNITION — Progress Record

> Durable record for resuming work. Updated throughout the build session (started 2026-12-22 ~03:00 local).

## Current milestone
Phase B/C — backend vertical slice + cognitive engine (complete, real-model verified). Next: test suite (parallel) and NUEVA frontend.

## Environment (verified)
- MacBook Air M4, 24 GB, macOS 27.2.1; Node 26.15.1 (native TS type stripping), npm 11, TypeScript 7.1.2
- Ollama 0.40.25 with `qwen3:4b` (Q4_K_M, thinking model, ~34 tok/s) and `nomic-embed-text`
- whisper.cpp 1.9.2 installed (`whisper-server`), **no speech model present** (only a test stub) — not downloaded
- Playwright browsers cached (chromium 1260, webkit 2413)

## Key decisions (see docs/ARCHITECTURE.md for detail)
1. TypeScript monorepo: `packages/contracts` (zod), `apps/server` (Node `node:http` + `node:sqlite`), `apps/web` (React 19 + Vite 8). No server framework — small auditable router.
2. Storage: SQLite WAL. `system.db` (auth, settings, lab), `owner.db` (owner workspace), `guests/<space>.db` (one file per guest session). Data lives in `~/Library/Application Support/COGNITION`.
3. qwen3 reasoning: never send `think:false` (on Ollama 0.40.25 it leaks reasoning into content). Reasoning text is discarded; only token counts/durations are shown. A `ReasoningFilter` strips any leaked `<think>` text defensively.
4. Planning is an explicit model call producing schema-validated JSON (Ollama `format`), executed through a fail-closed tool gateway with human approval for writes.
5. Lab tasks scored deterministically; each run uses a fresh in-memory workspace.

## Verified so far
- `tsc` clean for server (34 files).
- Real-model API slice (qwen3:4b): greeting (direct, 1 call, ~15 s incl. 411 reasoning tokens); arithmetic (deliberate → plan → math.evaluate → exact 3,163,535,293 → evaluation pass, 2 calls, ~42 s). Orchestration overhead 8–18 ms.

## Remaining
- Backend automated tests (node:test, fixture provider)
- NUEVA design system, wordmark explorations, Interface / Immersion / Architect
- Playwright e2e + screenshots + accessibility audit
- Lab run on real model; performance measurements
- macOS app packaging; docs; CI; push

## Known issues
- (none recorded yet)
