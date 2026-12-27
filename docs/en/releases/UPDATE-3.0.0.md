# 3.0.0 — Data safety, task management and performance improvements

[Changelog](../CHANGELOG.md) · [Maintenance](../MAINTENANCE.md) · [Backlog](../BACKLOG.md)

Date: 2026-12-27. Author: Lexible.

## Delivered behavior

- Add recovery for tasks, subtasks, focus records, schedules and lists. Empty Trash commits verified items, permanent ID fences, detached links on retained records and paused sunlight forfeiture in one transaction.
- Move the authoritative sunlight ledger into the business database. Ordinary focus trash pauses proven unclaimed sunlight, preserves maturity, and supports confirmed restoration or forfeiture with V3 source protection.
- Extend chunked V3 backups, restore inspection and emergency data rescue after read-only startup.
- Add image integrity checks, isolated resource preparation and storage capacity checks.
- Improve settings presets, raw focus-record export and history loading performance.
- Add storage version protection and concurrent startup verification, and repair task and report interactions.
- Improve V3 row-by-row decoding, logical size validation and restore handling. Emergency rescue supports sound settings, custom wallpapers and their originals and thumbnails, eligible first repeating occurrences and separate date-range batches.
- Refine Trash sorting and emptying, workspace drag and drop, the report export menu, account data management and forest sunlight display.
- Retain the existing 12 original tree levels and static gallery. Forest decorations are planned for 3.1.0; see the [version plan](../plan/3.0.0.md).

## Technical and verification account

Windows Chromium, Firefox and WebKit exercised the ledger migration, linked task and list recovery, emptying Trash and V3 round trips with synthetic libraries. Chromium also restored 1,600 focus records from separate date ranges. The required V07 gate passed on isolated copies of the long-lived library in Windows Edge, covering both released-version upgrade paths, failure recovery and independent rollback.

The original frozen candidate was `81051698bc48b0e79a1654e56f2feba794b7a6b8`. The release candidate adds the authorized interaction changes and a separate entry for the two P2 follow-ups. Focused checks cover Trash ordering and unknown deletion dates, emptying and cancellation, pointer capture and drag cancellation across regions, the report export menu, backup access from Account and the first forest frame. The V07 isolated-copy evidence continues to apply because migration, backup formats, deletion transactions and ledger rules were unchanged. See the release-branch run at the release commit for the full matrix and independent evidence gate. [Original freeze CI](https://github.com/menggou1/FocusTodo-Local/actions/runs/51955249950) · [Interaction changes](https://github.com/menggou1/FocusTodo-Local/commit/d8b8e9717290c4d99e28b08bac0bebc94c2f62a3) · [Release candidate CI](https://github.com/menggou1/FocusTodo-Local/actions?query=branch%3Arelease%2F3.0.0)

In the combined local suite, the keyboard case for permanent deletion inspection timed out after Enter raced the menu’s initial focus. The isolated rerun passed, and the test now waits for the menu to open before pressing Enter. The inspection content, read-only protection and focus assertions are retained.

The three Node 24 jobs for the first release candidate, `01f6dd7`, failed because an older drag test expected the preview to dim to 42%. The updated regression checks full opacity throughout the drag and verifies the fade-out geometry and timing toward the drop target. Focused checks passed in Chromium, Firefox and WebKit. The final candidate runs the full matrix again. [First run and failure evidence](https://github.com/menggou1/FocusTodo-Local/actions/runs/52091178226)

The second candidate, `d3695a8`, passed the drag regression, then failed a settings case that still tried to open the former standalone data tab. The import test now opens Account, with the existing cancellation, error, successful import and safety-backup checks retained. The settings suite passed in Chromium, Firefox and WebKit. [Second run and failure evidence](https://github.com/menggou1/FocusTodo-Local/actions/runs/52092658169)

Acceptance on a machine with a fixed 4 GiB of RAM is deferred to 3.1.0. Real Safari acceptance is deferred until a suitable device is available. Both remain unverified and neither blocks the 3.0.0 candidate freeze. Memory headroom and recovery near the backup limit on constrained machines, along with real Safari compatibility and system integration, remain unverified. Existing Playwright WebKit evidence covers automated scenarios only. Performance thresholds, the 32 MiB backup limit, integrity checks, transactional rollback, out-of-memory protections and the existing emergency rescue scope still apply. See the [backlog](../../BACKLOG.md) for open items.

## Evidence

- [Development baseline CI for 9765d65](https://github.com/menggou1/FocusTodo-Local/actions/runs/50736761946)
- [Candidate freeze audit](https://github.com/menggou1/FocusTodo-Local/blob/dev/docs/acceptance/3.0.0-freeze-audit.md)

[Original Chinese report](../../releases/UPDATE-3.0.0.md). This English account summarizes the historical implementation and evidence; current instructions are in Maintenance, and unfinished work is maintained only in Backlog.
