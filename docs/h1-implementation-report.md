# H1 Seam-History Implementation Report

**Date:** December 10, 2026

**Branch:** `feature/p2-h1-seam-history`

**Baseline:** `v0.2.0` (`161d704d540519c6ab45498f12ba4eccfd1c9195`)

**Package version:** 0.2.0, unchanged

## Implementation summary

H1 adds command and event version 2, capture ledger version 1, export version 2, and SQL schema version 3. Checkpoint version 1, receipt version 1, and every published version-1 schema remain unchanged.

The ordered event ledger remains authoritative. Capture history is rebuilt by mixed-version replay rather than stored in a second writable projection. Occurrence-aware navigation and linked evidence recording use the existing single `BEGIN IMMEDIATE` command boundary, so navigation, history, checkpoint revision, event, and receipt commit or roll back together.

Implemented surfaces:

- strict Zod and generated JSON schemas for command 2, event 2, capture ledger 1, and export 2;
- distinct concept, occurrence, frame, loop, attempt, entry, evidence, provenance, and outcome identities;
- chronological micro-loop entries and evidence links;
- derived occurrence statuses that preserve the difference among held, paused, returned, and resolved;
- mixed event-v1/event-v2 replay;
- independent export-v2 validation;
- read-only `history` and deliberately scoped `history-context` CLI commands;
- an explicit schema-3 capability and database write guard;
- the ten-step difference-of-squares acceptance fixture.

## Actual local acceptance output

Executed with Node 26.14.0 on macOS arm64:

```json
{
  "acceptance": "passed",
  "platform": "darwin",
  "architecture": "arm64",
  "node": "v26.14.0",
  "fixtures": 10,
  "finalRevision": 10,
  "conceptFrequency": 2,
  "occurrenceAStatus": "returned",
  "occurrenceBStatus": "held",
  "exportValidated": true,
  "mixedVersionReplayEquivalent": true,
  "providerContextIsolated": true,
  "receiptRevisions": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
}
```

The two occurrence commands produced version-1 receipts while committing event-v2 operations:

```json
{"receiptVersion":1,"commandId":"h1-cmd-occurrence-a","eventId":"event:h1-cmd-occurrence-a","revision":2,"committedAt":"2026-12-10T15:24:55.101Z"}
{"receiptVersion":1,"commandId":"h1-cmd-occurrence-b","eventId":"event:h1-cmd-occurrence-b","revision":9,"committedAt":"2026-12-10T15:24:55.651Z"}
```

The final concept report returned frequency 2. Occurrence A was `returned`, retained five ordered entries (including the three required instructional steps), recorded `assistance: "prompted"`, preserved explicit uncertainty, and had no resolution. Occurrence B used a distinct occurrence and frame ID, remained `held`, preserved its independent uncertainty, and had no evidence or resolution.

## Validation

Local `npm run validate` result:

- generated schema consistency: 4/4 verified;
- automated tests: 27 passed, 0 failed;
- original AC-method acceptance: 12/12 passed;
- H1 seam-history acceptance: 10/10 passed;
- original revision-4 restart and replay equivalence: passed;
- mixed-version checkpoint and capture-ledger replay equivalence: passed;
- independent export-v1 and export-v2 validation: passed.

Covered H1 failure modes include real command-v2 process death before commit and after commit/before acknowledgment, identical retry, stale revision, reused command ID, duplicate occurrence and entry IDs, invalid cross-occurrence evidence and loop references, history-incomplete v1 navigation, unknown and contradictory event versions, migration-3 late-DDL rollback, and rejected direct legacy writes.

## Legacy writer verification

The actual v0.2.0 source was built from detached tag `v0.2.0` under Node 26.14.0 and asked to write an H1-activated disposable database. It exited 1 before mutation:

```json
{"code":"SCHEMA_VERSION_MISMATCH","message":"Expected SQL schema 2, found 3."}
```

An independent direct event-v1 insert after H1 activation was also rejected by SQLite with `SEAM_HISTORY_REQUIRES_EVENT_V2`. Tests compare events, checkpoint, receipts, and capability rows before and after rejection.

## Compatibility policy

Legacy version-1 histories migrate without retrospective occurrence or concept attribution. Command-v1 behavior stays unchanged until the first command-v2 history transaction. That transaction activates H1 atomically. Thereafter:

- command-v1 hold/descend is rejected because it lacks occurrence metadata;
- legal non-navigation command-v1 actions are stored in event v2 as validated legacy transitions;
- old writers and direct event-v1 inserts cannot write the H1 ledger;
- identical retries still return their original receipt before revision checking.

Export v1 remains a frozen compatibility artifact for historical schema-2 handoffs. A schema-3 database is rejected with `EXPORT_SQL_SCHEMA_INCOMPATIBLE` rather than exported with inaccurate schema metadata. Current-schema export and replay default to export v2 and its independent consumer. No import surface was added.

## Architectural review corrections

The post-implementation review identified three history-integrity gaps. The focused correction now:

- permits ordinary instructional entries only on the active, unpaused occurrence;
- requires an evidence-linked learner-response entry to match `evidence.response` exactly;
- rejects independent outcomes backed by assisted evidence and prompted correctness backed by unassisted evidence;
- applies the same linked-evidence checks in the independent export-v2 consumer; and
- rejects export v1 on schema-3 databases instead of reporting SQL schema 2.

Regression tests assert that every rejected entry leaves events, checkpoint, receipts, capability state, evidence, and capture history unchanged.

## Limitations and deferred work

- H1 is single-learner and local-only.
- Occurrence frequency is reported without a derived mastery score.
- Historical version-1 records receive no fabricated concept or occurrence IDs.
- No teacher accounts, permission system, dashboard, predictive retention score, generalized resolution rules, multiple suspended roots, provider APIs, or live model calls are included.
- The provider-neutral tutoring adapter remains paused and its uncommitted work is preserved separately from this branch.
- The focused post-review correction requires the same hosted three-platform CI matrix and final merge approval.

## Recommendation

The local implementation satisfies the scoped H1 behavioral contract and is ready for pull-request review. Resume the tutoring adapter only after this PR is reviewed and the three-platform CI matrix is green. The smallest next adapter step is to consume `history-context` for the active occurrence and request related concept history only through the explicit selection flag.
