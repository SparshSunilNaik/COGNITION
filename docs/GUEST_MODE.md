# Guest mode

Hand the laptop to a friend without handing over your mind.

**Start:** shield icon in the rail (or ⌘K → *Start a guest session*). The first time, set an *unlock passphrase* (≥ 8 characters, stored as a scrypt hash).
**What happens:** your owner session in that browser is **revoked server-side** and replaced by a guest session bound to a brand-new workspace stored in its own database file (`guests/<space>.db`).
**Leave:** click *Guest session* in the rail → enter your passphrase → the guest workspace file is deleted and you are back. Guests can instead choose *Clear and start over*, which deletes their data and starts a fresh guest workspace.

## What guests can and cannot do
| | Guest |
| --- | --- |
| Chat, stream, stop, use depth controls, choose installed models, Immersion | ✓ |
| Calculator, Clock, Calendar, Remember (into the guest’s own session memory) | ✓ |
| See or search the owner’s conversations, memories, objectives, cycles, approvals | ✗ (server returns 404/403) |
| Files tools, Universal Brain, Architect, settings, laboratory, diagnostics, backups, import | ✗ (server returns 403; tools are not registered for guests) |
| See another guest’s session | ✗ (separate files and session binding) |

Isolation is enforced on the server — the interface merely reflects it. `App.workspaceFor(session)` is the only mapping from a session to storage; a guest session can resolve only to its own guest file. Owner-only routes check the principal before any handler runs. The end-to-end suite drives these attacks through the real UI and through direct API calls from the guest’s browser context; the backend suite covers direct-id access, cross-guest access, approval hijacking and passphrase brute force (5 attempts/minute, then HTTP 429).

## Limits
Physical access to an unlocked laptop is out of scope: a person who can open Terminal as you can read `owner.token`. Guest sessions expire after 12 hours of validity; stale guest workspaces are deleted by maintenance.
