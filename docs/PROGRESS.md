# COGNITION — Progress Record

> Durable record for resuming work. Session started 2026-12-22 ~03:00 local time on the owner’s MacBook Air M4.

## Current milestone
**`1.0.0` released (2026-12-22). The project is in maintenance mode**: no further feature development, design iterations or optional integrations. Release notes, verification table and accepted limitations: `docs/RELEASE_NOTES.md`; open limitations: `docs/KNOWN_LIMITATIONS.md`.

## 1.0.0 — release verification (2026-12-22)
- Typecheck and builds pass; server 153/153; app end-to-end 44/44 (Chromium + WebKit, axe); `npm run test:real` 2/2 (qwen3:4b); `npm audit` 0; showcase/demo suite 58 passed + 4 skipped (local build, with private-term scan) and again against the deployed site.
- Security audit: loopback-only listener; unauthenticated 401, foreign Host 421, cross-site write 403; security headers present; tracked files contain no secrets (only fake keys inside redaction tests), no personal data, no databases/tokens and no native-app remnants. No open critical/high findings.
- Version metadata 1.0.0 (server `APP_VERSION`, root `package.json`, site, demo).

## 0.9.0-rc.2 — web-only conversion and public showcase (2026-12-22)
- **Native app removed**: `~/Applications/COGNITION.app` quit gracefully and deleted (4.2 MB); `apps/macos` (Swift shell, icon, `build.sh`, build output — 4.5 MB on disk) removed from the repository; `esbuild` (only used for the app bundle) uninstalled; native references removed from the docs. User data in `~/Library/Application Support/COGNITION` untouched.
- **Lifecycle**: `npm run up | status | stop` (background start + browser sign-in, report, graceful stop); `npm start -- --open` unchanged. Duplicate instances are prevented by a health check plus a lock file that is validated against the running process. Fixed a shutdown path that could exit before closing databases and removing the lock.
- **Showcase** (`site/`, Vite, base `/COGNITION/`): hero with the Chamfer wordmark drawn on, architecture explorer, memory, tools, modes, laboratory chart drawn from the exported run, privacy, getting started. Screenshots are captured from the demonstration (`site/scripts/capture-shots.mjs`); social image from the hero (`capture-og.mjs`).
- **Interactive demonstration** (`site/demo/`): the real web client (`apps/web`) unmodified except a demo-only presence line, running against `site/src/demo/backend.ts`, which answers `fetch('/api/…')` and the cycle `EventSource` in the page. Recorded scenarios come from a real `qwen3:4b` run on a throwaway data directory with a fictional user (`site/scripts/record-demo.ts`); everything else runs COGNITION's real `decideDepth`, `rulesPlan` and `evaluateExpression` in the browser with scripted wording. CSP `connect-src 'self'`; no network requests are made for the API.
- **Deployment**: `.github/workflows/pages.yml` builds, runs the site tests and deploys to GitHub Pages.
- **Verification (rc.2)**: backend 153/153; app e2e 44/44 (Chromium + WebKit); showcase/demo suite 58 passed + 4 Chromium-only skips on WebKit, both against the local build and against the deployed https://sparshsunilnaik.github.io/COGNITION/ (no GitHub sign-in; no foreign or localhost requests, no API requests on the wire, no console errors); CI and Pages workflows green; deployed-site screenshots in `design/screenshots/showcase/`.
- **Tests added**: `apps/server/test/web-only.test.ts` (5: packaging removal, docs, lifecycle, stale lock, unknown command); `tests/site/*` (31 per engine: base path, links, navigation, responsive at six sizes, reduced motion, axe, keyboard, demo isolation, recorded/scripted labelling, approval both ways, live calculator/calendar, Architect tabs, embedded control, personal-data scan of the build, CSP).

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
