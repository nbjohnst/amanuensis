# Operational Diagnostics

**Date:** December 9, 2026

The CLI writes one JSON object to standard error and exits nonzero when an operation fails:

```json
{"code":"STALE_REVISION","message":"Expected revision 3, but current revision is 4."}
```

Callers should branch on `code`. The human-readable `message` is explanatory and is not a stable parsing interface.

## Error categories

| Category | Codes | Caller response |
|---|---|---|
| Invalid proposal | `INVALID_EXTERNAL_JSON`, `UNKNOWN_COMMAND_VERSION`, `LEARNER_AUTHORIZATION_REQUIRED` | Correct the proposal. Do not retry it unchanged. |
| Concurrency or identity conflict | `STALE_REVISION`, `COMMAND_ID_REUSED` | Reload authoritative state. Re-evaluate a stale action; never reuse an ID for different content. |
| Rejected transition | `PAUSED`, `NOT_PAUSED`, `NOT_ACTIVE_CHILD`, `ROOT_CANNOT_RETURN`, `WRONG_EVIDENCE_FRAME`, `OCCURRENCE_METADATA_REQUIRED`, `INACTIVE_OCCURRENCE`, `EVIDENCE_RESPONSE_MISMATCH`, `OUTCOME_ASSISTANCE_MISMATCH`, duplicate/cross-occurrence history codes, and other deterministic transition codes | Preserve state and propose a legal operation. |
| Compatibility | `SCHEMA_VERSION_MISMATCH`, `UNSUPPORTED_CHECKPOINT_VERSION`, `UNKNOWN_EVENT_VERSION`, `EXPORT_SQL_SCHEMA_INCOMPATIBLE` | Stop and use software that explicitly supports the recorded version. Do not coerce data. |
| Integrity | `CORRUPT_CHECKPOINT`, `CORRUPT_EVENT_RECORD`, `EVENT_RECORD_MISMATCH`, `CHECKPOINT_MISSING` | Stop reconstruction and preserve the failing database for diagnosis. |
| Operational | `PERSISTENCE_FAILURE` | The SQLite operation failed. Preserve the command ID and retry only after the underlying storage condition is understood. |
| Unexpected | `UNEXPECTED` | Treat as an unclassified implementation or host failure and preserve diagnostic output. |

Transition error codes are deliberately specific because the adapter must distinguish a rejected proposal from a technical failure without parsing prose.

## Idempotent success

An already-committed identical command is not an error. It returns the original version-1 receipt, including its original event ID, revision, and commit timestamp. The response intentionally does not distinguish the first acknowledgment from recovery of that acknowledgment: both describe the same single committed effect.

If acknowledgment was lost, retry the exact command JSON with the same command ID. Never generate a replacement command ID merely because the first process or connection ended.

## Learner authorization

A `resolve` proposal without literal `learnerAuthorized: true` produces `LEARNER_AUTHORIZATION_REQUIRED`. This diagnostic does not create authorization and does not change the resolution rule; it makes the existing authority boundary visible to callers before generic schema validation.

## Scope

These codes are a CLI diagnostics contract. H1 leaves command, receipt, event, checkpoint, and export version 1 unchanged while adding command 2, event 2, capture ledger 1, export 2, and SQL schema 3 as separate contracts.

Export version 1 is limited to SQL schema 2. Current schema-3 databases use export version 2; the trusted CLI refuses to emit a falsely labeled legacy export.
