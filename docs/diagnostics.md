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
| Rejected transition | `PAUSED`, `NOT_PAUSED`, `NOT_ACTIVE_CHILD`, `ROOT_CANNOT_RETURN`, `WRONG_EVIDENCE_FRAME`, `OCCURRENCE_METADATA_REQUIRED`, `INACTIVE_OCCURRENCE`, `EVIDENCE_RESPONSE_MISMATCH`, `OUTCOME_ASSISTANCE_MISMATCH`, `OUTCOME_ASSESSMENT_MISMATCH`, duplicate/cross-occurrence history codes, and other deterministic transition codes | Preserve state and propose a legal operation. |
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

## Tutoring adapter diagnostics

The tutoring adapter preserves core CLI codes such as `STALE_REVISION` and adds host/provider codes:

| Codes | Meaning |
|---|---|
| `PROVIDER_DISABLED`, `PROVIDER_CONFIG` | Live use was not explicitly enabled or credentials/model configuration are absent. |
| `PROVIDER_TIMEOUT`, `PROVIDER_NETWORK`, `PROVIDER_HTTP` | The provider request failed. The adapter does not automatically retry billable calls. |
| `PROVIDER_REFUSAL`, `PROVIDER_INCOMPLETE`, `PROVIDER_INVALID_RESPONSE` | No valid provider response is available for command construction. |
| `INVALID_PROVIDER_PROPOSAL`, `UNAUTHORIZED_RESOLUTION`, `UNAUTHORIZED_NAVIGATION` | Model output violates the provider-neutral proposal policy. |
| `PROPOSAL_NOT_PERMITTED`, `UNAUTHORIZED_MASTERY_CLAIM`, `ASSISTANCE_REQUIRED` | The trusted host rejected a semantically unsafe proposal before CLI submission. |
| `CONTEXT_REVISION_CHANGED`, `CONTEXT_OCCURRENCE_MISMATCH`, `CONTEXT_ANCESTRY_MISMATCH` | Independently read authoritative projections could not be combined safely. Reload them. |
| `COMMAND_IN_PROGRESS` | Another live tutor process owns the command lifecycle. Retry only after that process finishes. |
| `PENDING_COMMAND_EXISTS` | A different unacknowledged command must be recovered before submitting this command. |
| `CORRUPT_EXECUTION_LOCK`, `CORRUPT_REAPER_LOCK`, `EXECUTION_LOCK_OWNERSHIP_LOST` | Stop mutation and preserve the lock and pending artifacts for diagnosis; the adapter will not infer ownership from malformed data or delete a live owner's execution lock. |
| `CLI_UNCERTAIN` | The CLI ended without an acknowledgment or explicit rejection. Retry the exact preserved command and command ID. |

Provider diagnostics are sanitized: API keys, provider response bodies, and raw network errors are not included.
