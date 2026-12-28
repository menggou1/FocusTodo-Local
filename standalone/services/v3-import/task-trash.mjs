// Source-format validation from official 3.0.0 af2176e.
import {isGroupedFocus} from './focus-trash.mjs';
export const trashProjectId = 'id-task-trash';
export const trashProjectType = 7006;

export function trashDestination(project) {
    return project?.state === 0 && [1000, 7005].includes(project.type);
}

export function validTrashMarker(marker) {
    const ids=value=>Array.isArray(value)&&value.length<=2000&&value.every(id=>typeof id==='string'&&id.length>0)&&new Set(value).size===value.length;
    return !!marker && typeof marker === 'object' && !Array.isArray(marker) &&
        (Object.keys(marker).length===4&&[1,3].includes(marker.version)||
            Object.keys(marker).length===5&&marker.version===4&&ids(marker.records))&&
        typeof marker.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(marker.id) &&
        Number.isSafeInteger(marker.deletedAt) && marker.deletedAt >= 0 && marker.deletedAt <= 8.64e15 &&
        ids(marker.children)&&(marker.version!==4||marker.children.length+marker.records.length<=2000);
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
    const children = new Map();
    const append=(map,id,row)=>{
        if(!id)return;
        const rows=map.get(id)??[];
        rows.push(row);map.set(id,rows);
    };
    for (const child of values.subtasks) {
        append(children,child.taskId,child);
    }
    const relationships=[values.records,values.sessions,values.schedules].map(rows=>{
        const byTask=new Map(),byChild=new Map();
        for (const row of rows) {
            append(byTask,row.taskId,row);append(byChild,row.subtaskId,row);
        }
        return [byTask,byChild];
    });
    return task => {
        const rows = children.get(task.id) ?? [];
        const childIds=new Set(rows.map(row=>row.id));
        const related=relationships.map(([byTask,byChild])=>[...new Set([...(byTask.get(task.id)??[]),...rows.flatMap(row=>byChild.get(row.id)??[])])]);
        if(related.some(items=>items.some(row=>row.taskId!==task.id||row.subtaskId&&!childIds.has(row.subtaskId))))return null;
        const [records,sessions,schedules]=related;
        return {children:rows,records,sessions,schedules,hasSchedules:schedules.length>0};
    };
}

export function trashMembers(task, values) {
    if (task.state !== 0 || Object.hasOwn(task, 'trash') || !supportedTask(task) || !activeTaskTags(task,values.projects)) return null;
    const related=trashRelations(values)(task);
    if(!related||related.records.length||related.sessions.length||related.children.some(child=>![0,-1].includes(child.state)||Object.hasOwn(child,'trashGroup')))return null;
    const live=related.children.filter(child=>child.state===0);
    // v3 admits existing schedule links. The schedules themselves stay where
    // they are and never become members of the task deletion group.
    return live.length<=2000?{children:live,version:related.hasSchedules?3:1}:null;
}

export function complexTrashMembers(task,values){
    if(task.state!==0||Object.hasOwn(task,'trash')||(task.tags!=null&&typeof task.tags!=='string')||!activeTaskTags(task,values.projects))return null;
    const related=trashRelations(values)(task);
    if(!related||related.children.some(child=>![0,-1].includes(child.state)||Object.hasOwn(child,'trashGroup')))return null;
    const children=related.children.filter(row=>row.state===0),records=related.records.filter(row=>row.state!==-1);
    return children.length+records.length<=2000?{...related,children,records}:null;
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
        if (task.state !== -1 || !validTrashMarker(marker) || !rows || related.sessions.length ||
            marker.version!==4&&(!supportedTask(task)||related.records.length) ||
            marker.version===1&&related.hasSchedules || rows.some(child=>child.state!==-1||permanentChildFence(child))) {
            invalidTasks.add(task);
            continue;
        }
        const ids = new Set(rows.filter(child => child.trashGroup === marker.id).map(child => child.id));
        if (ids.size !== marker.children.length || marker.children.some(id => !ids.has(id))) invalidTasks.add(task);
        if(marker.version===4){
            const groupRecords=new Set(related.records.filter(row=>isGroupedFocus(row)&&row.focusTrash.groupId===marker.id).map(row=>row.id));
            if(groupRecords.size!==marker.records.length||marker.records.some(id=>!groupRecords.has(id)))invalidTasks.add(task);
        }
        if (groups.has(marker.id)) { invalidTasks.add(groups.get(marker.id)); invalidTasks.add(task); }
        else groups.set(marker.id, task);
    }
    const memberIds = new Set([...groups.values()].filter(task => !invalidTasks.has(task)).flatMap(task => task.trash.children));
    const invalidChildren = values.subtasks.filter(child => Object.hasOwn(child, 'trashGroup') &&
        !(permanentChildFence(child)&&fencedChildren.has(child.id)) && !memberIds.has(child.id));
    const memberRecords=new Set([...groups.values()].filter(task=>!invalidTasks.has(task)&&task.trash.version===4).flatMap(task=>task.trash.records));
    const invalidRecords=values.records.filter(row=>isGroupedFocus(row)&&!memberRecords.has(row.id));
    return { invalidTasks, invalidChildren, invalidRecords };
}
