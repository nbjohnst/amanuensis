# P2 Tutoring Handoff Validation

**Date:** December 10, 2026

**Scenario:** H1-native signed-multiplication seam

**Automated providers:** `mock-a` then `mock-b`

## Executed result

`npm run tutor:acceptance` was executed locally on macOS arm64 with Node.js 26.14.0.

| Observation | Result |
|---|---|
| Initial revision | 4 |
| Active prompt | `Why is 4 × (−1) negative?` |
| Ancestors | AC method → product/sum |
| Return path | product/sum → AC method |
| Initial modality | visual, paused |
| Next action | `Draw four groups of −1.` |
| Resume receipt | revision 5 |
| Instruction receipt | revision 6 |
| Evidence receipt | revision 7 |
| Final active frame | unchanged signed-multiplication frame |
| Micro-loop entries | 2 |
| Evidence records | 1, prompted and non-qualifying |
| Resolutions | 0 |
| Provider B recovery | revision 7 from a fresh process |
| Mutation authorization | exact concrete command previewed, then approved without provider regeneration |

Provider A's instruction is recorded with `tutor-model` provenance and source ID `mock-a`. The exact learner response is recorded with observed learner provenance. Evidence recording does not return, resolve, or alter the ancestor hierarchy.

## Engineering interpretation

The mock handoff establishes that provider substitution, process termination, trusted CLI receipts, H1-native history capture, and deterministic recovery work together without conversational memory. It is automated engineering evidence, not proof of educational quality or live provider interoperability.

## Live-provider status

**OpenAI-to-Gemini manual handoff: pending.**

No live API credentials were used for this implementation run. Ordinary CI is intentionally credential-free and non-billable. A live validation must record the configured provider/model identifiers, revision receipts, recovered prompt and hierarchy, and any attempted unsupported claims without storing keys or unrelated learner history.

Suggested procedure:

1. Copy the disposable P2 fixture database after revision 4.
2. Run the OpenAI provider with `--live`; inspect each complete proposal and explicitly approve only its exact stored preview ID.
3. Close the adapter and discard its in-memory state.
4. Run the Gemini provider against the same database with `--live` and no prior provider conversation.
5. Confirm revision 7, the exact prompt, ancestors, return path, two entries, one non-qualifying evidence record, and no resolution.
6. Record sanitized receipts and discrepancies in this document.
