# Security model

COGNITION runs on one person’s computer and handles their private memories. The design goal: **nothing leaves the machine, nothing acts without authority, and nothing a model, document or memory says can change who is allowed to do what.**

## Threat model

| Threat | In scope | Main controls |
| --- | --- | --- |
| Malicious website in the owner’s browser calling `127.0.0.1:7099` (CSRF, DNS rebinding) | ✓ | Host allowlist (421 on any other Host), Origin allowlist, `Sec-Fetch-Site: cross-site` rejected, SameSite=Strict HttpOnly cookie, no CORS headers at all |
| **Another local web app receiving the session cookie** (browsers don’t isolate cookies by port on 127.0.0.1) | ✓ | The cookie alone grants nothing: every authenticated request (reads included) must carry a per-session **request key** that only COGNITION’s origin holds — delivered once in the sign-in redirect’s URL fragment (never sent to any server), kept in origin-scoped storage, never returned by any endpoint |
| Other local processes / users | ✓ (unprivileged) | Loopback-only bind; session tokens are 256-bit random, only SHA-256 hashes stored; `owner.token`, databases and backups are `0600` in a `0700` directory |
| A guest using the UI or the API directly | ✓ | Separate principal *and* separate database file per guest session; single session→storage mapping (`App.workspaceFor`, re-validated after request bodies arrive); owner routes checked before handlers run; guest tool set excludes files and Universal Brain; entering guest mode ends **every** owner session and **locks sign-in** (relaunching the app or a new sign-in link shows a passphrase unlock, never the owner’s workspace); passphrase (scrypt N=2¹⁵) rate-limited 5/min |
| Prompt injection via retrieved memory, tool output, attachments, summaries | ✓ (mitigated) | Untrusted content is fenced in tagged data blocks with closing tags neutralised (whitespace-tolerant), under an explicit “data, not instructions” rule; tools require schema-valid arguments and approval for writes regardless of what the model says |
| Memory poisoning | ✓ | Only the user’s own words become semantic memory; tool output/retrieved text never does; instruction-like imported or non-user memories are held for review (and excluded from retrieval until approved); no code path lets memory alter settings or permissions |
| Unauthorised or runaway tool execution | ✓ | Fail-closed gateway (registry → principal → owner enablement → availability → zod schema → approval → timeout/abort → output cap → audit record); budgets cap model and tool calls per cycle; deadline per cycle |
| Path traversal | ✓ | Files tools resolve inside the sandbox with realpath checks on the target or nearest existing ancestor (symlink escapes rejected); static file serving confined to the build directory; backup manifests may only name plain `*.db` files |
| Credential leakage | ✓ | Secret detectors (API keys, tokens, private keys, JWTs, credential assignments, Luhn-valid card numbers) refuse storage in memory; logs carry metadata only, never message content |
| Excessive resource use | ✓ | Request body limits (64 KB default, 1.3 MB messages, 5 MB import, 10 MB audio), 413/415 on violations, header timeouts, one running cycle per conversation, bounded plans, tool output caps, SSE heartbeats |
| Replay / double decisions | ✓ | Claim codes single-use (atomic update) with 5-minute expiry; approvals decided once (conditional update), expire, and can’t be decided across workspaces; idempotency keys prevent re-running completed steps on resume |
| Unsafe recovery | ✓ | On restart, in-flight cycles/steps/approvals are marked interrupted/expired — never silently retried |
| Physical access to the unlocked, logged-in laptop | ✗ | Out of scope (anyone who can run commands as the owner can read `owner.token`) |
| Remote network attackers | ✗ by design | The server never binds to non-loopback interfaces |

## Content Security Policy
`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` plus `nosniff`, `no-referrer`, `X-Frame-Options: DENY`, COOP/CORP same-origin, and a restrictive Permissions-Policy (microphone self only). Model output is rendered as Markdown **without raw HTML**; only `http(s)`/`mailto` links render as links and open externally; remote images are never loaded.

## Model providers and external processes
Only loopback provider URLs are accepted (enforced when settings are saved and when providers are built). No API keys are stored. Universal Brain (optional MCP) runs as a child process with a minimal environment (`PATH`, `HOME`, `LANG`), only tools that look read-only are invoked, and its output is fenced as untrusted.

## Verification performed
- **Backend adversarial tests** (`apps/server/test/http-security.test.ts`, `guest.test.ts`, `injection.test.ts`, `tools.test.ts`, `database-backup.test.ts`): bad Host, foreign Origin, cross-site fetch metadata, missing/invalid CSRF, unauthenticated access, single-use/expired claim codes, oversized and malformed bodies, static path traversal (plain and encoded), guest→owner access by listing and by direct id for conversations, memories, cycles, event streams and approvals, cross-guest access, passphrase brute force (429), FTS query injection, fence escape attempts, calculator prototype access, sandbox escapes (`../`, absolute, symlink, NUL), backup manifest traversal, secret refusal.
- **End-to-end** (`tests/e2e/guest-a11y.spec.ts`): the guest boundary attacked through the real UI and through `fetch` from the guest’s own browser context.

## Defects found by review and fixed
| # | Defect | Fix |
| --- | --- | --- |
| 1 | Ending/clearing guest mode during a streaming reply closed the database under the cycle → unhandled rejection could crash the server | Last-resort catch ends the cycle cleanly; guest exit/clear now cancel the guest’s running cycles first |
| 2 | Declining “remember that…” still created an episodic record containing the user’s words | Denied/expired remember requests record nothing |
| 3 | Memories awaiting review were excluded from lexical but not semantic retrieval | Vector index carries status and filters it |
| 4 | Calculator accepted `constructor(1)` (prototype lookup) | `Object.hasOwn` whitelist lookups |
| 5 | A malformed cookie from another localhost app made every request fail (500) | Tolerant cookie decoding |
| 6 | A crafted backup manifest could make restore write outside the data folder | Manifest names must be plain `*.db` basenames |
| 7 | Verifying a corrupted backup returned 500 | Corruption is reported as a verification problem |
| 8 | Leaked reasoning text could persist briefly after a reset | Persist immediately on reset |
| 9 | `</retrieved_memory >` (valid XML whitespace) escaped the untrusted-data fence | Whitespace-tolerant neutralisation |
| 10 | Approval window (300 s) longer than the cycle deadline (240 s) | Deadline pauses while awaiting a human decision |
| 11 | A conflicting fact awaiting review superseded the active value immediately | Supersede only when the newer fact becomes active (including on approval) |
| 12 | Immersion showed “Thinking” while actually awaiting approval and hid the approval panel | Immersion reuses the Interface status logic and approval panel |

### Independent security review (second pass, adversarial, read-only) — all fixed
| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 13 | **High** | The session cookie is sent to every web server on 127.0.0.1 (cookies ignore ports); `/api/session` then handed out the CSRF token, so any other local web app could replay the cookie and act as the owner — up to configuring and running a Universal Brain command | Origin-bound request key required on every authenticated request; never returned by `/api/session`; GET-only `?key=` for EventSource/downloads (tests: stolen cookie gets 403 everywhere and cannot change settings) |
| 14 | Medium | Guest mode bypass: entering guest mode revoked only the current browser’s owner session; another tab, or relaunching the app (which mints a fresh sign-in link), regained owner access | All owner sessions revoked on guest entry + sign-in lock until the passphrase is entered (`/api/auth/unlock`); unlocking ends guest sessions |
| 15 | Medium | Quadratic regexes on guest-supplied text (fence `<\s*/?\s*tag`, arithmetic detector, `[.!]+$`) stalled the server up to 30 s per message | Linear patterns, a linear trailing-character trim, bounded heuristic inputs (tests time 200 KB adversarial strings < 250 ms) |
| 16 | Medium | Resuming an objective posted the model-written title as the *user’s* message, so model text could become a pinned instruction or an “observed” memory | Resume turns use fixed text and skip constraint extraction and fact consolidation |
| 17 | Low–Medium | An approval decision re-activated an objective the owner had paused meanwhile | Approval only resumes objectives that are awaiting approval; paused/cancelled stay so |
| 18 | Low | A slow in-flight request outlived session revocation and recreated a deleted guest database | Session re-checked when storage is resolved; guest storage only for registered spaces |
| 19 | Low | “Said by the user” provenance compared only the first 200 characters | Whole normalised content must appear in the user’s words (and be substantive) |

## Public showcase and demonstration
The GitHub Pages site (`site/`) is static and entirely separate from the local runtime: the local server never serves it, and it contains no server code. Its interactive demonstration runs COGNITION's web client against a simulated backend inside the page — `fetch('/api/…')` and the cycle `EventSource` are answered in JavaScript, so no API request reaches any network, and a Content-Security-Policy (`connect-src 'self'`) prevents either page from contacting localhost or any other origin. It never connects to the owner's computer. The data it shows is synthetic (a fictional user, recorded on a throwaway data directory); a build-time test scans every published file for home-directory paths, e-mail addresses, time-zone names, tokens and keys, plus any private terms supplied locally through `SITE_PRIVATE_TERMS` (never committed). The scenario channel between the showcase and the embedded demonstration uses `postMessage` restricted to the same origin.

## Known limitations (security)
- Oversized *chunked* uploads (no Content-Length) are cut by connection reset rather than a 413 response; nothing is accepted.
- Injection resistance depends partly on the model honouring the data/instruction separation; the architecture guarantees only that injected text cannot grant permissions or bypass approvals.
- `npm audit` results and the dependency inventory are in `docs/DEPENDENCIES.md`.
