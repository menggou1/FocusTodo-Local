export const trashProjectId = 'id-task-trash';
export const trashProjectType = 7006;

export function trashDestination(project) {
    return project?.state === 0 && [1000, 7005].includes(project.type);
}

export function validTrashMarker(marker) {
    return !!marker && typeof marker === 'object' && !Array.isArray(marker) &&
        Object.keys(marker).length === 4 && marker.version === 1 && typeof marker.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(marker.id) &&
        Number.isSafeInteger(marker.deletedAt) && marker.deletedAt >= 0 && marker.deletedAt <= 8.64e15 &&
        Array.isArray(marker.children) && marker.children.length <= 2000 &&
        marker.children.every(id => typeof id === 'string' && id.length > 0) && new Set(marker.children).size === marker.children.length;
}

function supportedTask(task) {
    return !task.isFinished && !Number(task.rCycle || 0) && !task.rId && (task.tags == null || typeof task.tags === 'string');
}

export function taskTagIds(task) {
    return String(task.tags ?? '').split(',').map(id=>id.trim()).filter(Boolean);
}

export function activeTaskTags(task, projects) {
    const active = new Set(projects.filter(row=>row.type===3000&&row.state===0).map(row=>row.id));
    return taskTagIds(task).every(id=>active.has(id));
}

function trashRelations(values) {
    const children = new Map(), linkedTasks = new Set(), linkedChildren = new Set();
    for (const child of values.subtasks) {
        if (!children.has(child.taskId)) children.set(child.taskId, []);
        children.get(child.taskId).push(child);
    }
    for (const rows of [values.records, values.schedules, values.sessions]) {
        for (const row of rows) {
            if (row.taskId) linkedTasks.add(row.taskId);
            if (row.subtaskId) linkedChildren.add(row.subtaskId);
        }
    }
    return task => {
        const rows = children.get(task.id) ?? [];
        return linkedTasks.has(task.id) || rows.some(child => linkedChildren.has(child.id)) ? null : rows;
    };
}

export function trashMembers(task, values) {
    if (task.state !== 0 || Object.hasOwn(task, 'trash') || !supportedTask(task) || !activeTaskTags(task,values.projects)) return null;
    const rows = trashRelations(values)(task);
    if (!rows || rows.some(child => ![0, -1].includes(child.state) || Object.hasOwn(child,'trashGroup'))) return null;
    const live = rows.filter(child => child.state === 0);
    return live.length <= 2000 ? live : null;
}

export function inspectTrashGroups(values) {
    const relations = trashRelations(values), groups = new Map(), invalidTasks = new Set();
    for (const task of values.tasks) {
        if (!Object.hasOwn(task, 'trash')) continue;
        const marker = task.trash, rows = relations(task);
        if (task.state !== -1 || !supportedTask(task) || !validTrashMarker(marker) || !rows || rows.some(child => child.state !== -1)) {
            invalidTasks.add(task);
            continue;
        }
        const ids = new Set(rows.filter(child => child.trashGroup === marker.id).map(child => child.id));
        if (ids.size !== marker.children.length || marker.children.some(id => !ids.has(id))) invalidTasks.add(task);
        if (groups.has(marker.id)) { invalidTasks.add(groups.get(marker.id)); invalidTasks.add(task); }
        else groups.set(marker.id, task);
    }
    const memberIds = new Set([...groups.values()].filter(task => !invalidTasks.has(task)).flatMap(task => task.trash.children));
    const invalidChildren = values.subtasks.filter(child => Object.hasOwn(child, 'trashGroup') && !memberIds.has(child.id));
    return { invalidTasks, invalidChildren };
}
