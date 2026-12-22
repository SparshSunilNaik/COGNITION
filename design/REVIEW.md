# Visual review log

Screenshots are real captures (Playwright, Chromium and WebKit, device-scale 2) of the running product. Each round: capture → critique against the brief (NUEVA, truthfulness, accessibility, “would this look remarkable on the owner’s laptop?”) → fix → recapture.

## Round 0 — wordmark (`screenshots/explorations/`)
Four directions; *Chamfer* chosen; N miter spikes fixed with a miter limit; optical sizes defined. Rationale in `docs/DESIGN.md`.

## Round 1 — first implementation (`screenshots/iteration-1/`)
| Screen | Finding | Fix |
| --- | --- | --- |
| Welcome | Rail wordmark’s Solar accent at 13 px reads as a stray red pixel | Accent specified for display sizes only; rail/compact marks monochrome |
| Welcome | Send button crowds the composer’s bottom-right chamfer | Larger right padding |
| Welcome | Disabled send is a muddy filled block | Quiet Alloy fill; Stop is a Solar-tinted fill (an inset outline was clipped by the chamfer) |
| Streaming (real qwen3:4b) | Works: instrument margin, live phases, true “Reasoning — N tokens” | — |
| Streaming | “Context” stayed lit while “Plan” ran — the visual order didn’t match the kernel (context is assembled *after* planning/acting) | Phases reordered to the real execution order: Memory → Plan → Act → Context → Respond → Verify |
| Code conversation (real) | Premium result: code block, table, syntax palette | Inline code inside italics inherited italic + `==` ligature → upright, ligatures off |
| Sequential sends | Pressing Enter during a running response silently did nothing | Clear inline notice: “COGNITION is still responding. Press Esc to stop it…” |
| Planning (real) | qwen3:4b spent 854 reasoning tokens (~25 s) planning “7^23” | Rule-based planner for unambiguous requests (no model call) |
| Palette (WebKit) | Renders identically in the native app’s engine | — |

## Round 2 — states, modes, sizes (fixture-backed, `screenshots/final/`)
| Screen | Finding | Fix |
| --- | --- | --- |
| Approval | Solar-edged panel, real countdown, focus on Approve, trace paused at “Act — Waiting for your approval” | — |
| Immersion | **Truthfulness bug:** showed “Thinking” while actually awaiting approval, and hid the approval panel | Immersion reuses the Interface status logic and approval panel (+ regression test) |
| Immersion | Translucent composer fill let the Solar edge bleed through (reddish-brown) | Opaque fill |
| Phone (390 px) | Margin collapses into an inline readout row; no horizontal scroll | Wrapped trace connectors dangled at line starts → connectors hidden on narrow screens |
| Palette | Fast typing + Enter could open a stale result | Results recomputed from the live input value in the key handler |
| Accessibility audit | Label-in-name mismatch; nested interactive elements in the palette | Fixed (see `docs/ACCESSIBILITY.md`) |

## Round 3 — Architect workspace and first-run (`screenshots/final/`)
| Screen | Finding | Fix |
| --- | --- | --- |
| Memory explorer | Holds the standard: hairline structure, condensed readouts, Ion only for memory semantics, honest *What it does / Limits* | — |
| Laboratory | Dense tables ghosted through the translucent sticky tab bar (read as overlapping text) | Opaque tab bar (no decorative glass); sticky task headers offset below it |
| Laboratory | Long-context description still said “2,048-token context” after the task changed | Corrected to the prompt-budget wording |
| Cycles (real qwen3:4b data) | Shows 36 s inference vs 8 ms orchestration overhead with the full timeline — the clearest evidence of the architecture | — |
| Model picker | **Clipped by the composer’s own chamfer** (popover inside a clip-path frame); the e2e test passed because clipped elements still count as “visible” | Chamfer drawn on pseudo-element layers; regression test uses hit-testing (clip-path clips it too) and fails without the fix |
| First run, no model | Truthful amber setup notice, “No model connected”, “Connect a model to start” — but starters still looked clickable and the user had to find “Check again” | Starters disabled until a model is connected; gentle 8 s re-check only while disconnected (no event exists to wait for) |
| Guest welcome | Architect hidden, caution-toned *Guest session* chip, one-sentence isolation promise, adapted placeholder | — |
| Palette (CI, macOS) | Keystrokes could land in the composer behind the palette: the dialog’s focus effect re-ran on every render and restored focus to the opener | Focus effect runs only on open/close (+ regression tests repeated 5×) |

## Round 4 — real-model journey (`screenshots/final/`)
| Screen | Finding | Fix |
| --- | --- | --- |
| Code-heavy answer (real qwen3:4b) | **The model echoed COGNITION’s internal `<retrieved_memory>` block** into its answer, and the block contained memories irrelevant to the coding question | Streaming filter drops echoed internal markup; attention now requires absolute evidence (query-term coverage or high semantic similarity) instead of rank-relative scores; regression lab run 12/12 |
| Immersion | Earlier turns showed raw Markdown (`**ultramarine**`) | Receding turns rendered as plain-text excerpts |
| Laboratory (real data) | Provenance, caveats and n on every bar; colour semantics A grey · B Ion · C Solar · D Frost | — |
| System | Explanation text still described the old event-loop measurement (“about 20 ms”) beside a 2 ms reading | Text corrected to match what is measured |
