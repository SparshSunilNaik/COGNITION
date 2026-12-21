# Claude skills reviewed and applied

The brief named the skills in Snyk’s *Top Claude skills for UI/UX engineers*. Each was treated as an **untrusted dependency**: inspected read-only at a pinned commit, scripts read as text and never executed, nothing installed into Claude Code, no permissions expanded. Only guidance text was adopted. (The reviewed text is kept locally in the git-ignored `.vendor-skills/` folder and is not redistributed.)

| Skill | Upstream @ commit | License | Executable content | Verdict |
| --- | --- | --- | --- | --- |
| Anthropic Frontend Design | `anthropics/skills` @ `c82f95bc` | Apache-2.0 | none | **Adopted** — also available locally as a first-party skill and loaded during design |
| UI/UX Pro Max | `nextlevelbuilder/ui-ux-pro-max-skill` @ `80b938ed` | MIT | Python scripts; plugin installs 7 skills, one of which **reads `~/.claude/.env` and sends API keys to third-party image services**; recommended CLI is unpinned | Guidance text only. Do **not** install the plugin/CLI |
| Bencium Controlled UX Designer | `bencium/bencium-marketplace` @ `00261c11` | MIT | none in skill; marketplace siblings include a per-turn Stop hook | Numeric rules only. Do not add the marketplace |
| Bencium Innovative UX Designer | same | MIT | none | Skipped — branding-workshop process that bans SVG and asks for human decisions at every step |
| Vercel Web Design Guidelines | `vercel-labs/agent-skills` @ `18e8440f` (guidelines pinned to `web-interface-guidelines@434b7f9`, hash verified) | MIT | none | Adopted |
| Vercel React Best Practices | same | MIT | none in skill | Adopted (client rules; Next.js/RSC rules don’t apply to a Vite SPA) |
| Vercel Composition Patterns | same | MIT | none | Adopted |
| AccessLint | `AccessLint/skills` @ `6c705445` | MIT claimed, no LICENSE file | skill bodies run **unpinned `npx …@latest`**, `git stash/checkout`, debug-port Chrome | WCAG 2.2 checkpoints used as a manual QA list; automated auditing done instead with pinned `@axe-core/playwright` in the e2e suite |
| Vercel React Native Skills | `vercel-labs/agent-skills` @ `18e8440f` | MIT | none | Skipped — not a React Native project |

## How they were applied
- **Frontend Design**: two-pass process (plan → review against the brief → build → screenshot critique); one bold element per screen; avoided its catalogue of generated-design tells (ALL-CAPS eyebrows, monospace labels, middle-dot meta strings, card grids, single-accent near-black).
- **Web Design Guidelines / Bencium / UI-UX Pro Max (rules only)**: `:focus-visible` rings everywhere; ≥ 44 px primary targets, ≥ 24 px floor; never `transition: all` — only transform, opacity and colours animate; reduced-motion support; IME-safe Enter handling; real ellipsis characters; `tabular-nums` for data; `overflow-wrap:anywhere` for code/URLs; 65–72 ch measure; dialogs trap focus, close on Esc and restore focus; `aria-live` announcements for stream start/finish, not every token.
- **React Best Practices**: lazy-loaded markdown/math/highlighting and Architect tabs; no components defined inside components; streaming deltas coalesced per animation frame; refs for scroll state; `content-visibility:auto` on conversation turns instead of a virtualization library.
- **Composition Patterns**: Composer and Thread are composed from small focused parts over a shared store instead of boolean-prop variants.
- **AccessLint checkpoints**: used for the manual keyboard pass (skip link, tab order, dialog focus, approval focus).

Conflicts between sources and their resolutions are recorded in `.vendor-skills/REVIEW.md` (local).
