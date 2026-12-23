import { readLegacyJson } from './legacy-json-keys.mjs';
import { sameValue, ServiceError } from './errors.mjs';
import { normalizeEmergencyFocusRow } from './emergency-focus.mjs';
import { taskTagIds } from '../domain/task-trash.mjs';
import { nextRepetitionDate } from '../domain/recurrence.mjs';

const header = new Uint8Array([70,84,82,69,83,67,85,69,1]); // FTRESCUE, version 1
const maxBytes = 1024 * 1024, maxTasks = 50, maxSubtasks = 100, maxSchedules = 100, maxHistory = 200;
const maxTags = 50, maxDestinationTasks = 10000;
const stores = ['Project','Task','Subtask','Pomodoro','Schedule','TimerSession'];
const excluded = Object.freeze(['other-lists','folders-tags','finished-trash','focus-schedules-timers',
    'settings-images','forest-ledger','group-messages','device-sync']);
const folderExcluded = Object.freeze(excluded.map(value=>value==='folders-tags'?'other-folders-tags':value));
const exclusions = (folder,scheduled,history,tagged=false) => {
    const links=history?'other-focus-other-schedules-timers':scheduled?'focus-other-schedules-timers':'focus-schedules-timers';
    const list=(folder?folderExcluded:excluded).map(value=>value==='focus-schedules-timers'?links:value);
    if(tagged)list[1]=folder?'other-folders-other-tags':'folders-other-tags';
    return list;
};
const encoder = new TextEncoder();
const fail = code => { throw new ServiceError(code, code); };
const obj = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => obj(value) && Object.keys(value).length === keys.length && keys.every(key=>Object.hasOwn(value,key));
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) && !['__proto__','constructor','prototype'].includes(value);
const title = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 1000;
const int = (value,min,max) => Number.isSafeInteger(value) && value >= min && value <= max;
const date = value => int(value,0,8640000000000000);
const order = value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
const boolean = value => typeof value === 'boolean';
const projectFields = ['id','objType','creationDate','state','name','order','color','isDefault','parentId','orderingRule','type','imageName','expanded','sync'];
const taskFields = ['id','objType','creationDate','name','state','estimatePomoNum','actualPomoNum','pomodoroInterval','projectId','deadline','isFinished','finishedDate','reminderDate','rCycle','rFirstDeadline','rUnit','rValue','rId','rStartDate','rEndDate','reminders','remark','order','hasSubtask','isExpanded','priority','tags','sync'];
const subtaskFields = ['id','objType','creationDate','name','state','estimatedPomoNum','taskId','isFinished','finishedDate','order','sync'];
const scheduleFields = ['id','objType','creationDate','state','taskId','subtaskId','endDate','interval','isAllDay','sync'];
const optionalScheduleFields = ['projectId','name','startDate'];
function row(value, fields, type, source) {
    if (!exact(value,fields) || value.objType!==type || !id(value.id) || !title(value.name) ||
        value.state!==0 || !date(value.creationDate) || !order(value.order) || !int(value.sync,0,1) ||
        (!source&&value.sync!==0)) fail('rescue-scope');
    return {...value,sync:0};
}
function projectRow(value,source,type=1000) {
    const p=row(value,projectFields,'PROJECT',source);
    if (p.type!==type || (p.parentId!=='' && (type!==1000 || !id(p.parentId))) || p.isDefault!==false || p.imageName!=='' ||
        typeof p.color!=='string' || !/^[a-f0-9]{6}$/i.test(p.color) || !int(p.orderingRule,0,3) || !boolean(p.expanded)) fail('rescue-scope');
    return p;
}
function recurrenceValid(task){
    // A first recurrence has no series ID. An existing series can have
    // occurrences outside this bounded list and needs a complete V3 backup.
    if(task.rId!==''||task.rStartDate!==0||task.rEndDate!==0)return false;
    if(task.rCycle===0)return task.rFirstDeadline===0&&task.rUnit===''&&task.rValue==='';
    if(!int(task.rCycle,1,10000)||!date(task.rFirstDeadline)||task.rFirstDeadline===0||
        !date(task.deadline)||task.deadline<task.rFirstDeadline||!['days','weeks','months','years'].includes(task.rUnit))return false;
    if(task.rUnit==='weeks'){
        if(typeof task.rValue!=='string'||!/^[0-6](,[0-6]){0,6}$/.test(task.rValue))return false;
        const days=task.rValue.split(',').map(Number);
        if(days.some((day,i)=>i>0&&days[i-1]>=day))return false;
    }else if(task.rValue!=='')return false;
    try{
        const next=nextRepetitionDate(task,task.deadline);
        return date(next)&&next>task.deadline;
    }catch{return false}
}
function taskRow(value,projectId,source,withHistory=false,allowTags=false) {
    const t=row(value,taskFields,'TASK',source);
    const tags=typeof t.tags==='string'&&t.tags.length<=maxTags*129?taskTagIds(t):null;
    if(t.projectId!==projectId || t.isFinished!==false || t.finishedDate!==0 || !int(t.actualPomoNum,0,withHistory?Number.MAX_SAFE_INTEGER:0) ||
        (!allowTags?t.tags!=='':!tags||tags.join(',')!==t.tags||tags.length>maxTags||!tags.every(id)||new Set(tags).size!==tags.length) ||
        !recurrenceValid(t) || t.reminderDate!==0 || t.reminders!=='' ||
        !date(t.deadline) || !int(t.priority,0,3) || !int(t.estimatePomoNum,0,1000) ||
        !int(t.pomodoroInterval,1,28800) || typeof t.remark!=='string' || t.remark.length>16000 ||
        !boolean(t.hasSubtask) || !boolean(t.isExpanded)) fail('rescue-scope');
    return t;
}
function subtaskRow(value,taskIds,source) {
    const s=row(value,subtaskFields,'SUBTASK',source);
    if (!taskIds.has(s.taskId) || s.isFinished!==false || s.finishedDate!==0 || !int(s.estimatedPomoNum,0,1000)) fail('rescue-scope');
    return s;
}
function scheduleRow(value, projectId, taskIds, childParents, source) {
    if(!obj(value)||!scheduleFields.every(key=>Object.hasOwn(value,key))||
        Object.keys(value).some(key=>!scheduleFields.includes(key)&&!optionalScheduleFields.includes(key))||
        value.objType!=='SCHEDULE'||value.state!==0||!id(value.id)||!taskIds.has(value.taskId)||
        !(value.subtaskId===''||childParents.get(value.subtaskId)===value.taskId)||
        !date(value.creationDate)||!date(value.endDate)||!Number.isFinite(value.interval)||value.interval<60||value.interval>28800||
        value.endDate-value.interval*1000<0||!boolean(value.isAllDay)||!int(value.sync,0,1)||(!source&&value.sync!==0)||
        (Object.hasOwn(value,'projectId')&&value.projectId!==''&&value.projectId!==projectId)||
        (Object.hasOwn(value,'name')&&(typeof value.name!=='string'||value.name.length>1000))||
        (Object.hasOwn(value,'startDate')&&!date(value.startDate)))fail('rescue-links');
    return {...value,sync:0};
}
function historyRow(value,projectId,taskIds,childParents,source,created){
    if(!obj(value)||!taskIds.has(value.taskId)||
        !(value.subtaskId===''||childParents.get(value.subtaskId)===value.taskId)||
        Object.hasOwn(value,'projectId')&&value.projectId!==''&&value.projectId!==projectId||
        !source&&value.emergencyHistory!==true)fail('rescue-links');
    const {projectId:linkedProject,...fields}=value;
    let row;
    try{row=normalizeEmergencyFocusRow(fields,source,{start:1,end:8.64e15+1},created);}
    catch{fail('rescue-links');}
    return linkedProject===undefined?row:{...row,projectId:linkedProject};
}
function validate(payload) {
    if(obj(payload)&&payload.kind==='focus-range')fail('rescue-format');
    const tagged=payload?.kind==='tagged-list';
    const history=payload?.kind==='history-list'||tagged;
    const scheduled=payload?.kind==='scheduled-list'||history;
    const withFolder=payload?.kind==='folder-list'||scheduled&&payload.folder!==null;
    const fields=['kind','part','parts','created','excluded','counts','project','tasks','subtasks'];
    const counts=['lists','tasks','subtasks'];
    if(withFolder||scheduled)fields.push('folder');
    if(scheduled){fields.push('schedules');counts.push('schedules');}
    if(history){fields.push('history');counts.push('history');}
    if(tagged){fields.push('tags');counts.push('tags');}
    if(!exact(payload,fields) ||
        !['root-list','folder-list','scheduled-list','history-list','tagged-list'].includes(payload.kind) || payload.part!==1 || payload.parts!==1 ||
        !sameValue(payload.excluded,exclusions(withFolder,scheduled&&(!tagged||payload.schedules?.length>0),
            history&&(!tagged||payload.history?.length>0),tagged)) ||
        !exact(payload.counts,counts) || payload.counts.lists!==1 ||
        !Array.isArray(payload.tasks) || !Array.isArray(payload.subtasks) ||
        payload.counts.tasks!==payload.tasks.length || payload.counts.subtasks!==payload.subtasks.length ||
        scheduled&&(!Array.isArray(payload.schedules)||!history&&!payload.schedules.length||payload.counts.schedules!==payload.schedules.length)||
        history&&(!Array.isArray(payload.history)||!tagged&&!payload.history.length||payload.counts.history!==payload.history.length)||
        tagged&&(!Array.isArray(payload.tags)||!payload.tags.length||payload.counts.tags!==payload.tags.length))
        fail('rescue-incomplete');
    if(!payload.tasks.length)fail('rescue-empty');
    if(payload.tasks.length>maxTasks || payload.subtasks.length>maxSubtasks || scheduled&&payload.schedules.length>maxSchedules||
        history&&payload.history.length>maxHistory||tagged&&payload.tags.length>maxTags)fail('rescue-size');
    if(typeof payload.created!=='string' || !Number.isFinite(Date.parse(payload.created)) || new Date(payload.created).toISOString()!==payload.created)
        fail('rescue-format');
    const project=projectRow(payload.project,false);
    const folder=withFolder?projectRow(payload.folder,false,2000):null;
    if(project.parentId!==(folder?.id??''))fail('rescue-scope');
    const tasks=payload.tasks.map(t=>taskRow(t,project.id,false,history&&payload.history.length>0,tagged)), taskIds=new Set(tasks.map(t=>t.id));
    const subtasks=payload.subtasks.map(s=>subtaskRow(s,taskIds,false));
    const childParents=new Map(subtasks.map(child=>[child.id,child.taskId]));
    const schedules=scheduled?payload.schedules.map(row=>scheduleRow(row,project.id,taskIds,childParents,false)):[];
    const historyRows=history?payload.history.map(row=>historyRow(row,project.id,taskIds,childParents,false,Date.parse(payload.created))):[];
    const ids=[project.id,...tasks.map(t=>t.id),...subtasks.map(s=>s.id),...schedules.map(s=>s.id),...historyRows.map(row=>row.id)];
    if(folder)ids.push(folder.id);
    const tags=tagged?payload.tags.map(row=>projectRow(row,false,3000)):[];
    if(tagged){
        const references=new Set(tasks.flatMap(taskTagIds));
        if(references.size!==tags.length||tags.some(tag=>!references.has(tag.id)))fail('rescue-links');
        ids.push(...tags.map(tag=>tag.id));
    }
    if(new Set(ids).size!==ids.length)
        fail('rescue-conflict');
    return {...payload,project,tasks,subtasks,...(folder?{folder}:{}),...(scheduled?{schedules}:{}),
        ...(history?{history:historyRows}:{}),...(tagged?{tags}:{})};
}

// Advance only from IndexedDB request callbacks, so the transaction stays live
// on engines which deactivate a transaction between asynchronous turns.
function requests(tx, done, failTx, generator, signal) {
    const iterator=generator(tx);
    function advance(value) {
        try {
            signal?.throwIfAborted();
            const step=iterator.next(value);
            if(step.done){done(step.value);return;}
            const request=step.value;
            request.onsuccess=()=>advance(request.result);
        }catch(error){failTx(error);}
    }
    advance();
}
function* noLinks(tx,taskIds,subtaskIds) {
    for(const [key,ids] of [['taskId',taskIds],['subtaskId',subtaskIds]])
        for(const value of ids)for(const table of ['Pomodoro','Schedule'])
            if(yield tx.objectStore(table).index(key).count(value))fail('rescue-links');
}
function* noTimer(tx,taskIds,childParents,history){
    const session=yield tx.objectStore('TimerSession').get('active');
    if(session&&(taskIds.has(session.taskId)||childParents.has(session.subtaskId)||
        typeof session.sessionId==='string'&&session.sessionId&&history.some(row=>row.sessionId===session.sessionId||row.id.startsWith(session.sessionId+':'))))fail('rescue-links');
}
function* scan(index,key,limit,accept) {
    const request=index.openCursor(key);
    let cursor=yield request,count=0;
    while(cursor){
        if(++count>limit)fail('rescue-size');
        accept(cursor.value);
        cursor.continue();
        cursor=yield request;
    }
}
function* linkedRows(store,taskIds,childParents,limit,accept){
    const seen=new Set();
    for(const [key,ids] of [['taskId',taskIds],['subtaskId',childParents.keys()]]){
        const index=store.index(key);
        for(const id of ids)yield* scan(index,id,limit,row=>{
            if(seen.has(row.id))return;
            if(seen.size===limit)fail('rescue-size');
            seen.add(row.id);accept(row);
        });
    }
}
function summary(payload) {
    return Object.freeze({name:payload.project.name,created:payload.created,lists:1,tasks:payload.tasks.length,
        subtasks:payload.subtasks.length,...(payload.folder?{folder:payload.folder.name}:{}),
        ...(payload.schedules?{schedules:payload.schedules.length}:{}),...(payload.history?{focusRecords:payload.history.length}:{}),
        ...(payload.tags?{tags:payload.tags.length}:{})});
}
export function createEmergencyListService({data,crypto,now}) {
    const supported=typeof crypto?.subtle?.digest==='function';
    const checksum=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    function requireSupport(){if(!supported)fail('rescue-unavailable');}
    async function encode(payload) {
        const body=encoder.encode(JSON.stringify(payload));
        if(body.length+header.length+32>maxBytes)fail('rescue-size');
        const signed=new Uint8Array(header.length+body.length);
        signed.set(header);signed.set(body,header.length);
        return new Blob([signed,await checksum(signed)],{type:'application/octet-stream'});
    }
    async function readFile(file,signal) {
        signal?.throwIfAborted();requireSupport();
        if(!Number.isSafeInteger(file?.size) || file.size>maxBytes)fail('rescue-size');
        if(file.size<=header.length+32)fail('rescue-format');
        const bytes=new Uint8Array(await file.arrayBuffer());
        signal?.throwIfAborted();
        if(bytes.length!==file.size||!header.every((value,index)=>bytes[index]===value))fail('rescue-format');
        const signed=bytes.subarray(0,-32),digest=await checksum(signed);
        signal?.throwIfAborted();
        if(!digest.every((value,index)=>bytes[bytes.length-32+index]===value))fail('rescue-checksum');
        let payload;
        try { payload=readLegacyJson(new TextDecoder('utf-8',{fatal:true}).decode(signed.subarray(header.length)),{strict:true}).data; }
        catch {fail('rescue-format');}
        return validate(payload);
    }
    return Object.freeze({supported,maxBytes,
        async exportList(projectId,signal) {
            signal?.throwIfAborted();requireSupport();if(!id(projectId))fail('rescue-scope');
            const payload=await data.read(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                const projects=tx.objectStore('Project');
                const project=projectRow(yield projects.get(projectId),true);
                if(yield projects.index('parentId').count(projectId))fail('rescue-scope');
                const folder=project.parentId?projectRow(yield projects.get(project.parentId),true,2000):null;
                const tasks=[],subtasks=[];
                let measured=encoder.encode(JSON.stringify(project)).length+(folder?encoder.encode(JSON.stringify(folder)).length:0);
                function add(rows,value){
                    measured+=encoder.encode(JSON.stringify(value)).length+1;
                    if(measured>maxBytes)fail('rescue-size');
                    rows.push(value);
                }
                yield* scan(tx.objectStore('Task').index('projectId'),projectId,maxTasks,value=>add(tasks,taskRow(value,projectId,true,true,true)));
                if(!tasks.length)fail('rescue-empty');
                const tagIds=new Set(tasks.flatMap(taskTagIds)),tags=[];
                if(tagIds.size>maxTags)fail('rescue-size');
                for(const tagId of tagIds){
                    const tag=yield projects.get(tagId);
                    if(!tag||tag.state!==0||tag.type!==3000)fail('rescue-links');
                    if((yield projects.index('parentId').count(tagId))||
                        (yield tx.objectStore('Task').index('projectId').count(tagId)))fail('rescue-links');
                    add(tags,projectRow(tag,true,3000));
                }
                const taskIds=new Set(tasks.map(t=>t.id));
                for(const task of tasks)yield* scan(tx.objectStore('Subtask').index('taskId'),task.id,maxSubtasks-subtasks.length,
                    value=>add(subtasks,subtaskRow(value,taskIds,true)));
                const childParents=new Map(subtasks.map(child=>[child.id,child.taskId]));
                const schedules=[],history=[],created=now();
                yield* linkedRows(tx.objectStore('Schedule'),taskIds,childParents,maxSchedules,row=>
                    add(schedules,scheduleRow(row,project.id,taskIds,childParents,true)));
                yield* linkedRows(tx.objectStore('Pomodoro'),taskIds,childParents,maxHistory,row=>
                    add(history,historyRow(row,project.id,taskIds,childParents,true,created)));
                yield* noTimer(tx,taskIds,childParents,history);
                const withHistory=history.length>0,scheduled=withHistory||schedules.length>0,tagged=tags.length>0;
                return validate({kind:tagged?'tagged-list':withHistory?'history-list':scheduled?'scheduled-list':folder?'folder-list':'root-list',
                    part:1,parts:1,created:new Date(created).toISOString(),excluded:exclusions(!!folder,scheduled,withHistory,tagged),
                    counts:{lists:1,tasks:tasks.length,subtasks:subtasks.length,...(scheduled||tagged?{schedules:schedules.length}:{}),
                        ...(withHistory||tagged?{history:history.length}:{}),...(tagged?{tags:tags.length}:{})},project,tasks,subtasks,
                    ...(folder||scheduled||tagged?{folder}:{}),...(scheduled||tagged?{schedules}:{}),
                    ...(withHistory||tagged?{history}:{}),...(tagged?{tags}:{})});
            },signal));
            signal?.throwIfAborted();
            const file=await encode(payload);signal?.throwIfAborted();
            return {file,summary:summary(payload)};
        },
        async prepare(file,signal) {
            const payload=await readFile(file,signal);
            // The preview closes over the exact verified candidate, never a
            // caller-supplied mutable object or a subsequent file selection.
            return Object.freeze({summary:summary(payload),restore:()=>data.write(stores,(tx,done,failTx)=>requests(tx,done,failTx,function*(){
                const records=[['Project',payload.project],...payload.tasks.map(row=>['Task',row]),...payload.subtasks.map(row=>['Subtask',row]),
                    ...(payload.schedules??[]).map(row=>['Schedule',row]),...(payload.history??[]).map(row=>['Pomodoro',row])];
                const projects=tx.objectStore('Project');
                const newTags=[];
                for(const tag of payload.tags??[]){
                    const existing=yield projects.get(tag.id);
                    if(existing){
                        if(!sameValue({...existing,sync:0},tag))fail('rescue-conflict');
                    }else{
                        if((yield projects.index('parentId').count(tag.id))||
                            (yield tx.objectStore('Task').index('projectId').count(tag.id)))fail('rescue-conflict');
                        newTags.push(tag);
                    }
                }
                let addFolder=false;
                if(payload.folder){
                    const current=yield projects.get(payload.folder.id);
                    if(current){
                        if(!sameValue({...current,sync:0},payload.folder))fail('rescue-conflict');
                    }else{
                        if((yield projects.index('parentId').count(payload.folder.id))||
                            (yield tx.objectStore('Task').index('projectId').count(payload.folder.id)))fail('rescue-conflict');
                        addFolder=true;
                    }
                }
                let exists=0,identical=0;
                for(const [table,row] of records){
                    const current=yield tx.objectStore(table).get(row.id);
                    if(current){exists++;if(sameValue(current,row))identical++;}
                }
                if(exists)fail(!addFolder&&!newTags.length&&identical===records.length?'rescue-duplicate':'rescue-conflict');
                if((yield tx.objectStore('Project').index('parentId').count(payload.project.id)) ||
                    (yield tx.objectStore('Task').index('projectId').count(payload.project.id)))fail('rescue-conflict');
                for(const t of payload.tasks)if(yield tx.objectStore('Subtask').index('taskId').count(t.id))fail('rescue-conflict');
                const taskIds=payload.tasks.map(t=>t.id),childParents=new Map(payload.subtasks.map(s=>[s.id,s.taskId]));
                yield* noLinks(tx,taskIds,[...childParents.keys()]);
                yield* noTimer(tx,new Set(taskIds),childParents,payload.history??[]);
                if(newTags.length){
                    // Task tags have no IndexedDB index. Avoid silently attaching
                    // existing dangling references to the newly imported tag IDs.
                    const missing=new Set(newTags.map(tag=>tag.id));
                    yield* scan(tx.objectStore('Task'),null,maxDestinationTasks,row=>{
                        if(taskTagIds(row).some(id=>missing.has(id)))fail('rescue-conflict');
                    });
                }
                // Only add, never put or clear. All rows commit together or abort.
                if(addFolder)yield projects.add(payload.folder);
                for(const tag of newTags)yield projects.add(tag);
                for(const [table,row] of records)yield tx.objectStore(table).add(row);
                return summary(payload);
            }))});
        },
    });
}
