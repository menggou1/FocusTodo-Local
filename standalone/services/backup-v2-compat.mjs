import { trashProjectId, trashProjectType } from '../domain/task-trash.mjs';
import {isProjectFence} from '../domain/project-trash.mjs';
// Contract pinned to the published 2.2.1 importer and workspace (106f53c8).
// Keep this allowlist independent of the current preference and V3 schemas.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const flag = value => typeof value === 'boolean';
const validDate = value => Number.isFinite(value) && Math.abs(value) <= 8.64e15;
const date = value => Number.isSafeInteger(value) && validDate(value);
const number = Number.isFinite;
const state = value => [-1, 0, 1].includes(value);
const bounded = (min, max) => value => Number.isSafeInteger(value) && value >= min && value <= max;
const shortDuration = value => number(value) && value > 0 && value <= 28800;
const common = { objType: text, creationDate: date, state };
const timeRecord = { ...common, startDate: date, endDate: date, interval: number, taskId: text, subtaskId: text, projectId: text };
const projectTypes = new Set([1000, 2000, 3000, 4000, 4001, 4002, 4003, 4004, 4006, 4007, 5001, 5002, 5003, 7000, 7001, 7002, 7003, 7005]);
const fields = {
    Project: { ...common, name: text, order: number, color: value => text(value) && /^(?:[a-f\d]{6})?$/i.test(value), isDefault: flag,
        parentId: text, orderingRule: bounded(0, 20), type: value => projectTypes.has(value), imageName: text, expanded: flag },
    Task: { ...common, name: text, estimatePomoNum: number, actualPomoNum: number, pomodoroInterval: shortDuration,
        projectId: text, deadline: date, isFinished: flag, finishedDate: date, reminderDate: date,
        rCycle: number, rFirstDeadline: date, rUnit: text, rValue: text, rId: text, rStartDate: date, rEndDate: date,
        reminders: text, remark: text, order: number, hasSubtask: flag, isExpanded: flag, priority: bounded(0, 3), tags: text },
    Subtask: { ...common, name: text, estimatedPomoNum: number, taskId: text, isFinished: flag, finishedDate: date, order: number },
    Pomodoro: { ...timeRecord, name: text, isManual: flag, pomodoroInterval: shortDuration },
    Schedule: { ...timeRecord, name: text, isAllDay: flag },
};
const tableNames = Object.keys(fields);
const boolSetting = value => value === 'false' || value === 'true';
const integerSetting = (min, max) => value => /^-?\d+$/.test(value) && bounded(min, max)(Number(value));
const alarms = new Set('None Timer AlarmBeep Beeps Bell1 Bell2 BicycleBell Birdcall CarHorn ClownHorn CockCrow Cuckoo DrumCymbalCrash Fanfare Music1 Music2 Music3 PartyHorn Percussion PianoMusic RingTone Satellite SchoolBell ToyNoisemakerHonk Victory Whistle WindChimes WindUp'.split(' ').map(value => 'alm_' + value));
const noises = new Set('Mute Ticking FastTicking WindWithCrickets Classroom Wilderness Stream OceanShore Rain CofficeShop FireBurning Library WindThroughTrees Frogs BrownNoise Metronome'.split(' ').map(value => 'bgm_' + value));
const settings = {
    WorkInterval: integerSetting(1, 28800), ShortBreakInterval: integerSetting(1, 28800), LongBreakInterval: integerSetting(1, 28800),
    LongBreakPomodoros: integerSetting(1, 100), RtnVol: integerSetting(0, 100), WNVol: integerSetting(0, 100),
    ProjectRegionWidth: integerSetting(180, 380), DefaultDeadline: integerSetting(-8.64e15, 8.64e15),
    AutoWork: boolSetting, AutoBreak: boolSetting, BanBreak: boolSetting, TskCmpSnd: boolSetting, NewTskOnTop: boolSetting,
    Countdown: boolSetting, ShowFinishedTasksInToday: boolSetting, Forest: boolSetting, DarkMode: boolSetting, WidgetExpanded: boolSetting,
    AllWidgets: widgetOrder, Widgets: widgetOrder,
    'FocusTodo.language': value => ['auto', 'en', 'zh-CN'].includes(value),
    WorkAlarm: value => alarms.has(value), BreakAlarm: value => alarms.has(value), BgMusic: value => noises.has(value),
    'cookie.NAME': value => /^[a-z\d+/]*={0,2}$/i.test(value) && value.length % 4 === 0,
};
const classic = new Set(['Leaf', 'Ocean', 'Sea', 'Trees', 'StarrySky', 'Desert', 'Forest', 'Mountain', 'Beach', 'City', 'Lake']);
function widgetOrder(value) {
    return value === '' || /^[0-2](?:,[0-2])*$/.test(value) && new Set(value.split(',')).size === value.split(',').length;
}
function raster(value) {
    if (!text(value)) return false;
    const match = /^data:image\/(png|jpeg|gif|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(value);
    if (!match || match[2].length % 4 !== 0 || match[2].length < 16) return false;
    const header = atob(match[2].slice(0, 16));
    switch (match[1].toLowerCase()) {
    case 'png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'jpeg': return header.startsWith('\xff\xd8\xff');
    case 'gif': return /^(GIF87a|GIF89a)/.test(header);
    case 'webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP';
    }
}
function pick(row, rules, note) {
    const out = {};
    for (const [key, valid] of Object.entries(rules)) {
        if (!Object.hasOwn(row, key)) continue;
        if (valid(row[key])) out[key] = row[key];
        else note();
    }
    return out;
}
function portableRows(source, table, summary) {
    const rows = source[table], counts = new Map();
    for (const row of rows) {
        if (record(row) && text(row.id)) counts.set(row.id, (counts.get(row.id) || 0) + 1);
    }
    const results = [];
    for (const row of rows) {
        // The current Trash navigation row is deliberately excluded from 2.2.1.
        if (table==='Project' && row?.id===trashProjectId && row.type===trashProjectType) continue;
        // The published 2.2.1 cannot preserve reward exclusion. Omit these
        // records, counted in the existing lossy summary, instead of stripping it.
        if(table==='Pomodoro'&&row?.emergencyHistory===true){summary.omitted[table]++;continue}
        // The lossy 2.2.1 target cannot express a permanent ID fence.
        if(table==='Project'&&isProjectFence(row)||table==='Task'&&row?.trash?.version===2||table==='Subtask'&&(row?.trashGroup?.version===2||row?.subtaskTrash?.version===2)||
            table==='Schedule'&&row?.scheduleTrash?.version===2||table==='Pomodoro'&&row?.focusTrash?.version===2){summary.omitted[table]++;continue}
        const valid = record(row) && text(row.id) && row.id.trim() && counts.get(row.id) === 1 && state(row.state) &&
            (table !== 'Project' || projectTypes.has(row.type)) &&
            (!['Task', 'Subtask'].includes(table) || row.isFinished === undefined || flag(row.isFinished)) &&
            (!['Pomodoro', 'Schedule'].includes(table) || date(row.endDate) &&
                number(row.interval) && row.interval > 0 && validDate(row.endDate - row.interval * 1000) &&
                (table !== 'Pomodoro' || shortDuration(row.interval) && shortDuration(row.pomodoroInterval)));
        if (!valid) { summary.omitted[table]++; continue; }
        const mapped = pick(row, fields[table], () => summary.invalidFields++);
        results.push({ id: row.id, ...mapped, sync: 0 });
    }
    return results;
}
function repairReferences(tables, summary) {
    const projects = new Map(tables.Project.map(row => [row.id, row]));
    const tasks = new Map(tables.Task.map(row => [row.id, row]));
    const validProject = (id, types, historical = false) => {
        const row = projects.get(id);
        return row && types.includes(row.type) && (historical || row.state === 0);
    };
    function detach(row, key, valid) {
        if (row[key] && !valid) { row[key] = ''; summary.adjustedLinks++; }
    }
    for (const row of tables.Project) detach(row, 'parentId', row.type === 1000 && validProject(row.parentId, [2000], row.state === -1));
    for (const row of tables.Task) {
        if (row.projectId && !validProject(row.projectId, [1000, 7005], row.state === -1)) {
            row.projectId = 'id-task-tasks';
            summary.adjustedLinks++;
        }
        if (row.tags) {
            const tags = row.tags.split(',').map(id => id.trim()).filter(id => validProject(id, [3000], row.state === -1)).join(',');
            if (tags !== row.tags) { row.tags = tags; summary.adjustedLinks++; }
        }
    }
    tables.Subtask = tables.Subtask.filter(row => {
        const task = tasks.get(row.taskId);
        if (task && (row.state === -1 || task.state === 0)) return true;
        summary.omitted.Subtask++;
        return false;
    });
    const subtasks = new Map(tables.Subtask.map(row => [row.id, row]));
    for (const row of [...tables.Pomodoro, ...tables.Schedule]) {
        // Valid links to existing tombstones keep their historical provenance.
        detach(row, 'projectId', validProject(row.projectId, [1000, 7005], true));
        detach(row, 'taskId', tasks.has(row.taskId));
        detach(row, 'subtaskId', !!row.taskId && subtasks.get(row.subtaskId)?.taskId === row.taskId);
    }
}
function portableImages(source, out, summary) {
    if (raster(source.Portrait)) { out.Portrait = source.Portrait; summary.images++; }
    else if (source.Portrait && source.Portrait !== 'img/header-portrait.png') summary.omittedImages++;
    let library;
    try { library = JSON.parse(source['lexible-custom-themes'] ?? '{}'); } catch { summary.omittedImages++; }
    const wallpapers = Object.create(null);
    const active = source['lexible-active-custom-theme'] || source.Theme;
    if (record(library)) for (const [id, row] of Object.entries(library)) {
        if(row?.presetOnly===true&&id!==active){summary.omittedImages++;continue}
        if (!/^custom_[\w-]+$/.test(id) || !record(row) || !raster(row.dataUrl)) {
            summary.omittedImages++;
            continue;
        }
        wallpapers[id] = { ...pick(row, { name: text, originalName: text, createdAt: date }, () => summary.invalidFields++),
            dataUrl: row.dataUrl, type: 'custom' };
        summary.images++;
        if (raster(row.thumbnail)) { wallpapers[id].thumbnail = row.thumbnail; summary.images++; }
        else if (row.thumbnail !== undefined) summary.omittedImages++;
        if (row.originalDataUrl !== undefined) summary.omittedImages++;
    } else if (library !== undefined) summary.omittedImages++;
    if (Object.keys(wallpapers).length) out['lexible-custom-themes'] = JSON.stringify(wallpapers);
    if (Object.hasOwn(wallpapers, active)) {
        out['lexible-active-custom-theme'] = active;
        out.Theme = active;
    } else if (classic.has(source.Theme)) out.Theme = source.Theme;
    else if (active) { out.Theme = 'Leaf'; summary.defaultedTheme = true; }
}

export function projectBackupFor221(snapshot) {
    const source = snapshot.localStorage;
    const summary = { counts: {}, omitted: Object.fromEntries(tableNames.map(table => [table, 0])), invalidFields: 0,
        adjustedLinks: 0, images: 0, omittedImages: 0, omittedSettings: 0, settings: 0, defaultedTheme: false };
    const indexedDB = Object.fromEntries(tableNames.map(table => [table, portableRows(snapshot.indexedDB, table, summary)]));
    repairReferences(indexedDB, summary);
    for (const table of tableNames) summary.counts[table] = indexedDB[table].length;
    const localStorage = pick(source, settings, () => summary.invalidFields++);
    portableImages(source, localStorage, summary);
    if (source.Goals !== undefined) {
        try {
            const goals = JSON.parse(source.Goals);
            if (!Array.isArray(goals) || goals.some(row => !record(row) || !date(row.time) || !number(row.value) || row.value < 0)) throw Error();
            localStorage.Goals = JSON.stringify(goals.map(row => pick(row, { time: date, value: number, type: text, default: flag }, () => summary.invalidFields++)));
        } catch { summary.invalidFields++; }
    }
    summary.settings = Object.keys(localStorage).length;
    summary.omittedSettings = Object.keys(source).filter(key => !Object.hasOwn(localStorage, key)).length;
    summary.omittedRows = Object.values(summary.omitted).reduce((a, b) => a + b, 0) +
        ['TimerSession', 'Group', 'GroupUser', 'Message'].reduce((count, table) => count + snapshot.indexedDB[table].length, 0);
    return { data: {
        meta: { app: 'FocusTodo', exportVersion: 2, dbName: 'PomodoroDB6', dbVersion: 3, exportDate: snapshot.meta.exportDate,
            scope: 'full', compatibilityTarget: '2.2.1' },
        indexedDB: { ...indexedDB, Group: [], GroupUser: [], Message: [], TimerSession: [] },
        localStorage,
    }, summary };
}
