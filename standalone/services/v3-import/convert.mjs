// Native row and setting allowlists originate in 3.0.0 backup-v2-compat.mjs.
import { trashProjectId, trashProjectType } from './task-trash.mjs';
import {isProjectFence} from './project-trash.mjs';
import { convertForest } from './forest-conversion.mjs';
import { permanentTaskFence, permanentChildFence } from './task-trash.mjs';
import { isFocusFence } from './focus-trash.mjs';
import { isScheduleFence } from './schedule-trash.mjs';
import { isSubtaskFence } from './subtask-trash.mjs';

// Contract pinned to the published 2.2.1 importer and workspace (106f53c8).
// Keep this allowlist independent of the current preference and V3 schemas.
const text = value => typeof value === 'string';
const flag = value => typeof value === 'boolean';
const validDate = value => Number.isFinite(value) && Math.abs(value) <= 8.64e15;
const date = value => Number.isSafeInteger(value) && validDate(value);
const number = Number.isFinite;
const state = value => [-1, 0, 1, null].includes(value);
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
const fences = { Project: isProjectFence, Task: permanentTaskFence,
    Subtask: row => permanentChildFence(row) || isSubtaskFence(row),
    Pomodoro: isFocusFence, Schedule: isScheduleFence };
const fail = message => { throw Object.assign(new Error(message), { code: 'v3-conversion' }); };

function displayPortrait(value, losses) {
    if (!/^data:image\/png;base64,/i.test(value ?? '')) return value;
    const prefix = 'data:image/png;base64,';
    const bytes = Uint8Array.from(atob(value.slice(prefix.length)), char => char.charCodeAt(0));
    let position = 8;
    let binary = String.fromCharCode(...bytes.subarray(0, 8));
    while (position < bytes.length) {
        if (position + 12 > bytes.length) fail('Invalid avatar PNG');
        const size = new DataView(bytes.buffer).getUint32(position);
        const end = position + size + 12;
        if (end > bytes.length) fail('Invalid avatar PNG');
        const kind = String.fromCharCode(...bytes.subarray(position + 4, position + 8));
        if (kind === 'foCA') losses.avatarOriginal++;
        else for (let i = position; i < end; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 32768, end)));
        position = end;
    }
    return losses.avatarOriginal ? prefix + btoa(binary) : value;
}

export function convertV3(snapshot, now) {
    const source = snapshot.localStorage, input = snapshot.indexedDB;
    const losses = { rows: {}, fields: {}, settings: [], images: 0, avatarOriginal: 0, detachedLinks: 0 };
    const indexedDB = {};
    for (const [table, rows] of Object.entries(input)) {
        const rules = fields[table];
        if (!rules) {
            indexedDB[table] = structuredClone(rows);
            continue;
        }
        indexedDB[table] = [];
        for (const row of rows) {
            if (fences[table](row) || (table === 'Project' && row.id === trashProjectId && row.type === trashProjectType)) {
                losses.rows[table] = (losses.rows[table] || 0) + 1;
                continue;
            }
            if (Object.hasOwn(row,'state') && !state(row.state) || table === 'Project' && !projectTypes.has(row.type)) fail('Unsupported native row: ' + table);
            const mapped = { id: row.id };
            for (const [key, value] of Object.entries(row)) {
                if (key === 'id') continue;
                if (key === 'sync' && number(value)) mapped[key] = value;
                else if (Object.hasOwn(rules, key) && rules[key](value)) mapped[key] = value;
                else {
                    const field = table + '.' + key;
                    losses.fields[field] = (losses.fields[field] || 0) + 1;
                }
            }
            indexedDB[table].push(mapped);
        }
    }
    // Fence removal cannot leave a live reference to a permanently deleted row.
    const removed = Object.fromEntries(Object.entries(fences).map(([table, test]) =>
        [table, new Set(input[table].filter(test).map(row => row.id))]));
    for (const rows of Object.values(indexedDB)) for (const row of rows) {
        for (const [key, table] of [['projectId','Project'],['parentId','Project'],['taskId','Task'],['subtaskId','Subtask']]) {
            if (removed[table]?.has(row[key])) {
                row[key] = '';
                losses.detachedLinks++;
            }
        }
    }
    const localStorage = {};
    for (const [key, value] of Object.entries(source)) {
        if (settings[key]?.(value) || ['Goals','FocusTodo.taskRemindersRead'].includes(key)) localStorage[key] = value;
        else if (!['Portrait','Theme','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.forestState',
            'Sunlight','LaunchReward','DailyTaskReward','PomodoroReward','TaskReward'].includes(key)) losses.settings.push(key);
    }
    if (source.Portrait && source.Portrait !== 'img/header-portrait.png') {
        localStorage.Portrait = displayPortrait(source.Portrait, losses);
    }
    const themes = JSON.parse(source['lexible-custom-themes'] ?? '{}');
    const nativeThemes = Object.create(null), active = source['lexible-active-custom-theme'] || source.Theme;
    for (const [id, theme] of Object.entries(themes)) {
        if (theme.presetOnly === true && id !== active) { losses.images++; continue; }
        const { name, originalName, createdAt, dataUrl, thumbnail, type } = theme;
        nativeThemes[id] = { name, originalName, createdAt, dataUrl, thumbnail, type };
        if (theme.originalDataUrl !== undefined) losses.images++;
    }
    if (Object.keys(nativeThemes).length) localStorage['lexible-custom-themes'] = JSON.stringify(nativeThemes);
    if (Object.hasOwn(nativeThemes, active)) {
        localStorage.Theme = active;
        localStorage['lexible-active-custom-theme'] = active;
    } else if (classic.has(source.Theme)) localStorage.Theme = source.Theme;
    else if (source.Theme) { localStorage.Theme = 'Leaf'; losses.settings.push('Theme'); }
    const forest = convertForest(source, input, indexedDB, now);
    Object.assign(localStorage, forest.settings);
    return { data: { meta: { app: 'FocusTodo', exportVersion: 2, dbVersion: 3, dbName: 'PomodoroDB6',
        exportDate: snapshot.meta.exportDate, scope: 'full' }, indexedDB, localStorage }, losses, forest: forest.summary };
}
