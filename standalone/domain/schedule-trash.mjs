const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const date=value=>Number.isFinite(value)&&Math.abs(value)<=8.64e15;
const boundedId=value=>typeof value==='string'&&value.length>0&&value.length<=160;

export function isScheduleFence(row){
    const marker=row?.scheduleTrash;
    return boundedId(row?.id)&&row.state===-1&&record(marker)&&
        marker.version===2&&marker.permanent===true&&Object.keys(marker).length===2&&Object.keys(row).length===3;
}
export function isRecycledSchedule(row){
    const marker=row?.scheduleTrash;
    return boundedId(row?.id)&&row.state===-1&&record(marker)&&Object.keys(marker).length===3&&
        marker.version===1&&date(marker.deletedAt)&&[0,1].includes(marker.previousState)&&
        date(row.endDate)&&Number.isFinite(row.interval)&&row.interval>=60&&row.interval<=28800&&date(row.endDate-row.interval*1000);
}
export function scheduleRestoreAvailable(row,values){
    if(!isRecycledSchedule(row))return false;
    const task=row.taskId&&values.tasks.find(item=>item.id===row.taskId&&[0,1].includes(item.state)&&!Object.hasOwn(item,'trash'));
    if(row.taskId&&!task)return false;
    if(row.subtaskId&&(!task||!values.subtasks.some(item=>item.id===row.subtaskId&&item.taskId===task.id&&item.state===0&&!Object.hasOwn(item,'trashGroup'))))return false;
    if(row.projectId&&!values.projects.some(item=>item.id===row.projectId&&[0,1].includes(item.state)&&[1000,7005].includes(item.type)))return false;
    return true;
}
const fields=new Set(['id','objType','creationDate','state','taskId','subtaskId','projectId','interval','isAllDay','sync','startDate','endDate','name','scheduleTrash']);
export function schedulePurgeAvailable(row){
    return isRecycledSchedule(row)&&Object.keys(row).every(key=>fields.has(key)&&
        (key==='scheduleTrash'||row[key]==null||['string','boolean'].includes(typeof row[key])||Number.isFinite(row[key])));
}
