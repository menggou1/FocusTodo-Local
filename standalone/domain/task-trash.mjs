export const trashProjectId = 'id-task-trash';
export const trashProjectType = 7006;

export function trashDestination(project) {
    return project?.state === 0 && [1000, 7005].includes(project.type);
}

export function validTrashMarker(marker) {
    return !!marker && typeof marker === 'object' && !Array.isArray(marker) &&
        Object.keys(marker).length === 4 && [1, 3].includes(marker.version) && typeof marker.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(marker.id) &&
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
    const schedulesByTask=new Map(),schedulesByChild=new Map();
    const append=(map,id,row)=>{
        if(!id)return;
        const rows=map.get(id)??[];
        rows.push(row);map.set(id,rows);
    };
    for (const child of values.subtasks) {
        append(children,child.taskId,child);
    }
    for (const rows of [values.records, values.sessions]) {
        for (const row of rows) {
            if (row.taskId) linkedTasks.add(row.taskId);
            if (row.subtaskId) linkedChildren.add(row.subtaskId);
        }
    }
    for(const row of values.schedules){
        append(schedulesByTask,row.taskId,row);
        append(schedulesByChild,row.subtaskId,row);
    }
    return task => {
        const rows = children.get(task.id) ?? [];
        if(linkedTasks.has(task.id)||rows.some(child=>linkedChildren.has(child.id)))return null;
        const childIds=new Set(rows.map(row=>row.id));
        const schedules=[...(schedulesByTask.get(task.id)??[]),...rows.flatMap(row=>schedulesByChild.get(row.id)??[])];
        if(schedules.some(row=>row.taskId!==task.id||row.subtaskId&&!childIds.has(row.subtaskId)))return null;
        return {children:rows,hasSchedules:schedules.length>0};
    };
}

export function trashMembers(task, values) {
    if (task.state !== 0 || Object.hasOwn(task, 'trash') || !supportedTask(task) || !activeTaskTags(task,values.projects)) return null;
    const related=trashRelations(values)(task);
    if(!related||related.children.some(child=>![0,-1].includes(child.state)||Object.hasOwn(child,'trashGroup')))return null;
    const live=related.children.filter(child=>child.state===0);
    // v3 admits existing schedule links. The schedules themselves stay where
    // they are and never become members of the task deletion group.
    return live.length<=2000?{children:live,version:related.hasSchedules?3:1}:null;
}

export function inspectTrashGroups(values) {
    const relations = trashRelations(values), groups = new Map(), invalidTasks = new Set();
    const permanent = new Map(values.tasks.filter(permanentTaskFence).map(task=>[task.id,task]));
    const fencedChildren = new Set(),linkedIds=new Set();
    for(const table of [values.records,values.schedules,values.sessions])
        for(const row of table){if(row.taskId)linkedIds.add(row.taskId);if(row.subtaskId)linkedIds.add(row.subtaskId)}
    for(const [id,task] of permanent){
        const related=relations(task),rows=related?.children;
        // No hidden historical or active row may be attached to a fence.
        if(!rows||linkedIds.has(id)||rows.some(child=>!permanentChildFence(child)||linkedIds.has(child.id)))invalidTasks.add(task);
        else for(const child of rows)fencedChildren.add(child.id);
    }
    for (const task of values.tasks) {
        if (!Object.hasOwn(task, 'trash')||permanentTaskFence(task)) continue;
        const marker=task.trash,related=relations(task),rows=related?.children;
        if (task.state !== -1 || !supportedTask(task) || !validTrashMarker(marker) || !rows ||
            marker.version===1&&related.hasSchedules || rows.some(child=>child.state!==-1||permanentChildFence(child))) {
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
