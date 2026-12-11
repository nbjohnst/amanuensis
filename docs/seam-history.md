# Seam History and Instructional Micro-Loops

**Status:** H1 merged on `main`; not included in the published v0.2.0 tag

**Baseline:** v0.2.0

H1 adds an event-derived, read-only history projection without changing checkpoint version 1 or any published version-1 command, event, receipt, checkpoint, or export definition.

## Versioned contracts

| Contract | Version | Source of validation |
|---|---:|---|
| SQL schema | 3 | `migrations/003_seam_history.sql` |
| Command | 2 | `src/history-schema.ts`, `schemas/command.v2.schema.json` |
| Event | 2 | `src/history-schema.ts`, `schemas/event.v2.schema.json` |
| Capture ledger | 1 | `src/history-schema.ts`, `schemas/capture-ledger.v1.schema.json` |
| Export | 2 | `src/history-schema.ts`, `schemas/export.v2.schema.json` |
| Checkpoint | 1, unchanged | `src/schema.ts`, `schemas/checkpoint.v1.schema.json` |
| Receipt | 1, unchanged | `src/schema.ts` |

The JSON Schema artifacts are generated from the strict Zod contracts. Run `npm run schemas:generate` after an intentional contract change and `npm run schemas:check` to detect drift.

## Authority model

Ordered events remain authoritative. A version-2 occurrence-aware `hold` or `descend` applies the existing navigation transition and appends its `SeamOccurrence` in the same `BEGIN IMMEDIATE` transaction as the checkpoint and receipt. A linked evidence/verification action likewise records the existing evidence and its micro-loop entry atomically.

Pure instructional entries increment the global revision but do not change the active frame, pause, evidence, return path, resolution, or mastery. The capture ledger is reconstructed by replay; it is not an independently writable table.

`occurrenceId`, `conceptId`, and `frameId` are intentionally different:

- `occurrenceId` identifies one encounter with difficulty;
- `conceptId` groups recurring encounters when that identity is actually known;
- `frameId` belongs to navigation and cannot substitute for either history identity.

An occurrence status is derived from events. `returned` means navigation returned to the parent; it does not mean resolved or mastered. Outcomes such as prompted correctness and independent explanation are recorded observations, not automatic mastery states.

## Legacy activation policy

Migration 3 adds a `seam_history_v1` capability flag and database triggers.

1. A migrated legacy database begins with history capture disabled. Existing command-v1 behavior remains unchanged, so historical version-1 events replay without fabricated occurrence or concept identities.
2. The first valid command-v2 operation enables history capture inside the same transaction that appends its event.
3. After activation, command-v1 `hold` and `descend` are rejected with `OCCURRENCE_METADATA_REQUIRED`; inventing missing occurrence metadata is prohibited.
4. Other legal command-v1 transitions remain accepted, but the H1 writer records them inside event v2 as `legacy-action` operations so occurrence status can be derived and the database guard remains effective.
5. An identical retry of a previously committed command still returns its original receipt before revision or activation checks.
6. The released v0.2.0 writer rejects SQL schema 3. Independently, the schema-3 trigger rejects event-v1 inserts after H1 activation and rejects unsupported event versions even if a caller bypasses application validation.

The first H1 occurrence may descend from a legacy frame that has no occurrence record. In that case `parentOccurrenceId` remains `null`; the parent frame and `parentObjective` are preserved, but an occurrence identity is not fabricated retroactively.

## CLI inspection

Run the deterministic history fixture:

```sh
npm run history:acceptance
```

List both recorded encounters with difference of squares:

```sh
node dist/src/cli.js history \
  --db <state.sqlite> \
  --concept-id concept:difference-of-squares
```

Inspect one occurrence:

```sh
node dist/src/cli.js history \
  --db <state.sqlite> \
  --occurrence-id h1-occurrence-dos-a
```

Build a provider-safe context containing only the selected occurrence and its ancestor frames:

```sh
node dist/src/cli.js history-context \
  --db <state.sqlite> \
  --occurrence-id h1-occurrence-dos-b
```

Related occurrences with the same non-null concept ID are included only when explicitly requested:

```sh
node dist/src/cli.js history-context \
  --db <state.sqlite> \
  --occurrence-id h1-occurrence-dos-b \
  --include-related-concept
```

The history report exposes `occurrenceFrequency` separately from evidence, outcomes, uncertainty, occurrence status, and `resolutionRecorded`. It makes no derived mastery claim.

## Export and independent validation

Create and validate export v2:

```sh
node dist/src/cli.js export \
  --db <state.sqlite> \
  --out <history-export.json> \
  --format-version 2

node dist/src/history-consumer.js <history-export.json>
```

Export v2 contains checkpoint v1, its active projection, capture ledger v1, and the original event revision, event ID, commit timestamp, source provenance, evidence references, outcomes, and exact instructional content for each captured record. It remains read-only; H1 adds no JSON-to-SQLite import.

Export v1 and its independent consumer remain frozen for historical schema-2 handoffs. A schema-3 database cannot be exported as version 1: the CLI returns `EXPORT_SQL_SCHEMA_INCOMPATIBLE` instead of misreporting the SQL schema. Export and replay-copy default to version 2 on this branch; `--format-version 2` may still be supplied explicitly.

## Instructional-history integrity

Ordinary micro-loop capture is permitted only for the active, unpaused occurrence. H1 does not provide a retrospective-annotation operation. An inactive occurrence produces `INACTIVE_OCCURRENCE`, and a paused active occurrence produces `PAUSED`; both leave authoritative state unchanged.

When an entry links evidence, an observed learner-response entry must exactly equal the recorded evidence response. Assisted evidence cannot carry `independent-application` or `independent-explanation`, and unassisted evidence cannot carry `prompted-correctness`. Prompted correctness additionally requires at least one explicitly correct assessment component; unknown or wholly incorrect assessment cannot support that observation. The writer, mixed-version replay, and independent export-v2 consumer all enforce these consistency rules.

## Acceptance fixture

`fixtures/seam-history/` starts with one legacy version-1 parent frame, then activates H1 with two separate occurrences of `concept:difference-of-squares`:

- occurrence A records multiplication/distribution, cancellation, zero-product reasoning, a prompted correct answer, explicit remaining uncertainty, and a return without resolution;
- occurrence B has a different frame and occurrence ID, preserves its own uncertainty, and remains held and unresolved.

This produces a mixed version-1/version-2 history by design and proves that legacy records remain replayable without retrospective concept attribution.

## Deliberate limits

H1 does not add teacher accounts, permissions, multi-learner storage, predictive retention scoring, autonomous mastery, multiple suspended roots, a dashboard, or a new resolution rule. The separate P2 adapter consumes H1 through scoped read projections and trusted CLI commands; it does not change the H1 contracts.
