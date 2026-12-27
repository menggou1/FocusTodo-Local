# FocusTodo local edition: user guide

[Home](../../README_en.md) · [中文](../GUIDE.md) · [Changelog](CHANGELOG.md)

This guide follows the main screen, tasks, timer, reports and settings, with calendar, forest and backup instructions for the local edition. Its organization is inspired by [Lexible's Windows guide](https://zhuanlan.zhihu.com/p/31498089). Screenshots show the 2.0.0 React application with isolated generated data; dates and counts are examples.

## Installation and upgrade

The local edition is an independent React app. Extract portable archives and run the launcher without npm install. Source checkouts must generate metadata and build first; see [Maintenance](MAINTENANCE.md). Export a complete backup before upgrading. Production retains same-origin legacy data; preview5511 is isolated. About reads release metadata, while live-site updates depend on actual deployment.

## Concepts and first steps

A pomodoro is a period of focus followed by a break. A task is a concrete piece of work; a list groups related tasks. Open [GitHub Pages](https://menggou1.github.io/FocusTodo-Local/) or follow the [startup instructions](../../README_en.md#install-and-run). No account is required. Keep the same browser, host and port to see the same local data.

![Main screen](../guide-images/home.png)

The sidebar contains search, date/status views, Calendar and custom lists. The middle contains statistics, task entry and the current list. The upper-right icons open forest, reports, notifications and settings; the compact timer sits at the bottom.

## Tasks and reminders

Select a list, enter a task at the top and press Enter. Choose an estimated number of pomodoros, list or date as needed. Click a task for its title, due date, list, reminder, repeat, subtasks and notes. Press Enter to add a subtask; click away to save a note. Use the completion circle to finish a task and the play icon to focus on it. Right-click for more actions or drag to reorder. Completed tasks can be reviewed and restored.

![Task details](../guide-images/task.png)

A due date organizes a task; a reminder alerts you at a chosen time. The bell shows due reminders and updates. For desktop alerts, enable notifications in Settings → General and allow them in the browser and operating system.

![Reminders](../guide-images/reminders.png)

## Focus and breaks

Start the timer from a task or use the compact timer without a task. Depending on its state, controls start, pause, resume, stop or begin a break. Switch between compact and expanded views, and adjust work and break durations in Settings → Pomodoro. Removing the task association does not delete the task. Stopping resets the timer and saves a qualifying segment. After an interruption over five minutes, choose whether to count the interrupted time; time does not continue while awaiting that decision.

![Expanded timer](../guide-images/timer.png)

## Calendar

To use Bing daily themes, first enable Settings → General → External networking (experimental), which is off by default. Selecting Bing while disabled uses the existing bottom toast. Saved images remain available offline and failed refreshes preserve the cache.

The dedicated upper-left mini-window button opens a separate mini window where supported, with start, pause and stop controls. Unsupported or failed requests fall back to the existing in-page timer. Closing the mini window does not stop the timer; confirm interrupted sessions in the main page.

Open Calendar in the sidebar. Navigate dates and views to inspect plans and completed records. In day view, drag over an empty time range or double-click to create a task and its schedule; cancel to discard. Existing plans can be moved, resized, opened or started with the play control. Overlapping plans appear in columns.

![Calendar](../guide-images/calendar.png)

![Creating a calendar task](../guide-images/calendar-create.png)

## Reports and forest

Use the report icon to review saved focus time, completed tasks, distribution and trends.

![Reports](../guide-images/report.png)

Enable Focus Forest in Settings → General and open it from the top bar. Focus records, completed tasks and local logins can generate sunlight; collect it after it matures and before it expires. The in-app guide explains the rules. Local achievements award sunlight once for focus, completed tasks and dates with focus records. Groups and online rankings are unavailable in this edition.

![Forest](../guide-images/forest.png)

### Browse the Tree guide

Open “Tree guide” in Focus Forest for all twelve original tree appearances and sunlight thresholds. Select the level readout in the forest to open the current tree. In the detail screen you can enlarge the tree, step between levels or return to the guide. A recorded medal purchase matching the current threshold can establish that you previously reached the maximum. Other past levels are marked unknown. Previewing a tree leaves your forest and sunlight intact.

### Export reports

Open “Export” at the top right of Reports and choose “Focus keepsake card,” “Export focus statistics CSV,” or “Export focus records JSON.” Select a year, month or inclusive custom date range and optionally a list. The landscape and portrait previews let you show your nickname, avatar, list name and dates separately. The available forest ledger cannot reproduce past artwork. “Download PNG” saves the preview.

CSV uses local calendar dates and elapsed seconds, with the time zone and UTC day boundaries included. It splits focus time at local midnight, follows each task’s current list and counts task completions with a retained completion date. A range without records exports headers only. The JSON export contains focus records in the selected range. All three formats generate local files and cannot restore app data.

## Settings and backups

General controls language, forest and notifications; Pomodoro and sound controls adjust focus and alerts. Appearance and list management control themes, wallpaper and system lists. Account contains the local name and avatar, backup and restore, read-only checks, storage health, emergency rescue and deletion. About links to the repository and this guide.

![Account settings in 2.2.1](../guide-images/account.png)

![About links](../guide-images/about.png)

### Setting presets

Open Settings → Setting presets or find the page using settings search. Choose which categories to save, then name the preset. When applying one, select categories and review the differences before confirming. Running or paused timers keep their configuration. The new timing settings apply to the next new session. Appearance includes color mode and built-in or custom wallpapers. A preset can reapply a custom wallpaper after it was removed from the theme list. Deleting a preset keeps your current settings. Resetting application data clears presets. Full V3 backups retain presets and their images. The lossy 2.2.1 export omits presets.

### 3.x backups and rollback

Under Settings → Account → Export data, choose “Download full V3 backup”. Select record compression in the next step and confirm after saving the file. The .ftbackup file is unencrypted, so keep it secure. Its checksum detects corruption and provides no proof of origin or protection from deliberate changes. “Import data” detects V1 JSON, V2 Gzip and V3 by content and previews the restore scope after validation. “Check historical backup” and “Inspect V3 backup” also offer read-only inspection. Before replacement or deletion, confirm in your browser that the complete V3 safety backup was saved and can be read.

Valid focus records from historical JSON or Gzip backups appear in reports. When a legacy backup cannot establish per-record rewards, the preview tells you how many records will count in reports without earning focus sunlight or focus achievement rewards. If the backup ledger cannot be verified, the app keeps the current ledger. Follow the timer recovery prompts for any unfinished work.

Save a full backup and close old windows before upgrading. On the first startup, the app migrates your profile picture, wallpapers and preset references into the database. If the upgrade is interrupted, follow the startup prompt before retrying. To remove unreferenced images, open Account → Storage health → Images and storage and review the persistent image resource results before confirming cleanup.

To copy supported 3.0 data to **2.2.1**, choose “Export legacy compatibility backup (V2, lossy)” from Export data, review the preview, and download. Run 2.2.1 at a separate address or in an isolated browser profile and import there. Keep the old application away from the newer database.

The compatibility file is unencrypted. It can carry supported tasks, lists, subtasks, schedules, focus history, settings, the displayed avatar and wallpaper, and wallpapers' thumbnails. It omits the forest balance, ledger, shop, scene and stage, image originals used for cropping, and running sessions. The preview lists adjustments and omissions. 2.2.1 applies its own rules to imported focus history. Other 2.x versions are unverified.

Keep your original complete pre-upgrade backup for rollback without conversion. The compatibility export cannot recover newer data it omitted.

If ordinary backup fails, choose the category and operation under Account → Emergency data rescue. Emergency files cover the displayed scope and cannot replace the complete safety backup required before replacement or deletion. Delete data is in the Danger zone.

If the workspace fails to start, use “Read-only emergency export” on the startup screen to save a timer behavior batch. It contains stored switches for auto-start focus, auto-start breaks, disabling breaks and countdown. In a separate working library, choose “Restore emergency timer behavior”, review the values and confirm. The next new session uses the restored switches.

The startup rescue screen also offers “Emergency avatar export”. The batch preserves a verifiable avatar and any embedded original, including when unrelated wallpaper data is damaged. Choose “Restore emergency avatar” in a separate working library to preview and confirm restoration.

An emergency list batch can include one eligible custom list, its parent folder, tasks and subtasks, up to 50 tags used by those tasks, 100 linked schedules and 200 linked focus records within 1 MiB. Restore creates missing folders and tags or reuses exact matches. It verifies original IDs and links, then adds the entire batch atomically. Existing IDs with different content and dangling destination links to an incoming tag reject the batch. Use a separate library if the destination exceeds the verification limits. Restored focus records retain their times and durations and count in reports, with the same sunlight and focus achievement exclusion as other rescued history.

Newly deleted ordinary schedules appear under Deleted schedules in Trash. Select one or several to restore their original times and links. Restore unavailable linked objects first. Permanent deletion requires confirmation and retains an ID fence. Schedules do not expire automatically.

Independently deleted subtasks appear under Deleted subtasks in Trash. Restore the original parent task first if it is unavailable. Focus records and schedules keep their original links. Permanent deletion requires explicit confirmation and is gated by linked records, active timing, and pending sunlight.

An unfinished ordinary task linked only to schedules can move to Trash. Its schedules retain their original times and links while the task and its grouped subtasks are in Trash and after restoration. Permanent deletion remains unavailable while linked schedules exist.

Choose Empty Trash to review all items before confirming permanent removal. Older deletions, unsupported links or lists, and pending or unverifiable rewards block the operation. Every item must pass the checks. A failed write rolls back the whole operation.

### Check local images

Open “Migration storage check · Local image integrity” under Settings → Account → Storage health. Review readable, unreadable and unchecked avatars and wallpapers, including optional originals and thumbnails. A missing local image for the current theme is reported separately. Older images can work without optional variants, and inactive entries and identical bytes may still be needed. Close the dialog at any time or select “Check images again.” This check never repairs or deletes data. The storage estimate covers current browser origin quota. Save a backup from the old version before migration.

### Try image staging

In the same storage check, select “Prepare staging copy”, review eligible references, omissions and quota headroom, then select “Confirm and verify copy”. The browser saves and reads back one local copy. The app continues to use the originals. Run the trial again to verify an unchanged copy or replace it with a fresh one. It uses this origin’s quota. To remove the copy, choose “Clear staged images” under Settings → Account → Storage health and confirm. Existing images, tasks and downloaded backups are kept. “Reset app data” keeps the staging copy and provides a direct link to clear it separately. Save a backup and close older tabs before starting.

The following instructions apply through 2.2.1.

1. Under Settings → Account, export a complete backup. The default is `.json.gz`; plain JSON and wallpaper omission are options.
2. Check the browser downloads folder and keep the file safely, especially before clearing site data or changing browser/address.
3. On the destination, use Settings → Account → Import, inspect the displayed scope, then confirm replacement. Pages and loopback have separate storage.
4. Import and deletion initiate a full safety backup; verify the downloaded file. Deletion requires a delay and confirmation.

Imports recognize legacy JSON and Gzip by content. Gzip import requires decompression support; both encoded and decoded data are limited to 128 MB. Images remain subject to browser storage quota. A backup without wallpaper restores the built-in theme. For versions and verification details, see the [changelog](CHANGELOG.md).
