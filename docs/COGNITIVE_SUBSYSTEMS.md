# Cognitive subsystems

Each subsystem can be switched off independently in **Architect → Settings** (and per configuration in the Laboratory). Every description below states what the subsystem really does and where it falls short. None of this is a claim about consciousness or biological cognition; these are engineering mechanisms around a language model.

## Working memory (`attention/working-memory.ts`, `attention/compression.ts`)
**Does:** builds the exact context sent to the model for each turn within a token budget (`contextTokens` minus reserved output). Order: system prompt → pinned standing instructions → fenced retrieved memories → fenced tool results → latest valid conversation summary → as many recent messages as fit → the current message (+ text attachments). Token counts are estimated from characters and continuously calibrated per model from the provider’s reported prompt-token counts. Every assembled context is stored as an inspectable record (Architect → Cycles → *Context composition*) showing each item, its token cost, and why it was included or dropped.
**Standing instructions** (“always…”, “never…”, “from now on…”, “keep answers under N words”) are extracted deterministically and pinned, so compression or truncation can never silently remove them. Up to 10 are kept per conversation; they can be switched off.
**Compression:** when the unsummarised conversation exceeds half the budget, earlier messages are condensed into a new *versioned* summary (by the model, or extractively if the model is unavailable). Summaries record the covered range and a hash of the covered messages; if any covered message changes, the summary is marked stale and is no longer used.
**Limits:** token estimates are approximate until calibrated; summaries are derived and can be wrong (they are labelled as such in the prompt); constraint extraction is pattern-based and can miss unusual phrasings.

## Episodic memory (`memory/store.ts`, `memory/consolidation.ts`)
**Does:** records experiences — situation, objective, actions, observed outcome, evidence (tool execution ids), timestamp, source, reliability, retention. Created automatically only for cycles that actually *did* something (deliberate cycles with tool actions), never for ordinary chat.
**Limits:** outcome text is assembled from recorded events, not judged for quality; it doesn’t capture nuance the events don’t contain.

## Semantic memory
**Does:** durable facts with provenance: `source` (user, conversation, tool, import, universal-brain, lab), `origin` (*observed* — the user literally said it — vs *interpreted*), reliability, sensitivity, status (active, pending review, superseded, rejected), retention (session, durable, expiring), evidence, entities, and flags. Supports search, inspection, correction (edits are marked `user-corrected`), deletion (hard delete, including FTS and embedding rows), export and import.
**Deduplication:** normalised content hashes; repeated facts strengthen reliability instead of duplicating.
**Contradictions:** a deterministic subject extractor (e.g. “my office is in …” → `user:office`) detects conflicting values. A newer explicit user statement supersedes the older memory (kept, marked superseded, linked); any other conflicting source is held for review rather than deciding truth automatically.
**Retrieval:** SQLite FTS5 (BM25, porter stemming, safely quoted queries) fused with exact cosine similarity over local embeddings (`nomic-embed-text` via Ollama) using reciprocal-rank fusion. If embeddings are unavailable, retrieval degrades to lexical and says so in the trace.
**Limits:** subject extraction covers common phrasings only; semantic similarity thresholds are heuristic; brute-force vector search is fine for thousands of memories, not millions.

## Procedural memory (`procedures/registry.ts`)
**Does:** a versioned registry of typed workflows (description, typed inputs, preconditions, declared permissions, steps, tests, failure behaviour, provenance, execution history). Built-ins: *Weekday in N days*, *Remember a fact*, *Exact arithmetic*. The planner may call active procedures as steps. Successful multi-step plans are **proposed** as new procedure versions that stay inactive until the owner activates them.
**Authority:** a procedure must declare every tool it uses (checked at registration), and each inner call still passes through the tool gateway with the caller’s own authority, so a procedure can never grant itself or its caller extra permissions. Tests run from Architect → Tools (procedures that need approval are not run unattended).
**Limits:** learned procedures are literal recordings of a plan (no parameter generalisation yet).

## Attention and context selection
**Does:** ranks retrieved candidates with a transparent rule — 65% fused retrieval relevance, 25% recorded reliability, 10% recency (90-day decay) — requires minimum lexical or semantic evidence, excludes sensitive memories unless the request explicitly asks, and packs results into 20% of the context budget (max 6 items). Every candidate’s score and inclusion reason is recorded (Architect → Memory → *Retrieval test*, and per cycle).
**Limits:** weights are hand-set engineering heuristics, evaluated by the laboratory, not learned.

## Executive function (`executive/`)
**Does:** persistent objectives with ordered plan steps, explicit legal status transitions (active, paused, awaiting approval, completed, failed, cancelled, interrupted), pause/resume/cancel from Architect → Objectives, and approval checkpoints. Planning is separate from execution: a **rule-based planner** handles unambiguous requests without a model call; otherwise the model produces a schema-constrained JSON plan that is validated (unknown tools dropped, steps capped and de-duplicated). Each step has an idempotency key; on resume, completed steps are reused, never re-executed. On restart, in-flight work is marked interrupted rather than silently retried.
**Limits:** steps execute sequentially without passing outputs between steps; plans are bounded (≤ 5 steps by default).

## Tool execution (`tools/gateway.ts`, `tools/builtin.ts`)
**Does:** the single, fail-closed path for any action — see `docs/SECURITY.md`. Built-in tools: Clock, Calculator (exact BigInt integer arithmetic, no `eval`), Calendar (date offsets), Memory search, Remember (always asks), List/Read/Write file inside the sandboxed `files/` folder (write always asks), Universal Brain search (owner-only, off by default).
**Limits:** deliberately small; no shell, no network fetch.

## Reflection and evaluation (`reflection/evaluate.ts`)
**Does:** deterministic checks after each response — non-empty; no leaked reasoning markup; calculator and calendar results actually present in the answer; no claim of saving/writing unless a save succeeded; failed or declined steps acknowledged; constraint compliance (word limits, required opening/closing words, forbidden words); grounding in retrieved memory (advisory). If a failing check has a concrete correction and budget remains, the answer is regenerated **once** with the correction. The verdict (pass / pass with notes / failed verification) is shown on the message.
**Limits:** checks only what can be verified mechanically; model self-assessment is never used as evidence.

## Experience consolidation
**Does:** promotes eligible experience into memory under rules: only the user’s own words can become semantic facts (tool output and retrieved text never can — this blocks memory poisoning through documents or tools); explicit “remember that…” becomes active in *explicit-auto* mode and pending review in *review* mode (default); implicit personal facts always wait for review; secrets are refused; sensitive information is skipped; guests’ memories are session-scoped. Can be switched off entirely.
**Limits:** pattern-based fact detection misses many implicit facts — by design it prefers missing a fact to storing a wrong one.

## Observability
Every cycle persists its events (with timings), context record, usage split into model inference vs COGNITION overhead, tool executions, approvals and evaluation results. Nothing displayed in the interface is simulated: phases, counters and indicators change only on real events.
