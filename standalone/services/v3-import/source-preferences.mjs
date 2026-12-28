// Source-format validation from official 3.0.0 af2176e.
import { invariant } from '../errors.mjs';
const defaultForestScene='meadow', forestSceneIds=['meadow','creek-dusk','wind-carved-yardang','rainforest-valley','misty-cliffs','snowy-foothills'], forestStageModes=['auto','1','2','3','4'];
export const preferenceDefinitions = Object.freeze({
    workInterval: ['WorkInterval', 1500], shortBreakInterval: ['ShortBreakInterval', 300], longBreakInterval: ['LongBreakInterval', 900], longBreakPomodoros: ['LongBreakPomodoros', 4],
    autoWorkEnabled: ['AutoWork', false], autoBreakEnabled: ['AutoBreak', false], banBreakEnabled: ['BanBreak', false],
    completeSoundEnabled: ['TskCmpSnd', true], newTaskOnTop: ['NewTskOnTop', true], isCountdown: ['Countdown', true],
    showFinishedTasksInToday: ['ShowFinishedTasksInToday', true], forestEnabled: ['Forest', true], forestScene: ['ForestScene', defaultForestScene], forestStage: ['ForestStage', 'auto'],
    workAlarm: ['WorkAlarm', 'alm_Timer'], breakAlarm: ['BreakAlarm', 'alm_Timer'], bgMusic: ['BgMusic', 'bgm_Mute'],
    ringtoneVolume: ['RtnVol', 100], whiteNoiseVolume: ['WNVol', 100], projectRegionWidth: ['ProjectRegionWidth', 280],
    language: ['FocusTodo.language', 'auto'], externalNetwork: ['FocusTodo.externalNetwork', false], isDarkMode: ['DarkMode', null],
    widgetOrder: ['AllWidgets', [0,1,2]], visibleWidgets: ['Widgets', [0,1,2]], widgetExpanded: ['WidgetExpanded', true],
});
export function parseGoals(raw) {
    const rows = raw ? JSON.parse(raw) : [];
    invariant(Array.isArray(rows) && rows.every(row => row && Number.isFinite(row.time) && Math.abs(row.time) <= 8.64e15 &&
        Number.isFinite(row.value) && row.value >= 0), 'Invalid Goals history');
    return rows;
}

export function validatePreferenceValue(field, value) {
    const definition = preferenceDefinitions[field]; invariant(definition || field === 'defaultDeadline', 'Unknown preference');
    if (field === 'forestStage') invariant(forestStageModes.includes(value), 'Unsupported forest stage');
    if (field === 'forestScene') invariant(forestSceneIds.includes(value), 'Unsupported forest scene');
    if (field === 'language') invariant(['auto','en','zh-CN'].includes(value), 'Unsupported language');
    if (typeof definition?.[1] === 'boolean') invariant(typeof value === 'boolean', 'Boolean preference required');
    if (['workInterval','shortBreakInterval','longBreakInterval'].includes(field)) invariant(Number.isInteger(value) && value >= 1 && value <= 28800, 'Invalid timer duration');
    if (field === 'longBreakPomodoros') invariant(Number.isInteger(value) && value >= 1 && value <= 100, 'Invalid break cadence');
    if (['ringtoneVolume','whiteNoiseVolume'].includes(field)) invariant(Number.isFinite(value) && value >= 0 && value <= 100, 'Invalid volume');
    if (field === 'projectRegionWidth') { invariant(Number.isFinite(value), 'Invalid sidebar width'); value = Math.round(Math.max(180, Math.min(380, value))); }
    if (['workAlarm','breakAlarm','bgMusic'].includes(field)) invariant(typeof value === 'string' && /^[A-Za-z0-9_]+$/.test(value) && value.startsWith(field === 'bgMusic' ? 'bgm_' : 'alm_'), 'Invalid audio preference');
    if (field === 'isDarkMode') invariant(value === null || typeof value === 'boolean', 'Invalid theme preference');
    if (field === 'defaultDeadline') invariant(Number.isFinite(value) && Math.abs(value) <= 8.64e15, 'Invalid default deadline');
    if (field === 'widgetOrder' || field === 'visibleWidgets') invariant(Array.isArray(value) && value.every(item=>[0,1,2].includes(item)) && new Set(value).size===value.length, 'Invalid timer widgets');
    return value;
}
