// Source-format validation from official 3.0.0 af2176e.
import {validTrashMarker} from './task-trash.mjs';

const id=value=>typeof value==='string'&&value.length>0&&value.length<=160;
const operation=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(value);
const type=value=>[1000,2000,3000].includes(value);

export function isProjectFence(row){
    const marker=row?.projectTrash;
    return id(row?.id)&&row.state===-1&&Object.keys(row).length===3&&marker?.version===2&&marker.permanent===true&&Object.keys(marker).length===2;
}

export function isRecycledProject(row){
    const marker=row?.projectTrash;
    return id(row?.id)&&row.state===-1&&type(row.type)&&marker&&Object.keys(marker).length===6&&marker.version===1&&
        operation(marker.id)&&[0,1].includes(marker.previousState)&&Number.isSafeInteger(marker.deletedAt)&&
        marker.deletedAt>=0&&marker.deletedAt<=8.64e15&&Array.isArray(marker.tasks)&&Array.isArray(marker.edges)&&
        marker.tasks.length+marker.edges.length<=2000&&
        marker.tasks.every(item=>item&&Object.keys(item).length===2&&id(item.id)&&operation(item.groupId))&&
        new Set(marker.tasks.map(item=>item.id)).size===marker.tasks.length&&
        marker.edges.every(id)&&new Set(marker.edges).size===marker.edges.length&&
        (row.type===1000?marker.edges.length===0:marker.tasks.length===0);
}

export function inspectProjectTrash(projects,tasks){
    const byProject=new Map(projects.map(row=>[row.id,row])),byTask=new Map(tasks.map(row=>[row.id,row]));
    const invalid=new Set(),members=new Map(),groups=new Map();
    for(const row of projects){
        if(!Object.hasOwn(row,'projectTrash')||isProjectFence(row))continue;
        if(!isRecycledProject(row)){invalid.add(row);continue}
        const marker=row.projectTrash,duplicate=groups.get(marker.id);
        if(duplicate){invalid.add(row);invalid.add(duplicate)}
        else groups.set(marker.id,row);
        for(const item of marker.tasks){
            const task=byTask.get(item.id),other=members.get(item.id);
            if(other){invalid.add(row);invalid.add(other)}
            else members.set(item.id,row);
            if(task?.state!==-1||task.projectId!==row.id||!validTrashMarker(task.trash)||task.trash.id!==item.groupId)invalid.add(row);
        }
        const edges=row.type===2000?byProject:byTask;
        if(marker.edges.some(edge=>edge===row.id&&row.type===2000||!edges.has(edge)))invalid.add(row);
    }
    const fences=new Set(projects.filter(isProjectFence).map(row=>row.id));
    for(const row of projects)if(fences.has(row.parentId))invalid.add(row);
    for(const row of tasks)if(fences.has(row.projectId)||String(row.tags??'').split(',').some(tag=>fences.has(tag.trim())))invalid.add(row);
    return {invalid,members};
}
