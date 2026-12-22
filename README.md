<p align="center"><img src="design/screenshots/final/welcome.png" alt="COGNITION welcome screen: the chamfer wordmark, a horizon line, the tagline “Beyond the model.” and the composer" width="900"></p>

# COGNITION

**Beyond the model.**

COGNITION is a local-first, model-agnostic **external cognitive architecture** with a conversational interface. A small language model runs on your computer; memory, attention, planning, permissioned tools, verification and experience consolidation live *outside* it, in deterministic, inspectable code.

It exists to make one question testable: **can a smaller model become measurably more capable when supported by a carefully engineered external architecture?** — and to be pleasant enough to use every day while finding out.

> **Status: `0.9.0-rc.1` — release candidate.** Built and verified on a MacBook Air (M4, 24 GB) with Ollama `qwen3:4b`. See [Known limitations](docs/KNOWN_LIMITATIONS.md) and [Release notes](docs/RELEASE_NOTES.md) for what is and isn’t verified.

## What it does

- **Conversation first.** Lands directly in a conversation. Streaming, Markdown, code, tables, LaTeX, text attachments, stop at any moment (Esc), model switching, ⌘K for everything else.
- **Shows its work, truthfully.** A live trace — *Memory → Plan → Act → Context → Respond → Verify* — changes only on real kernel events, with real counts (“Reasoning — 214 tokens”). The instrument margin beside each answer records depth, memories used, actions taken, time and model.
- **Adaptive depth.** Greetings get one model call. Questions about you trigger memory retrieval. Arithmetic, dates and “remember that…” get a plan and tools — unambiguous ones are planned by rules without spending a model call.
- **Memory you control.** Episodic and semantic memory with provenance, hybrid lexical + semantic retrieval, contradiction handling, review queue, correction, deletion, export/import. Nothing is stored without your consent; secrets are refused.
- **Permissioned tools.** Calculator (exact big-integer arithmetic), clock, calendar, memory, sandboxed files. Anything that writes asks first.
- **Verification.** Deterministic checks catch answers that ignore the calculator, claim unperformed actions, or break your standing instructions — and retry once.
- **Three modes.** *Interface* (everyday), *Immersion* (⌘⇧F, full-screen presentation), *Architect* (⌘⇧E, the engineering workspace: cycles, context composition, memory explorer, objectives, tools, laboratory, models, diagnostics, settings).
- **Guest mode** with server-enforced isolation — a separate database per guest session; you need your passphrase to come back.
- **Cognitive laboratory.** Reproducible experiments comparing four configurations (plain model → + memory → + planning/tools → full architecture) on deterministically scored tasks. [Results](docs/LABORATORY.md).
- **Native macOS app** (4.2 MB Swift shell) or a local web app. Everything stays on `127.0.0.1`.

## Screens

| | |
| --- | --- |
| ![A real conversation with qwen3:4b: an approved memory, an exact calculator result and recall, with the instrument margin](design/screenshots/final/conversation.png) | ![A code-heavy answer typeset with syntax highlighting and a comparison table](design/screenshots/final/code-conversation.png) |
| ![Architect → Cycles: a real cycle’s timeline, 36 s of model inference vs 8 ms of orchestration overhead](design/screenshots/final/architect-cycles.png) | ![Architect → Laboratory: the real qwen3:4b experiment, success rising from 31% to 94%](design/screenshots/final/laboratory-results.png) |
| ![Immersion: full-screen presentation of the latest exchange](design/screenshots/final/immersion.png) | ![Guest mode: a private, temporary workspace for a friend](design/screenshots/final/guest-mode.png) |

All screenshots are real captures of the running product (`design/screenshots/`, review notes in `design/REVIEW.md`).

## Laboratory result (real model)

Same model (`qwen3:4b`, 4B parameters), same 16 deterministically scored tasks, four configurations: **plain model 31% → + memory 63% → + planning/tools 81% → full architecture 94%**, with mean latency falling from 72 s to 28 s. One repetition — indicative, not conclusive. The run also surfaced a real weakness (the small model obeyed an instruction injected into a retrieved memory), which led to a deterministic defence and a re-test. Full method, results and limitations: [docs/LABORATORY.md](docs/LABORATORY.md).

## Quick start

Requirements: macOS (Apple Silicon verified), Node.js ≥ 24, [Ollama](https://ollama.com).

```bash
ollama pull qwen3:4b             # 2.5 GB — any chat model works
ollama pull nomic-embed-text     # 274 MB — optional, enables semantic memory search

git clone https://github.com/SparshSunilNaik/COGNITION.git && cd COGNITION
npm install
npm run build
npm start -- --open              # http://127.0.0.1:7099 — opens a single-use sign-in link
```

Native app: `./apps/macos/build.sh`, then open `apps/macos/build/COGNITION.app` (or copy it to `~/Applications`). On the development machine it is installed at `~/Applications/COGNITION.app`. Uninstall: quit it, delete the app, and (optionally) delete `~/Library/Application Support/COGNITION`.

## Documentation

| | |
| --- | --- |
| [User guide](docs/USER_GUIDE.md) | modes, depth, memory, approvals, voice, shortcuts |
| [Architecture](docs/ARCHITECTURE.md) | components, storage, the cognitive cycle, trust boundaries |
| [Cognitive subsystems](docs/COGNITIVE_SUBSYSTEMS.md) | what each subsystem does — and its limits |
| [Laboratory](docs/LABORATORY.md) | experiment design and measured results |
| [Security model](docs/SECURITY.md) | threat model, controls, findings |
| [Guest mode](docs/GUEST_MODE.md) | isolation guarantees |
| [Model providers](docs/PROVIDERS.md) | Ollama, MLX, LM Studio, OpenAI-compatible |
| [Design language](docs/DESIGN.md) | NUEVA / 2099, the wordmark, colour semantics |
| [Performance](docs/PERFORMANCE.md) | measured startup, memory, latency, rendering |
| [Accessibility](docs/ACCESSIBILITY.md) | audits, keyboard support, known gaps |
| [Backup & recovery](docs/BACKUP_RECOVERY.md) | snapshots, verification, restore, export |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | common problems |
| [Development](docs/DEVELOPMENT.md) | scripts, tests, conventions |
| [Known limitations](docs/KNOWN_LIMITATIONS.md) · [Release notes](docs/RELEASE_NOTES.md) · [Progress record](docs/PROGRESS.md) | |

## Privacy

Everything runs on this computer. COGNITION binds only to `127.0.0.1`, accepts only loopback model endpoints, stores data in `~/Library/Application Support/COGNITION`, makes no analytics or update requests, loads no remote fonts or images, and never sends audio anywhere except a local speech server you configure.

## License

No license has been chosen yet; all rights reserved by the author until one is added.
