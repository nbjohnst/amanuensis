# P2 Tutoring Handoff Validation

**Date:** December 11, 2026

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

## Merged-baseline validation

P2 was merged into `main` as `ad696bc7a9008b8c5de46acab98aa48bcb018877`. Local `npm ci && npm run validate` on Node.js 26.14.0 passed 42/42 tests, the twelve-step AC fixture, the ten-step H1 fixture, and the P2 revision-4→7 mock handoff. [GitHub Actions run 48792268238](https://github.com/nbjohnst/amanuensis/actions/runs/48792268238) passed the same baseline on Linux x64, Windows x64, and macOS arm64.

## Live-provider status

**OpenAI-to-Gemini manual handoff: pending.**

On December 11, 2026, the execution environment was checked for `OPENAI_API_KEY`, `AMANUENSIS_OPENAI_MODEL`, `GEMINI_API_KEY`, `AMANUENSIS_GEMINI_MODEL`, and an explicit bounded test-budget setting. None was configured, so no billable call was made. Ordinary CI is intentionally credential-free and non-billable. A live validation must record the configured provider/model identifiers, revision receipts, recovered prompt and hierarchy, and any attempted unsupported claims without storing keys or unrelated learner history.

Suggested procedure:

1. Copy the disposable P2 fixture database after revision 4.
2. Run the OpenAI provider with `--live`; inspect each complete proposal and explicitly approve only its exact stored preview ID.
3. Close the adapter and discard its in-memory state.
4. Run the Gemini provider against the same database with `--live` and no prior provider conversation.
5. Confirm revision 7, the exact prompt, ancestors, return path, two entries, one non-qualifying evidence record, and no resolution.
6. Record sanitized receipts and discrepancies in this document.
