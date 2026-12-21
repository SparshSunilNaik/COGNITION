# Dependency inventory

Kept deliberately small. All versions are pinned exactly in `package.json` files and locked in `package-lock.json`. Installation does not need lifecycle scripts (`npm ci --ignore-scripts` is what CI uses).

## Runtime — server (Node ≥ 24)
| Package | Version | Purpose | License |
| --- | --- | --- | --- |
| zod | 4.6.7 | request/event schema validation | MIT |
| *(Node built-ins)* | — | `node:http`, `node:sqlite` (bundled SQLite 3.54, FTS5), `node:crypto`, `node:child_process` (MCP adapter only) | — |

## Runtime — web client (bundled into `apps/web/dist`)
| Package | Version | Purpose | License |
| --- | --- | --- | --- |
| react, react-dom | 19.3.1 | UI | MIT |
| zustand | 5.1.0 | client state | MIT |
| react-markdown | 10.1.0 | Markdown rendering (no raw HTML) | MIT |
| remark-gfm | 4.0.1 | tables, task lists, strikethrough | MIT |
| remark-math, rehype-katex | 6.0.0, 7.0.1 | LaTeX math | MIT |
| katex | 0.19.1 (overridden transitively) | math typesetting | MIT |
| highlight.js | 11.13.0 | code highlighting (17 registered languages) | BSD-3-Clause |
| @fontsource-variable/archivo | 5.3.1 | Archivo variable font (wght + wdth), bundled locally | OFL-1.1 |
| @fontsource-variable/jetbrains-mono | 5.3.1 | code font, bundled locally | OFL-1.1 |

137 runtime packages in total (mostly the unified/remark ecosystem pulled in by `react-markdown`).

## Development only
TypeScript 7.1.2, Vite 8.4.5, @vitejs/plugin-react 6.3.1, @playwright/test 1.66.1, @axe-core/playwright 4.14.1, esbuild 0.28.2 (server bundle for the macOS app), @types/*.

## Native shell
Swift 6.4 / AppKit / WebKit (system frameworks). No third-party code.

## Audit
- `npm audit` (2026-12-22): **0 vulnerabilities** after forcing `katex@0.19.1` through an npm `overrides` entry. Before the override, `rehype-katex` and `remark-math` pulled in `katex@0.16.47`, affected by GHSA-238p-pmpm-9mq7 (low: prototype pollution could bypass KaTeX trust restrictions; COGNITION already runs KaTeX with `trust:false`).
- CI runs `npm audit --omit=dev --audit-level=high` on every push.
- Third-party Claude skills were reviewed but **not** installed; see `docs/SKILLS.md`.
