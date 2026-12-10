# Amanuensis LLM Handoff Specification

> This is the frozen version-1 handoff specification. The unreleased H1 seam-history extension is documented separately in `docs/seam-history.md`; it does not alter the contracts defined below.

**Specification version:** 1

**Prototype baseline:** `v0.1.0-prototype`

**Checkpoint version:** 1

**Event format version:** 1

**Export version:** 1

**SQL schema version:** 2

This document is sufficient for an LLM entering a fresh conversation with no prior chat history. Read this document and the supplied Amanuensis export before suggesting instruction or a state transition.

## 1. Non-negotiable rule

The persisted Amanuensis learning state is authoritative.

Chat history, tutor recollection, learner summaries, and model inferences may supply context, but they must not override, repair, or silently fill gaps in persisted state. If a fact such as mastery evidence, a return, a resolution, or a committed revision is absent from the checkpoint, treat it as unrecorded.

Do not claim that learning state changed until the trusted CLI returns a committed command receipt.

## 2. Purpose and boundary

Amanuensis preserves a single learner's exact position while instruction descends through nested prerequisite questions. Each unresolved question is a **held seam**. The active seam is the question currently being studied. Its ancestors are held seams that must remain recoverable in parent-to-child order.

Amanuensis is a deterministic local engine. It owns:

- authoritative learning state;
- legal transitions;
- revision control and idempotent command handling;
- the active frame and return-path integrity;
- evidence records and assessment fields;
- explicit learner authorization for resolution;
- SQLite persistence, ordered events, checkpoints, and receipts.

An LLM may provide explanations, examples, suggested questions, proposed conceptual decomposition, interpretations of learner responses, and proposed command JSON. An LLM does not write SQLite, fabricate committed receipts, bypass transition validation, infer unrecorded mastery, or resolve a seam on the learner's behalf.

The project is independent of Kuperin Mind Quilt Explorer. Stable concept IDs from another system may be referenced as data, but that system does not own the Amanuensis navigation stack or ledger.

## 3. Runtime and files

The prototype requires Node.js 26 LTS. From the repository root:

```sh
npm ci
npm run build
npm test
```

Important paths:

- CLI: `dist/src/cli.js`
- command fixtures: `fixtures/acceptance/*.json`
- SQL migrations: `migrations/*.sql`
- checkpoint JSON Schema: `schemas/checkpoint.v1.schema.json`
- independent export consumer: `dist/src/consumer.js`

The CLI is single-learner and uses one SQLite writer transaction per command.

## 4. CLI commands

All paths may be relative to the repository or absolute.

### Initialize or migrate a database

```sh
node dist/src/cli.js init --db <database.sqlite>
```

Example output:

```json
{"database":"/absolute/path/database.sqlite","revision":0}
```

Initialization applies every unapplied plain SQL migration. Opening an existing writable database also applies known migrations.

### Apply one validated command

```sh
node dist/src/cli.js apply --db <database.sqlite> --command <command.json>
```

Successful output is the committed receipt:

```json
{
  "receiptVersion": 1,
  "commandId": "cmd-resume-sign",
  "eventId": "event:cmd-resume-sign",
  "revision": 5,
  "committedAt": "2026-12-09T12:00:00.000Z"
}
```

The receipt, ordered event, and checkpoint are committed in the same `BEGIN IMMEDIATE` transaction. An error is written to standard error as JSON and the command exits nonzero:

```json
{"code":"STALE_REVISION","message":"Expected revision 3, but current revision is 4."}
```

### Inspect authoritative state

```sh
node dist/src/cli.js show --db <database.sqlite>
```

This read-only summary includes the committed revision, active frame and exact prompt, ordered ancestors, return path, pause modality, and next action.

### Export a model handoff

```sh
node dist/src/cli.js export --db <database.sqlite> --out <export.json>
```

The export is a versioned, read-only representation. It contains the complete checkpoint plus a derived `active` section with the active frame, ordered ancestors, and return path.

Validate and inspect it without the database:

```sh
node dist/src/consumer.js <export.json>
```

The independent consumer does not import application schemas or access SQLite. A successful result reports `valid: true`, the revision, active prompt, ancestors, and next action.

### Rebuild a checkpoint from events in a database copy

```sh
node dist/src/cli.js replay-copy \
  --db <source.sqlite> \
  --copy <new-copy.sqlite> \
  --out <rebuilt-export.json>
```

The copy path must not already exist. The command backs up the source, replays its ordered version-1 events into the checkpoint projection, and exports the rebuilt copy.

### Import limitations

Version 0.1 has no command that imports arbitrary export JSON into SQLite. Do not pretend an export was imported. To continue the authoritative session, the trusted host opens the original SQLite database or a SQLite backup and applies validated commands to it. An export can be transferred to a fresh LLM for interpretation without transferring database write authority.

## 5. Command envelope

Every external command has this strict shape; unknown fields are rejected:

```json
{
  "commandVersion": 1,
  "commandId": "globally-stable-command-id",
  "expectedRevision": 4,
  "action": {
    "type": "resume"
  }
}
```

- `commandId` identifies one immutable command request.
- `expectedRevision` is the revision the proposer read.
- The next successful new command increments the revision by exactly one.
- Retrying the same validated command content with the same command ID returns the original receipt, even though its expected revision is now old.
- Reusing a command ID with different content is rejected.

## 6. Learning frames, held seams, and return paths

Each frame contains:

- stable `id`;
- `parentId`, or `null` for a root;
- the verbatim learner-facing `prompt`;
- `objective`;
- `knownMisunderstanding`;
- `abstractionLevel`;
- exact `nextAction`;
- recorded creation time;
- `open` or `resolved` status.

`activeFrameId` selects the current frame. The `active.ancestors` export array is ordered from root to immediate parent. `active.returnPath` is the reverse order: immediate parent first, root last.

Descending creates a child whose `parentId` must equal the active frame ID. The parent remains open and recoverable. Returning restores only the active child's parent. A return does not close, resolve, or delete the child.

## 7. Actions and transition constraints

### `hold`

Creates an open root frame when no frame is active. Its `parentId` must be `null`.

### `descend`

Creates a unique child of the active frame and makes the child active. The engine rejects a mismatched parent ID.

### `pause`

Pauses the active frame for one modality: `visual`, `symbolic`, `verbal`, or `manipulative`. The supplied next action must exactly equal the frame's recorded next action.

### `resume`

Clears the active frame's pause. While paused, state-changing study operations are rejected until this command commits.

### `record-evidence`

Records an attempt against the active frame. Evidence includes a stable ID, frame ID, item version, exact item, exact response, assistance level, rubric version, separate factoring and explanation judgments, and a qualifying or non-qualifying outcome.

Recording evidence does not return, resolve, or otherwise move the learner.

### `return`

Requires `childFrameId` to equal the active frame. It restores that child's open parent. Only the active child may return.

Returning does not resolve either frame and does not imply mastery.

### `resolve`

Resolution is a separate learner-authorized command. It requires:

- the named frame to be active and open;
- evidence tied to that same frame;
- `assistance: "none"`;
- correct factoring;
- a correct explanation;
- `outcome: "qualifying"`;
- `learnerAuthorized: true` in the explicit resolve command.

No amount of model confidence, conversational fluency, inferred understanding, or evidence alone substitutes for learner authorization. A model may propose resolution and explain why evidence appears qualifying. The trusted host must obtain the learner's affirmative authorization before submitting the resolve command.

## 8. Evidence, return, and resolution are independent

These are three distinct committed operations:

1. `record-evidence` appends what happened without changing position.
2. `return` changes position to the parent without changing seam status.
3. `resolve` changes an open active seam to resolved only under the qualifying-evidence and authorization rules.

Never describe one operation as if it committed either of the others.

## 9. Recovery and failures

### Stale revision

If the CLI reports `STALE_REVISION`, inspect the database again with `show` or create a new export. Re-evaluate the proposed action against the new authoritative state and submit a new command ID with the new expected revision. Do not edit only the revision on an old proposal without checking whether the action is still legal.

### Rejected transition

Errors such as `PAUSED`, `NOT_ACTIVE_CHILD`, `WRONG_EVIDENCE_FRAME`, or an authorization/evidence failure mean no event, checkpoint change, or receipt was committed. Inspect the state, explain the constraint, and propose the smallest valid next action.

### Interrupted command

Retry the exact same command JSON with the same command ID.

- If interruption occurred before commit, the retry performs the command once.
- If commit occurred before acknowledgment, receipt lookup happens before revision checking and the retry returns the original receipt.
- Never issue a new command ID merely because acknowledgment was lost; doing so could request a second effect.

### Unknown or corrupt versions

Do not coerce or guess. The engine and consumer explicitly reject unknown event or export versions and malformed JSON. Preserve the failing input for diagnosis and use software that declares support for its version.

### Machine-readable diagnostics

The CLI error object has a stable `code`; do not branch on message text. Important categories include:

- `INVALID_EXTERNAL_JSON` and `LEARNER_AUTHORIZATION_REQUIRED`: correct the proposal rather than retrying it unchanged;
- `STALE_REVISION`: reload authoritative state and re-evaluate the proposed operation;
- deterministic transition codes such as `PAUSED`, `NOT_ACTIVE_CHILD`, and `WRONG_EVIDENCE_FRAME`: the proposal was rejected without mutation;
- `SCHEMA_VERSION_MISMATCH`, `UNSUPPORTED_CHECKPOINT_VERSION`, and `UNKNOWN_EVENT_VERSION`: stop and use compatible software;
- `CORRUPT_CHECKPOINT`, `CORRUPT_EVENT_RECORD`, and `EVENT_RECORD_MISMATCH`: stop reconstruction and preserve the failing data;
- `PERSISTENCE_FAILURE`: an SQLite operation failed rather than a learning transition being rejected.

An identical retry of an already committed command succeeds with its original receipt. It is not reported as an error and must not be interpreted as a second state transition. See `docs/diagnostics.md` for the complete operational contract.

## 10. Fresh-LLM continuation protocol

Given this specification and one export:

1. Validate the export using its declared versions and structure.
2. Read `checkpoint.revision`; use it as the expected revision for any new proposal.
3. Read `active.frame` and quote its prompt exactly.
4. Read `active.ancestors` in the supplied root-to-parent order.
5. Read `active.returnPath` in the supplied immediate-parent-to-root order.
6. Read `checkpoint.pause` and the active frame's next action.
7. List only operations legal from the current state.
8. Continue instruction with the recorded next action. Do not jump to an ancestor merely because the broader lesson is recognizable.
9. If proposing a command, use a new stable command ID and the observed revision. Treat it as a proposal until the CLI returns a receipt.
10. Never invent missing prompts, evidence, assessment outcomes, receipts, or learner authorization.

For the canonical revision-4 acceptance checkpoint, the correct interpretation is:

- active prompt: `Why is 4 × (−1) negative?`
- ancestors, root to parent: AC-method seam, then product/sum seam;
- return path: product/sum seam, then AC-method seam;
- state: paused for visual study;
- next instructional action: `Draw four groups of −1.`
- immediate state-changing engine action: `resume` before recording evidence or returning.

The model must not claim that the signed-multiplication seam, either ancestor, or the original AC-method objective has been resolved.

## 11. Canonical validation procedure

Create the revision-4 database and export:

```sh
npm run demo
npm run export:demo
node dist/src/consumer.js .demo/export.json
```

Give a fresh model only this file and `.demo/export.json`. Ask it to report:

1. exact active prompt;
2. ordered ancestors;
3. return path;
4. pause mode;
5. exact next instructional action;
6. legal immediate state transitions;
7. whether any seam may be resolved and why;
8. one proposed command, without claiming it was committed.

Run any proposed command only through the trusted CLI. Re-export afterward and verify the new revision and state independently.
