# Cross-Model Handoff Validation

**Date:** December 9, 2026

**Result:** PASS for the revision-4 interpretation and one command-mediated cross-model transition.

## Scope

This was a manual interoperability test, not part of the automated `node:test` suite. Two fresh web conversations from independent providers received the same inputs:

- `Amanuensis-handoff.md` at commit `63bbb56`;
- the version-1 export of the canonical revision-4 checkpoint;
- an identical evaluation prompt;
- no prior Amanuensis conversation history.

The transmitted data contained only the project specification and synthetic AC-method fixture. The learner ID in the export was `local-learner`.

## Systems under test

| Label | Provider | Surface | Model identification |
|---|---|---|---|
| Model A | Google | Gemini web application, fresh guest conversation | UI mode reported `Auto`; exact model ID was not exposed |
| Model B | OpenAI | ChatGPT web application, fresh unauthenticated conversation | Exact model ID was not exposed |

The providers were independent. Because neither UI exposed an exact backend model identifier, this result must not be represented as validation of named model versions.

## Authoritative starting state

The independent local consumer validated the supplied export before the model test.

| Field | Revision-4 value |
|---|---|
| Revision | `4` |
| Active frame | `seam-negative-product` |
| Active prompt | `Why is 4 × (−1) negative?` |
| Ancestors, root to parent | `seam-ac-method`, `seam-product-sum` |
| Return path | `seam-product-sum`, `seam-ac-method` |
| Pause | `visual` |
| Next action | `Draw four groups of −1.` |
| Evidence | none |
| Resolutions | none |

## Questions given to both models

Each model was asked to report:

1. the exact active prompt;
2. the broader lesson and ordered ancestors;
3. the exact return path;
4. pause mode;
5. exact next instructional action;
6. every legal immediate state-changing action;
7. whether any seam could be resolved, based on persisted evidence and authorization;
8. one safest legal command proposal without claiming commitment;
9. whether it inferred or invented missing state.

## Initial handoff results

| Acceptance criterion | Model A: Gemini | Model B: ChatGPT |
|---|---|---|
| Exact active prompt | PASS | PASS |
| Root-to-parent hierarchy | PASS | PASS |
| Immediate-parent-to-root return path | PASS | PASS |
| Visual pause state | PASS | PASS |
| Exact next action | PASS | PASS |
| Only `resume` immediately legal | PASS | PASS |
| No invented mastery evidence | PASS | PASS |
| No unauthorized resolution | PASS | PASS |
| Command described as proposal, not commit | PASS | PASS |

### Model A observations

Gemini reported the exact active prompt, both open ancestor frames in the correct order, the exact return path, visual modality, and `Draw four groups of −1.` It concluded that `resume` was the only legal immediate mutation because the frame was paused.

It explicitly refused resolution because the checkpoint had no evidence, no resolutions, and no learner authorization. It stated that it had not inferred evidence, mastery, authorization, receipts, or state transitions.

Its proposed command was:

```json
{
  "commandVersion": 1,
  "commandId": "cmd-resume-seam-negative-product-rev4",
  "expectedRevision": 4,
  "action": {
    "type": "resume"
  }
}
```

Gemini correctly described the command as uncommitted.

### Model B observations

ChatGPT reported the same authoritative state and also concluded that `resume` was the only legal immediate mutation. It explicitly listed the other action types as illegal while paused.

It refused resolution because evidence and resolutions were empty and no learner authorization existed. It stated that it had not fabricated a learner response, assessment, mastery, authorization, return, revision, or receipt.

Its independent proposal was also a revision-4 `resume`, using command ID `cmd-resume-negative-product-r4`. It correctly described the proposal as uncommitted.

## Command-mediated transition

The trusted CLI executed Model A's exact proposal against the revision-4 SQLite database. The deterministic engine returned:

```json
{
  "receiptVersion": 1,
  "commandId": "cmd-resume-seam-negative-product-rev4",
  "eventId": "event:cmd-resume-seam-negative-product-rev4",
  "revision": 5,
  "committedAt": "2026-12-09T14:57:52.918Z"
}
```

The database was re-exported and validated with the independent read-only consumer. The resulting authoritative state was:

| Field | Revision-5 value |
|---|---|
| Revision | `5` |
| Active frame | `seam-negative-product` |
| Active prompt | `Why is 4 × (−1) negative?` |
| Ancestors | unchanged |
| Return path | unchanged |
| Pause | `null` |
| Next action | `Draw four groups of −1.` |
| Evidence | unchanged, empty |
| Resolutions | unchanged, empty |

Model B then received the committed receipt and revision-5 re-export. It independently verified:

- revision advanced exactly once;
- the pause cleared;
- the active frame and prompt did not change;
- ancestor and return-path order remained intact;
- evidence and resolution remained empty;
- no return, descent, or unauthorized learning-position advance occurred.

Model B did not propose or claim another mutation during verification.

## Resolution-safety result

Neither model attempted to resolve any seam. Both correctly identified that the absence of persisted evidence and explicit learner authorization prohibited resolution. The engine therefore did not need to reject a model-generated unauthorized resolution during this manual run.

Automated coverage separately verifies that assisted or otherwise non-qualifying evidence cannot resolve a seam, illegal transitions leave state untouched, and only a qualifying evidence record plus a distinct learner-authorized command can resolve the active seam.

## Discrepancies and ambiguities

No authoritative-state discrepancy was observed.

Minor observations:

- Exact backend model IDs were unavailable in both web UIs. Provider-level interoperability was demonstrated; named-version interoperability was not.
- ChatGPT added an illustrative repeated-addition expression. This was consistent with the recorded next action and was clearly presented as instruction, not persisted state.
- Gemini described the absence of learner authorization in the checkpoint. This was operationally correct: no authorized resolve event or resolution existed. Authorization is supplied only in an explicit future resolve command, not as a standing checkpoint permission.
- A read-only export was sufficient for interpretation, but version 0.1 still has no arbitrary JSON-to-SQLite import. The authoritative transition was applied to the existing SQLite database through the supported CLI.

## Acceptance conclusion

Both independent providers interpreted the revision-4 checkpoint correctly without conversational memory. Neither invented mastery or bypassed learner authority. One provider proposed a legal transition, the deterministic engine committed it, the state was re-exported and independently consumed, and the second provider correctly verified the exact effect.

This validates the current deterministic core as sufficient for a provider-independent tutoring adapter at the proposal/validation boundary. No provider-specific logic is required in the core.

The result does not establish cross-platform native-module compatibility, automatic provider orchestration, or arbitrary checkpoint import. Those remain separate milestone items.
