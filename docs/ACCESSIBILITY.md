# Accessibility

Target: WCAG 2.1 AA (with WCAG 2.2 focus and target-size guidance).

## Automated
`tests/e2e/guest-a11y.spec.ts` runs **axe-core** (pinned `@axe-core/playwright` 4.14.1, tags wcag2a/aa + wcag21a/aa) on the welcome screen, a conversation with expanded activity, the ⌘K palette and every Architect tab, failing on any serious or critical violation. Runs in Chromium and WebKit.

Issues found by the audits and fixed:
- *label-content-name-mismatch* (WCAG 2.5.3): the Conversations button’s accessible name didn’t start with its visible text → removed the override, added `aria-keyshortcuts`.
- *nested-interactive*: palette options contained delete buttons → options are now pure options; deleting the selected conversation is a footer action with confirmation (and ⌘⌫).
- *scrollable-region-focusable*: Architect detail panes scroll but weren’t keyboard-reachable → labelled focusable regions.
- Focus bounce (found by CI): dialogs restored focus to the element behind them on every re-render, so keystrokes could go to the wrong control → fixed; regression-tested.

## Keyboard
- Skip link is the first tab stop and moves focus to the main region (tested).
- Every control is reachable and operable by keyboard; visible `:focus-visible` rings (2 px Ion, 2 px offset) everywhere; chamfered surfaces show focus through an Ion edge plus a 2 px signal line.
- Dialogs (palette, guest, shortcuts) move focus in, trap Tab, close on Esc and restore focus to the opener.
- Menus (depth, model picker) support arrow keys and Escape.
- Approval panels move focus to *Approve* when they appear and are announced as `alertdialog`.
- Shortcuts avoid single-key bindings while typing; `?` and `/` only act outside text fields.

## Screen readers
- Landmarks: header rail, `nav` for modes and Architect sections, `main`; the conversation is a `log`.
- Each turn has a visually hidden heading (“You said” / “COGNITION replied”); the instrument margin is `aria-hidden` (its information is available in the turn’s activity details).
- Streaming status is announced politely (start/phase changes), not per token.
- **Not yet verified with VoiceOver by a person** — this needs the owner’s participation (see the handover).

## Visual
- Contrast: body text 17:1, secondary 9.6:1, tertiary 5.6:1, Solar 6.7:1, Ion 8.8:1 on Void; disabled text (3.3:1) is used only for non-essential decoration.
- Text scales with browser zoom (rem-based type, no fixed-height text containers); layouts verified at 390 px width with no horizontal scroll (tested).
- `prefers-reduced-motion` honoured, plus an in-app *Reduced motion* switch; *Low power* mode.
- Colour is never the only signal: states carry text (“Verified”, “Failed verification”, “Waiting for your approval”, “Not reachable”).
