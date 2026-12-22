import { readLegacyJson } from './legacy-json-keys.mjs';
import { sameValue, ServiceError } from './errors.mjs';
import { focusExportRange } from '../domain/focus-exports.mjs';

const header=new Uint8Array([70,84,82,69,83,67,85,69,1]); // FTRESCUE v1; distinct kind
const maxBytes=1024*1024,maxRows=200,day=86400000;
const maxFiles=4,maxSelectionBytes=maxFiles*maxBytes,maxSelectionRows=maxFiles*maxRows;
const stores=['Pomodoro','Task','Subtask','Project','TimerSession'];
const excluded=Object.freeze(['outside-end-date-range','deleted-records','unindexed-records','task-list-content','schedules-timers','settings-images','forest-ledger','device-sync']);
const encoder=new TextEncoder(), fail=code=>{throw new ServiceError(code,code)};
const obj=value=>value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>obj(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9_:-]{1,160}$/.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const timestamp=value=>Number.isSafeInteger(value)&&value>0&&value<=8.64e15;
const duration=value=>Number.isFinite(value)&&value>0&&value<=28800;
const validText=value=>typeof value==='string'&&value.length<=1000;
const baseFields=['id','objType','state','creationDate','endDate','interval','pomodoroInterval','taskId','subtaskId','isManual','sync'];
const optionalFields=['sessionId','blockId','emergencyHistory'];
export function normalizeEmergencyFocusRow(value,source,range,created){
    if(!obj(value)||!baseFields.every(key=>Object.hasOwn(value,key))||Object.keys(value).some(key=>![...baseFields,...optionalFields].includes(key))||
        !safeId(value.id)||value.objType!=='POMODORO'||value.state!==0||!timestamp(value.creationDate)||value.creationDate>created||
        !timestamp(value.endDate)||value.endDate<range.start||value.endDate>=range.end||value.endDate>created||
        !duration(value.interval)||!duration(value.pomodoroInterval)||!Number.isFinite(value.endDate-value.interval*1000)||value.endDate-value.interval*1000<0||
        !(value.taskId===''||safeId(value.taskId))||!(value.subtaskId===''||safeId(value.subtaskId))||
        (value.subtaskId&&!value.taskId)||typeof value.isManual!=='boolean'||![0,1].includes(value.sync)||(!source&&value.sync!==0)||
        (Object.hasOwn(value,'emergencyHistory')&&value.emergencyHistory!==true))fail('rescue-focus-scope');
    const session=Object.hasOwn(value,'sessionId'),block=Object.hasOwn(value,'blockId');
    if(session!==block||session&&(value.isManual||!safeId(value.sessionId)||!safeId(value.blockId)||
        !positiveSuffix(value.id,value.sessionId+':')||!positiveSuffix(value.blockId,value.sessionId+':block:')))fail('rescue-focus-scope');
    return {...value,sync:0,emergencyHistory:true};
}
function positiveSuffix(value,prefix){
    return value.startsWith(prefix)&&/^[1-9]\d*$/.test(value.slice(prefix.length))&&Number.isSafeInteger(Number(value.slice(prefix.length)));
}
function dateLabel(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
    const ms=Date.parse(value+'T00:00:00Z');
    return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value?ms:NaN;
}
function labels(first,last){
    const a=dateLabel(first),b=dateLabel(last);
    if(!Number.isFinite(a)||!Number.isFinite(b)||b<a||b-a>30*day)fail('rescue-range');
    return {a,b};
}
function validateRange(range){
    if(!exact(range,['first','last','start','end','zone'])||typeof range.zone!=='string'||range.zone.length>100||
        !timestamp(range.start)||!timestamp(range.end)||range.end<=range.start||range.end-range.start>33*day)fail('rescue-range');
    labels(range.first,range.last);
    let local;
    try{
        const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:range.zone,year:'numeric',month:'2-digit',day:'2-digit'});
        local=at=>{const parts=Object.fromEntries(fmt.formatToParts(at).map(({type,value})=>[type,value]));return parts.year+'-'+parts.month+'-'+parts.day};
        if(local(range.start)!==range.first||local(range.start-1)>=range.first||
            local(range.end-1)!==range.last||local(range.end)<=range.last)fail('rescue-range');
    }catch{fail('rescue-range')}
    return range;
}
function taskProof(row){
    if(!row||row.state!==0||row.objType!=='TASK'||!safeId(row.id)||!timestamp(row.creationDate)||!validText(row.name)||
        !(row.projectId===''||safeId(row.projectId))||Object.hasOwn(row,'trash'))fail('rescue-reference');
    return {id:row.id,creationDate:row.creationDate,name:row.name,projectId:row.projectId};
}
function childProof(row){
    if(!row||row.state!==0||row.objType!=='SUBTASK'||!safeId(row.id)||!timestamp(row.creationDate)||!validText(row.name)||
        !safeId(row.taskId)||Object.hasOwn(row,'trash'))fail('rescue-reference');
    return {id:row.id,creationDate:row.creationDate,name:row.name,taskId:row.taskId};
}
function* references(tx,rows){
    const tasks=[],subtasks=[];
    for(const id of [...new Set(rows.map(r=>r.taskId).filter(Boolean))].sort()){
        const proof=taskProof(yield tx.objectStore('Task').get(id));
        if(proof.projectId){
            const project=yield tx.objectStore('Project').get(proof.projectId);
            if(!project||project.state!==0||![1000,7005].includes(project.type))fail('rescue-reference');
        }
        tasks.push(proof);
    }
    for(const id of [...new Set(rows.map(r=>r.subtaskId).filter(Boolean))].sort())subtasks.push(childProof(yield tx.objectStore('Subtask').get(id)));
    for(const row of rows)if(row.subtaskId&&subtasks.find(child=>child.id===row.subtaskId)?.taskId!==row.taskId)fail('rescue-reference');
    const session=yield tx.objectStore('TimerSession').get('active');
    if(session&&rows.some(row=>row.sessionId===session.sessionId||typeof session.sessionId==='string'&&row.id.startsWith(session.sessionId+':')))
        fail('rescue-focus-session');
    return {tasks,subtasks};
}
function validate(payload){
    if(obj(payload)&&payload.kind==='root-list')fail('rescue-format');
    if(!exact(payload,['kind','part','parts','created','range','excluded','counts','records','references'])||
        payload.kind!=='focus-range'||payload.part!==1||payload.parts!==1||!sameValue(payload.excluded,excluded)||
        !exact(payload.counts,['records','deleted'])||!Array.isArray(payload.records)||payload.counts.records!==payload.records.length||
        !Number.isSafeInteger(payload.counts.deleted)||payload.counts.deleted<0)fail('rescue-incomplete');
    if(!payload.records.length)fail('rescue-empty');
    if(payload.records.length+payload.counts.deleted>maxRows)fail('rescue-size');
    if(typeof payload.created!=='string'||!timestamp(Date.parse(payload.created))||new Date(payload.created).toISOString()!==payload.created)fail('rescue-format');
    const range=validateRange(payload.range);
    const records=payload.records.map(row=>normalizeEmergencyFocusRow(row,false,range,Date.parse(payload.created)));
    if(new Set(records.map(row=>row.id)).size!==records.length)fail('rescue-conflict');
    if(!exact(payload.references,['tasks','subtasks']))fail('rescue-reference');
    for(const [name,fields,link] of [['tasks',['id','creationDate','name','projectId'],'projectId'],['subtasks',['id','creationDate','name','taskId'],'taskId']]){
        const refs=payload.references[name],expected=[...new Set(records.map(row=>row[name==='tasks'?'taskId':'subtaskId']).filter(Boolean))].sort();
        if(!Array.isArray(refs)||refs.length!==expected.length||refs.some((ref,i)=>!exact(ref,fields)||ref.id!==expected[i]||
            !timestamp(ref.creationDate)||!validText(ref.name)||!(link==='projectId'&&ref[link]===''||safeId(ref[link]))))fail('rescue-reference');
    }
    if(records.some(row=>row.subtaskId&&payload.references.subtasks.find(ref=>ref.id===row.subtaskId)?.taskId!==row.taskId))fail('rescue-reference');
    return {...payload,records,range};
}
function requests(tx,done,failTx,generator,signal){
    const iter=generator(tx);
    function step(value){try{signal?.throwIfAborted();const next=iter.next(value);if(next.done){done(next.value);return}next.value.onsuccess=()=>step(next.value.result)}catch(error){failTx(error)}}
    step();
}
const summary=p=>Object.freeze({...p.range,created:p.created,records:p.records.length,deleted:p.counts.deleted,taskRefs:p.references.tasks.length,subtaskRefs:p.references.subtasks.length});
// Check every selected batch before the first add; use the same verification
// at preview and inside the single protected write transaction.
function* checkDestination(tx,p){
    let exists=0,identical=0;
    for(const row of p.records){
        const current=yield tx.objectStore('Pomodoro').get(row.id);
        if(current){exists++;try{if(sameValue(normalizeEmergencyFocusRow(current,true,p.range,Date.parse(p.created)),row))identical++}catch{/* Existing invalid or edited row is a conflict. */}}
    }
    if(exists)fail(identical===p.records.length?'rescue-duplicate':'rescue-conflict');
    const refs=yield* references(tx,p.records);
    if(!sameValue(refs,p.references))fail('rescue-reference-conflict');
}
export function createEmergencyFocusService({data,crypto,now,keyRange=globalThis.IDBKeyRange}){
    const supported=typeof crypto?.subtle?.digest==='function'&&typeof keyRange?.bound==='function';
    const checksum=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const requireSupport=()=>{if(!supported)fail('rescue-unavailable')};
    async function encode(p){
        const json=encoder.encode(JSON.stringify(p));if(json.length+header.length+32>maxBytes)fail('rescue-size');
        const signed=new Uint8Array(header.length+json.length);signed.set(header);signed.set(json,header.length);
        return new Blob([signed,await checksum(signed)],{type:'application/octet-stream'});
    }
    async function decode(file,signal){
        signal?.throwIfAborted();requireSupport();
        if(!Number.isSafeInteger(file?.size)||file.size>maxBytes)fail('rescue-size');
        if(file.size<=header.length+32)fail('rescue-format');
        const bytes=new Uint8Array(await file.arrayBuffer());signal?.throwIfAborted();
        if(bytes.length!==file.size||!header.every((b,i)=>b===bytes[i]))fail('rescue-format');
        const signed=bytes.subarray(0,-32),digest=await checksum(signed);signal?.throwIfAborted();
        if(!digest.every((b,i)=>b===bytes[bytes.length-32+i]))fail('rescue-checksum');
        let p;try{p=readLegacyJson(new TextDecoder('utf-8',{fatal:true}).decode(signed.subarray(header.length)),{strict:true}).data}catch{fail('rescue-format')}
        return validate(p);
    }
    return Object.freeze({supported,maxBytes,
        async exportRange(first,last,signal){
            signal?.throwIfAborted();requireSupport();labels(first,last);
            const calculated=focusExportRange({mode:'custom',first,last});
            const range=validateRange({first,last,...calculated,zone:Intl.DateTimeFormat().resolvedOptions().timeZone});
            const created=now();
            const p=await data.read(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                const records=[];let deleted=0,count=0,measured=0;
                const request=tx.objectStore('Pomodoro').index('endDate').openCursor(keyRange.bound(range.start,range.end,false,true));
                for(let cursor=yield request;cursor;cursor=yield request){
                    if(++count>maxRows)fail('rescue-size');
                    if(cursor.value.state===-1)deleted++;
                    else{
                        const row=normalizeEmergencyFocusRow(cursor.value,true,range,created);
                        measured+=encoder.encode(JSON.stringify(row)).length+1;if(measured>maxBytes)fail('rescue-size');
                        records.push(row);
                    }
                    cursor.continue();
                }
                if(!records.length)fail('rescue-empty');
                const refs=yield* references(tx,records);
                return validate({kind:'focus-range',part:1,parts:1,created:new Date(created).toISOString(),range,excluded,
                    counts:{records:records.length,deleted},records,references:refs});
            },signal));
            signal?.throwIfAborted();const file=await encode(p);signal?.throwIfAborted();return {file,summary:summary(p)};
        },
        async prepare(file,signal){
            const p=await decode(file,signal);
            return Object.freeze({summary:summary(p),restore:()=>data.write(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                yield* checkDestination(tx,p);
                for(const row of p.records)yield tx.objectStore('Pomodoro').add(row);
                return summary(p);
            }))});
        },
        async prepareMany(files,signal){
            signal?.throwIfAborted();requireSupport();
            // Copy the selection before awaiting any work, and reject all size
            // violations before reading the first file. Each file remains v1 1/1.
            if(!Array.isArray(files)||files.length<2||files.length>maxFiles)fail('rescue-selection-size');
            const selected=[...files];
            let bytes=0;
            for(const file of selected){
                if(!Number.isSafeInteger(file?.size)||file.size>maxBytes||file.size<=header.length+32)fail('rescue-selection-size');
                bytes+=file.size;
            }
            if(bytes>maxSelectionBytes)fail('rescue-selection-size');
            const batches=[],ids=new Set();let indexed=0;
            for(const file of selected){
                const p=await decode(file,signal);
                indexed+=p.records.length+p.counts.deleted;
                if(indexed>maxSelectionRows)fail('rescue-selection-size');
                if(p.records.some(row=>ids.has(row.id)))fail('rescue-selection-overlap');
                for(const row of p.records)ids.add(row.id);
                if(batches.some(other=>other.range.start<p.range.end&&p.range.start<other.range.end))fail('rescue-selection-overlap');
                batches.push(p);
            }
            const info=Object.freeze({batches:Object.freeze(batches.map(summary)),records:ids.size,deleted:indexed-ids.size});
            await data.read(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                for(const p of batches)yield* checkDestination(tx,p);
            },signal));
            signal?.throwIfAborted();
            return Object.freeze({summary:info,restore:()=>data.write(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                for(const p of batches)yield* checkDestination(tx,p);
                for(const p of batches)for(const row of p.records)yield tx.objectStore('Pomodoro').add(row);
                return info;
            }))});
        },
    });
}
