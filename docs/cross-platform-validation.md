# Cross-Platform Validation

**Date:** December 9, 2026

**Target milestone:** v0.2.0

**Validated source revisions:** local clean checkout `630acd3`; hosted CI `6492059`

**Hosted run:** [GitHub Actions run 48353077980](https://github.com/nbjohnst/amanuensis/actions/runs/48353077980)

This report distinguishes executed results from planned CI coverage. Package metadata or an available native prebuild is not treated as proof that a platform passes.

## Status summary

| Platform | Clean checkout | `npm ci` | Build | Tests | 12-step fixture | Reopen | Export consumer | Replay | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| macOS arm64 | Pass | Pass | Pass | 15/15 | Pass | Pass | Pass | Pass | Verified locally and in hosted CI |
| Linux x64 | Pass | Pass | Pass | 15/15 | Pass | Pass | Pass | Pass | Verified in hosted CI |
| Windows x64 | Pass | Pass | Pass | 15/15 | Pass | Pass | Pass | Pass | Verified in hosted CI |

The three-platform cross-platform acceptance criterion passed. The hosted workflow checked out commit `6492059c61416b5dbf43404d420e541c4e9ae072`, installed the lockfile, built strict TypeScript, ran all 15 tests, and completed the twelve-step acceptance validation on every matrix job.

## Hosted GitHub Actions execution

Run [48353077980](https://github.com/nbjohnst/amanuensis/actions/runs/48353077980) started at 2026-12-09 16:45:30 UTC and completed successfully at 16:47:12 UTC.

| Job | Observed runtime | Tests | Acceptance | Result |
|---|---|---:|---|---|
| [Linux x64](https://github.com/nbjohnst/amanuensis/actions/runs/48353077980/job/148478687318) | Node 26.14.0, `linux`, `x64` | 15 passed, 0 failed | Passed | Success |
| [Windows x64](https://github.com/nbjohnst/amanuensis/actions/runs/48353077980/job/148478686781) | Node 26.14.0, `win32`, `x64` | 15 passed, 0 failed | Passed | Success |
| [macOS arm64](https://github.com/nbjohnst/amanuensis/actions/runs/48353077980/job/148478687645) | Node 26.14.0, `darwin`, `arm64` | 15 passed, 0 failed | Passed | Success |

Every job also passed `npm ci`, the explicit TypeScript build, the complete `node:test` suite, the independent export-consumer check, database close/reopen recovery, and event replay equivalence. This verifies `better-sqlite3` 13.2.0 on the three recorded Node/platform/architecture combinations.

## macOS arm64 execution

### Environment

- Hardware: Apple M1 Pro
- Operating system: macOS 14 / Darwin 23.5.0
- Architecture: arm64
- Node.js: 26.14.0
- Package installation: clean `npm ci` from `package-lock.json`
- SQLite binding: `better-sqlite3` 13.2.0

### Clean-checkout procedure

The repository was cloned to a new temporary directory with local hardlink optimization disabled:

```sh
git clone --no-local . <temporary-directory>/repo
cd <temporary-directory>/repo
npm ci
npm run validate
```

No `node_modules`, `dist`, `.demo`, or SQLite files were copied from the development checkout.

### Automated result

```text
tests 15
pass 15
fail 0
duration 864 ms
```

The suite included actual child-process death before commit and after commit/before acknowledgment, command retry behavior, stable diagnostic codes, stale and illegal transitions, atomic migration rollback, populated-history migration and replay, export corruption rejection, event replay, and unknown format-version rejection.

### Twelve-step acceptance result

In the clean checkout, the CLI:

1. initialized a new SQLite database at revision 0;
2. applied fixtures 01–04 in four separate CLI processes;
3. reopened the database and recovered revision 4;
4. recovered `Why is 4 × (−1) negative?` as the active prompt;
5. recovered both ordered ancestors and the complete return path;
6. recovered the visual pause and `Draw four groups of −1.`;
7. applied fixtures 05–12 in eight additional CLI processes;
8. reached revision 12 with the AC seam resolved only by its explicit final command;
9. exported revision 12;
10. validated the export using the independent consumer;
11. backed up the database, rebuilt the checkpoint from ordered events, and exported the replayed copy.

Every command completed successfully. Closing and reopening between commands preserved the committed revision and learning position.

### Native-module result

`npm ci` installed `better-sqlite3` 13.2.0 successfully under Node 26.14.0 on macOS arm64. Database creation, transactions, process-death recovery, backup, and replay all executed without a native binding error.

## Linux x64 status

Verified using the configured `ubuntu-24.04` hosted runner. The job reported `linux`/`x64`, installed `better-sqlite3` 13.2.0 under Node 26.14.0, passed all 15 tests, and completed the full acceptance runner without native binding, path, process, or SQLite lifecycle failures.

## Windows x64 status

Verified using the configured `windows-2025` hosted runner. The job reported `win32`/`x64`, installed `better-sqlite3` 13.2.0 under Node 26.14.0, passed all 15 tests, and completed the full acceptance runner. The result covers the platform-neutral path handling, child-process exit assertions, SQLite close/reopen lifecycle, backup, export, and replay paths exercised by the suite.

## Reproduction command

Each platform requires only:

```sh
npm ci
npm run validate
```

The platform-neutral `validate` script runs the same acceptance path locally and on every hosted platform. The GitHub Actions workflow also separates build, test, and acceptance steps so a failure is attributed clearly.

## Limitations

- The Linux and Windows results are from ephemeral GitHub-hosted runners rather than separately managed long-lived machines.
- Only the recorded Node 26.14.0 and operating-system architectures are claimed; other Node versions and architectures remain untested.
- GitHub branch protection and release publication are outside this validation and have not been changed.
