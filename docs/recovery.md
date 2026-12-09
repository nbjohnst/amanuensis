# Recovery and Integrity Guarantees

**Date:** December 9, 2026

This document describes the recovery behavior implemented and automatically tested for the version 1 event, checkpoint, and export formats. It does not define an import feature: Amanuensis never writes an external export back into the authoritative SQLite database.

## Atomic command boundary

The trusted CLI validates external command JSON before beginning mutation. It then opens one `BEGIN IMMEDIATE` transaction and performs these operations in order:

1. look up the command ID and return the original receipt for an identical retry;
2. reject reuse of that ID with different command content;
3. check the expected revision for a new command;
4. validate the requested state transition;
5. insert the ordered event;
6. update the checkpoint projection;
7. insert the command receipt;
8. commit all three artifacts together.

A rejected command rolls back without changing events, checkpoint, or receipts. An interruption before commit leaves no partial artifacts. If the process exits after commit but before acknowledgment, a retry in a fresh process returns the original receipt and does not apply the transition again.

## Event replay validation

Replay treats the ordered event ledger as recorded data. Before rebuilding a checkpoint, the reader verifies every event row:

- `payload_json` must be valid JSON;
- the payload must be a complete version 1 event;
- both the indexed `event_version` column and payload version must be supported;
- event ID, command ID, revision, version, action type, and occurrence time in the payload must exactly match their indexed columns;
- event revisions must form an uninterrupted sequence;
- every recorded transition must remain legal when applied in order.

Unknown event versions produce `UNKNOWN_EVENT_VERSION`. Invalid or incomplete payloads produce `CORRUPT_EVENT_RECORD`. Column/payload disagreement produces `EVENT_RECORD_MISMATCH`. Replay reads and validates the complete ledger before opening the checkpoint-update transaction, so any of these failures leaves the existing checkpoint projection unchanged.

The replay acceptance check operates on a database backup, replaces only that copy's checkpoint, reconstructs it from events, and compares the resulting authoritative learning state with the original export.

## Migration safety

Each plain SQL migration and its `schema_migrations` record execute inside one `BEGIN IMMEDIATE` transaction. A failing DDL statement rolls back the entire migration, including earlier DDL in that file, and leaves the prior schema version recorded. Opening a database closes the connection before propagating a migration or compatibility failure.

Automated coverage migrates a populated version-1 database, verifies that its checkpoint and event history survive unchanged, then rebuilds the same checkpoint from those migrated events. A separate injected DDL-name conflict proves that a failed version-2 migration leaves no partially created command-receipt table. Read-only commands also verify SQL schema version 2 rather than silently inspecting a future schema.

## Export validation

The independent read-only consumer uses its own strict Zod definitions and rejects malformed, incomplete, extra-field, or unsupported-version JSON. After structural validation, it also verifies:

- frame and evidence IDs are unique;
- the active view exactly matches the checkpoint's active frame;
- the active frame is open;
- parent references exist and the ancestry has no cycles;
- exported ancestors and return path are exactly derived from checkpoint frames;
- a pause belongs to the active frame and preserves its exact next action;
- evidence refers to existing frames;
- resolutions refer to existing frames and evidence on the same frame;
- frame status and the resolution ledger agree.

Consumer rejection is read-only and therefore cannot alter SQLite. There is deliberately no arbitrary JSON-to-SQLite import surface in version 0.1.

## Automated coverage

`npm run validate` covers:

- real child-process exit before commit;
- real child-process exit after commit but before acknowledgment;
- retry in a fresh process with exactly one committed effect;
- stale, duplicate-ID, malformed, and illegal command rejection;
- complete twelve-command AC-method persistence and restart;
- export structural and semantic corruption rejection;
- unknown, malformed, incomplete, and column-inconsistent event rejection;
- unchanged checkpoint projection after failed replay;
- replay/export equivalence from a copied database;
- migration from the older SQL fixture;
- atomic rollback of a failed SQL migration;
- preservation and replay of a populated history after migration;
- explicit rejection of unsupported SQL and checkpoint versions;
- stable CLI diagnostics followed by fresh-process state verification.

These tests protect deterministic recovery from supported process failures and controlled data rejection. They do not claim recovery from arbitrary storage-device failure, hostile direct database editing, or an operating-system failure that violates SQLite's durability guarantees.
