# Architecture

COGNITION is a local-first, model-agnostic **external cognitive architecture**: the language model is an interchangeable component, and the persistent capabilities — memory, attention, planning, permissioned action, verification, consolidation and observability — live outside it, in deterministic, testable code.

```
┌───────────────────────────────────── browser ──────────────────────────────────────┐
│  React 19 client (apps/web)   Interface · Immersion · Architect                      │
│  zustand store ← SSE cycle events (typed, @cognition/contracts)                      │
└───────────────▲──────────────────────────────────────────────────────┬───────────────┘
                │ same-origin HTTP + SSE on 127.0.0.1:7099              │
┌───────────────┴──────────────────────────────────────────────────────▼───────────────┐
│  apps/server (Node ≥ 24, node:http, no framework)                                     │
│  http/  Host allowlist · Origin + Fetch-Metadata check · session cookie · CSRF · CSP  │
│  auth/  owner claim codes · guest sessions · passphrase (scrypt) · audit log          │
│  kernel/ cognitive cycle orchestration ─┬─ attention/  constraints · context assembly │
│                                         ├─ memory/     store · hybrid retrieval ·     │
│                                         │              consolidation                  │
│                                         ├─ executive/  objectives · planner           │
│                                         ├─ tools/      fail-closed gateway · builtins │
│                                         ├─ procedures/ versioned workflows            │
│                                         └─ reflection/ deterministic evaluation       │
│  providers/ Ollama · OpenAI-compatible (MLX, LM Studio, llama.cpp) · fixture          │
│  lab/      reproducible configuration experiments                                     │
│  integrations/ Universal Brain over MCP (read-only, owner-only, off by default)       │
└───────────────┬──────────────────────────────────────────────────────┬───────────────┘
                │ node:sqlite (WAL, FTS5, FK)                           │ loopback HTTP
   system.db · owner.db · guests/<space>.db                     Ollama :11434 / MLX …
```

## Technology decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Language | TypeScript end to end | One type system across client, server and contracts. Node 26 strips types natively, so the server runs from source with no build step. |
| Server | `node:http` + a ~100-line router | Smallest auditable surface. Body limits, security headers, SSE and routing are explicit. No framework whose major version I could not verify. |
| Storage | `node:sqlite` (bundled SQLite 3.54) in WAL mode with foreign keys and FTS5 | Zero native dependencies; transactional; full-text search built in. |
| Contracts | `zod` schemas in `packages/contracts` | Every request body and every streamed event is validated and typed. |
| Streaming | Server-Sent Events per cycle | One-directional, resumable (`Last-Event-ID`), works with cookies, trivial to proxy. Cycle execution is decoupled from the HTTP connection. |
| Client | React 19 + Vite 8, no component library | Full control of the NUEVA design language; markdown, KaTeX and highlight.js are lazy-loaded. |
| Embeddings | Ollama `nomic-embed-text` when available; exact cosine search in process | Thousands of memories need no vector database. Lexical FTS5 always works without embeddings. |
| Delivery | A local web app: the server serves the built client on `127.0.0.1:7099`; the browser is the only interface | Nothing to install or sign beyond Node and a model; one process, one port. `npm run up/stop/status` manage it, with a lock file preventing duplicates. |

## Storage layout

All runtime data lives outside the repository, in `~/Library/Application Support/COGNITION` on macOS (`COGNITION_HOME` overrides it):

| Path | Contents |
| --- | --- |
| `system.db` | auth sessions (hashed), claim codes (hashed), owner settings, passphrase hash, guest space registry, laboratory runs/results, audit log |
| `owner.db` | the owner workspace: conversations, messages, cycles + events, context records, memories (+ FTS + embeddings), conflicts, objectives, plan steps, approvals, tool executions, procedures |
| `guests/<space>.db` | one isolated workspace per guest session (deleted when the session ends or is cleared) |
| `files/` | the sandbox folder that `files.*` tools may read and write |
| `backups/` | `backup-<time>/` snapshots with checksummed manifests |
| `owner.token` | local owner secret (0600) used by launchers to mint single-use sign-in links |
| `logs/server.log` | native-app server log (metadata only — message content is never logged) |

Migrations are versioned (`PRAGMA user_version`), each applied in its own transaction; a database from a newer version is refused rather than corrupted. Multi-statement updates use `tx()`, which nests via savepoints.

## The cognitive cycle

Every user message runs as one **cycle** (`kernel/kernel.ts`) with an id, a budget (model calls, tool calls, plan steps, output tokens), a deadline, an `AbortController`, an explicit status (`running → awaiting_approval ↔ running → completed | failed | cancelled | interrupted`) and a persisted event log.

1. **Receive** — the user message is persisted before any work starts.
2. **Objective & constraints** — standing instructions (“always…”, “from now on…”) are extracted deterministically and pinned to the conversation.
3. **Depth** — a deterministic classifier chooses `direct` (greetings, self-contained questions: one model call), `recall` (memory retrieval + one call) or `deliberate` (planning + tools). The user can force a depth in the composer.
4. **Retrieval & attention** — hybrid search (FTS5 BM25 ⊕ cosine, reciprocal-rank fusion), then a transparent scoring rule (relevance, recency, reliability) packs memories into a token budget. Every candidate is recorded with the reason it was or wasn’t selected.
5. **Plan** — for `deliberate`, a rule-based planner handles unambiguous cases (pure arithmetic, date offsets, “remember that…”) without a model call; otherwise the model produces JSON constrained by a schema. Output is validated: unknown tools dropped, steps capped and de-duplicated.
6. **Authorise & act** — each step passes through the tool gateway (below). Consequential tools suspend the cycle until the user approves or declines.
7. **Evaluate each step** — tool outcomes are recorded; failures do not abort the cycle.
8. **Assemble working memory** — system prompt, pinned constraints, fenced memories, fenced tool results, the latest non-stale summary and as many recent messages as fit the context budget (token estimates are calibrated from provider counts).
9. **Respond** — streamed; leaked reasoning markup is stripped; reasoning token counts (never text) are reported.
10. **Reflect** — deterministic checks (non-empty, calculator/calendar results present, no unsupported “I saved it” claims, constraint compliance such as word limits and required openings). One bounded corrective retry is allowed when a check with a concrete correction fails.
11. **Consolidate** — only the user’s own words can become semantic memory; explicit requests may become active, implicit facts wait for review; secrets are refused; tool-using cycles produce one episodic record; successful multi-step plans are proposed (inactive) as procedures.
12. **Maintain** — after the cycle, if the unsummarised conversation exceeds half the context budget, a versioned summary is written in the background.

Phases that aren’t needed are skipped: a greeting is one model call and nothing else.

## Trust boundaries

| Boundary | Treatment |
| --- | --- |
| Browser ↔ server | Loopback only; Host allowlist (DNS-rebinding defence); Origin/Fetch-Metadata checks; SameSite=Strict HttpOnly session cookie; per-session CSRF header on every mutation; strict CSP. |
| Owner ↔ guest | Separate session principal **and** separate database file. `App.workspaceFor()` is the single mapping from session to storage; guests never receive a handle to owner storage. Owner-only routes are enforced server-side. |
| Model output | Untrusted. Plans are schema-validated; tool arguments are validated per tool; nothing a model writes can change settings or permissions. |
| Memories, tool results, attachments, summaries | Untrusted data, wrapped in tagged blocks with closing tags neutralised, under an explicit instruction not to follow instructions inside them. Instruction-like imported memories are held for review. |
| Tools | Fail-closed gateway: registry → principal scope → owner enablement → availability → schema → approval → timeout/cancellation → output limit → audit record. |
| External MCP servers (Universal Brain) | Separate process with a minimal environment; only read-only tools are called; output is fenced as untrusted. |
| Model providers | Only loopback URLs are accepted. No API keys are stored or sent. |

## Repository layout

```
packages/contracts   zod schemas: events, DTOs, request bodies, settings
apps/server          kernel, memory, attention, executive, tools, providers, lab, http, auth
apps/web             React client (views/, components/, lib/, styles/)
site/                public showcase + browser-only interactive demo (GitHub Pages); never part of the local runtime
tests/e2e            Playwright journeys + axe accessibility audits (fixture provider)
design/              wordmark explorations, screenshots, design review
docs/                this documentation
```
