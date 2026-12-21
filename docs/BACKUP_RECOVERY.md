# Backup and recovery

## Create
Architect → System → *Create backup*, or `POST /api/backups`. COGNITION snapshots `system.db` and `owner.db` with SQLite `VACUUM INTO` (transactionally consistent while running) into `~/Library/Application Support/COGNITION/backups/backup-<time>/` with a `manifest.json` of SHA-256 checksums and schema versions. Guest workspaces are transient and not backed up.

## Verify
Architect → System → *Verify*, or `node apps/server/src/main.ts verify <backup-name>` — recomputes checksums and runs `PRAGMA integrity_check` + `foreign_key_check` on each file, read-only.

## Restore
1. Quit COGNITION (the restore command refuses to run while the server answers).
2. `node apps/server/src/main.ts backups` to list, then `node apps/server/src/main.ts restore <backup-name>`.
3. The backup is verified first; current databases are **moved aside** (never deleted) to `backups/pre-restore-<time>/`, so a restore can itself be undone by copying those files back.

## Export / import memories
Architect → Memory → *Export* downloads `cognition-memories-<date>.json`. *Import* accepts that format; imported memories keep provenance, are marked `source: import`, capped at reliability 0.8, and anything instruction-like is held for review.

## Delete everything
Quit COGNITION and remove `~/Library/Application Support/COGNITION`. Remove the app from `~/Applications` if installed. Nothing else is written outside these locations (the browser/WKWebView keeps only the session cookie).
