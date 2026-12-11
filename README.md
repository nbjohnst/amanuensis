# Amanuensis CLI

Amanuensis is a single-learner, local-first CLI for preserving an exact place through nested prerequisite detours. A held seam stays open until qualifying evidence exists and the learner explicitly authorizes resolution.

For provider-independent LLM continuation rules and the complete command contract, see [`Amanuensis-handoff.md`](Amanuensis-handoff.md).

This repository is independent of Kuperin Mind Quilt Explorer. Amanuensis stores its own navigation stack, evidence ledger, ordered events, checkpoint, and command receipts in one SQLite database.

## Requirements

- Node.js 26 LTS
- npm
- A platform supported by `better-sqlite3` 13.2.0, or a local native build toolchain

The package is strict TypeScript and declares `node >=26`. Runtime validation uses Zod 4. SQLite access uses `better-sqlite3` 13.2.0.

## Install, build, and test

```sh
nvm install 26
nvm use 26
npm ci
npm run build
npm test
npm run acceptance
npm run validate
```

The suite uses `node:test`. It includes real child-process termination before commit and after commit/before acknowledgment for both published command v1 and the H1 command-v2 history path.

`npm run acceptance` executes all twelve AC-method fixtures through separate CLI processes, verifies the revision-4 restart, completes revision 12, validates a standalone export, and compares a replayed checkpoint with the original. `npm run history:acceptance` executes the mixed-version difference-of-squares seam-history scenario. `npm run tutor:acceptance` executes the H1-native mock-provider handoff through revisions 4–7. `npm run validate` runs the build, schema consistency check, automated tests, and all three acceptance runners in one platform-neutral command.

GitHub Actions is configured to run the same checks on Linux x64, Windows x64, and macOS arm64. See [`docs/cross-platform-validation.md`](docs/cross-platform-validation.md) for executed results and current limitations. The transaction, replay, and rejection guarantees are detailed in [`docs/recovery.md`](docs/recovery.md), and stable CLI failure codes are listed in [`docs/diagnostics.md`](docs/diagnostics.md).

Version 0.2.0 is the released baseline. H1 seam-history and the P2 minimal tutoring adapter are merged on `main` but remain unreleased. See [`docs/seam-history.md`](docs/seam-history.md) for H1 contracts and [`docs/p2-tutoring-adapter.md`](docs/p2-tutoring-adapter.md) for the adapter authority boundary and operational limits.

## Seam-history development commands

H1 records separate occurrences of recurring conceptual difficulty and exact instructional micro-loop entries. It does not infer mastery from frequency or assisted correctness.

```sh
npm run history:acceptance

node dist/src/cli.js history \
  --db <state.sqlite> \
  --concept-id concept:difference-of-squares

node dist/src/cli.js export \
  --db <state.sqlite> \
  --out <history-export.json> \
  --format-version 2

node dist/src/history-consumer.js <history-export.json>
```

Use `history-context --occurrence-id <id>` for a minimal selected context. Add `--include-related-concept` only when related history is intentionally required; unrelated learner history is never included by that selector.

## P2 tutoring adapter

P2 adds a thin provider-neutral CLI around the trusted Amanuensis CLI. Providers receive a scoped authoritative context and may return instruction plus an advisory semantic action. The trusted host supplies command IDs, revisions, frame and occurrence IDs, and exact learner responses. Providers never write SQLite and a model proposal is never proof that a command committed.

Run the deterministic mock-provider handoff:

```sh
npm run tutor:acceptance
```

Inspect a saved session without mutation:

```sh
node dist/src/tutor/cli.js \
  --db <state.sqlite> \
  --provider mock-a \
  --message ""
```

Mutation is deliberately two-step. First generate and inspect a concrete proposal; the response contains `proposalPreviewId` and the complete `concreteCommand` but does not mutate state. Then approve that exact stored command in a separate process without another provider call:

```sh
node dist/src/tutor/cli.js --db <state.sqlite> --provider mock-a --message /resume
node dist/src/tutor/cli.js --db <state.sqlite> --approve <proposal-preview-id>

node dist/src/tutor/cli.js --db <state.sqlite> --provider mock-a --message /teach
node dist/src/tutor/cli.js --db <state.sqlite> --approve <proposal-preview-id>

node dist/src/tutor/cli.js \
  --db <state.sqlite> \
  --provider mock-a \
  --message "Four groups of −1 combine to −4." \
  --assistance prompted
node dist/src/tutor/cli.js --db <state.sqlite> --approve <proposal-preview-id>
```

The former `--authorize` option is rejected because it would grant permission before the concrete proposal is visible.

If a trusted CLI process ends without a receipt or explicit rejection, the adapter preserves the exact command in an owner-only recovery file. Retry it after restart without contacting a provider again:

```sh
node dist/src/tutor/cli.js --db <state.sqlite> --retry-pending
```

Tutor execution and recovery locks are process-owned. A later process automatically reclaims locks abandoned by a dead owner, including a reaper interrupted while recovering another dead process. It never reclaims a lock whose owner is still alive. For safe diagnosis and the stop-all-writers manual procedure, see [`docs/recovery.md`](docs/recovery.md#tutoring-adapter-lock-recovery).

OpenAI and Gemini calls require `--live`, provider-specific API credentials, and an explicitly configured model ID:

```sh
OPENAI_API_KEY=... AMANUENSIS_OPENAI_MODEL=... \
  node dist/src/tutor/cli.js --db <state.sqlite> --provider openai --message "" --live

GEMINI_API_KEY=... AMANUENSIS_GEMINI_MODEL=... \
  node dist/src/tutor/cli.js --db <state.sqlite> --provider gemini --message "" --live
```

Ordinary tests and CI never make provider calls. See [`docs/p2-tutoring-adapter.md`](docs/p2-tutoring-adapter.md) for the protocol, security boundary, and manual validation procedure.

## Deepest-detour restart demo

```sh
npm run demo
```

The demo deletes only `.demo/`, initializes `.demo/amanuensis.sqlite`, applies acceptance fixtures 01–04, closes the writer, and invokes `show` in a fresh process. The fresh process reads only committed local state and prints revision 4, the exact deepest prompt, both ancestors, visual pause state, return path, and `Draw four groups of −1.`

The equivalent commands are:

```sh
node dist/src/cli.js init --db .demo/amanuensis.sqlite
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/01-hold-ac.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/02-descend-integers.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/03-descend-sign.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/04-pause-visual.json
node dist/src/cli.js show --db .demo/amanuensis.sqlite
```

## Continue, return, assess, and resolve

Fixtures 05–09 resume visual study, record the signed-multiplication response, explicitly return, record `4 and −1`, and explicitly return to the original AC seam. At revision 9 the original seam is still open.

```sh
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/05-resume.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/06-evidence-sign.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/07-return-to-integers.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/08-evidence-pair.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/09-return-to-ac.json
```

Fixtures 10–12 record an assisted original attempt, record a fresh unhinted transfer item with factoring and explanation assessed independently, and then carry the explicit learner-authorized resolution command.

```sh
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/10-assisted-original.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/11-unhinted-transfer.json
node dist/src/cli.js apply --db .demo/amanuensis.sqlite --command fixtures/acceptance/12-resolve-ac.json
```

Assisted evidence cannot resolve a seam. Resolution requires evidence tied to the active original seam, no assistance, correct factoring, a correct explanation, a qualifying assessment, and `learnerAuthorized: true` in a command accepted by the trusted CLI.

## Export, consume, and replay

Create the versioned JSON handoff and validate it with the independent read-only consumer:

```sh
npm run export:demo
node dist/src/history-consumer.js .demo/export.json
```

On SQL schema 3, export and replay-copy default to export version 2. The frozen export-v1 path accepts only an actual schema-2 database and fails explicitly rather than labeling a schema-3 database as schema 2.

Rebuild a checkpoint from ordered events in a SQLite backup and export the rebuilt copy:

```sh
node dist/src/cli.js replay-copy \
  --db .demo/amanuensis.sqlite \
  --copy .demo/replayed.sqlite \
  --out .demo/replayed-export.json \
  --format-version 2
```

The automated replay test deliberately replaces the copied checkpoint, rebuilds it from events, and compares the complete rebuilt export with the original using one fixed export timestamp. Unknown, malformed, incomplete, and internally inconsistent event records are rejected before the checkpoint is updated.

## Atomic command contract

Every external command is strictly validated before use. The writer starts `BEGIN IMMEDIATE`, then checks `command_receipts` before comparing the expected revision. An identical retry returns its original receipt even though its expected revision is now old. Reusing the ID with different content, submitting a new stale command, or attempting an illegal transition rolls back without changing events, checkpoint, or receipts.

One transaction commits the ordered event, checkpoint projection, and receipt. Event payloads contain their IDs, occurrence timestamps, item versions, exact items and responses, assistance, rubric versions, and assessment outcomes. Replay consumes those recorded values and never regenerates them.

## Versions and files

- SQL schema: version 3, adding `migrations/003_seam_history.sql`
- Event formats: immutable version 1 in `src/schema.ts`; version 2 in `src/history-schema.ts`
- Checkpoint: version 1 in `schemas/checkpoint.v1.schema.json` and `src/schema.ts`
- Capture ledger: version 1 in `src/history-schema.ts`
- Exports: immutable version 1 in `src/schema.ts`; version 2 independently validated by `src/history-consumer.ts`
- Acceptance sequence: `fixtures/acceptance/01-*.json` through `12-*.json`
- Seam-history sequence: `fixtures/seam-history/01-*.json` through `10-*.json`
- Older migration fixture: `fixtures/older-schema-v1.sql`

## Deliberately deferred

There is no GUI, Android client, service, graph database, orchestration framework, or Rust component. P2 contains opt-in OpenAI and Gemini adapters, but models can only propose semantic actions and cannot write SQLite directly. Amanuensis does not implement teacher authentication or a dashboard.

The two-model fresh-chat handoff remains a manual check rather than part of the automated suite. It was performed on December 9, 2026 with fresh Google Gemini and OpenAI ChatGPT conversations, followed by a real command-mediated transition and re-export. See [`docs/handoff-validation.md`](docs/handoff-validation.md) for the results, limitations, and discrepancies.
