# Cross-Platform Validation

**Date:** December 9, 2026

**Target milestone:** v0.2.0

**Validated source revision:** `630acd3`

This report distinguishes executed results from planned CI coverage. Package metadata or an available native prebuild is not treated as proof that a platform passes.

## Status summary

| Platform | Clean checkout | `npm ci` | Build | Tests | 12-step fixture | Reopen | Export consumer | Replay | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| macOS 14 arm64 | Pass | Pass | Pass | Pass | Pass | Pass | Pass | Pass | Verified locally |
| Linux x64 | Not run | Not run | Not run | Not run | Not run | Not run | Not run | Not run | Pending CI runner |
| Windows x64 | Not run | Not run | Not run | Not run | Not run | Not run | Not run | Not run | Pending CI runner |

The cross-platform acceptance criterion is not complete until Linux x64 and Windows x64 have executed successfully. This document must be updated with CI run links or failure details when those runs occur.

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

Not executed locally. The development machine has no Docker, Podman, Colima, Lima, Multipass, or Linux virtual-machine runner. The repository also had no configured Git remote at the time of this report, so a hosted GitHub Actions runner could not yet execute the job.

The CI matrix must execute the same lockfile install, build, automated suite, twelve-step scenario, reopen check, export validation, and replay validation on the configured `ubuntu-24.04` x64 runner.

## Windows x64 status

Not executed locally. No Windows host or virtual-machine runner is available. The CI matrix must execute the same validation on the configured `windows-2025` x64 runner using platform-neutral npm scripts rather than POSIX shell loops.

Special attention is required for:

- the Node 26 native ABI used by `better-sqlite3`;
- path handling in CLI and validation scripts;
- SQLite file closing before backup or cleanup;
- child-process exit-code assertions in crash tests.

## Reproduction command

Each platform requires only:

```sh
npm ci
npm run validate
```

The platform-neutral `validate` script runs the same acceptance path locally and on every hosted platform. The GitHub Actions workflow also separates build, test, and acceptance steps so a failure is attributed clearly.

## Limitations

- Only macOS arm64 has an executed result in this revision of the report.
- No claim is made about Linux or Windows compatibility until hosted jobs complete.
- GitHub branch protection and release publication are outside this validation and have not been changed.
