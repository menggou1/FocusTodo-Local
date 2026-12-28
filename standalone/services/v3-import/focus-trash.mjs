// Source-format validation from official 3.0.0 af2176e.
const forestRules = Object.freeze({ singleLimit: 480 });
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const date=value=>Number.isFinite(value)&&Math.abs(value)<=8.64e15;
const id=value=>typeof value==='string'&&value.length>0&&value.length<=160;
const interval=value=>Number.isFinite(value)&&value>0&&value<=28800;
const groupId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(value);
const amount=value=>Number.isSafeInteger(value)&&value>=0&&value<=forestRules.singleLimit;
const validEntitlement=value=>record(value)&&(
    value.kind==='paused'?Object.keys(value).length===3&&date(value.date)&&amount(value.powerValue)&&value.powerValue>0:
        Object.keys(value).length===1&&['paid','excluded','unknown'].includes(value.kind));

export function isFocusFence(row){
    const marker=row?.focusTrash;
    return id(row?.id)&&row.state===-1&&record(marker)&&marker.version===2&&marker.permanent===true&&
        Object.keys(marker).length===2&&Object.keys(row).length===3;
}

export function isRecycledFocus(row){
    const marker=row?.focusTrash;
    const grouped=marker&&Object.hasOwn(marker,'groupId');
    return id(row?.id)&&row.state===-1&&record(marker)&&(
        Object.keys(marker).length===3+Number(grouped)&&marker.version===1||
        Object.keys(marker).length===4+Number(grouped)&&marker.version===3&&validEntitlement(marker.entitlement))&&
        (!grouped||groupId(marker.groupId))&&
        date(marker.deletedAt)&&[0,1,null].includes(marker.previousState)&&date(row.endDate)&&row.endDate>0&&
        interval(row.interval)&&interval(row.pomodoroInterval)&&date(row.endDate-row.interval*1000);
}
export const isGroupedFocus=row=>isRecycledFocus(row)&&Object.hasOwn(row.focusTrash,'groupId');
