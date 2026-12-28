// Source-format validation from official 3.0.0 af2176e.
import { parsePresets } from './preset-model.mjs';
import { avatarSourceType } from './avatar-type.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';
import {isScheduleFence} from './schedule-trash.mjs';
import {isFocusFence} from './focus-trash.mjs';
import {permanentTaskFence,permanentChildFence} from './task-trash.mjs';
import {isSubtaskFence} from './subtask-trash.mjs';

import { tables, settings } from './reader.mjs';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(code, field, cause) { throw Object.assign(new Error(code, { cause }), { code, ...(field ? { field } : {}) }); }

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

export function inspectContent(payload, validate, parsedJson = false) {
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
        presets: parsePresets(localStorage['FocusTodo.settingPresets']).length,
        settings: Object.keys(localStorage).length, images, bytes, resources: Object.freeze(resources),
        forest: Object.freeze(forest) }) };
}
