import { invariant } from '../services/errors.mjs';
import { orderedProjects } from './project-order.mjs';
export const visibleRecord = row => row && row.state !== -1 && Number.isFinite(row.interval) && row.interval > 0 && Number.isFinite(row.endDate) && row.endDate > 0;
const reportEndMargin = 28800000;
export function reportOverlap(row, start, end) {
    if (row.endDate < start || row.endDate >= end + reportEndMargin) return null;
    // The legacy report uses elapsed overlap in [start, end), including across DST.
    return Math.max(0, (Math.min(end, row.endDate) - Math.max(start, row.endDate - row.interval * 1000)) / 1000);
}
export const reportEquivalent = (row, seconds) => Math.min(seconds / row.pomodoroInterval, 1);
function validateReportRange(start, end) {
    invariant(Number.isFinite(start) && Number.isFinite(end) && end > start, 'Invalid report range');
}

function aggregateVisibleRecords(records, start, end, projects) {
    let seconds = 0, count = 0; const byTask = Object.create(null), byProject = Object.create(null);
    for (const row of records) {
        const amount = reportOverlap(row, start, end);
        if (amount === null) continue;
        seconds += amount; count += reportEquivalent(row, amount);
        const task = row.taskId || 'null', project = projects.get(row.taskId) || 'null';
        if (amount) { byTask[task] = (byTask[task] || 0) + amount; byProject[project] = (byProject[project] || 0) + amount; }
    }
    return { time: seconds, count, byTask: { ...byTask }, byProject: { ...byProject } };
}
const projectByTask = tasks => new Map(tasks.map(row => [row.id, row.projectId]));

export function aggregateRecords(records, start, end, tasks = []) {
    validateReportRange(start, end);
    return aggregateVisibleRecords(records.filter(visibleRecord), start, end, projectByTask(tasks));
}

function lowerEndBound(ordered, endDate) {
    let left = 0, right = ordered.length;
    while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (ordered[middle].endDate < endDate) left = middle + 1;
        else right = middle;
    }
    return left;
}

// Reuse a private index for all report windows on one immutable snapshot.
export function createSnapshotReporter(records, tasks) {
    const visible = records.filter(visibleRecord);
    const projects = projectByTask(tasks);
    let ordered;
    return (start, end) => {
        validateReportRange(start, end);
        // Small histories and all-history summaries are cheaper as a direct
        // scan. Defer the sorting cost until the first selective window.
        if (visible.length < 1024 || start <= 0) return aggregateVisibleRecords(visible, start, end, projects);
        ordered ??= visible.map(({endDate}, position) => ({endDate, position})).sort((a, b) => a.endDate - b.endDate);
        const first = lowerEndBound(ordered, start);
        // Keep both endpoints consistent with reportOverlap, including
        // records ending exactly at start and its legacy eight-hour margin.
        const last = lowerEndBound(ordered, end + reportEndMargin);
        if (last - first > visible.length / 4) return aggregateVisibleRecords(visible, start, end, projects);
        // The legacy input order determines addition rounding and key order.
        const positions = ordered.slice(first, last).map(row => row.position).sort((a, b) => a - b);
        return aggregateVisibleRecords(positions.map(position => visible[position]), start, end, projects);
    };
}

export function calendarRange(value, unit = 'day') {
    const lower = new Date(value); lower.setHours(0, 0, 0, 0);
    if (unit === 'week') lower.setDate(lower.getDate() - (lower.getDay() + 6) % 7);
    else if (unit === 'month') lower.setDate(1);
    else if (unit === 'year') lower.setMonth(0, 1);
    else invariant(unit === 'day', 'Invalid report unit');
    const upper = new Date(lower);
    if (unit === 'month') upper.setMonth(upper.getMonth() + 1);
    else if (unit === 'year') upper.setFullYear(upper.getFullYear() + 1);
    else upper.setDate(upper.getDate() + (unit === 'week' ? 7 : 1));
    return { start: lower.getTime(), end: upper.getTime() };
}
export function reportBuckets(records, start, end, unit = 'day', tasks = []) {
    const result = []; let cursor = start;
    while (cursor < end) {
        invariant(result.length < 20000, 'Report range too large');
        const boundary = calendarRange(cursor, unit).end;
        const next = Math.min(boundary, end);
        result.push({ start: cursor, end: next, ...aggregateRecords(records, cursor, next, tasks) }); cursor = next;
    }
    return result;
}
export const reminderIdentity = row => JSON.stringify([row.id, row.reminderDate]);
export function reminderState(tasks, read, now) {
    const active = tasks.filter(row => row.state === 0 && !row.isFinished && Number.isFinite(row.reminderDate) && row.reminderDate > 0);
    const due = active.filter(row => row.reminderDate <= now).sort((a, b) => b.reminderDate - a.reminderDate);
    const seen = new Set(read);
    return { due, unread: due.filter(row => !seen.has(reminderIdentity(row))), next: active.reduce((next, row) => row.reminderDate > now ? Math.min(next, row.reminderDate) : next, Infinity) };
}

/** Project totals stay intact. A task-backed segment takes the position of
 * its first contributing task in priority/order; custom lists use saved order.
 */
export function focusStacks(tasks, projects, reports) {
    const index = value => Number.isFinite(value) ? value : 0;
    const lists = orderedProjects(projects.filter(project => project.type === 1000));
    const listIds = new Set(lists.map(list => list.id));
    const taskOrder = tasks.filter(task => !listIds.has(task.projectId)).sort((a, b) =>
        index(b.priority) - index(a.priority) || index(a.order) - index(b.order) || a.id.localeCompare(b.id));
    return reports.map(({ byTask, byProject }) => {
        const seconds = new Map(Object.entries(byProject));
        const segments = [];
        const append = (id, kind) => {
            if (!seconds.has(id)) return;
            segments.push({ id, seconds: seconds.get(id), kind });
            seconds.delete(id);
        };
        for (const task of taskOrder) if (Object.hasOwn(byTask, task.id)) append(task.projectId || 'null', 'tasks');
        // Unassigned records and references to removed tasks still contribute.
        for (const id of seconds.keys()) if (!listIds.has(id)) append(id, 'tasks');
        for (const list of lists) append(list.id, 'project');
        return segments;
    });
}
/** Stack segments in visual top-to-bottom order. Only custom-list segments
 * participate in project ordering. Every segment keeps its original count and ID.
 */
export function completionStacks(tasks, projects, ranges) {
    const index = value => Number.isFinite(value) ? value : 0;
    const customLists = projects.filter(project => project.type === 1000);
    const listIds = new Set(customLists.map(project => project.id));
    const listOrder = customLists.slice().sort((a, b) => index(a.order) - index(b.order));
    const rows = tasks.filter(task => task.state !== -1 && task.isFinished);
    const taskOrder = rows.filter(task => !listIds.has(task.projectId)).sort((a, b) =>
        index(b.priority) - index(a.priority) || index(a.order) - index(b.order) || a.id.localeCompare(b.id));
    const listRows = rows.filter(task => listIds.has(task.projectId));
    return ranges.map(({ start, end }) => {
        const count = rows => {
            const totals = new Map();
            for (const task of rows) {
                const finishedDate = index(task.finishedDate);
                if (finishedDate >= start && finishedDate < end) {
                    const id = String(task.projectId || 'null');
                    totals.set(id, (totals.get(id) || 0) + 1);
                }
            }
            return totals;
        };
        const taskCounts = count(taskOrder);
        const listCounts = count(listRows);
        return [
            ...Array.from(taskCounts, ([id, value]) => ({ id, value, kind: 'tasks' })),
            ...listOrder.filter(list => listCounts.has(list.id)).map(({ id }) => ({ id, value: listCounts.get(id), kind: 'project' }))
        ];
    });
}
