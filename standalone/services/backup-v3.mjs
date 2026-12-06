import { parsePresets, presetKey } from './preset-model.mjs';
import { avatarSourceType } from './avatar-source.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';

// Suite 1 is fixed: PBKDF2-HMAC-SHA-256 (600,000 rounds), AES-256-GCM
// (128-bit tag). Header: 8-byte magic, version, suite, 16-byte salt and
// 12-byte nonce. The entire header is authenticated as associated data.
const magic = new TextEncoder().encode('FTBACKUP');
const headerSize = 38;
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
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(code) { throw Object.assign(new Error(code), { code }); }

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

function inspectForest(storage) {
    function legacy(fields) {
        if (fields.Sunlight !== undefined && (typeof fields.Sunlight !== 'string' ||
            !fields.Sunlight.trim() || !amount(Number(fields.Sunlight)))) fail('v3-content');
        for (const key of legacyForestKeys) {
            if (fields[key] === undefined) continue;
            if (typeof fields[key] !== 'string') fail('v3-content');
            const rows = parseBackupObject(fields[key] || '[]');
            if (!Array.isArray(rows) || rows.some(row => !record(row))) fail('v3-content');
        }
    }
    legacy(storage);
    if (!Object.hasOwn(storage, 'FocusTodo.forestState')) return { entries: 0, pending: 0 };
    const forest = parseBackupObject(storage['FocusTodo.forestState']);
    if (!record(forest) || ![1, 2].includes(forest.version) || !record(forest.fields) ||
        !Object.hasOwn(forest.fields, 'Sunlight') || !amount(forest.awarded)) fail('v3-content');
    legacy(forest.fields);
    if (forest.makeupCards !== undefined && (forest.version !== 2 || !amount(forest.makeupCards))) fail('v3-content');
    if (forest.version === 1) return { entries: 0, pending: 0 };
    const { fields, lifetime, badges, baseline, pending, focus, calendar, log, achievements } = forest;
    if (!date(baseline) || !amount(lifetime) || lifetime < Number(fields.Sunlight) || !amount(badges) ||
        !record(focus) || !record(calendar) || !Array.isArray(pending) || !Array.isArray(log) ||
        Object.entries(focus).some(([key, value]) => !key.startsWith('id:') || key.length < 4 || !amount(value) || value > 480) ||
        Object.entries(calendar).some(([key, value]) => !/^\d{4,}-\d{2}-\d{2}$/.test(key) || !['real', 'makeup', 'legacy'].includes(value)) ||
        (achievements !== undefined && (!record(achievements) || Object.values(achievements).some(value => !date(value)))) ||
        log.some(row => !record(row) || typeof row.kind !== 'string' || !row.kind || !Number.isSafeInteger(row.amount) || !date(row.time))) fail('v3-content');
    const identifiers = new Set();
    let reserved = 0;
    for (const row of pending) {
        if (!record(row) || ![0, 1, 2, 3].includes(row.itemType) || typeof row.id !== 'string' || !date(row.date) ||
            !amount(row.powerValue) || row.powerValue > 480) fail('v3-content');
        const key = JSON.stringify([row.itemType, row.id, row.date]);
        if (identifiers.has(key)) fail('v3-content');
        identifiers.add(key);
        if (row.itemType === 0) {
            if (!row.id || !row.powerValue || focus['id:' + row.id] !== row.powerValue) fail('v3-content');
            reserved += row.powerValue;
        }
    }
    if (reserved > 1440) fail('v3-content');
    return { entries: log.length, pending: pending.length };
}

function inspectContent(payload, validate) {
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
    try { validate(data); } catch { fail('v3-content'); }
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
    if (indexedDB.Pomodoro.some(invalidLink) || indexedDB.Schedule.some(row => invalidLink(row) ||
        !date(row.endDate) || !Number.isFinite(row.interval) || row.interval <= 0 ||
        Math.abs(row.endDate - row.interval * 1000) > 8.64e15) ||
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
    const forest = inspectForest(localStorage);
    return { data, summary: Object.freeze({ created: payload.created,
        counts: Object.freeze(Object.fromEntries(tables.map(key => [key, indexedDB[key].length]))),
        presets: parsePresets(localStorage[presetKey]).length,
        settings: Object.keys(localStorage).length, images, bytes, resources: Object.freeze(resources),
        forest: Object.freeze(forest) }) };
}

export function createV3Backup({ crypto, validate }) {
    const supported = !!crypto?.subtle && typeof crypto.getRandomValues === 'function';
    const encoder = new TextEncoder();
    async function key(passphrase, salt, usage) {
        if (!supported) fail('v3-unavailable');
        if (typeof passphrase !== 'string' || passphrase.length > 1024 || [...passphrase].length < 12) fail('v3-passphrase');
        const encoded = encoder.encode(passphrase);
        if (encoded.length > 1024) fail('v3-passphrase');
        try {
            const material = await crypto.subtle.importKey('raw', encoded, 'PBKDF2', false, ['deriveKey']);
            return await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
                material, { name: 'AES-GCM', length: 256 }, false, [usage]);
        } finally { encoded.fill(0); }
    }

    async function open(file, passphrase, signal, phase = () => {}) {
        signal?.throwIfAborted();
        if (!supported) fail('v3-unavailable');
        if (!Number.isSafeInteger(file?.size) || file.size > maxBytes) fail('v3-size');
        if (file.size < headerSize + 16) fail('v3-format');
        phase('reading');
        const buffer = new Uint8Array(await file.arrayBuffer());
        signal?.throwIfAborted();
        if (buffer.length !== file.size || !magic.every((byte, index) => byte === buffer[index]) ||
            buffer[8] !== 3 || buffer[9] !== 1) fail('v3-format');
        const header = buffer.subarray(0, headerSize);
        phase('authenticating');
        const secret = await key(passphrase, header.subarray(10, 26), 'decrypt');
        signal?.throwIfAborted();
        let plaintext;
        try {
            plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: header.subarray(26), additionalData: header },
                secret, buffer.subarray(headerSize)));
        } catch { fail('v3-auth'); }
        try {
            signal?.throwIfAborted();
            phase('validating');
            try { return inspectContent(parseBackupObject(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)), validate); }
            catch { fail('v3-content'); }
        } finally { plaintext.fill(0); }
    }

    return Object.freeze({ supported, maxBytes,
        async encode(snapshot, passphrase) {
            if (!supported) fail('v3-unavailable');
            const { indexedDB, meta } = snapshot;
            const localStorage = Object.fromEntries(Object.entries(snapshot.localStorage).filter(([name]) => !excluded.has(name)));
            const payload = { schema: meta.dbVersion, created: meta.exportDate, indexedDB, localStorage };
            const plaintext = encoder.encode(JSON.stringify(payload));
            try {
                if (plaintext.length + headerSize + 16 > maxBytes) fail('v3-size');
                inspectContent(payload, validate);
                const header = new Uint8Array(headerSize);
                header.set(magic); header[8] = 3; header[9] = 1;
                crypto.getRandomValues(header.subarray(10, 26));
                crypto.getRandomValues(header.subarray(26));
                const secret = await key(passphrase, header.subarray(10, 26), 'encrypt');
                const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: header.subarray(26), additionalData: header }, secret, plaintext);
                return new Blob([header, encrypted], { type: 'application/octet-stream' });
            } finally { plaintext.fill(0); }
        },
        open,
        async inspect(file, passphrase) { return (await open(file, passphrase)).summary; },
    });
}
