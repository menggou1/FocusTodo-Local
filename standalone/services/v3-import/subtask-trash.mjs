// Source-format validation from official 3.0.0 af2176e.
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
