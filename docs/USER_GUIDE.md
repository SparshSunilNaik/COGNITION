# User guide

## Starting
COGNITION is a web application that runs on your own computer; your browser is its interface.
- **`npm run up`** in the project folder starts the local service in the background and opens a single-use sign-in link in your browser. Run it again at any time to get back in.
- **`npm run status`** tells you whether it is running; **`npm run stop`** stops it.
- **`npm start`** runs it in the foreground instead and prints the sign-in link (`npm start -- --open` opens it). Ctrl+C stops it.
- The address is always `http://127.0.0.1:7099`. Only one instance runs at a time.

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
