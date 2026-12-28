import { achievementCatalog, achievementMetrics } from '../../domain/achievements.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';

const DAY = 86400000;
const keys = ['Sunlight','LaunchReward','DailyTaskReward','PomodoroReward','TaskReward'];
const parse = text => readLegacyJson(text, { strict: true }).data;
const conflict = detail => { throw Object.assign(new Error('Forest entitlement conflict: ' + detail), { code: 'v3-forest-conflict' }); };
const localDay = value => new Date(value).toDateString();
const rewardKey = (type,id,date) => JSON.stringify([type,id,date]);

export function convertForest(source, original, native, now) {
    const raw = source['FocusTodo.forestState'];
    const previous = raw ? parse(raw) : { version: 1, fields: Object.fromEntries(keys.map(key => [key,source[key] ?? (key === 'Sunlight' ? '0' : '[]')])), awarded: 0, day: '' };
    const fields = Object.fromEntries(keys.map(key => [key,previous.fields[key] ?? (key === 'Sunlight' ? '0' : '[]')]));
    const achievements = Object.fromEntries(Object.entries(previous.achievements ?? {}).filter(([id]) => achievementCatalog.some(row => row.id === id)));
    const state = { version: 1, fields, day: typeof previous.day === 'string' ? previous.day : '', awarded: previous.awarded, achievements };
    const current = Number(fields.Sunlight);
    const summary = { current, cumulative: previous.lifetime ?? current, nativeSunlight: previous.lifetime ?? current,
        badges: previous.badges ?? 0, makeupCards: previous.makeupCards ?? 0, claims: 0, pendingLost: 0, pendingRetained: 0, pendingLostGrams: 0, pendingRetainedGrams: 0,
        ledgerEntries: previous.log?.length ?? 0,
        pausedLost: original.Pomodoro.filter(row=>row.focusTrash?.entitlement?.kind==='paused').length,
        pausedLostGrams: original.Pomodoro.reduce((total,row)=>total+(row.focusTrash?.entitlement?.kind==='paused'?row.focusTrash.entitlement.powerValue:0),0),
        forfeitedGrams: Object.values(previous.focusForfeited ?? {}).reduce((total,value)=>total+value,0),
        ledgerSources: Object.keys(previous.focus ?? {}).length, calendarDays: Object.keys(previous.calendar ?? {}).length,
        matureRetained: 0, immatureRetained: 0, achievementsLost: Object.keys(previous.achievements ?? {}).length - Object.keys(achievements).length };
    if (previous.version === 1) {
        if (original.Pomodoro.some(row=>row.emergencyHistory===true)) conflict('legacy ledger cannot establish emergency-history entitlement');
        return { settings: { ...fields, 'FocusTodo.forestState': JSON.stringify(state) }, summary };
    }

    fields.Sunlight = String(previous.lifetime);
    const focusClaims = parse(fields.PomodoroReward), taskClaims = parse(fields.TaskReward), launches = parse(fields.LaunchReward);
    const focusIds = new Set(focusClaims.map(item => item.id)), taskIds = new Set(taskClaims.map(item => item.id));
    const pending = new Map(previous.pending.map(item => [rewardKey(item.itemType,item.id,item.date),item]));
    const retained = new Set();
    // The lifetime total already contains every proven V3 payment. Translate the
    // actual receipt identities so the old runtime cannot credit them twice.
    for (const row of original.Pomodoro) {
        if (Object.hasOwn(previous.focusPaid ?? {}, 'id:' + row.id) && !focusIds.has(row.id) && Number.isFinite(row.endDate)) {
            focusClaims.push({ id: row.id, completedDate: row.endDate });
            focusIds.add(row.id);
            summary.claims++;
        }
    }
    function check(type,id,date,points) {
        if (!Number.isFinite(date)) return;
        const age = now-date;
        if (age >= 2*DAY) return;
        const key = rewardKey(type,id,date), item = pending.get(key);
        if (!item || item.powerValue !== points) conflict(key);
        retained.add(key);
    }
    for (const row of native.Pomodoro) {
        if (row.state !== -1 && row.interval > 0 && !focusIds.has(row.id)) check(0,row.id,row.endDate,Math.max(Math.floor(row.interval/60),1));
    }
    for (const row of native.Task) {
        if (row.state !== -1 && row.isFinished && !taskIds.has(row.id)) check(1,row.id,row.finishedDate,5);
    }
    // A real V3 check-in already awarded both its base and bonus. Its logged
    // timestamp proves the settlement; the legacy flags prevent a second award.
    for (const entry of previous.log) {
        if (entry.kind !== 'login' || entry.amount <= 0) continue;
        const day = localDay(entry.time);
        if (launches.some(row => localDay(row.date) === day)) continue;
        launches.push({ date: entry.time, count: 1, isGotDailyLoginReward: true, isGotContinueLoginReward: true });
    }
    launches.sort((a,b) => a.date-b.date);
    for (const row of launches) {
        if (!row.isGotDailyLoginReward) check(2,'',row.date,30);
        if (!row.isGotContinueLoginReward) check(3,'',row.date,6*Math.min(row.count,80));
    }
    const originalMetrics = achievementMetrics({ ...original, Pomodoro: original.Pomodoro.filter(row=>row.emergencyHistory!==true) }), nativeMetrics = achievementMetrics(native);
    for (const a of achievementCatalog) {
        if (!Object.hasOwn(achievements,a.id) && nativeMetrics[a.metric]>=a.target) {
            // 3.x may exclude emergency history or recycled records. A newly
            // satisfied old achievement cannot be credited without evidence.
            if (originalMetrics[a.metric] < a.target) conflict(a.id);
        }
    }
    fields.PomodoroReward = JSON.stringify(focusClaims);
    fields.TaskReward = JSON.stringify(taskClaims);
    fields.LaunchReward = JSON.stringify(launches);
    summary.matureRetained = [...retained].filter(key=>now-pending.get(key).date>=DAY).length;
    summary.immatureRetained = retained.size-summary.matureRetained;
    summary.pendingRetained = retained.size;
    summary.pendingLost = pending.size-retained.size;
    summary.pendingLostGrams = [...pending].filter(([key])=>!retained.has(key)).reduce((total,[,item])=>total+item.powerValue,0);
    summary.pendingRetainedGrams = [...retained].reduce((total,key)=>total+pending.get(key).powerValue,0);
    return { settings: { ...fields, 'FocusTodo.forestState': JSON.stringify(state) }, summary };
}
