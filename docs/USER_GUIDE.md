# User guide

## Starting
- **App:** open COGNITION from `~/Applications` (or `apps/macos/build/COGNITION.app`). It starts its local service and signs you in.
- **Terminal:** `npm start` in the project folder prints a single-use sign-in link (`npm start -- --open` opens it). If the service is already running, `node apps/server/src/main.ts open` signs you in again.

## The three modes
**Interface** — the everyday conversation. Type and press **Enter** (Shift+Enter for a new line). While COGNITION works you see a live trace of what it is actually doing: *Memory → Plan → Act → Context → Respond → Verify*, with real counts (“Reasoning — 214 tokens”, “Running Calculator”). Press **Esc** or the stop button to stop; any partial answer is kept.
The margin to the left of each answer is the **instrument margin**: time, depth used, memories consulted (blue), actions taken (orange), duration and model. Expand the chips under an answer to see exactly which tools ran, which memories were used, and what verification found.

**Immersion** (⌘⇧F, Esc to leave) — full-screen presentation of the latest exchange, large type, everything else hidden. Good for showing COGNITION to someone.

**Architect** (⌘⇧E, owner only) — the engineering workspace: every cycle’s timeline and context composition, the memory explorer, objectives, tools and procedures, the laboratory, models, diagnostics, backups and settings.

## Depth
The composer’s *Depth* control: **Auto** (COGNITION decides), **Direct** (just answer), **Recall** (search memory first), **Deliberate** (plan and use tools). Greetings and simple questions are answered directly — the architecture stays out of the way when it isn’t needed.

## Memory
- Say “Remember that …” — COGNITION asks for approval before saving. Nothing is saved without your consent.
- Facts you mention in passing (“my office is in Building 9”) are *suggested* for review in Architect → Memory, not saved automatically (unless you choose *explicit-auto* consolidation).
- Newer statements supersede older contradicting ones; the old memory is kept as *superseded* for provenance.
- Everything can be inspected, corrected, deleted, exported and imported. Secrets (API keys, passwords, card numbers) are refused.

## Tools and approvals
Calculator, Clock, Calendar and Memory search run automatically. Remember and Write file always ask first — an orange approval panel appears with exactly what will happen and an expiry countdown. Files tools only see `~/Library/Application Support/COGNITION/files/`.

## Attachments
Attach or drop up to five text files (≤ 200 KB each: .txt, .md, .json, .csv, source code…). They’re included for that message only. Images aren’t supported by the current local model, and COGNITION says so instead of pretending.

## Voice {#voice}
- **Read aloud:** the speaker button under an answer uses your Mac’s on-device voices.
- **Talk:** hold the microphone button (push-to-talk; never always-listening). Speech-to-text requires a local whisper.cpp server, because COGNITION never sends audio to an online service. whisper.cpp is installed on this Mac but no speech model was downloaded. To enable: download a model you choose (e.g. `ggml-base.en.bin`, ~150 MB), run `whisper-server -m /path/to/ggml-base.en.bin --port 8178`, then set Architect → Settings → Voice → *Speech-to-text endpoint* to `http://127.0.0.1:8178`.

## Guest mode
See `docs/GUEST_MODE.md`. In short: shield icon → set a passphrase → your friend gets a private, temporary workspace; you need the passphrase to come back.

## Keyboard
| Keys | Action |
| --- | --- |
| ⌘K | conversations and commands |
| ⌘⇧O | new conversation |
| ⌘⇧F | Immersion |
| ⌘⇧E | Architect |
| / | focus the message box |
| Esc | stop the response / close a panel |
| ? | shortcut list |

## Settings worth knowing
Architect → Settings: switch individual subsystems off (memory, planning, tools, reflection, consolidation, compression, attention), choose consolidation mode, change budgets and deadlines, **low power** (no blur or atmospheric gradients) and **reduced motion**.
