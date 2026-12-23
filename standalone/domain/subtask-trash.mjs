const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const id=value=>typeof value==='string'&&value.length>0&&value.length<=160;

export function isRecycledSubtask(row){
    const marker=row?.subtaskTrash;
    return id(row?.id)&&id(row.taskId)&&row.state===-1&&!Object.hasOwn(row,'trashGroup')&&object(marker)&&
        Object.keys(marker).length===3&&marker.version===1&&[0,1].includes(marker.previousState)&&
        Number.isSafeInteger(marker.deletedAt)&&marker.deletedAt>=0&&marker.deletedAt<=8.64e15;
}

export function isSubtaskFence(row){
    const marker=row?.subtaskTrash;
    return id(row?.id)&&id(row.taskId)&&row.state===-1&&Object.keys(row).length===4&&object(marker)&&
        Object.keys(marker).length===2&&marker.version===2&&marker.permanent===true;
}

const fields=new Set(['id','objType','creationDate','name','state','estimatedPomoNum','taskId','isFinished','finishedDate','order','sync','subtaskTrash']);
export function subtaskPurgeBody(row){
    return isRecycledSubtask(row)&&row.objType==='SUBTASK'&&typeof row.name==='string'&&row.name.trim().length>0&&
        Object.entries(row).every(([key,value])=>fields.has(key)&&
            (key==='subtaskTrash'||value==null||typeof value==='string'||typeof value==='boolean'||Number.isFinite(value)));
}
export function subtaskTrashAvailability(values){
    const children=new Map(values.subtasks.map(row=>[row.id,row.taskId]));
    const parents=new Map(values.tasks.map(row=>[row.id,row]));
    const linked=new Set(),incompatible=new Set();
    for(const table of [values.records,values.schedules,values.sessions])for(const item of table){
        if(!children.has(item.subtaskId))continue;
        linked.add(item.subtaskId);
        if(table===values.sessions||item.taskId&&item.taskId!==children.get(item.subtaskId))incompatible.add(item.subtaskId);
    }
    return {
        canRestore(row){
            const parent=parents.get(row.taskId);
            return isRecycledSubtask(row)&&parent?.state===row.subtaskTrash.previousState&&
                !Object.hasOwn(parent,'trash')&&!incompatible.has(row.id);
        },
        canPurge(row){
            return subtaskPurgeBody(row)&&!linked.has(row.id)&&row.isFinished===false&&row.finishedDate===0;
        },
    };
}
