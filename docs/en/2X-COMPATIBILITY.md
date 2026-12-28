# 2.99.0 native 2.x compatibility contract

[中文](../2X-COMPATIBILITY.md) · [Maintenance](MAINTENANCE.md) · [Backlog](../BACKLOG.md)

The target is the official 2.2.1 commit 106f53c8eb80ab08c9cdb6e71d3d90815418d387. The external V3 input contract is the official 3.0.0 commit af2176eb385b54ead3250417846dce45a4fb818e.

## Format and storage

The native database remains PomodoroDB6 schema 3 and protocol 1. Native V1/V2 import, V2 export, safety copies and business logic use the original 2.x contracts. V3 files are external input. The formal 3.0.0 writer emits the FTBACKUP version 3 encoding 3 container, with optional Gzip record blocks. The formal reader also recognizes encoding 2. The manifest contains a logical schema and timestamp, but no generator client version. File and chunk SHA-256, strict JSON checks, resource references and source validation precede conversion. Future V3 structures are outside the supported contract.

| Category | Native conversion | Effect and checks |
|---|---|---|
| Project, folder, tag | Retain shared fields and identities | Verify IDs, order, parent relationships, colors and types |
| Task, Subtask | Retain native fields, relation, repeated task and completion data | New trash metadata and restore groups are lost; permanent deletion fences are removed |
| Pomodoro | Retain native duration, time and related IDs | V3-only trash and emergency history flags are lost, with unsafe reward conflict rejected |
| Schedule | Retain native times and relationships | New trash restoration capability is lost |
| Group, GroupUser, Message | Preserve corresponding native compatibility tables | Verify legacy keys and rows |
| TimerSession | Preserve native session fields, original recovery rules | Active work restores into recovery |
| Settings | Retain common settings, goals, name and reminders | V3 preset and forest scene/stage state are lost |
| Images | Resolve resources into native portrait, wallpaper and thumbnail data URLs | Original crop images and preset-only resources can be lost; verify displayed bytes |
| Forest | Convert the authoritative lifetime value into native growth | Current balance semantics change; independent badges, makeup cards, calendar, ledger and V3 achievements are not representable |
| Metadata | Use original 2.x restore transaction and client protocol | External V3 is never stored as a business model |

## Forest downgrade

3.0.0 tracks current sunlight, lifetime earnings, purchased badges, pending and paid sources, forfeiture and an independent ledger. 2.2.1 derives tree growth and badges solely from its single sunlight value (329900g per cycle). V3 lifetime earnings become this native value; current spendable balance and badge counts cannot both be represented.

Historical payment identities with evidence are mapped to native receipts. Pending focus rewards can survive only if old date and amount rules agree; the old maturity window is 24 to 48 hours. Indefinite V3 collection windows, paused and forfeited entitlements and independent check-in and shop state have no equivalent. Unsafe conflicts are rejected. The preview displays specific losses and retained pending quantities.

## Safe downgrade

1. Export a complete .ftbackup in official 3.0.0 and retain the source file and backup copies.
2. Close other clients. Start 2.99.0 on a clean isolated origin and profile. Preserve the original schema 4 database.
3. Choose the V3 file in Import data. Review its verified format, native counts, sunlight conversion and itemized downgrade impact.
4. Confirm replacement, save the full native V2 safety download and confirm restore. If a conflict cannot be safely represented, the operation is refused.
5. Verify tasks, relationships, focus history, schedules and settings. Export the native V2 file for 2.2.1 or another compatible client.

2.99.x is a final 2.x compatibility maintenance line. New features belong to the 3.x mainline. The candidate freeze and remaining verification are tracked in the shared Backlog.
