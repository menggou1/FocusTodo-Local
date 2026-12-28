// Read JSON tokens before duplicate keys collapse. Restrict evidence to known
// field contracts. When candidates remain ambiguous, omit the affected key.
const tables = new Set(['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule', 'Group', 'GroupUser', 'Message', 'TimerSession']);
const ledger = new Set(['FocusTodo.forestState', 'Sunlight', 'LaunchReward', 'DailyTaskReward', 'TaskReward', 'PomodoroReward']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const span = value => Number.isFinite(value) && value > 0 && value <= 28800;
const integer = (value, lower, upper) => Number.isSafeInteger(value) && value >= lower && value <= upper;

export function sameLegacyValue(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameLegacyValue(a[key], b[key]));
}

function fieldEvidence(path, value) {
    const key = path.at(-1), [section, table] = path;
    if (path.length === 1) return ['meta', 'indexedDB', 'localStorage'].includes(key) && record(value);
    if (section === 'meta') {
        if (key === 'app') return value === 'FocusTodo';
        if (key === 'exportVersion') return [1, 2].includes(value);
        if (key === 'dbVersion') return integer(value, 0, 3);
        if (key === 'scope') return ['full', 'without-wallpapers'].includes(value);
    }
    if (section === 'localStorage' && path.length === 2) {
        if (['WorkInterval', 'ShortBreakInterval', 'LongBreakInterval'].includes(key)) {
            return typeof value === 'string' && integer(Number(value), 1, 28800);
        }
        if (['AutoWork', 'AutoBreak', 'DarkMode', 'Forest'].includes(key)) return value === 'true' || value === 'false';
    }
    if (section === 'indexedDB' && tables.has(table)) {
        if (path.length === 2) return Array.isArray(value);
        if (path.length !== 4) return false;
        if (key === 'id' || key === 'messageId' || key === 'groupId') return typeof value === 'string' && !!value.trim();
        if (key === 'name') return typeof value === 'string';
        if (table==='Pomodoro' && key==='emergencyHistory') return value===true;
        if (key === 'pomodoroInterval' || (table === 'Pomodoro' && key === 'interval')) return span(value);
        if (key === 'endDate' && ['Pomodoro', 'Schedule'].includes(table)) return integer(value, 1, 8.64e15);
        if (key === 'state' && ['Project', 'Task', 'Subtask'].includes(table)) return integer(value, -1, 1);
        if (key === 'priority' && table === 'Task') return integer(value, 0, 3);
    }
    return false;
}

export function readLegacyJson(text, { strict = false, initialDepth = 0 } = {}) {
    let i = 0;
    const details = [];
    let total = 0, conflicts = 0, uncertainLedger = false;
    const whitespace = /[ \t\r\n]*/y;
    const scalar = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
    function invalid() { throw new SyntaxError('Invalid legacy JSON'); }
    function skip() { whitespace.lastIndex = i; whitespace.test(text); i = whitespace.lastIndex; }
    function location(path) { return '$' + path.map(part => '[' + (typeof part === 'string' ? JSON.stringify(part.slice(0, 72)) : part) + ']').join(''); }
    function tell(kind, path, selected) {
        total++;
        if (details.length >= 100) return;
        details.push({ kind, position: location(path), selected });
    }
    function readString() {
        const start = i++;
        while (i < text.length) {
            if (text[i] === '"') return JSON.parse(text.slice(start, ++i));
            if (text[i] === '\\') i++;
            i++;
        }
        invalid();
    }
    function resolve(path, candidates, saturated = false) {
        if (candidates.length === 1 && !saturated) return candidates[0];
        conflicts++;
        const valid = saturated ? [] : candidates.filter(({value}) => fieldEvidence(path, value));
        if (valid.length === 1) {
            const { value } = valid[0], key = path.at(-1);
            const numeric = path[0] === 'localStorage' && ['WorkInterval', 'ShortBreakInterval', 'LongBreakInterval'].includes(key);
            const selected = numeric || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
            tell('selectedConflict', path, selected);
            return valid[0];
        }
        if (path.length === 1 && valid.length > 1) {
            const fields = new Map();
            for (const { value } of valid) for (const [key, entry] of Object.entries(value)) {
                if (!fields.has(key)) fields.set(key, []);
                const alternatives = fields.get(key);
                if (!alternatives.some(candidate => sameLegacyValue(candidate.value, entry))) alternatives.push({ value: entry });
            }
            const kept = [];
            for (const [key, alternatives] of fields) {
                const selected = resolve([...path, key], alternatives);
                if (selected) kept.push([key, selected.value]);
            }
            tell('mergedConflict', path);
            return { value: Object.fromEntries(kept) };
        }
        if ((path.length === 1 && path[0] === 'localStorage') || (path[0] === 'localStorage' && ledger.has(path[1])) ||
            (path[0]==='indexedDB'&&path[1]==='Pomodoro'&&path.at(-1)==='emergencyHistory')) uncertainLedger = true;
        tell('omittedConflict', path);
        return undefined;
    }
    function read(path, depth) {
        if (depth >= 40) throw Object.assign(new Error('JSON nesting limit'), { code: 'legacy-depth' });
        skip();
        if (text[i] === '"') return readString();
        if (text[i] !== '{' && text[i] !== '[') {
            scalar.lastIndex = i;
            if (!scalar.test(text)) invalid();
            const start = i;
            i = scalar.lastIndex;
            const value = JSON.parse(text.slice(start, i));
            if (strict && typeof value === 'number' && !Number.isFinite(value)) invalid();
            return value;
        }
        const object = text[i++] === '{', end = object ? '}' : ']';
        const fields = new Map(), array = [];
        skip();
        if (text[i] === end) { i++; return object ? {} : []; }
        for (let index = 0; ; index++) {
            skip();
            if (object && text[i] !== '"') invalid();
            const key = object ? readString() : index, child = [...path, key];
            if (strict && ['__proto__', 'prototype', 'constructor'].includes(key)) invalid();
            if (object) {
                skip();
                if (text[i++] !== ':') invalid();
            }
            skip();
            const start = i, value = read(child, depth + 1);
            if (object) {
                const field = fields.get(key);
                if (!field) fields.set(key, { candidates: [{ start, end: i, value }], saturated: false });
                else if (strict) invalid();
                else if (!field.saturated) {
                    if (field.candidates.some(prior => prior.end - prior.start === i - start &&
                        text.slice(prior.start, prior.end) === text.slice(start, i))) tell('repeat', child);
                    else if (field.candidates.length === 8) field.saturated = true;
                    else field.candidates.push({ start, end: i, value });
                }
            } else array.push(value);
            skip();
            if (text[i] === end) { i++; break; }
            if (text[i++] !== ',') invalid();
        }
        if (!object) return array;
        const result = [];
        for (const [key, { candidates, saturated }] of fields) {
            const selected = resolve([...path, key], candidates, saturated);
            if (selected) result.push([key, selected.value]);
        }
        return Object.fromEntries(result);
    }
    const data = read([], initialDepth);
    skip();
    if (i !== text.length) invalid();
    return { data, report: { details, total, conflicts, uncertainLedger } };
}
