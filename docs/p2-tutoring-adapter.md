# P2 Minimal Provider-Independent Tutoring Adapter

**Status:** Merged on `main` in merge commit `ad696bc7a9008b8c5de46acab98aa48bcb018877`; unreleased.

**Target:** v0.3.0 development candidate

P2 coordinates one tutoring turn without becoming an authority over learning state. It reads scoped state through the existing CLI, asks a replaceable provider for instruction and an optional semantic proposal, constructs a concrete versioned Amanuensis command for inspection, and accepts success only after the operator approves that exact stored command and the trusted CLI returns a receipt.

## Authority boundary

```text
Learner -> tutor CLI -> provider (instruction and advisory proposal)
                     -> trusted Amanuensis CLI -> SQLite ledger
```

The provider never receives the SQLite file and cannot supply authoritative command IDs, revisions, frame IDs, occurrence IDs, exact learner text, or learner authorization. P2 does not expose `resolve`, `return`, `hold`, or `descend` as provider actions. Evidence recording, navigation, and resolution remain separate operations.

State-changing proposals use a preview/approval protocol. The provider is called once, and the host builds an owner-only proposal artifact containing the displayed instruction, semantic proposal, exact command ID, expected revision, and full evidence assessment. The first invocation cannot mutate state. A separate `--approve <preview-id>` invocation loads and submits that exact command without calling or regenerating the provider response. The former pre-proposal `--authorize` option is rejected. No provider can autonomously resolve a seam or return to a parent.

## Authoritative context

`CliTutorCommandBridge.loadContext()` invokes export v2 through the trusted CLI. For an H1-native active frame, it separately invokes `history-context` without `--include-related-concept` and accepts the combination only when both projections have the same checkpoint revision, active occurrence, and ancestor frames. A changing revision causes a bounded reload.

The context contains the active frame, objective, misunderstanding, abstraction level, ancestors, return path, pause, next action, selected occurrence entries, active evidence, resolutions, and unresolved uncertainty. Related or unrelated occurrence histories are excluded by default.

A legacy active frame remains usable for navigation and ordinary version-1 evidence. Its `navigationKind` is `legacy`, and `occurrenceHistory` is `null`; the adapter never fabricates an occurrence or concept ID.

## Provider contract

Providers implement:

```ts
interface TutorProvider {
  readonly id: string;
  generate(context: TutorContext, learnerMessage: string): Promise<unknown>;
}
```

The cross-provider wire result has exactly two required fields:

```json
{
  "instructionalText": "...",
  "proposedActionJson": null
}
```

`proposedActionJson` may contain one semantic `resume`, `record-instruction`, or `record-evidence` proposal. It is JSON-parsed and validated locally. For instruction capture, the recorded exact content must equal the displayed instruction. For evidence capture, the trusted host supplies the exact active prompt and byte-preserved learner response.

The deterministic mock provider is used by tests. The OpenAI adapter uses stateless Responses API requests with structured output and `store: false`, following the [official OpenAI Responses API documentation](https://developers.openai.com/api/reference/resources/responses/methods/create). The Gemini adapter uses stateless Interactions API requests with structured JSON output and `store: false`, following the [Gemini Interactions API documentation](https://ai.google.dev/api/interactions).

Both real adapters use built-in `fetch`; no provider SDK or orchestration dependency was added. Model identifiers are configuration, not core assumptions.

## Live-provider configuration

Live calls require explicit operator opt-in and are never made during ordinary tests or CI:

```sh
OPENAI_API_KEY=... \
AMANUENSIS_OPENAI_MODEL=... \
node dist/src/tutor/cli.js \
  --db <state.sqlite> --provider openai --message "" --live

GEMINI_API_KEY=... \
AMANUENSIS_GEMINI_MODEL=... \
node dist/src/tutor/cli.js \
  --db <state.sqlite> --provider gemini --message "" --live
```

Provider failures are not automatically retried because network ambiguity may have cost implications. Errors contain stable sanitized codes and omit credentials, raw provider bodies, and raw network exceptions.

## Trusted command construction

The host maps semantic proposals to existing commands:

| Proposal | Trusted command |
|---|---|
| Resume | command v1 `resume` |
| Record instruction | command v2 `record-micro-loop-entry` |
| Record evidence on H1 occurrence | command v2 `record-evidence-and-micro-loop-entry` |
| Record evidence on legacy frame | command v1 `record-evidence` without invented history |

Command files are written with owner-only permissions and executed without shell interpolation. Before submission, the host also writes one owner-only `<database>.tutor-pending.json` recovery record. A receipt or explicit rejection removes it; ambiguous CLI termination preserves it so a fresh adapter process can retry the exact command and command ID with `--retry-pending`. The file is a recovery artifact, not authoritative learning state. Successful execution is followed by a fresh context load. `STALE_REVISION` is returned rather than changing the proposal's revision.

Pending-command publication uses an atomic no-clobber hard link on the database filesystem. A separate owner-token executor lock covers the complete publish → execute → cleanup lifecycle. While its owning process is alive, both identical and different submissions receive `COMMAND_IN_PROGRESS`; only the lock owner may remove the pending record. Locks abandoned by a dead process are reclaimed under a separate atomic reaper lock. A subsequent process can also reclaim a reaper abandoned by process death without removing a live executor or the uncertain pending command. This prevents an earlier identical submitter from deleting a newer command's recovery record and prevents an interrupted recovery attempt from permanently blocking continuation.

For the signed-multiplication slice, the trusted host additionally requires `factoring: "not-applicable"` and `outcome: "non-qualifying"`. That evidence cannot manufacture AC-method mastery.

## Validation

```sh
npm run tutor:acceptance
npm run validate
```

The acceptance fixture creates an H1-native signed-multiplication occurrence at revision 3, pauses it at revision 4, resumes at revision 5, records instruction at revision 6, records exact learner evidence at revision 7, terminates the process, and reloads revision 7 through another mock provider.

Automated tests cover legacy handling, context isolation, no-command responses, malformed and unauthorized proposals, exact preview approval without provider regeneration, stale revision rejection, lost-acknowledgment retry, adversarial two-process acquisition, a controlled three-process same-command/new-command cleanup sequence, process death during stale-lock reclamation, abandoned-reaper recovery, live-owner protection, provider failure, live opt-in, request isolation, error sanitization, and exact provider-switch recovery.

## Deliberate limitations

- The CLI performs one provider turn per process; it is the minimum vertical slice, not a conversational UI.
- Live OpenAI-to-Gemini validation requires separately configured API projects and is not represented by mock-provider tests.
- Assessment remains provisional provider input constrained by deterministic validation; educational correctness is not guaranteed by transaction integrity.
- The existing evidence schema does not separately identify the model that proposed an assessment. The linked learner-response micro-loop preserves learner provenance, while model-generated instruction entries preserve provider identity.
- P2 adds no new SQL, command, event, checkpoint, capture-ledger, receipt, or export version.
