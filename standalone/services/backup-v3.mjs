import { chunkEncoding, encodeChunked, decodeChunked } from './backup-v3-chunks.mjs';
import { parsePresets, presetKey } from './preset-model.mjs';
import { avatarSourceType } from './avatar-source.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';
import {isScheduleFence} from '../domain/schedule-trash.mjs';
import {isFocusFence} from '../domain/focus-trash.mjs';
import {permanentTaskFence,permanentChildFence} from '../domain/task-trash.mjs';
import {isSubtaskFence} from '../domain/subtask-trash.mjs';

// Envelope: F T B A C K U P, version 3, encoding 2, UTF-8 JSON, SHA-256
// of the preceding bytes. Encoding 1 was an unreleased prototype.
const magic = new TextEncoder().encode('FTBACKUP');
export const v3Version = 3;
const header = new Uint8Array([...magic, v3Version, 2]);
const chunkHeader = new Uint8Array([...magic, v3Version, chunkEncoding]);
const checksumSize = 32;
const maxBytes = 32 * 1024 * 1024;
const tables = ['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule', 'Group', 'GroupUser', 'Message', 'TimerSession'];
const excluded = new Set([
    'FocusTodo.externalNetwork', 'FocusTodo.releaseRead', 'Version', 'ExpiredDate',
    'cookie.ACCT', 'cookie.PID', 'cookie.UID', 'cookie.JSESSIONID', 'timingTaskId', 'timingSubtaskId',
    // Retired 1.9.x sync, release, rating and storefront metadata. These
    // stay in the user's storage and continue through the legacy export.
    'AvatarTimestamp', 'ConfigTimestamp', 'LstRlsVer', 'UpdAltCnt', 'UpdAltDate',
    'InstallationDate', 'HasRated', 'ShowRateDialog', 'PriceInfo', 'PK1',
]);
const settings = new Set([
    presetKey, 'WorkInterval', 'ShortBreakInterval', 'LongBreakInterval', 'LongBreakPomodoros',
    'AutoWork', 'AutoBreak', 'BanBreak', 'TskCmpSnd', 'NewTskOnTop', 'Countdown',
    'ShowFinishedTasksInToday', 'Forest', 'ForestScene', 'ForestStage', 'WorkAlarm', 'BreakAlarm', 'BgMusic', 'RtnVol',
    'WNVol', 'ProjectRegionWidth', 'FocusTodo.language', 'DarkMode', 'AllWidgets', 'Widgets', 'WidgetExpanded',
    'cookie.NAME', 'Portrait', 'Theme', 'lexible-custom-themes', 'lexible-active-custom-theme',
    'DefaultDeadline', 'Goals', 'FocusTodo.taskRemindersRead', 'FocusTodo.forestState',
    'Sunlight', 'LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward',
]);
export const unrecognizedBackupSetting = key => !settings.has(key) && !excluded.has(key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(code, field, cause) { throw Object.assign(new Error(code, { cause }), { code, ...(field ? { field } : {}) }); }

// Count the logical JSON envelope without materializing the complete record
// text. Serialize each row normally, including escaping and Unicode, so the
// budget is identical to JSON.stringify(payload) even for compressed files.
function* logicalJsonParts(payload, depth = 0) {
    if (depth < 3 && Array.isArray(payload)) {
        yield '[';
        for (let index = 0; index < payload.length; index++) {
            if (index) yield ',';
            yield JSON.stringify(payload[index]) ?? 'null';
        }
        yield ']';
    } else if (depth < 2 && record(payload)) {
        yield '{';
        let first = true;
        for (const [key, value] of Object.entries(payload)) {
            if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
            if (!first) yield ',';
            first = false;
            yield JSON.stringify(key) + ':';
            yield* logicalJsonParts(value, depth + 1);
        }
        yield '}';
    } else {
        yield JSON.stringify(payload);
    }
}
function checkLogicalSize(payload, encoder, limit) {
    const chunkLength = 16 * 1024;
    const buffer = new Uint8Array(3 * chunkLength);
    let bytes = 0;
    for (const text of logicalJsonParts(payload)) {
        for (let start = 0; start < text.length;) {
            let end = Math.min(start + chunkLength, text.length);
            const last = text.charCodeAt(end - 1);
            if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
            bytes += encoder.encodeInto(text.slice(start, end), buffer).written;
            if (bytes > limit) fail('v3-size');
            start = end;
        }
    }
}

function imageBytes(value) {
    const parts = typeof value === 'string' && /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(value);
    if (!parts) fail('v3-content');
    const payload = parts[2].replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 !== 0) fail('v3-content');
    const bytes = payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
    const type = parts[1].toLowerCase();
    const header = atob(payload.slice(0, 16));
    const minimum = { 'image/png': 33, 'image/jpeg': 8, 'image/gif': 13 }[type];
    if (minimum && (bytes < minimum || avatarSourceType(Uint8Array.from(header, char => char.charCodeAt(0))) !== type)) fail('v3-content');
    if (type === 'image/webp' && (bytes < 20 || !header.startsWith('RIFF') || header.slice(8, 12) !== 'WEBP')) fail('v3-content');
    return bytes;
}

const date = value => Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15;
const amount = value => Number.isSafeInteger(value) && value >= 0;
const legacyForestKeys = ['LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward'];
function parseBackupObject(text) { return readLegacyJson(text, { strict: true }).data; }

function portableSettings(snapshot) {
    const local = Object.fromEntries(Object.entries(snapshot).filter(([name]) => settings.has(name)));
    // Old clients could leave a stale, invalid balance mirror even after the
    // versioned ledger became authoritative. Reconstruct that mirror from the
    // ledger in the archive only. Full content validation below still checks
    // the authoritative ledger and every other setting and reference.
    if (typeof local.Sunlight === 'string' && (!local.Sunlight.trim() || !amount(Number(local.Sunlight))) &&
        Object.hasOwn(local, 'FocusTodo.forestState')) {
        let forest;
        try { forest = parseBackupObject(local['FocusTodo.forestState']); }
        catch { fail('v3-content'); }
        const balance = forest?.fields?.Sunlight;
        if (typeof balance === 'string' && balance.trim() && amount(Number(balance))) local.Sunlight = balance;
    }
    return local;
}

export function inspectForest(storage, indexedDB) {
    const settledTrash=indexedDB.Pomodoro.filter(row=>row.focusTrash?.version===3);
    function legacy(fields, prefix) {
        if (fields.Sunlight !== undefined && (typeof fields.Sunlight !== 'string' ||
            !fields.Sunlight.trim() || !amount(Number(fields.Sunlight)))) fail('v3-content', prefix + '.Sunlight');
        for (const key of legacyForestKeys) {
            if (fields[key] === undefined) continue;
            if (typeof fields[key] !== 'string') fail('v3-content', prefix + '.' + key);
            const rows = parseBackupObject(fields[key] || '[]');
            if (!Array.isArray(rows) || rows.some(row => !record(row))) fail('v3-content', prefix + '.' + key);
        }
    }
    legacy(storage, 'localStorage');
    if (!Object.hasOwn(storage, 'FocusTodo.forestState')) {
        if(settledTrash.length)fail('v3-content');
        return { entries: 0, pending: 0 };
    }
    const forest = parseBackupObject(storage['FocusTodo.forestState']);
    if (!record(forest) || ![1, 2].includes(forest.version) || !record(forest.fields) ||
        !Object.hasOwn(forest.fields, 'Sunlight') || !amount(forest.awarded)) fail('v3-content');
    legacy(forest.fields, 'localStorage.FocusTodo.forestState.fields');
    if (forest.makeupCards !== undefined && (forest.version !== 2 || !amount(forest.makeupCards))) fail('v3-content');
    if (forest.version === 1) {
        if(settledTrash.length)fail('v3-content');
        return { entries: 0, pending: 0 };
    }
    const { fields, lifetime, badges, baseline, pending, focus, calendar, log, achievements } = forest;
    if (!date(baseline) || !amount(lifetime) || lifetime < Number(fields.Sunlight) || !amount(badges) ||
        !record(focus) || !record(calendar) || !Array.isArray(pending) || !Array.isArray(log) ||
        Object.entries(focus).some(([key, value]) => !key.startsWith('id:') || key.length < 4 || !amount(value) || value > 480) ||
        Object.entries(calendar).some(([key, value]) => !/^\d{4,}-\d{2}-\d{2}$/.test(key) || !['real', 'makeup', 'legacy'].includes(value)) ||
        (achievements !== undefined && (!record(achievements) || Object.values(achievements).some(value => !date(value)))) ||
        log.some(row => !record(row) || typeof row.kind !== 'string' || !row.kind || !Number.isSafeInteger(row.amount) || !date(row.time))) fail('v3-content');
    for(const map of [forest.focusPaid,forest.focusForfeited])if(map!==undefined&&(!record(map)||
        Object.entries(map).some(([key,value])=>!Object.hasOwn(focus,key)||!amount(value)||value===0||value>480)))fail('v3-content');
    for(const [key,value] of Object.entries(focus)){
        if(Object.hasOwn(forest.focusPaid||{},key)&&forest.focusPaid[key]!==value||
            value+(forest.focusForfeited?.[key]??0)>480)fail('v3-content');
    }
    const identifiers = new Set();
    const permanentFocus=new Set(indexedDB.Pomodoro.filter(isFocusFence).map(row=>row.id));
    const permanentTasks=new Set(indexedDB.Task.filter(permanentTaskFence).map(row=>row.id));
    for(const child of indexedDB.Subtask)if(permanentChildFence(child)||isSubtaskFence(child))permanentTasks.add(child.id);
    let reserved = 0;
    for (const row of pending) {
        if (!record(row) || ![0, 1, 2, 3].includes(row.itemType) || typeof row.id !== 'string' || !date(row.date) ||
            !amount(row.powerValue) || row.powerValue > 480) fail('v3-content');
        const key = JSON.stringify([row.itemType, row.id, row.date]);
        if (identifiers.has(key)) fail('v3-content');
        identifiers.add(key);
        if(row.itemType===0&&permanentFocus.has(row.id)||row.itemType===1&&permanentTasks.has(row.id))fail('v3-content');
        if (row.itemType === 0) {
            if (!row.id || !row.powerValue || focus['id:' + row.id] !== row.powerValue||Object.hasOwn(forest.focusPaid||{},'id:' + row.id)) fail('v3-content');
            reserved += row.powerValue;
        }
    }
    for(const row of settledTrash){
        const key='id:'+row.id,entitlement=row.focusTrash.entitlement;
        if(!Object.hasOwn(focus,key)||pending.some(item=>item.itemType===0&&item.id===row.id)||
            entitlement.kind==='paused'&&(focus[key]!==entitlement.powerValue||Object.hasOwn(forest.focusPaid||{},key))||
            entitlement.kind==='paid'&&forest.focusPaid?.[key]!==focus[key]||
            entitlement.kind==='excluded'&&focus[key]!==0||
            entitlement.kind==='unknown'&&Object.hasOwn(forest.focusPaid||{},key))fail('v3-content');
    }
    if (reserved > 1440) fail('v3-content');
    return { entries: log.length, pending: pending.length };
}

function inspectContent(payload, validate, parsedJson = false) {
    if (!record(payload) || Object.keys(payload).length !== 4 || payload.schema !== 3 ||
        typeof payload.created !== 'string' || !record(payload.indexedDB) || !record(payload.localStorage) ||
        Object.keys(payload.indexedDB).length !== tables.length ||
        tables.some(key => !Array.isArray(payload.indexedDB[key])) ||
        Object.entries(payload.localStorage).some(([key, value]) => !settings.has(key) || typeof value !== 'string')) fail('v3-content');
    const stamp = new Date(payload.created);
    if (!Number.isFinite(stamp.valueOf()) || stamp.toISOString() !== payload.created) fail('v3-content');
    const { indexedDB, localStorage } = payload;
    const data = { meta: { app: 'FocusTodo', exportVersion: 2, dbVersion: 3, exportDate: payload.created }, indexedDB, localStorage };
    // Validate source rows and timer semantics without modifying the candidate.
    try { validate(data, parsedJson ? { inspectParsedJson: true } : undefined); } catch (error) { fail('v3-content', undefined, error); }
    const projects = new Set(indexedDB.Project.map(row => row.id));
    const tasks = new Set(indexedDB.Task.map(row => row.id));
    const subtasks = new Map(indexedDB.Subtask.map(row => [row.id, row]));
    const projectParents = new Map(indexedDB.Project.map(row => [row.id, row.parentId]));
    const checked = new Set();
    for (const id of projectParents.keys()) {
        const chain = new Set();
        for (let current = id; projectParents.has(current) && !checked.has(current); current = projectParents.get(current)) {
            if (chain.has(current)) fail('v3-content');
            chain.add(current);
        }
        for (const item of chain) checked.add(item);
    }
    for (const [rows, key, parents] of [[indexedDB.Task, 'projectId', projects], [indexedDB.Subtask, 'taskId', tasks]]) {
        if (rows.some(row => row.state === 0 && row[key] != null &&
            (typeof row[key] !== 'string' || (row[key] && !parents.has(row[key]))))) fail('v3-content');
    }
    const invalidLink = row => [row.taskId, row.subtaskId].some(value => value != null && typeof value !== 'string') ||
        (row.taskId && row.subtaskId && subtasks.has(row.subtaskId) && subtasks.get(row.subtaskId).taskId !== row.taskId);
    // Historical focus rows may still refer to a deleted task. Conflicting
    // extant parent links and invalid schedule bounds are not recoverable V3.
    if (indexedDB.Pomodoro.some(invalidLink) || indexedDB.Schedule.some(row => !isScheduleFence(row)&&(invalidLink(row) ||
        !date(row.endDate) || !Number.isFinite(row.interval) || row.interval <= 0 ||
        Math.abs(row.endDate - row.interval * 1000) > 8.64e15)) ||
        indexedDB.TimerSession.some(row => invalidLink(row) || (row.taskId && !tasks.has(row.taskId)) ||
            (row.subtaskId && (!row.taskId || !subtasks.has(row.subtaskId))))) fail('v3-content');

    const resources = { avatars: 0, backgrounds: 0, originals: 0, thumbnails: 0 };
    let images = 0, bytes = 0;
    function countImage(value) { bytes += imageBytes(value); images++; }
    const portrait = localStorage.Portrait;
    if (portrait && portrait !== 'img/header-portrait.png') { countImage(portrait); resources.avatars++; }
    for (const theme of Object.values(parseBackupObject(localStorage['lexible-custom-themes'] ?? '{}'))) {
        countImage(theme.dataUrl); resources.backgrounds++;
        if (theme.thumbnail !== undefined) { countImage(theme.thumbnail); resources.thumbnails++; }
        if (theme.originalDataUrl !== undefined) { countImage(theme.originalDataUrl); resources.originals++; }
    }
    const forest = inspectForest(localStorage,indexedDB);
    return { data, summary: Object.freeze({ created: payload.created,
        counts: Object.freeze(Object.fromEntries(tables.map(key => [key, indexedDB[key].length]))),
        presets: parsePresets(localStorage[presetKey]).length,
        settings: Object.keys(localStorage).length, images, bytes, resources: Object.freeze(resources),
        forest: Object.freeze(forest) }) };
}

export function createV3Backup({ crypto, validate, compression = globalThis }) {
    const supported = typeof crypto?.subtle?.digest === 'function';
    const encoder = new TextEncoder();
    const checksum = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

    async function open(file, signal, phase = () => {}) {
        signal?.throwIfAborted();
        if (!supported) fail('v3-unavailable');
        if (!Number.isSafeInteger(file?.size) || file.size > maxBytes) fail('v3-size');
        if (file.size <= header.length + checksumSize) fail('v3-format');
        phase('reading');
        const bytes = new Uint8Array(await file.arrayBuffer());
        signal?.throwIfAborted();
        if (bytes.length !== file.size || !header.subarray(0,9).every((byte, index) => byte === bytes[index]) || ![2,chunkEncoding].includes(bytes[9])) fail('v3-format');
        const end = bytes.length - checksumSize;
        phase('checksumming');
        const expected = await checksum(bytes.subarray(0, end));
        signal?.throwIfAborted();
        if (!expected.every((byte, index) => byte === bytes[end + index])) fail('v3-checksum');
        phase('validating');
        try {
            if (bytes[9] === chunkEncoding) {
                const payload = await decodeChunked(bytes.subarray(header.length, end), {
                    tables, checksum, maxBytes, allowed: key => settings.has(key), compression, signal,
                });
                signal?.throwIfAborted();
                checkLogicalSize(payload, encoder, maxBytes - header.length - checksumSize);
                return inspectContent(payload, validate, true);
            }
            const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(header.length, end));
            return inspectContent(parseBackupObject(json), validate, true);
        } catch (error) {
            if (signal?.aborted) signal.throwIfAborted();
            if (bytes[9] === chunkEncoding && ['v3-size','v3-chunks','v3-format','v3-checksum','v3-gzip-unavailable'].includes(error?.code)) throw error;
            fail('v3-content', error?.field, error);
        }
    }

    return Object.freeze({ supported, maxBytes,
        // Retained solely to generate marker 2 compatibility fixtures. All application writers use encodeChunked.
        async encode(snapshot, signal, phase) {
            signal?.throwIfAborted();
            if (!supported) fail('v3-unavailable');
            if (phase) await phase('encoding');
            signal?.throwIfAborted();
            const { indexedDB, meta } = snapshot;
            const localStorage = portableSettings(snapshot.localStorage);
            const payload = { schema: meta.dbVersion, created: meta.exportDate, indexedDB, localStorage };
            const json = encoder.encode(JSON.stringify(payload));
            if (json.length + header.length + checksumSize > maxBytes) fail('v3-size');
            if (phase) await phase('validating');
            signal?.throwIfAborted();
            inspectContent(payload, validate);
            const bytes = new Uint8Array(header.length + json.length);
            bytes.set(header);
            bytes.set(json, header.length);
            if (phase) await phase('checksumming');
            signal?.throwIfAborted();
            const digest = await checksum(bytes);
            signal?.throwIfAborted();
            return new Blob([bytes, digest], { type: 'application/octet-stream' });
        },
        async encodeChunked(snapshot, compress = true, signal, phase) {
            signal?.throwIfAborted();
            if (!supported) fail('v3-unavailable');
            if (phase) await phase('encoding');
            const payload = { schema: snapshot.meta.dbVersion, created: snapshot.meta.exportDate,
                indexedDB: snapshot.indexedDB,
                localStorage: portableSettings(snapshot.localStorage) };
            // Retain the existing logical-size guard in addition to the new
            // stored-file and decompressed-block budgets.
            checkLogicalSize(payload, encoder, maxBytes - header.length - checksumSize);
            if (phase) await phase('validating');
            signal?.throwIfAborted();
            inspectContent(payload, validate);
            const result = await encodeChunked(payload, { prefix: chunkHeader, tables, checksum, maxBytes, compress, compression, signal });
            const bytes = result.signed;
            if (phase) await phase('checksumming');
            signal?.throwIfAborted();
            const digest = await checksum(bytes);
            signal?.throwIfAborted();
            return { file: new Blob([bytes, digest], { type: 'application/octet-stream' }),
                compressed: result.compressed, fallback: result.fallback };
        },
        open,
        async inspect(file) { return (await open(file)).summary; },
    });
}
