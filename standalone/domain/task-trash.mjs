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

// Permanent task deletion erases the body, not the previously required
// reference fence. Version 2 is intentionally not a restorable v1 group;
// older protected clients still see the trash/trashGroup property.
export const permanentTrashMarker = () => ({version:2,permanent:true});
export function isPermanentTrashMarker(marker) {
    return !!marker && typeof marker==='object' && !Array.isArray(marker) &&
        Object.keys(marker).length===2 && marker.version===2 && marker.permanent===true;
}
const fenceId = value=>typeof value==='string'&&value.length>0&&value.length<=160;
export function permanentTaskFence(row) {
    return row?.state===-1 && fenceId(row.id) && isPermanentTrashMarker(row.trash) && Object.keys(row).length===3;
}
export function permanentChildFence(row) {
    return row?.state===-1 && fenceId(row.id) && fenceId(row.taskId) &&
        isPermanentTrashMarker(row.trashGroup) && Object.keys(row).length===4;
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
    const permanent = new Map(values.tasks.filter(permanentTaskFence).map(task=>[task.id,task]));
    const fencedChildren = new Set(),linkedIds=new Set();
    for(const table of [values.records,values.schedules,values.sessions])
        for(const row of table){if(row.taskId)linkedIds.add(row.taskId);if(row.subtaskId)linkedIds.add(row.subtaskId)}
    for(const [id,task] of permanent){
        const rows=relations(task);
        // No hidden historical or active row may be attached to a fence.
        if(!rows||linkedIds.has(id)||rows.some(child=>!permanentChildFence(child)||linkedIds.has(child.id)))invalidTasks.add(task);
        else for(const child of rows)fencedChildren.add(child.id);
    }
    for (const task of values.tasks) {
        if (!Object.hasOwn(task, 'trash')||permanentTaskFence(task)) continue;
        const marker = task.trash, rows = relations(task);
        if (task.state !== -1 || !supportedTask(task) || !validTrashMarker(marker) || !rows || rows.some(child => child.state !== -1||permanentChildFence(child))) {
            invalidTasks.add(task);
            continue;
        }
        const ids = new Set(rows.filter(child => child.trashGroup === marker.id).map(child => child.id));
        if (ids.size !== marker.children.length || marker.children.some(id => !ids.has(id))) invalidTasks.add(task);
        if (groups.has(marker.id)) { invalidTasks.add(groups.get(marker.id)); invalidTasks.add(task); }
        else groups.set(marker.id, task);
    }
    const memberIds = new Set([...groups.values()].filter(task => !invalidTasks.has(task)).flatMap(task => task.trash.children));
    const invalidChildren = values.subtasks.filter(child => Object.hasOwn(child, 'trashGroup') &&
        !(permanentChildFence(child)&&fencedChildren.has(child.id)) && !memberIds.has(child.id));
    return { invalidTasks, invalidChildren };
}
