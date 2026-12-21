# FocusTodo

Local browser focus and task app · Current version metadata **2.2.1** · **Lexible** · [中文](README.md)

[2.2.1 update report](docs/en/releases/UPDATE-2.2.1.md) · [3.0.0 development record](docs/NEXT-UPDATE.md)

The application builds from complete React, TypeScript and Vite sources. Tasks, focus history and preferences stay in the browser; no account server is required. It derives from [Lâm Ngọc Khương's FocusTodo 7.1.1](https://github.com/lamngockhuong/focustodo). Original source and history remain on `upstream/7.1.1`.

The 3.0.0 development work has been merged into `dev` and accepted by the user. Version metadata remains 2.2.1; there is no 3.0.0 release tag yet. Development features may differ from the stable release; remaining technical verification is tracked in the [backlog](docs/BACKLOG.md). `dev` integrates daily work. On first publication, the version tag points to the verified head of remote `release/x.x.x`. After publication, synchronize that commit to `main` and `dev`. Pages deploys only from `main`. See [Maintenance](docs/en/MAINTENANCE.md) for the complete process.

## Install and run

Download a stable portable ZIP or tar.gz from [Releases](https://github.com/menggou1/FocusTodo-Local/releases) and verify it with SHA256SUMS.txt from the same release.

Extract ZIP or tar.gz, install Node.js 22.12+, and run `node scripts/start.cjs` or `npm start`. Portable packages need no npm dependencies. Windows: `启动.bat`; macOS/Linux: `sh start.sh`. The launcher opens `http://127.0.0.1:5500/index.html`. Use `--no-browser` for headless environments or `--port 5511` for another origin. Python 3.7+ can run `python scripts/serve-static.py`. Packages contain checksums, but no language runtime.

Source checkouts must build first:

```sh
npm ci
npm run build:release
npm run build
npm start
```


[GitHub Pages](https://menggou1.github.io/FocusTodo-Local/) deploys only from successful `main` workflows. Its storage is separate from loopback; transfer data with backups. Opening HTML directly is unsupported.

Development uses `npm run dev` on port 5511 with isolated storage. Historical UI comparisons use the separate archive/1.9.4 checkout; see [Testing](docs/en/TESTING.md). Tests must never connect to stable port 5500.

## Features

- Projects, folders, tags, subtasks, priorities, recurrence, deadlines and reminders.
- Countdown/countup, pause/resume, breaks, white noise, widgets and browser-dependent mini windows.
- Day/week/month schedules, quick creation, drag edits, manual records, completed history and reports.
- Local forest sunlight and achievements; the feature switch controls its header entry.
- Light/dark appearance, bundled/uploaded wallpapers and opt-in Bing sources.
- Full V3 binary backups, legacy JSON/Gzip import, lossy 2.2.1 compatibility export, size inspection and safety-backup confirmation.
- System language, Simplified Chinese and English; existing system-language catalogs fall back to English.

Groups, cloud sync and server rankings are excluded. System notifications, sound, downloads and Document PiP depend on browser/system support. Reduced motion disables relevant transitions.

## Data and upgrades

Production retains `PomodoroDB6` v3 and legacy setting keys. The application uses its own three-part version number and lists 7.1.1 as its source version. The database schema, backup format, and legacy `Version='6.5'` are maintained independently. Keep the same browser, protocol, hostname, and port to retain existing data. Export and import a backup when changing origin. Development previews use `FocusTodoStandalone.PomodoroDB6` and `FocusTodoStandalone.data.*`.

Export and securely retain a complete backup before upgrading. The development version uses unencrypted V3 `.ftbackup` files and still imports legacy JSON and Gzip. To return to 2.2.1, use an isolated environment and the lossy compatibility export; see [backups and rollback](docs/en/GUIDE.md#3x-backups-and-rollback). Images remain subject to browser storage quotas. Replacement/reset downloads a complete safety backup and requires confirmation that it is saved/readable. Cancel preserves data. Clearing site storage deletes local content.

TimerSession persists the timer. Execution gaps over five minutes require review; stopping saves eligible focus segments of at least 25 seconds. Close all app windows before rollback and keep a complete backup. Never delete databases to bypass compatibility checks.

## Documentation

[Guide](docs/en/GUIDE.md) · [Maintenance](docs/en/MAINTENANCE.md) · [Architecture](docs/en/ARCHITECTURE.md) · [Testing](docs/en/TESTING.md) · [Changelog](docs/en/CHANGELOG.md) · [Backlog](docs/BACKLOG.md)

## License

[MIT](LICENSE), retaining the Lâm Ngọc Khương and Lexible copyright notices. See [third-party notices](THIRD-PARTY-NOTICES.txt) and the complete licenses shipped in `licenses/`.
