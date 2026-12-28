// Source-format validation from official 3.0.0 af2176e.
import { inspectTrashGroups } from './task-trash.mjs';
import {inspectProjectTrash,isProjectFence} from './project-trash.mjs';
import {isRecycledSchedule,isScheduleFence} from './schedule-trash.mjs';
import {isRecycledFocus,isFocusFence} from './focus-trash.mjs';
import {isRecycledSubtask,isSubtaskFence} from './subtask-trash.mjs';
import { parsePresets, presetKey, validatePresetThemes, themeLibraryKey } from './preset-model.mjs';
const presetJournalKey='FocusTodo.presetApplyJournal';
import { ServiceError } from '../errors.mjs';
import { parseGoals } from '../preferences.mjs';

export const backupDbVersion = 3;
export const backupBaseTables = Object.freeze(['Project', 'Task', 'Subtask', 'Pomodoro', 'Schedule', 'Group', 'GroupUser', 'Message']);
export const backupRowKeys = Object.freeze({ Group: 'groupId', Message: 'messageId' });

// Finite numbers outside the Date range still crash date formatting and
// create unusable index ranges after an import.
export const validDate = value => Number.isFinite(value) && Math.abs(value) <= 8.64e15;
export function validateBackup(input, { timerCore, validateScope, translate = value => value }, { inspectParsedJson = false, restoreParsedJson = false } = {}) {
    if (!input || typeof input !== 'object' || !input.meta || input.meta.app !== 'FocusTodo' ||
        ![1, 2].includes(input.meta.exportVersion) || !input.indexedDB || !input.localStorage || Array.isArray(input.localStorage)) {
        throw new Error(translate('不是受支持的 FocusTodo 完整备份。仅设置备份不能覆盖数据库。'));
    }
    if (input.meta.scope !== undefined && !['full', 'without-wallpapers'].includes(input.meta.scope)) throw new Error(translate('备份范围标记不受支持。'));
    validateScope?.(input);
    if (Number(input.meta.dbVersion) > backupDbVersion) throw new Error(translate('备份来自较新的数据库版本，请先更新程序。'));
    // V3 inspection has a strictly parsed JSON graph. Copy the settings
    // to apply the same journal exclusions without touching the candidate.
    let data;
    if (restoreParsedJson) {
        // A V3 candidate has already passed strict JSON decoding and content
        // inspection. Only the settings and timer session are normalized for
        // restore. Keep the original candidate intact for a failed-write retry.
        data = {
            ...input,
            localStorage: { ...input.localStorage },
            indexedDB: {
                ...input.indexedDB,
                TimerSession: structuredClone(input.indexedDB.TimerSession),
            },
        };
    } else {
        data = inspectParsedJson ? { ...input, localStorage: { ...input.localStorage } }
            : JSON.parse(JSON.stringify(input));
    }
    delete data.localStorage['FocusTodo.themeJournal'];
    delete data.localStorage[presetJournalKey];
    parsePresets(data.localStorage[presetKey]);
    validatePresetThemes(data.localStorage[presetKey],data.localStorage[themeLibraryKey]);
    backupBaseTables.forEach(name => {
        const records = data.indexedDB[name];
        if (!Array.isArray(records)) throw new Error(translate('备份缺少数据表：') + name);
        const seen = new Set(), key = backupRowKeys[name] || 'id';
        const hasName = ['Project', 'Task', 'Subtask'].includes(name);
        records.forEach(record => {
            if (!record || Array.isArray(record) || typeof record[key] !== 'string' || !record[key] || seen.has(record[key])) throw new Error(name + translate(' 存在无效或重复 ID。'));
            seen.add(record[key]);
            if (hasName && record.name != null && typeof record.name !== 'string') {
                throw new ServiceError('validation', name + translate(' 名称必须是文本：') + record[key]);
            }
            if (name === 'Pomodoro' && Object.hasOwn(record,'emergencyHistory') && record.emergencyHistory!==true)
                throw new ServiceError('validation',translate('备份包含无效的应急历史标记。'));
            if(name==='Pomodoro'&&Object.hasOwn(record,'focusTrash')&&!isRecycledFocus(record)&&!isFocusFence(record))
                throw new ServiceError('validation',translate('无效专注回收标记。','Invalid focus trash marker.'));
            if(name==='Schedule'&&Object.hasOwn(record,'scheduleTrash')&&!isRecycledSchedule(record)&&!isScheduleFence(record))
                throw new ServiceError('validation',translate('无效日程回收标记。'));
            if(name==='Subtask'&&Object.hasOwn(record,'subtaskTrash')&&!isRecycledSubtask(record)&&!isSubtaskFence(record))
                throw new ServiceError('validation',translate('无效子任务回收标记。','Invalid subtask trash marker.'));
            if (name === 'Pomodoro' && !isFocusFence(record) && (!validDate(record.endDate) || !validDate(record.endDate - record.interval * 1000) || !Number.isFinite(record.interval) ||
                record.interval <= 0 || record.interval > 28800 || !Number.isFinite(record.pomodoroInterval) || record.pomodoroInterval <= 0 || record.pomodoroInterval > 28800)) {
                throw new Error(translate('专注记录包含无效时长或日期：') + record[key]);
            }
        });
    });
    Object.keys(data.localStorage).forEach(key => {
        if (['__proto__', 'constructor', 'prototype', 'setItem', 'removeItem'].includes(key) || typeof data.localStorage[key] !== 'string') throw new Error(translate('备份包含无效设置：') + key);
    });
    try { parseGoals(data.localStorage.Goals); }
    catch (error) { throw new ServiceError('validation', translate('备份包含无效设置：') + 'Goals', error); }
    // Preserve unfinished work without counting time after the backup was taken.
    const sessions = data.indexedDB.TimerSession === undefined ? [] : data.indexedDB.TimerSession;
    if (!Array.isArray(sessions) || sessions.length > 1) throw new Error(translate('无效计时会话备份。'));
    sessions.forEach(s => {
        if (!s || s.id !== 'active' || typeof s.sessionId !== 'string' || !s.sessionId ||
            !['initial', 'work', 'pause', 'rest', 'waitingForRest', 'recovery'].includes(s.state) ||
            !['countup', 'countdown'].includes(s.mode) || typeof s.taskId !== 'string' || typeof s.subtaskId !== 'string' || !s.config || Array.isArray(s.config) ||
            // Imported sessions bypass create(), so every setting must
            // already have the types and bounds used by the timer core.
            Object.entries(timerCore.settings(s.config)).some(([key, value]) => s.config[key] !== value) || !Array.isArray(s.spans) ||
            !['cursorAt', 'observedAt', 'phaseElapsed', 'totalSeconds', 'recordedSeconds'].every(key => Number.isFinite(s[key]) && s[key] >= 0) ||
            !['cursorAt', 'observedAt'].every(key => validDate(s[key])) ||
            !['revision', 'sequence', 'blockSequence', 'completed'].every(key => Number.isSafeInteger(s[key]) && s[key] >= 0 && s[key] < Number.MAX_SAFE_INTEGER)) {
            throw new Error(translate('计时会话字段无效。'));
        }
        // Spans are stored in the order worked, not necessarily in wall-clock
        // order: after a clock rollback two legitimate spans can overlap.
        s.spans.forEach(span => {
            if (!span || !validDate(span.start) || !validDate(span.end) || span.start < 0 || span.end <= span.start) throw new Error(translate('计时会话包含无效专注区间。'));
        });
        const pending = timerCore.pendingSeconds(s);
        if (Math.abs(s.totalSeconds - s.recordedSeconds - pending) > 0.01) throw new Error(translate('计时会话字段无效。'));
        // The next record ID must be beyond every already committed row.
        // Otherwise the first restored timer write aborts on a duplicate ID.
        const prefix = s.sessionId + ':';
        data.indexedDB.Pomodoro.forEach(record => {
            const suffix = record.id.startsWith(prefix) ? record.id.slice(prefix.length) : '';
            if (/^[1-9]\d*$/.test(suffix) && Number(suffix) > s.sequence) throw new Error(translate('计时会话字段无效。'));
        });
        if (s.pausedFrom !== undefined && (s.state !== 'pause' || s.pausedFrom !== 'rest')) throw new Error(translate('计时会话字段无效。'));
        if (s.state === 'work' || s.state === 'rest') {
            const exportAt = Date.parse(data.meta.exportDate);
            if (!Number.isFinite(exportAt)) throw new Error(translate('计时快照与导出日期不一致。'));
            // The system clock can move back before the next timer tick.
            // Require confirmation but never count the backwards interval.
            if (!inspectParsedJson) {
                s.pendingRecovery = { from: s.cursorAt, to: Math.max(s.cursorAt, exportAt), priorState: s.state,
                    detectedAt: exportAt, clockChanged: exportAt < s.cursorAt, source: 'import' };
                s.state = 'recovery';
            }
        } else if (s.state === 'recovery') {
            const p = s.pendingRecovery;
            if (!p || !validDate(p.from) || !validDate(p.to) || !validDate(p.detectedAt) || p.from !== s.cursorAt || p.to < p.from ||
                (p.clockChanged !== undefined && typeof p.clockChanged !== 'boolean') || !['work', 'rest'].includes(p.priorState)) throw new Error(translate('无效的待确认区间。'));
            if (!inspectParsedJson) p.source = 'import';
        }
    });
    const invalidTrash = inspectTrashGroups({ tasks: data.indexedDB.Task, subtasks: data.indexedDB.Subtask,
        schedules: data.indexedDB.Schedule, records: data.indexedDB.Pomodoro, sessions });
    if (invalidTrash.invalidTasks.size || invalidTrash.invalidChildren.length || invalidTrash.invalidRecords.length) throw new ServiceError('validation', translate('备份包含无效的任务回收组。'));
    if(inspectProjectTrash(data.indexedDB.Project,data.indexedDB.Task).invalid.size)throw new ServiceError('validation',translate('备份包含无效的清单回收组。','Backup contains an invalid list trash group.'));
    const projectFences=new Set(data.indexedDB.Project.filter(isProjectFence).map(row=>row.id));
    if(projectFences.size&&[data.indexedDB.Pomodoro,data.indexedDB.Schedule,sessions].some(rows=>rows.some(row=>projectFences.has(row.projectId))))
        throw new ServiceError('validation',translate('备份中有记录指向已永久删除的清单。','Backup contains links to a permanently removed list.'));
    const subtaskFences=new Set(data.indexedDB.Subtask.filter(isSubtaskFence).map(row=>row.id));
    if(subtaskFences.size&&[data.indexedDB.Pomodoro,data.indexedDB.Schedule,sessions].some(rows=>rows.some(row=>subtaskFences.has(row.subtaskId))))
        throw new ServiceError('validation',translate('备份中有记录指向已永久删除的子任务。','Backup contains links to a permanently removed subtask.'));
    for (const key of ['WorkInterval', 'ShortBreakInterval', 'LongBreakInterval']) {
        if (key in data.localStorage && (!Number.isFinite(Number(data.localStorage[key])) || Number(data.localStorage[key]) < 1 || Number(data.localStorage[key]) > 28800)) throw new Error(translate('无效计时设置：') + key);
    }
    if (inspectParsedJson) return;
    data.indexedDB.TimerSession = sessions;
    data.localStorage.Version = '6.5';
    data.localStorage.ExpiredDate = '0';
    data.localStorage.timingTaskId = '';
    data.localStorage.timingSubtaskId = '';
    return data;
}
