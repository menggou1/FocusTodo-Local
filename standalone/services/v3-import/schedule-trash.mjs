// Source-format validation from official 3.0.0 af2176e.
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
