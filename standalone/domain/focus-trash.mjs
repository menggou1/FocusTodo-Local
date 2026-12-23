import {forestRules} from './forest.mjs';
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

// A restored record must retain its original links, including when those
// links temporarily refer to a deleted parent. Require parents first.
export function focusParentsAvailable(row,values){
    const task=row.taskId&&values.tasks.find(item=>item.id===row.taskId&&[0,1].includes(item.state)&&!Object.hasOwn(item,'trash'));
    if(row.taskId&&!task)return false;
    if(row.subtaskId&&(!task||!values.subtasks.some(item=>item.id===row.subtaskId&&item.taskId===task.id&&item.state===0&&!Object.hasOwn(item,'trashGroup'))))return false;
    if(row.projectId&&!values.projects.some(item=>item.id===row.projectId&&[0,1].includes(item.state)&&[1000,7005].includes(item.type)))return false;
    return true;
}

export function readFocusTrashLedger(raw){
    try{
        if(typeof raw!=='string'||raw.length>4*1024*1024)return null;
        const state=JSON.parse(raw);
        if(state?.version!==2||!record(state.focus)||!record(state.fields)||!Array.isArray(state.pending)||
            Object.entries(state.focus).some(([key,value])=>!key.startsWith('id:')||key.length<4||!amount(value))||
            state.pending.some(row=>!record(row)||![0,1,2,3].includes(row.itemType)||typeof row.id!=='string'||
                !amount(row.powerValue)||row.itemType===0&&state.focus['id:'+row.id]!==row.powerValue))return null;
        if(state.pending.reduce((sum,row)=>sum+(row.itemType===0?row.powerValue:0),0)>forestRules.pendingLimit)return null;
        for(const map of [state.focusPaid,state.focusForfeited])if(map!==undefined&&(!record(map)||
            Object.entries(map).some(([key,value])=>!Object.hasOwn(state.focus,key)||!amount(value)||value===0)))return null;
        return state;
    }catch{return null}
}

const fields=new Set(['id','objType','creationDate','state','taskId','subtaskId','projectId','interval','pomodoroInterval',
    'isManual','sync','startDate','endDate','sessionId','blockId','emergencyHistory','focusTrash']);

export function focusSettlementMatches(row,ledger){
    if(!ledger||!isRecycledFocus(row))return false;
    // Older ordinary trash markers do not establish the original unpaid
    // allocation; retain those until their entitlements can be migrated.
    if(row.focusTrash.version===3){
        const key='id:'+row.id,entitlement=row.focusTrash.entitlement;
        if(!Object.hasOwn(ledger.focus,key)||ledger.pending.some(item=>item.itemType===0&&item.id===row.id)||
            entitlement.kind==='paused'&&(ledger.focus[key]!==entitlement.powerValue||Object.hasOwn(ledger.focusPaid||{},key))||
            entitlement.kind==='paid'&&ledger.focusPaid?.[key]!==ledger.focus[key]||
            entitlement.kind==='excluded'&&ledger.focus[key]!==0||
            entitlement.kind==='unknown'&&Object.hasOwn(ledger.focusPaid||{},key))return false;
    }else if(row.emergencyHistory!==true)return false;
    return true;
}

export function focusTrashReason(row,values,ledger,purge){
    if(!isRecycledFocus(row))return 'invalid';
    if(isGroupedFocus(row))return 'parents';
    if(!focusSettlementMatches(row,ledger))return 'ledger';
    if(!purge)return focusParentsAvailable(row,values)?null:'parents';
    if(ledger.pending.some(item=>item.itemType===0&&item.id===row.id))return 'pending';
    if(values.sessions.some(session=>session.sessionId&&(row.sessionId===session.sessionId||row.id.startsWith(session.sessionId+':'))))return 'timer';
    if(!focusPurgeBody(row))return 'unknown';
    return null;
}

export function focusPurgeBody(row){
    return isRecycledFocus(row)&&Object.keys(row).every(key=>fields.has(key)&&(key==='focusTrash'||row[key]==null||
        ['string','boolean'].includes(typeof row[key])||Number.isFinite(row[key])));
}

export function focusEntitlementReview(rows,ledger,purge){
    let room=forestRules.pendingLimit-ledger.pending.reduce((sum,item)=>sum+(item.itemType===0?item.powerValue:0),0);
    return rows.filter(row=>row.focusTrash?.version===3&&row.focusTrash.entitlement.kind==='paused')
        .sort((a,b)=>a.endDate-b.endDate||(a.id<b.id?-1:a.id>b.id?1:0))
        .map(row=>{
            const paused=row.focusTrash.entitlement.powerValue;
            const restored=purge?0:Math.max(0,Math.min(room,paused));
            room-=restored;
            return {id:row.id,restored,forfeited:paused-restored};
        });
}
