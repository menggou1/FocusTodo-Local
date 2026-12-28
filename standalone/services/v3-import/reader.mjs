// External input only. Envelope and size checks pinned to 3.0.0 af2176e.
import { chunkEncoding, decodeChunked } from './chunks.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';

const magic = new TextEncoder().encode('FTBACKUP');
const header = new Uint8Array([...magic, 3, 2]);
const checksumSize = 32;
const maxBytes = 32 * 1024 * 1024;
export const tables = ['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule', 'Group', 'GroupUser', 'Message', 'TimerSession'];
export const settings = new Set([
    'FocusTodo.settingPresets', 'WorkInterval', 'ShortBreakInterval', 'LongBreakInterval', 'LongBreakPomodoros',
    'AutoWork', 'AutoBreak', 'BanBreak', 'TskCmpSnd', 'NewTskOnTop', 'Countdown',
    'ShowFinishedTasksInToday', 'Forest', 'ForestScene', 'ForestStage', 'WorkAlarm', 'BreakAlarm', 'BgMusic', 'RtnVol',
    'WNVol', 'ProjectRegionWidth', 'FocusTodo.language', 'DarkMode', 'AllWidgets', 'Widgets', 'WidgetExpanded',
    'cookie.NAME', 'Portrait', 'Theme', 'lexible-custom-themes', 'lexible-active-custom-theme',
    'DefaultDeadline', 'Goals', 'FocusTodo.taskRemindersRead', 'FocusTodo.forestState',
    'Sunlight', 'LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward',
]);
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


// Returns a transient, untrusted source payload. The caller must perform
// full source-contract validation before attempting conversion or persistence.
export function createV3InputReader({ crypto, compression = globalThis }) {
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
        const fingerprint = Array.from(expected, byte => byte.toString(16).padStart(2,'0')).join('');
        phase('validating');
        try {
            if (bytes[9] === chunkEncoding) {
                const payload = await decodeChunked(bytes.subarray(header.length, end), {
                    tables, checksum, maxBytes, allowed: key => settings.has(key), compression, signal,
                });
                signal?.throwIfAborted();
                checkLogicalSize(payload, encoder, maxBytes - header.length - checksumSize);
                let compressed = false;
                for (let offset = header.length; offset < end;) {
                    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 44);
                    compressed ||= Boolean(view.getUint8(1) & 2);
                    offset += 44 + view.getUint32(4);
                }
                return { payload, fingerprint, format: compressed ? 'V3 / FTBACKUP 3 / Gzip' : 'V3 / FTBACKUP 3 / JSON' };
            }
            const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(header.length, end));
            return { payload: readLegacyJson(json, { strict: true }).data, fingerprint, format: 'V3 / FTBACKUP 2 / JSON' };
        } catch (error) {
            if (signal?.aborted) signal.throwIfAborted();
            if (bytes[9] === chunkEncoding && ['v3-size','v3-chunks','v3-format','v3-checksum','v3-gzip-unavailable'].includes(error?.code)) throw error;
            fail('v3-content', error?.field, error);
        }
    }


    return Object.freeze({ supported, maxBytes, open });
}
