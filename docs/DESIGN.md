# NUEVA / 2099 — design language

The brief: technology from 2099, in the atmosphere of a precise holographic instrument — angular, layered, restrained, with an orange-red and cool-blue relationship — but an **original** identity, not a franchise reference. The emotional target: someone sees only the conversation screen and wants to touch it.

## Point of view

**Colour is semantic, never decorative.**

| Token | Hex | Meaning |
| --- | --- | --- |
| Void | `#080B12` | the field everything sits on |
| Alloy | `#151D2B` | instrument surfaces (composer, panels, dialogs) |
| **Solar** | `#FF6542` | **action** — anything COGNITION is doing or is about to do: sending, generating, running a tool, asking for approval, the user’s own instruction marker |
| **Ion** | `#7CAFFF` | **memory** — anything COGNITION knows or recalls: retrieved memories, references, context, and keyboard focus |
| Frost | `#EDF0F7` | text and structure |

So the interface explains itself: orange means *something is happening*, blue means *something is remembered*. Two light sources also live in the background — a faint Solar glow from the lower left, a faint Ion glow from the upper right — static gradients that cost nothing to render.

Contrast on Void: Frost 17:1 · secondary text 9.6:1 · tertiary text 5.6:1 · Solar 6.7:1 · Ion 8.8:1. Primary buttons are Solar with Void text (6.7:1).

## Typography

One family, **Archivo** (variable: weight 100–900 and *width 62–125%*), bundled locally under the SIL Open Font License — no runtime font requests. The width axis is used expressively instead of adding typefaces:

- **Readouts** — condensed (74% width), sentence case, tabular numerals. Used for instrumentation: times, depths, durations, token counts. This replaces the two most common generated-UI tells (tracked ALL-CAPS eyebrows and monospace data labels).
- **Reading text** — normal width, 17 px, 1.68 line height, measure ≤ 68 ch.
- **Display** — expanded (116%), light weight, for the tagline and Immersion.
- **Code only** — JetBrains Mono (OFL), ligatures disabled in inline code.

## The wordmark — “Chamfer”

No logo, no monogram, no emblem: the word is the identity.

Four directions were built and inspected at hero and navigation sizes (`design/explorations/wordmark.html`, screenshots in `design/screenshots/explorations/`):

| | Direction | Verdict |
| --- | --- | --- |
| A | *Split horizon* — expanded Archivo cut by a hairline slit | Rejected: reads as a strikethrough, especially at nav size. |
| B | *Chamfer* — custom monoline capitals drawn from straight strokes and 45° cuts | **Selected.** Ownable, engineered, legible at 13 px. |
| C | *Twin needles* — expanded hairline with extended I “needles” in Solar and Ion | Elegant but generic (wide hairline sans is the sci-fi default); needles look like stray marks when small. |
| D | *Dense condensed* — heavy 62%-width caps | Rejected: sports/gaming poster energy. |

Refinement round 2 tested stroke weights, letter spacing and accent placement, and found a defect: the N’s acute joins threw miter spikes above the cap line; a miter limit of 1.5 now bevels acute joins while keeping the 135° chamfers crisp.

Final specification (`apps/web/src/components/Wordmark.tsx`):

- Cap height 100 units; chamfer depth 20; widths C 76, O/G/N 80, T 74; spacing 32–34.
- **Optical sizing**: stroke 7.5 (hero), 8.5 (display), 11 (compact), 13 (rail) so visual weight is constant from the welcome screen to the navigation rail.
- **One accent**: the lower-left chamfer of the first O is lit in Solar — light catching the instrument’s edge. Shown at display sizes only; the rail mark is monochrome (at 13 px the accent read as a rendering glitch).
- On first load the mark is revealed left-to-right and the accent “ignites” a moment later — the one orchestrated motion moment of the product. Disabled under reduced motion.
- The favicon is the wordmark itself on a Void tile.

## Composition

- **No permanent sidebar.** A 56 px horizontal rail carries the wordmark, conversation title, the three modes (Interface · Immersion · Architect) and the conversation palette (⌘K), which drops from the top.
- **Welcome**: left-aligned on a centred column — wordmark, a *horizon line* (Solar origin mark → hairline that runs to the viewport edge), the tagline, a truthful sentence about the running model, the composer, and three starters that each exercise a different subsystem.
- **Conversation**: an **instrument margin** to the left of the text column — a continuous hairline rule with per-turn readouts (time, depth, memories in Ion, actions in Solar, duration, model). User instructions are marked with a short Solar tick on the rule. Assistant output is typeset as reading text, not bubbles.
- **Live trace**: while a cycle runs, six phases (Memory → Plan → Act → Context → Respond → Verify) change state only in response to real kernel events; the status line reports real quantities (“Reasoning — 214 tokens”, “Running Calculator”, “Waiting for your approval”).
- **Composer**: a chamfered instrument (top-left and bottom-right 45° cuts). Its *signal line* is grey at rest, Ion while it has focus, Solar while COGNITION acts. Depth and model controls live inside it; Enter sends, Shift+Enter breaks, Esc stops, IME composition is respected.
- **Approval** requests are Solar-edged chamfered panels with focus moved to Approve and a real expiry countdown.

## Motion

Purposeful only: panel entrances (rise/drop 220–320 ms, ease-out), the trace tick transitions, the single welcome reveal, a sweep on the signal line **only while a cycle is actually running**, and a caret during streaming. No ambient background animation. `prefers-reduced-motion` and an in-app *reduced motion* switch remove all of it; *low power* mode also removes blur and the atmospheric gradients.

## What NUEVA deliberately avoids

Purple gradients, glowing orbs, particle fields, fake neural graphs, rounded card grids, glassmorphism stacks, ALL-CAPS tracked eyebrows, monospace labels, middle-dot metadata strings, and any number that isn’t a real measurement.

## The public showcase (site/)

The product site applies NUEVA at the scale of a product reveal, with the application's own tokens (`apps/web/src/styles/tokens.css`) and wordmark component:

- **One choreographed arrival.** The Chamfer strokes draw on in sequence, a brief Solar/Ion chromatic split locks the mark in place like a hologram settling, the lit edge ignites, the horizon line runs out to the viewport edge, then copy and actions rise. It happens once; under reduced motion everything is simply present.
- **Architecture, not decoration.** A perspective floor grid receding to a Solar horizon, halftone print dots at the two light sources, crop marks framing the hero, and two hairline verticals that frame the content column down the whole page. No orbs, particles or neural imagery.
- **Semantic colour carries through.** Memory sections are lit in Ion, planning and tools in Solar; the laboratory chart is monochrome with the selected configuration in Solar.
- **The product is the hero.** The interactive demonstration is the real client in a chamfered frame; screenshots are captured from it, never mocked.

## Visual review log

See `design/REVIEW.md` for the screenshot-by-screenshot critique and the fixes each iteration produced.
