import { inspectTrashGroups } from '../domain/task-trash.mjs';
import {isRecycledSchedule,isScheduleFence} from '../domain/schedule-trash.mjs';
import {isRecycledFocus} from '../domain/focus-trash.mjs';
import {isRecycledSubtask} from '../domain/subtask-trash.mjs';
import { parsePresets, presetKey } from './preset-model.mjs';
import { presetJournalKey } from './preset-journal.mjs';
import { sameLegacyValue } from './legacy-json-keys.mjs';
import { parseGoals, preferenceDefinitions } from './preferences.mjs';

const tables = ['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule', 'Group', 'GroupUser', 'Message', 'TimerSession'];
const rowKeys = { Group: 'groupId', Message: 'messageId' };
const settings = new Set([
    ...Object.values(preferenceDefinitions).map(([key]) => key),
    presetKey, 'DefaultDeadline', 'Goals', 'Portrait', 'Theme', 'lexible-custom-themes', 'lexible-active-custom-theme',
    'FocusTodo.taskRemindersRead', 'FocusTodo.releaseRead', 'FocusTodo.forestState',
    'Sunlight', 'LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward',
    'cookie.ACCT', 'cookie.NAME', 'cookie.JSESSIONID', 'cookie.PID', 'cookie.UID',
    'Version', 'ExpiredDate', 'AvatarTimestamp', 'ConfigTimestamp', 'ServerTimestamp', 'LstRlsVer',
    'UpdAltCnt', 'UpdAltDate', 'InstallationDate', 'HasRated', 'ShowRateDialog', 'PriceInfo', 'PK1',
    'ServerAccessInfo', 'ServerUrls', 'app_language', 'OverseaServerUrl', 'RegionCode',
    'timingTaskId', 'timingSubtaskId', 'LastReminderDate', 'SyncTimestamp', 'SelectedGroupId',
    'Receipt', 'Price', 'PriceUSD', 'UploadExpiredDate', 'UpdateV64Data', 'UpdateTasksData',
    'GroupIntervalIncrement', 'PrevRank30', 'PrevRankAll', 'PrevRankForest', 'LastSyncFocusTimeAll', 'LastSyncSunlight',
]);
const forbidden = new Set(['__proto__', 'prototype', 'constructor', 'setItem', 'removeItem', 'FocusTodo.themeJournal', presetJournalKey]);
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const seconds = value => Number.isFinite(value) && value > 0 && value <= 28800;
const scheduledDuration = value => Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER / 1000;
const timestamp = value => Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15;
const has = (row, key) => Object.hasOwn(row, key);
const id = value => typeof value === 'string' && value.trim().length > 0;
const intervals = { WorkInterval: 1500, ShortBreakInterval: 300, LongBreakInterval: 900 };
const flags = ['isFinished', 'isAllDay', 'isDefault', 'expanded', 'hasSubtask', 'isExpanded'];
const dates = ['creationDate', 'deadline', 'finishedDate', 'reminderDate', 'rFirstDeadline', 'rStartDate', 'rEndDate'];
const reviewLedger = ['LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward'];
const ledgerKeys = ['FocusTodo.forestState', 'Sunlight', ...reviewLedger];

function checkShape(value, fail, depth = 0) {
    if (!value || typeof value !== 'object') return;
    if (depth >= 40) fail('depth');
    if (Array.isArray(value)) {
        for (const item of value) checkShape(item, fail, depth + 1);
    } else {
        for (const key in value) {
            if (forbidden.has(key)) fail('keys');
            checkShape(value[key], fail, depth + 1);
        }
    }
}

export function prepareLegacyRecovery(input, { defaultBackup, defaultProjects, validate, translate, repeated }) {
    const fail = reason => {
        const messages = {
            format: ['无法识别受支持的旧备份。当前数据未被覆盖。', 'Unrecognized legacy backup. Current data has been preserved.'],
            keys: ['备份包含不安全的键，无法导入。', 'The backup contains unsafe keys and cannot be imported.'],
            depth: ['备份结构嵌套过深，无法导入。', 'The backup is nested too deeply to import.'],
            unsafe: ['备份包含无法安全恢复的设置、计时状态或森林账目。当前数据未被覆盖。', 'The backup contains settings, timer state or forest accounts that cannot be safely recovered. Current data has been preserved.'],
            empty: ['没有足够的可用旧备份数据，无法导入。仅空对象 {} 可用于恢复默认。', 'There is not enough usable legacy backup data. Only an empty object {} can restore defaults.'],
        };
        throw new Error(translate(...messages[reason]));
    };
    if (!record(input)) fail('format');
    checkShape(input, fail);
    if (Object.keys(input).length === 0) {
        if (repeated?.conflicts) fail('empty');
        const data = defaultBackup();
        validate(data);
        return { data, recovery: { kind: 'defaults' } };
    }

    if (Object.keys(input).some(key => !['meta', 'indexedDB', 'localStorage'].includes(key))) fail('format');
    const { meta = {}, indexedDB = {}, localStorage = {} } = input;
    if (![meta, indexedDB, localStorage].every(record) ||
        (has(meta, 'app') && meta.app !== 'FocusTodo') ||
        (has(meta, 'exportVersion') && ![1, 2].includes(meta.exportVersion)) ||
        (has(meta, 'dbVersion') && !integer(Number(meta.dbVersion), 0, 3)) ||
        (has(meta, 'scope') && !['full', 'without-wallpapers'].includes(meta.scope))) fail('format');

    if((Array.isArray(indexedDB.Task)&&indexedDB.Task.some(row=>row?.trash?.version===2))||
        (Array.isArray(indexedDB.Subtask)&&indexedDB.Subtask.some(row=>row?.trashGroup?.version===2||row?.subtaskTrash?.version===2))||
        (Array.isArray(indexedDB.Pomodoro)&&indexedDB.Pomodoro.some(row=>row?.focusTrash?.version===2)))
        throw new Error(translate('永久删除标记需要完整 V3 备份。','Permanent deletion markers require a complete V3 backup.'));
    if(Array.isArray(indexedDB.Pomodoro)&&indexedDB.Pomodoro.some(row=>row?.focusTrash?.version===3||row?.focusTrash?.groupId)||
        Array.isArray(indexedDB.Task)&&indexedDB.Task.some(row=>row?.trash?.version===4)||
        Array.isArray(indexedDB.Project)&&indexedDB.Project.some(row=>Object.hasOwn(row??{},'projectTrash')))
        throw new Error(translate('复合回收和专注结算标记需要完整 V3 备份。','Linked trash and focus settlement markers require a complete V3 backup.'));
    const knownTables = Object.keys(indexedDB).filter(key => tables.includes(key));
    if (!knownTables.length && !(meta.app === 'FocusTodo' && [1, 2].includes(meta.exportVersion))) fail('format');
    const repairs = { defaulted: 0, linked: 0, removedInvalid: 0, missingTables: [], omitted: {}, ignoredSettings: 0,
        details: [], detailCount: 0, conflicts: repeated?.conflicts ?? 0, preserveForest: !!repeated?.uncertainLedger };
    const detail = (kind, position, source) => {
        repairs.detailCount++;
        if (repairs.details.length < 100) repairs.details.push({ kind, position, source });
    };
    if (repeated?.total) {
        repairs.details.push(...repeated.details);
        repairs.detailCount = repeated.total;
    }
    const positions = new WeakMap();
    const at = (row, key) => positions.get(row) + (key ? '.' + key : '');
    const data = {
        meta: { ...meta, app: 'FocusTodo', exportVersion: meta.exportVersion ?? 1, dbVersion: meta.dbVersion ?? 3 },
        indexedDB: {},
        localStorage: {},
    };
    const fixedSettings = data.localStorage;
    for (const [key, value] of Object.entries(localStorage)) {
        if (!settings.has(key) || key === 'FocusTodo.externalNetwork') { repairs.ignoredSettings++; detail('ignored', 'localStorage.' + key.slice(0, 72)); continue; }
        if (has(intervals, key) && (typeof value !== 'string' || !integer(Number(value), 1, 28800))) {
            fixedSettings[key] = String(intervals[key]);
            repairs.defaulted++;
            detail('default', 'localStorage.' + key);
        } else if (typeof value !== 'string') {
            repairs.removedInvalid++;
            detail('invalidField', 'localStorage.' + key);
            if (ledgerKeys.includes(key)) repairs.preserveForest = true;
        }
        else fixedSettings[key] = value;
    }
    try { parsePresets(fixedSettings[presetKey]); }
    catch {
        delete fixedSettings[presetKey];
        repairs.removedInvalid++;
        detail('invalidField', 'localStorage.'+presetKey);
    }
    try { parseGoals(fixedSettings.Goals); }
    catch {
        delete fixedSettings.Goals;
        repairs.removedInvalid++;
        detail('invalidField', 'localStorage.Goals');
    }
    let legacyForest = false;
    function validLegacyField(key, value) {
        if (key === 'Sunlight') return typeof value === 'string' && value.trim() !== '' && integer(Number(value), 0, Number.MAX_SAFE_INTEGER);
        if (typeof value !== 'string') return false;
        const history = JSON.parse(value || '[]');
        if (!Array.isArray(history) || history.some(row => !record(row))) return false;
        checkShape(history, fail);
        return true;
    }
    try {
        if (has(fixedSettings, 'FocusTodo.forestState')) {
            const forest = JSON.parse(fixedSettings['FocusTodo.forestState']);
            checkShape(forest, fail);
            if (!record(forest?.fields) || ![1, 2].includes(forest.version) ||
                typeof forest.fields.Sunlight !== 'string' || forest.fields.Sunlight.trim() === '' ||
                !integer(Number(forest.fields.Sunlight), 0, Number.MAX_SAFE_INTEGER) ||
                !Number.isFinite(forest.awarded) || forest.awarded < 0 ||
                (forest.makeupCards !== undefined && (forest.version !== 2 || !integer(forest.makeupCards, 0, Number.MAX_SAFE_INTEGER))) ||
                (forest.version === 2 && (!integer(forest.lifetime, Number(forest.fields.Sunlight), Number.MAX_SAFE_INTEGER) ||
                    !integer(forest.badges, 0, Number.MAX_SAFE_INTEGER) || !record(forest.focus) ||
                    !record(forest.calendar) || !Array.isArray(forest.pending) || !Array.isArray(forest.log) ||
                    Object.values(forest.focus).some(grams => !integer(grams, 0, 480)) ||
                    forest.pending.some(row => !record(row) || !integer(row.itemType, 0, 3) || typeof row.id !== 'string' ||
                        !timestamp(row.date) || !integer(row.powerValue, 1, 480)) ||
                    forest.pending.reduce((grams, row) => grams + (row.itemType === 0 ? row.powerValue : 0), 0) > 1440 ||
                    forest.log.some(row => !record(row) || typeof row.kind !== 'string' || !timestamp(row.time) ||
                        !Number.isSafeInteger(row.amount))))) fail('unsafe');
            for (const key of reviewLedger) if (has(forest.fields, key) && !validLegacyField(key, forest.fields[key])) fail('unsafe');
            legacyForest = forest.version === 1;
            // The versioned ledger takes precedence over legacy mirror keys.
            for (const key of ['Sunlight', ...reviewLedger]) {
                if (!has(fixedSettings, key)) continue;
                let valid = false;
                try { valid = validLegacyField(key, fixedSettings[key]); } catch { /* Invalid mirror. */ }
                if (!valid) { delete fixedSettings[key]; repairs.removedInvalid++; detail('invalidField', 'localStorage.' + key); }
            }
        } else {
            for (const key of ['Sunlight', ...reviewLedger])
                if (has(fixedSettings, key) && !validLegacyField(key, fixedSettings[key])) fail('unsafe');
            // A legacy claim list cannot tell apart unsettled focus and rows
            // already credited through another historical representation.
            legacyForest = true;
        }
    } catch { repairs.preserveForest = true; }

    const omit = (table, count = 1) => { repairs.omitted[table] = (repairs.omitted[table] || 0) + count; };
    for (const table of tables) {
        if (!has(indexedDB, table) || !Array.isArray(indexedDB[table])) {
            if (table !== 'TimerSession' || has(indexedDB, table)) {
                repairs.missingTables.push(table);
                detail('missing', 'indexedDB.' + table);
            }
            data.indexedDB[table] = [];
            continue;
        }
        const rows = indexedDB[table], key = rowKeys[table] || 'id', byId = new Map();
        for (const [index, row] of rows.entries()) {
            const position = 'indexedDB.' + table + '[' + index + ']';
            if (!record(row) || !id(row[key])) { omit(table); detail('invalid', position + '.' + key); continue; }
            const current = byId.get(row[key]);
            if (!current) byId.set(row[key], { row, position, count: 1, conflict: false });
            else {
                const equal = sameLegacyValue(row, current.row);
                current.conflict ||= !equal;
                if (!equal) repairs.conflicts++;
                detail(equal ? 'repeat' : 'conflict', position, current.position);
                current.count++;
            }
        }
        data.indexedDB[table] = [];
        for (const { row, position, count, conflict } of byId.values()) {
            if (conflict) { omit(table, count); continue; }
            if (count > 1) omit(table, count - 1);
            const copy = { ...row };
            positions.set(copy, position);
            data.indexedDB[table].push(copy);
        }
    }
    for (const [key, rows] of Object.entries(indexedDB)) {
        if (!tables.includes(key)) repairs.unknownSections = (repairs.unknownSections || 0) + (Array.isArray(rows) ? rows.length || 1 : 1);
    }

    const set = (row, key, value, source) => {
        row[key] = value;
        repairs[source ? 'linked' : 'defaulted']++;
        detail(source ? 'link' : 'default', at(row, key), source);
    };
    const defaults = (row, values) => {
        for (const [key, value] of Object.entries(values)) {
            if (!has(row, key)) set(row, key, value);
        }
    };
    const clean = (table, accepts) => {
        data.indexedDB[table] = data.indexedDB[table].filter(row => {
            if (accepts(row)) return true;
            omit(table);
            detail('invalid', at(row));
            return false;
        });
    };

    const standard = defaultProjects();
    const presets = new Map(standard.map(row => [row.id, row]));
    clean('Project', row => {
        if ((row.name != null && typeof row.name !== 'string') || (row.parentId != null && typeof row.parentId !== 'string')) return false;
        const preset = presets.get(row.id);
        if (!has(row, 'type') && preset) set(row, 'type', preset.type, 'System list ID');
        if (!integer(row.type, 0, Number.MAX_SAFE_INTEGER)) return false;
        defaults(row, { name: preset?.name ?? '', state: preset?.state ?? 0, parentId: '',
            order: preset?.order ?? 0, orderingRule: preset?.orderingRule ?? 3, color: preset?.color ?? 'AEBDC3' });
        return true;
    });
    const projects = new Set([...standard, ...data.indexedDB.Project].map(row => row.id));
    const configured = Number(fixedSettings.WorkInterval || intervals.WorkInterval);
    const plannedByTask = new Map(data.indexedDB.Task.filter(row => seconds(row.pomodoroInterval)).map(row => [row.id, row.pomodoroInterval]));
    clean('Task', row => {
        if ((row.name != null && typeof row.name !== 'string') || (row.projectId != null && typeof row.projectId !== 'string')) return false;
        defaults(row, { name: '', state: 0, priority: 0, order: 0, estimatePomoNum: 0 });
        if (!seconds(row.pomodoroInterval)) set(row, 'pomodoroInterval', configured);
        return true;
    });
    const tasks = new Map(data.indexedDB.Task.map(row => [row.id, row]));
    const parentEvidence = new Map();
    for (const row of [...data.indexedDB.Pomodoro, ...data.indexedDB.Schedule]) {
        if (!id(row.subtaskId) || !tasks.has(row.taskId) || !scheduledDuration(row.interval) || !timestamp(row.endDate) || row.endDate <= 0 ||
            !timestamp(Math.trunc(row.endDate - row.interval * 1000))) continue;
        if (!parentEvidence.has(row.subtaskId)) parentEvidence.set(row.subtaskId, new Map());
        parentEvidence.get(row.subtaskId).set(row.taskId, at(row, 'taskId'));
    }
    clean('Subtask', row => {
        if (row.name != null && typeof row.name !== 'string') return false;
        const possible = parentEvidence.get(row.id);
        if (!has(row, 'taskId') && possible?.size === 1) {
            const [[taskId, source]] = possible;
            set(row, 'taskId', taskId, source);
        } else if (!has(row, 'taskId') && possible?.size > 1) {
            repairs.conflicts++;
            detail('conflict', at(row, 'taskId'), Array.from(possible.values()).slice(0, 4).join(' / '));
        }
        if (typeof row.taskId !== 'string') return false;
        defaults(row, { name: '', state: 0, order: 0, estimatedPomoNum: 0 });
        if(Object.hasOwn(row,'subtaskTrash')&&!isRecycledSubtask(row)){
            delete row.subtaskTrash;
            repairs.removedInvalid++;
            detail('invalidField',at(row,'subtaskTrash'));
        }
        return true;
    });
    const subtasks = new Map(data.indexedDB.Subtask.map(row => [row.id, row]));
    function linkHistory(row) {
        const child = subtasks.get(row.subtaskId);
        if (!has(row, 'taskId') && tasks.has(child?.taskId)) set(row, 'taskId', child.taskId, at(child, 'taskId'));
    }
    clean('Pomodoro', row => {
        if (!seconds(row.interval) || !timestamp(row.endDate) || row.endDate <= 0 || !timestamp(Math.trunc(row.endDate - row.interval * 1000))) return false;
        linkHistory(row);
        if (!seconds(row.pomodoroInterval)) {
            const planned = tasks.has(row.taskId) ? plannedByTask.get(row.taskId) : undefined;
            set(row, 'pomodoroInterval', planned ?? configured, planned === undefined ? undefined : at(tasks.get(row.taskId), 'pomodoroInterval'));
        }
        if(Object.hasOwn(row,'focusTrash')&&!isRecycledFocus(row)){
            delete row.focusTrash;
            repairs.removedInvalid++;
            detail('invalidField',at(row,'focusTrash'));
        }
        return true;
    });
    clean('Schedule', row => {
        if(isScheduleFence(row))return true;
        if(Object.hasOwn(row,'scheduleTrash')&&!isRecycledSchedule(row))return false;
        if (!timestamp(row.endDate) || row.endDate <= 0 || !scheduledDuration(row.interval) || !timestamp(Math.trunc(row.endDate - row.interval * 1000))) return false;
        linkHistory(row);
        return true;
    });

    let orphaned = 0;
    const orphan = (row, key) => { orphaned++; detail('orphan', at(row, key)); };
    for (const row of data.indexedDB.Project) if (row.parentId && !projects.has(row.parentId)) orphan(row, 'parentId');
    for (const row of data.indexedDB.Task) if (row.projectId && !projects.has(row.projectId)) orphan(row, 'projectId');
    for (const row of data.indexedDB.Subtask) if (!row.taskId || !tasks.has(row.taskId)) orphan(row, 'taskId');
    for (const row of [...data.indexedDB.Pomodoro, ...data.indexedDB.Schedule]) {
        if ((row.taskId && !tasks.has(row.taskId)) || (row.subtaskId && (!subtasks.has(row.subtaskId) ||
            (id(row.taskId) && subtasks.get(row.subtaskId).taskId !== row.taskId)))) orphan(row, row.subtaskId ? 'subtaskId' : 'taskId');
    }
    for (const table of ['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule']) {
        for (const row of data.indexedDB[table]) {
            for (const key of dates) {
                if (has(row, key) && !timestamp(row[key])) { delete row[key]; repairs.removedInvalid++; detail('invalidField', at(row, key)); }
            }
            if (has(row, 'actualPomoNum') && (!Number.isFinite(row.actualPomoNum) ||
                row.actualPomoNum < 0 || row.actualPomoNum > Number.MAX_SAFE_INTEGER)) {
                delete row.actualPomoNum;
                repairs.removedInvalid++;
                detail('invalidField', at(row, 'actualPomoNum'));
            }
            for (const key of flags) {
                if (has(row, key) && typeof row[key] !== 'boolean') { delete row[key]; repairs.removedInvalid++; detail('invalidField', at(row, key)); }
            }
            if (has(row, 'order') && (!Number.isFinite(row.order) || Math.abs(row.order) > Number.MAX_SAFE_INTEGER)) set(row, 'order', 0);
            for (const key of ['priority', 'estimatePomoNum', 'estimatedPomoNum']) {
                if (has(row, key) && !integer(row[key], 0, key === 'priority' ? 3 : Number.MAX_SAFE_INTEGER)) set(row, key, 0);
            }
        }
    }

    // Keep tombstones when a damaged legacy backup cannot establish the group.
    const trash = inspectTrashGroups({ tasks: data.indexedDB.Task, subtasks: data.indexedDB.Subtask,
        schedules: data.indexedDB.Schedule, records: data.indexedDB.Pomodoro, sessions: data.indexedDB.TimerSession });
    for (const [rows,key] of [[trash.invalidTasks,'trash'],[trash.invalidChildren,'trashGroup']]) {
        for (const row of rows) {
            delete row[key];
            repairs.removedInvalid++;
            detail('invalidField', at(row, key));
        }
    }

    if (repairs.preserveForest) {
        // Keep the destination ledger when the source cannot establish it.
        for (const key of ledgerKeys) delete fixedSettings[key];
    }
    // The existing V3 marker makes historical records reportable without
    // scheduling new focus rewards, including after a later V3 round trip.
    if (repairs.preserveForest || legacyForest) {
        for (const row of data.indexedDB.Pomodoro) {
            if (row.emergencyHistory === true) continue;
            row.emergencyHistory = true;
            repairs.rewardExcluded = (repairs.rewardExcluded ?? 0) + 1;
        }
    }
    // Preserve committed records. Session state with missing focus evidence
    // cannot resume safely, so leave that session in the source file.
    const sessions = data.indexedDB.TimerSession;
    if (sessions.length) {
        let usable = !repairs.omitted.TimerSession &&
            (!repairs.omitted.Pomodoro || sessions.every(row => row.state === 'initial'));
        try { if (usable) validate(data); } catch { usable = false; }
        if (!usable) {
            for (const row of sessions) { omit('TimerSession'); detail('invalid', at(row)); }
            data.indexedDB.TimerSession = [];
        }
    }
    const missingEnvelope = ![input.meta, input.indexedDB, input.localStorage].every(record) ||
        meta.app !== 'FocusTodo' || !has(meta, 'exportVersion') || !has(meta, 'dbVersion');
    const repaired = missingEnvelope || repairs.defaulted || repairs.linked || repairs.removedInvalid ||
        repairs.missingTables.length || Object.keys(repairs.omitted).length || repairs.ignoredSettings || repairs.unknownSections || repairs.conflicts || repairs.preserveForest || repairs.rewardExcluded;
    if (repaired && !tables.some(key => data.indexedDB[key].length)) fail('empty');
    if (!has(indexedDB, 'Project') || !Array.isArray(indexedDB.Project)) data.indexedDB.Project = standard;
    validate(data);
    return { data, recovery: repaired || orphaned || repeated?.total ? { kind: 'recovered', ...repairs, orphaned } : undefined };
}
