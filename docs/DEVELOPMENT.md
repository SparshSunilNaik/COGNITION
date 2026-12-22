# Development

Requirements: Node ≥ 24 (developed on 26.15), npm 11, a modern browser. Ollama with `qwen3:4b` + `nomic-embed-text` for real-model work (optional — everything is testable with the fixture provider).

```bash
npm install                 # workspaces: packages/contracts, apps/server, apps/web, site
npm run build               # web client → apps/web/dist (served by the server)
npm start                   # server on http://127.0.0.1:7099 (foreground), prints a single-use sign-in link
npm run up | stop | status  # background lifecycle (one instance; logs in <data>/logs/server.log)
npm run dev                 # Vite dev server on :5173 proxying to the API (see below)
npm run typecheck           # tsc for contracts, server, web
npm test                    # backend suite (node:test, fixture provider, temp data dirs)
npm run e2e                 # Playwright journeys + axe audits (fixture provider, temp data dir)
npm run test:real           # optional real-model checks against local Ollama qwen3:4b
npm run lab -- --provider ollama --model qwen3:4b --configs A,B,C,D   # headless laboratory run
npm run site:dev            # public showcase + interactive demo (site/), http://127.0.0.1:5180/COGNITION/
npm run site:build          # → site/dist, deployed to GitHub Pages by .github/workflows/pages.yml
npm run site:test           # Playwright checks for the built showcase (base path, demo isolation, a11y)
node site/scripts/record-demo.ts --model qwen3:4b   # re-record the demo's scenarios (temporary data dir)
```

For `npm run dev`, start the API with `COGNITION_DEV_ORIGINS=http://127.0.0.1:5173 npm start`, then open the sign-in link and change the port to 5173 *after* signing in (cookies are per host:port — or sign in through the proxy with `http://127.0.0.1:5173/auth/claim?code=…`).

## Conventions
- Server code runs from TypeScript source; keep syntax *erasable* (no enums, namespaces or parameter properties); import with `.ts` extensions.
- All request bodies are validated with schemas from `@cognition/contracts`; add new events to `CycleEvent` there first.
- New tools go through `ToolRegistry.register` with a zod schema, risk, approval policy, principals, timeout and output limit — never call tool code directly.
- Never log message content or secrets. Never display a number that isn’t measured.
- Design tokens live in `apps/web/src/styles/tokens.css`; read `docs/DESIGN.md` before changing visuals.

## Environment variables
| Variable | Purpose |
| --- | --- |
| `COGNITION_HOME` | data directory (default `~/Library/Application Support/COGNITION`) |
| `COGNITION_PORT` | port (default 7099; always bound to 127.0.0.1) |
| `COGNITION_WEB_DIST` | client build to serve |
| `COGNITION_DEV_ORIGINS` | extra allowed origins for the Vite dev server |
| `COGNITION_ENABLE_FIXTURE` | `1` registers the deterministic fixture provider (tests) |
| `COGNITION_NO_BROWSER` | `1` stops `--open` from launching a browser |
| `COGNITION_LOG_LEVEL` | `debug` · `info` · `warn` · `error` |
