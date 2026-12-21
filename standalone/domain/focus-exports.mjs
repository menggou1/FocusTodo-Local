import { calendarRange, reportEquivalent, reportOverlap, visibleRecord } from './reports.mjs';

export function localDateKey(value) {
    const date = new Date(value);
    return [date.getFullYear(), date.getMonth()+1, date.getDate()].map((part,i)=>String(part).padStart(i?2:4,'0')).join('-');
}
const parseDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const at = +new Date(value+'T12:00:00');
    return localDateKey(at)===value ? at : NaN;
};
export function focusExportRange({mode, year, month, first, last}) {
    if (mode === 'custom') {
        const from = parseDate(first), through = parseDate(last);
        if (!Number.isFinite(from) || !Number.isFinite(through) || from > through) return null;
        return {start:calendarRange(from).start,end:calendarRange(through).end};
    }
    if (!/^\d{1,4}$/.test(year) || Number(year)<1 || !['year','month'].includes(mode) || !Number.isInteger(month) || month<1 || month>12) return null;
    const anchor = parseDate(year.padStart(4,'0')+'-'+String(mode==='year'?1:month).padStart(2,'0')+'-01');
    return Number.isFinite(anchor) ? calendarRange(anchor, mode) : null;
}
const totals = () => ({seconds:0, equivalents:0, unknownEquivalents:false, completed:0});
const projectOf = task => task?.projectId || null;

// All report exports select records using the same overlap and current-list rules.
function* matchingFocusRecords(records, tasks, {start,end}, listId) {
    const projects = new Map(tasks.map(task=>[task.id,projectOf(task)]));
    for (const record of records) {
        if (!visibleRecord(record) || listId !== null && projects.get(record.taskId) !== listId) continue;
        const seconds = reportOverlap(record,start,end);
        if (seconds > 0) yield {record,seconds};
    }
}

// The V1 backup's indexedDB.Pomodoro value is an array of unmodified rows.
export function focusExportRecords(records, tasks, range, listId = null) {
    return Array.from(matchingFocusRecords(records,tasks,range,listId),({record})=>record);
}

export function focusExportStats(records, tasks, range, listId = null) {
    const {start,end}=range, result=totals(), daily=new Map(), byLocalDay=new Map();
    const dayAt = at => {
        // Multiple records (and completions) on the same local calendar date
        // share its computed boundary. Do not infer the date from a cached
        // elapsed interval: a midnight DST shift can make legacy day ranges
        // overlap. Retain the original calendarRange and start-keyed totals.
        const date=new Date(at);
        const key=date.getFullYear()*512+date.getMonth()*32+date.getDate();
        const cached=byLocalDay.get(key);
        if(cached)return cached;
        const {start,end}=calendarRange(at);
        if (!daily.has(start)) daily.set(start,{start,end,...totals()});
        const day=daily.get(start);
        byLocalDay.set(key,day);
        return day;
    };
    const add = (target, seconds, equivalent) => {
        target.seconds += seconds;
        if (equivalent === null) target.unknownEquivalents = true;
        else target.equivalents += equivalent;
    };
    for (const {record,seconds} of matchingFocusRecords(records,tasks,range,listId)) {
        const known = Number.isFinite(record.pomodoroInterval) && record.pomodoroInterval > 0;
        const equivalent = known ? reportEquivalent(record, seconds) : null;
        add(result,seconds,equivalent);
        const from=Math.max(start,record.endDate-record.interval*1000), through=Math.min(end,record.endDate);
        for(let cursor=from;cursor<through;){
            const day=dayAt(cursor), next=Math.min(day.end,through), part=(next-cursor)/1000;
            // Allocate a range-capped equivalent by elapsed seconds so the rows add to the card.
            add(day,part,equivalent===null?null:equivalent*part/seconds);
            cursor=next;
        }
    }
    for (const task of tasks) {
        const at=task.finishedDate;
        if (task.state===-1 || !task.isFinished || !Number.isFinite(at) || at<=0 || at<start || at>=end ||
            listId!==null && projectOf(task)!==listId) continue;
        result.completed++;
        dayAt(at).completed++;
    }
    return {...result,days:[...daily.values()].sort((a,b)=>a.start-b.start)};
}

const csvCell = value => {
    const original=String(value);
    // Quoting alone does not stop spreadsheet evaluation, including after whitespace.
    const guarded=/^[\t\r\n]|^[\s\u200b-\u200f\u2060]*[=+\-@＝＋－＠]/u.test(original)?"'"+original:original;
    return '"'+guarded.replaceAll('"','""')+'"';
};
export function focusStatsCsv(stats, zone, listName) {
    const rows=[['local_date','time_zone','day_start_utc','day_end_utc_exclusive','list_filter','focus_seconds','pomodoro_equivalents','completed_tasks']];
    for(const day of stats.days) rows.push([
        localDateKey(day.start),zone,new Date(day.start).toISOString(),new Date(day.end).toISOString(),listName,
        Math.round(day.seconds*1000)/1000,day.unknownEquivalents?'':Math.round(day.equivalents*1e6)/1e6,day.completed,
    ]);
    return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
