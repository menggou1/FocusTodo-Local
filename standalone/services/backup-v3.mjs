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
    'WorkInterval', 'ShortBreakInterval', 'LongBreakInterval', 'LongBreakPomodoros',
    'AutoWork', 'AutoBreak', 'BanBreak', 'TskCmpSnd', 'NewTskOnTop', 'Countdown',
    'ShowFinishedTasksInToday', 'Forest', 'WorkAlarm', 'BreakAlarm', 'BgMusic', 'RtnVol',
    'WNVol', 'ProjectRegionWidth', 'FocusTodo.language', 'DarkMode', 'AllWidgets', 'Widgets', 'WidgetExpanded',
    'cookie.NAME', 'Portrait', 'Theme', 'lexible-custom-themes', 'lexible-active-custom-theme',
    'DefaultDeadline', 'Goals', 'FocusTodo.taskRemindersRead', 'FocusTodo.forestState',
    'Sunlight', 'LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward',
]);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(code) { throw Object.assign(new Error(code), { code }); }

function imageBytes(value) {
    const parts = typeof value === 'string' && /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(value);
    if (!parts) fail('v3-content');
    const payload = parts[1].replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 !== 0) fail('v3-content');
    return payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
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
    // Share v3 database row, timer and active-theme validation with the existing reader.
    // Its legacy migration normalization is intentionally discarded.
    try {
        validate({ meta: { app: 'FocusTodo', exportVersion: 2, dbVersion: 3, exportDate: payload.created }, indexedDB, localStorage });
    } catch { fail('v3-content'); }
    const projects = new Set(indexedDB.Project.map(row => row.id));
    const tasks = new Set(indexedDB.Task.map(row => row.id));
    for (const [rows, key, parents] of [[indexedDB.Task, 'projectId', projects], [indexedDB.Subtask, 'taskId', tasks]]) {
        if (rows.some(row => row.state === 0 && row[key] != null &&
            (typeof row[key] !== 'string' || (row[key] && !parents.has(row[key]))))) fail('v3-content');
    }
    let images = 0, bytes = 0;
    function countImage(value) { bytes += imageBytes(value); images++; }
    const portrait = localStorage.Portrait;
    if (portrait && portrait !== 'img/header-portrait.png') countImage(portrait);
    for (const theme of Object.values(JSON.parse(localStorage['lexible-custom-themes'] ?? '{}'))) {
        countImage(theme.dataUrl);
        if (theme.thumbnail !== undefined) countImage(theme.thumbnail);
        if (theme.originalDataUrl !== undefined) countImage(theme.originalDataUrl);
    }
    return { created: payload.created, counts: Object.fromEntries(tables.map(key => [key, indexedDB[key].length])),
        settings: Object.keys(localStorage).length, images, bytes };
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
        async inspect(file, passphrase) {
            if (!supported) fail('v3-unavailable');
            if (!Number.isSafeInteger(file?.size) || file.size > maxBytes) fail('v3-size');
            if (file.size < headerSize + 16) fail('v3-format');
            const buffer = new Uint8Array(await file.arrayBuffer());
            if (buffer.length !== file.size || !magic.every((byte, index) => byte === buffer[index]) ||
                buffer[8] !== 3 || buffer[9] !== 1) fail('v3-format');
            const header = buffer.subarray(0, headerSize);
            const secret = await key(passphrase, header.subarray(10, 26), 'decrypt');
            let plaintext;
            try {
                plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: header.subarray(26), additionalData: header },
                    secret, buffer.subarray(headerSize)));
            } catch { fail('v3-auth'); }
            try { return inspectContent(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)), validate); }
            catch { fail('v3-content'); }
            finally { plaintext.fill(0); }
        },
    });
}
