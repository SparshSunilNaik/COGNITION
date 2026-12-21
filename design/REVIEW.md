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

## Round 3 — Architect workspace
See the Architect section below (filled after review of the tab implementations).
