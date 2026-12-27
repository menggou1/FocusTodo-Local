import { activeTaskTags, complexTrashMembers, inspectTrashGroups, permanentTaskFence, permanentChildFence, permanentTrashMarker, taskTagIds, trashDestination, trashMembers, trashProjectId, trashProjectType, validTrashMarker } from '../domain/task-trash.mjs';
import { immutable, invariant, sameValue, snapshotSource } from './errors.mjs';
import { repetitionDeadline } from '../domain/recurrence.mjs';
import { createSnapshotReporter, reportBuckets, reminderState, visibleRecord, calendarRange } from '../domain/reports.mjs';
import { folderProjects, orderedProjects } from '../domain/project-order.mjs';
import { orderedTasks, taskMoveOrders } from '../domain/task-order.mjs';
import { sidebarTaskChanges } from '../domain/task-edits.mjs';
import {isRecycledSchedule,isScheduleFence,scheduleRestoreAvailable,schedulePurgeAvailable} from '../domain/schedule-trash.mjs';
import {isRecycledFocus,isFocusFence,readFocusTrashLedger,focusTrashReason,focusEntitlementReview,focusSettlementMatches,focusPurgeBody} from '../domain/focus-trash.mjs';
import {isRecycledSubtask,isSubtaskFence,subtaskTrashAvailability,subtaskPurgeBody} from '../domain/subtask-trash.mjs';
import {inspectProjectTrash,isRecycledProject,isProjectFence} from '../domain/project-trash.mjs';
import {forestLedgerId,forestStorageKey,readForestState,reconcileForest,pauseFocusReward} from './forest.mjs';
import {inspectForest} from './backup-v3.mjs';

const tables = ['Project', 'Task', 'Subtask', 'Schedule', 'Pomodoro', 'TimerSession'];
const names = ['projects', 'tasks', 'subtasks', 'schedules', 'records', 'sessions'];
function indexTaskSearch({ projects, tasks, subtasks }) {
    const searchableName = name => typeof name === 'string' ? name.toLowerCase() : '';
    const tags = new Map(projects.filter(row => row.type === 3000 && row.state === 0)
        .map(row => [row.id, searchableName(row.name)]));
    const index = new Map();
    for (const task of tasks) {
        if (task.state !== 0) continue;
        const fields = [task.name, task.remark].map(value => String(value || '').toLowerCase());
        for (const id of String(task.tags || '').split(',')) {
            const tag = tags.get(id.trim());
            if (tag) fields.push(tag);
        }
        index.set(task.id, { task, fields });
    }
    for (const child of subtasks) {
        if (child.state === 0) index.get(child.taskId)?.fields.push(searchableName(child.name));
    }
    return [...index.values()];
}

function collect(tx, done, fail, apply, beforeCommit = () => {}, withForest=false) {
    const values = {}; let pending = tables.length+Number(withForest);
    const consume=()=>{
        if (!--pending) { try { const result = apply(values); beforeCommit(tx); done(result); } catch (error) { fail(error); } }
    };
    if(withForest){
        const ledger=tx.objectStore('LocalMeta').get(forestLedgerId);
        ledger.onsuccess=()=>{values.ledger=ledger.result?.raw;consume()};
    }
    for (let index = 0; index < tables.length; index++) {
        const request = tx.objectStore(tables[index]).getAll();
        request.onsuccess = () => {
            values[names[index]] = request.result;
            consume();
        };
    }
}
function deletionReview(values, id) {
    const task = values.tasks.find(row=>row.id===id && row.state===0);
    invariant(task,'Task no longer exists','conflict');
    const dependents=values.subtasks.filter(row=>row.taskId===id);
    const childIds=new Set(dependents.map(row=>row.id));
    const linked=row=>row.taskId===id || childIds.has(row.subtaskId);
    const projectIds=new Set([task.projectId,...taskTagIds(task)]);
    const simple=trashMembers(task,values),complex=simple?null:complexTrashMembers(task,values);
    return {
        task,trashing:!!(simple||complex),complex:!!complex,history:!!(complex?.records.length||complex?.sessions.length),
        projects:values.projects.filter(row=>projectIds.has(row.id)).map(({id,type,state,name})=>({id,type,state,name})),
        children:dependents,records:values.records.filter(linked),schedules:values.schedules.filter(linked),
        // Clock ticks can update elapsed time in the same phase. Session switches,
        // phase changes and committed records do invalidate the confirmation.
        sessions:values.sessions.filter(linked).map(({sessionId,state,taskId,subtaskId})=>({sessionId,state,taskId,subtaskId})),
    };
}

function trashRestoreReview(values, ids,projectId) {
    const { invalidTasks, invalidChildren } = inspectTrashGroups(values);
    const ledger=readFocusTrashLedger(values.ledger),records=new Map(values.records.map(row=>[row.id,row]));
    const invalidGroups = new Set(invalidChildren.map(row => row.trashGroup));
    const tasks = new Map(values.tasks.map(row => [row.id, row]));
    const projects = new Map(values.projects.map(row => [row.id, row]));
    const children = new Map();
    const owned=inspectProjectTrash(values.projects,values.tasks).members;
    for (const child of values.subtasks) {
        const rows = children.get(child.taskId) ?? [];
        rows.push(child);
        children.set(child.taskId, rows);
    }
    const entries = ids.map(id => {
        const task = tasks.get(id);
        const original = projects.get(task?.projectId) ?? null;
        const members = children.get(id) ?? [];
        const tags = task ? taskTagIds(task).map(tag => projects.get(tag) ?? null) : [];
        const groupRecords=task?.trash?.version===4&&Array.isArray(task.trash.records)?task.trash.records.map(id=>records.get(id)):[];
        const reason = task?.state !== -1 ? 'gone' : !Object.hasOwn(task, 'trash') ? 'legacy' :
            !validTrashMarker(task.trash) || invalidTasks.has(task) || invalidGroups.has(task.trash.id) ||
            task.trash.version===4&&groupRecords.some(row=>!focusSettlementMatches(row,ledger))||
            !tags.every(tag => tag?.type === 3000 && tag.state === 0) ? 'unsupported' :
            owned.has(id)&&owned.get(id).id!==projectId?'list-owned':null;
        return { id, task: task ?? null, original, members, tags, records:groupRecords, reason };
    });
    const needsDestination = entries.some(entry => !entry.reason && !trashDestination(entry.original));
    // A fallback appends after active peers and any tasks returning to this list.
    // Keep the high-water marks in the review so a changed append position also
    // requires confirmation. The original-list path keeps its stored order.
    const destinations = needsDestination ? values.projects.filter(trashDestination) : [];
    const ends = new Map(destinations.map(row => [row.id, 0]));
    const originalIds = new Set(entries.filter(entry => !entry.reason && trashDestination(entry.original)).map(entry => entry.id));
    for (const task of values.tasks) if (ends.has(task.projectId) && (task.state === 0 || originalIds.has(task.id))) {
        ends.set(task.projectId, Math.max(ends.get(task.projectId), Number.isFinite(task.order) ? task.order : 0));
    }
    const focusRewards=ledger?focusEntitlementReview(entries.filter(entry=>!entry.reason).flatMap(entry=>entry.records),ledger,false):[];
    return { entries, needsDestination, destinations, ends: [...ends],focusRewards };
}

function projectRestoreReview(values,id){
    const row=values.projects.find(project=>project.id===id);
    invariant(isRecycledProject(row)&&!inspectProjectTrash(values.projects,values.tasks).invalid.has(row),
        'Project trash has changed','conflict');
    const marker=row.projectTrash;
    const tasks=trashRestoreReview(values,marker.tasks.map(item=>item.id),row.id);
    invariant(tasks.entries.every(item=>!item.reason),'A task belonging to this list cannot be restored','trash-unavailable');
    const parent=row.parentId?values.projects.find(item=>item.id===row.parentId&&item.state===0&&item.type===2000):null;
    const edges=row.type===2000?values.projects.filter(item=>marker.edges.includes(item.id)&&item.state!==-1&&!item.parentId):
        values.tasks.filter(item=>marker.edges.includes(item.id)&&(item.state!==-1||validTrashMarker(item.trash))&&!taskTagIds(item).includes(row.id));
    return {row,tasks,edges,parent:parent??null};
}

function trashDeletionInspection(values, id) {
    const task = values.tasks.find(row=>row.id===id && row.state===-1 && validTrashMarker(row.trash));
    invariant(task,'Task no longer available for inspection','conflict');
    const children = values.subtasks.filter(row=>row.taskId===id);
    const childIds = new Set([...task.trash.children,...children.map(row=>row.id)]);
    const references = row => row.taskId===id || childIds.has(row.subtaskId);
    const {invalidTasks,invalidChildren} = inspectTrashGroups(values);
    const groupValid = !invalidTasks.has(task) && !invalidChildren.some(row=>row.trashGroup===task.trash.id) &&
        !values.tasks.some(row=>row.id!==id && row.trash?.id===task.trash.id);
    return {
        name: String(task.name ?? ''),
        groupChildren: groupValid ? task.trash.children.length : null,
        olderChildren: children.filter(row=>row.state===-1 && !Object.hasOwn(row,'trashGroup')).length,
        focus: values.records.filter(references).length,
        schedules: values.schedules.filter(references).length,
        timers: values.sessions.filter(references).length,
        repeating: !!Number(task.rCycle || 0) || !!task.rId,
    };
}

const ordinaryTaskFields=new Set(['id','objType','creationDate','name','state','estimatePomoNum','actualPomoNum','pomodoroInterval',
    'projectId','deadline','isFinished','finishedDate','reminderDate','rCycle','rFirstDeadline','rUnit','rValue','rId','rStartDate',
    'rEndDate','reminders','remark','order','hasSubtask','isExpanded','priority','tags','sync','trash']);
const ordinaryChildFields=new Set(['id','objType','creationDate','name','state','estimatedPomoNum','taskId','isFinished','finishedDate','order','sync','trashGroup']);
const projectTrashFields=new Set(['id','objType','creationDate','state','name','order','color','isDefault','parentId','orderingRule','type','imageName','expanded','sync','projectTrash']);
function knownBody(row,fields,marker){
    return typeof row.id==='string'&&row.id.length>0&&row.id.length<=160&&Object.entries(row).every(([key,value])=>
        fields.has(key)&&(key===marker||value==null||typeof value==='string'||typeof value==='boolean'||Number.isFinite(value)));
}
function pendingPurgeReward(readLedger,ids,recordIds){
    try{
        const raw=readLedger?.();
        if(typeof raw!=='string'||raw.length>4*1024*1024)return null;
        const ledger=JSON.parse(raw);
        // Current v2 never allocates new legacy task rewards. Do not initiate
        // ledger migration or a cross-store update from a task deletion.
        if(ledger?.version!==2||!ledger.fields||!Array.isArray(ledger.pending)||ledger.pending.length>10000||
            !ledger.focus||typeof ledger.focus!=='object'||Array.isArray(ledger.focus))return null;
        if(ledger.pending.some(row=>!row||![0,1,2,3].includes(row.itemType)||typeof row.id!=='string'||
            !Number.isSafeInteger(row.powerValue)||row.powerValue<0))return null;
        if([...ids].some(id=>!recordIds.has(id)&&Object.hasOwn(ledger.focus,'id:'+id)))return null;
        const matching=ledger.pending.filter(row=>row.itemType===1&&ids.has(row.id)||
            row.itemType===0&&(recordIds.has(row.id)||ids.has(row.id)));
        const grams=matching.reduce((sum,row)=>sum+row.powerValue,0);
        return Number.isSafeInteger(grams)?{count:matching.length,grams}:null;
    }catch{return null}
}
function permanentDeletionReview(values,id,readLedger){
    const summary=trashDeletionInspection(values,id);
    const task=values.tasks.find(row=>row.id===id),children=values.subtasks.filter(row=>row.taskId===id);
    const ids=new Set([id,...children.map(row=>row.id),...task.trash.children]);
    const linked=row=>ids.has(row.taskId)||ids.has(row.subtaskId);
    const records=values.records.filter(linked),schedules=values.schedules.filter(linked),sessions=values.sessions.filter(linked);
    summary.focus=records.length;summary.schedules=schedules.length;summary.timers=sessions.length;
    const rewards=pendingPurgeReward(readLedger,ids,new Set(records.map(row=>row.id)));
    const projects=values.projects.filter(row=>row.id===task.projectId||taskTagIds(task).includes(row.id));
    const reason=summary.groupChildren===null||summary.olderChildren||summary.focus||summary.schedules||summary.timers||summary.repeating
        ?'relations':taskTagIds(task).length||Number(task.actualPomoNum||0)||Number(task.finishedDate||0)||
        task.objType!=='TASK'||typeof task.name!=='string'||!task.name.trim()||task.isFinished!==false||task.actualPomoNum!==0||task.finishedDate!==0||
        !knownBody(task,ordinaryTaskFields,'trash')||children.some(row=>!knownBody(row,ordinaryChildFields,'trashGroup')||row.objType!=='SUBTASK'||
            typeof row.name!=='string'||!row.name.trim()||row.isFinished!==false||row.finishedDate!==0)||
        values.tasks.some(row=>row.id!==id&&ids.has(row.rId))?'unsupported':
        rewards===null?'unverified-rewards':rewards.count?'pending-rewards':null;
    return {summary,task,children,projects,records,schedules,sessions,rewards,reason};
}

const permanentBatchLimit=50, permanentBatchMembersLimit=2000;
function checkedTrashSelection(selection){
    invariant(selection&&Array.isArray(selection.tasks)&&Array.isArray(selection.lists)&&
        selection.tasks.length+selection.lists.length>0&&selection.tasks.length+selection.lists.length<=permanentBatchLimit&&
        [selection.tasks,selection.lists].every(ids=>new Set(ids).size===ids.length&&ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=160)),
        'Invalid permanent deletion selection','conflict');
    return selection;
}
function permanentBatchReview(values,ids,readLedger){
    invariant(Array.isArray(ids)&&ids.length>0&&ids.length<=permanentBatchLimit&&
        ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=160)&&new Set(ids).size===ids.length,
        'Invalid permanent deletion selection','conflict');
    let ledger;try{ledger=readLedger?.()}catch{/* Unreadable ledger blocks each group. */}
    const entries=ids.map(id=>{
        const task=values.tasks.find(row=>row.id===id);
        if(task?.state!==-1||permanentTaskFence(task))return {id,name:'',reason:'gone'};
        if(!validTrashMarker(task.trash))return {id,name:String(task.name??''),reason:Object.hasOwn(task,'trash')?'unsupported':'legacy'};
        const review=permanentDeletionReview(values,id,()=>ledger);
        return {id,name:review.summary.name,reason:review.reason,review};
    });
    const children=entries.reduce((sum,entry)=>sum+(entry.review?.children.length??0),0);
    return {entries,children,overLimit:children>permanentBatchMembersLimit};
}

function emptyTrashReview(values,readLedger,selection){
    const lists=values.projects.filter(row=>row.state===-1&&!isProjectFence(row)&&(!selection||selection.lists.includes(row.id)));
    const selectedTasks=new Set([...(selection?.tasks??[]),...lists.filter(isRecycledProject).flatMap(row=>row.projectTrash.tasks.map(item=>item.id))]);
    const tasks=values.tasks.filter(row=>row.state===-1&&!permanentTaskFence(row)&&(!selection||selectedTasks.has(row.id)));
    const children=values.subtasks.filter(row=>row.state===-1&&!permanentChildFence(row)&&!isSubtaskFence(row)&&(!selection||selectedTasks.has(row.taskId)));
    const schedules=values.schedules.filter(row=>row.state===-1&&!isScheduleFence(row)&&!selection);
    const selectedRecords=new Set(tasks.filter(row=>validTrashMarker(row.trash)).flatMap(row=>row.trash.records??[]));
    const records=values.records.filter(row=>row.state===-1&&!isFocusFence(row)&&(!selection||selectedRecords.has(row.id)));
    const counts={tasks:tasks.length,subtasks:children.length,schedules:schedules.length,focus:records.length,lists:lists.length};
    const total=Object.values(counts).reduce((count,n)=>count+n,0);
    if(selection&&(lists.length!==selection.lists.length||tasks.length!==selectedTasks.size))return {counts,total,reason:'gone'};
    if(!total)return {counts,total,reason:'empty'};
    if(total>2000||tasks.length>permanentBatchLimit)return {counts,total,reason:'limit'};
    const ledger=readFocusTrashLedger(readLedger?.());
    if(!ledger)return {counts,total,reason:'unverified-rewards'};
    if(tasks.some(row=>!Object.hasOwn(row,'trash')))return {counts,total,reason:'legacy'};
    const invalid=inspectTrashGroups(values),projects=inspectProjectTrash(values.projects,values.tasks);
    if((!selection&&(invalid.invalidTasks.size||invalid.invalidChildren.length||invalid.invalidRecords.length||projects.invalid.size))||
        tasks.some(row=>invalid.invalidTasks.has(row)||projects.invalid.has(projects.members.get(row.id)))||
        invalid.invalidChildren.some(row=>children.includes(row))||invalid.invalidRecords.some(row=>records.includes(row))||
        lists.some(row=>projects.invalid.has(row))||
        lists.some(row=>!isRecycledProject(row)))return {counts,total,reason:'relations'};
    const groupIds=new Set(tasks.map(row=>row.trash.id));
    if(tasks.some(row=>!knownBody(row,ordinaryTaskFields,'trash'))||
        children.some(row=>groupIds.has(row.trashGroup)?!knownBody(row,ordinaryChildFields,'trashGroup'):!subtaskPurgeBody(row))||
        schedules.some(row=>!schedulePurgeAvailable(row))||records.some(row=>!focusPurgeBody(row))||
        lists.some(row=>!knownBody(row,projectTrashFields,'projectTrash')))return {counts,total,reason:'unsupported'};
    const taskIds=new Set(tasks.map(row=>row.id)),childIds=new Set(children.map(row=>row.id)),projectIds=new Set(lists.map(row=>row.id));
    const owners=selection?values.projects.filter(row=>isRecycledProject(row)&&!projectIds.has(row.id)&&
        row.projectTrash.tasks.some(item=>taskIds.has(item.id))):[];
    const recordIds=new Set(records.map(row=>row.id)),scheduleIds=new Set(schedules.map(row=>row.id));
    if(selection&&[...taskIds,...childIds].some(id=>Object.hasOwn(ledger.focus,'id:'+id)&&!values.records.some(row=>row.id===id)))
        return {counts,total,reason:'unverified-rewards'};
    if(ledger.pending.some(item=>item.itemType===0&&recordIds.has(item.id)||item.itemType===1&&(taskIds.has(item.id)||childIds.has(item.id))))
        return {counts,total,reason:'pending-rewards'};
    if(values.tasks.some(row=>!taskIds.has(row.id)&&(row.state!==-1||selection)&&(projectIds.has(row.projectId)||taskTagIds(row).some(id=>projectIds.has(id))))||
        values.projects.some(row=>!projectIds.has(row.id)&&(row.state!==-1||selection)&&projectIds.has(row.parentId))||
        values.sessions.some(row=>taskIds.has(row.taskId)||childIds.has(row.subtaskId)||projectIds.has(row.projectId)))
        return {counts,total,reason:'relations'};
    for(const row of records){
        if(!focusSettlementMatches(row,ledger)||row.focusTrash.entitlement?.kind==='unknown')return {counts,total,reason:'unverified-rewards'};
        if(values.sessions.some(session=>session.sessionId&&(row.sessionId===session.sessionId||row.id.startsWith(session.sessionId+':'))))
            return {counts,total,reason:'relations'};
    }
    const keptLists=new Set(values.projects.filter(trashDestination).map(row=>row.id));
    const tasksById=new Map(tasks.map(row=>[row.id,row]));
    const detach=[];
    for(const [table,rows,removed] of [['Pomodoro',values.records,recordIds],['Schedule',values.schedules,scheduleIds]])for(const row of rows){
        if(removed.has(row.id))continue;
        const task=taskIds.has(row.taskId),child=childIds.has(row.subtaskId),project=projectIds.has(row.projectId);
        if(!task&&!child&&!project)continue;
        if(selection&&row.state===-1&&(table==='Pomodoro'?!focusPurgeBody(row)||!focusSettlementMatches(row,ledger)||row.focusTrash.groupId:!schedulePurgeAvailable(row)))
            return {counts,total,reason:'relations'};
        const changes={};
        if(task)changes.taskId='';
        if(task||child)changes.subtaskId='';
        if(project)changes.projectId='';
        const original=task?tasksById.get(row.taskId).projectId:null;
        if(!row.projectId&&keptLists.has(original))changes.projectId=original;
        detach.push({table,row,changes});
    }
    const childFences=values.subtasks.filter(row=>isSubtaskFence(row)&&taskIds.has(row.taskId));
    if(selection&&childFences.some(child=>[values.records,values.schedules,values.sessions].some(rows=>rows.some(row=>row.subtaskId===child.id))))
        return {counts,total,reason:'relations'};
    if(total+detach.length+childFences.length+owners.length>2000)return {counts,total,reason:'limit'};
    return {counts,total,reason:null,tasks,children,childFences,lists,schedules,records,detach,owners,focusRewards:focusEntitlementReview(records,ledger,true),...(selection?{ledger:readLedger?.()}: {})};
}


function settleFocusTrash(state,rows,review){
    const byId=new Map(rows.map(row=>[row.id,row]));
    for(const entry of review){
        const row=byId.get(entry.id),key='id:'+entry.id;
        const entitlement=row.focusTrash.entitlement;
        state.focus[key]=entry.restored;
        if(entry.restored)state.pending.push({itemType:0,id:row.id,date:entitlement.date,powerValue:entry.restored});
        if(entry.forfeited){
            state.focusForfeited??={};
            state.focusForfeited[key]=(state.focusForfeited[key]||0)+entry.forfeited;
        }
    }
}

const taskFence=id=>({id,state:-1,trash:permanentTrashMarker()});
const groupChildFence=(id,taskId)=>({id,state:-1,taskId,trashGroup:permanentTrashMarker()});
const subtaskFence=(id,taskId)=>({id,state:-1,taskId,subtaskTrash:{version:2,permanent:true}});
const scheduleFence=id=>({id,state:-1,scheduleTrash:{version:2,permanent:true}});
const focusFence=id=>({id,state:-1,focusTrash:{version:2,permanent:true}});
const projectFence=id=>({id,state:-1,projectTrash:{version:2,permanent:true}});

export function createBusinessService({ data, core, now, randomUUID, settings, translate = value => value, onError, fault = () => {}, onTaskCompleted = () => {}, readPurgeLedger }) {
    const state = snapshotSource({ projects: [], tasks: [], subtasks: [], schedules: [], records: [], sessions: [] }, onError);
    let disposed = false, revision = 0, latestRefresh;
    const reportCache = new Map();
    let reportSnapshot, reportFromSnapshot;
    let searchIndex;
    const searchCache = new Map();
    const refresh = async () => {
        invariant(!disposed, 'Service disposed', 'disposed');
        const request = ++revision;
        latestRefresh = data.read(tables, (tx, done, fail) => collect(tx, done, fail, value => value)).then(value => {
            // A command awaiting refresh must see the published commit even
            // if a refresh triggered by another window superseded its read.
            if (request !== revision) return latestRefresh;
            reportCache.clear();
            searchIndex = undefined;
            searchCache.clear();
            state.publish({ ...value, projects: orderedProjects(value.projects) });
            const published = state.getSnapshot();
            if (reportSnapshot !== published) {
                reportSnapshot = undefined;
                reportFromSnapshot = undefined;
            }
            return published;
        });
        return latestRefresh;
    };
    const projectDefaults = () => ({ id: randomUUID(), objType: 'PROJECT', creationDate: now(), state: 0, name: '', order: 0,
        color: 'AEBDC3', isDefault: false, parentId: '', orderingRule: 3, type: 1000, imageName: '', expanded: true, sync: 0 });
    const taskDefaults = () => ({ id: randomUUID(), objType: 'TASK', creationDate: now(), name: '', state: 0,
        estimatePomoNum: 0, actualPomoNum: 0, pomodoroInterval: settings.getSnapshot().workInterval,
        projectId: '', deadline: 0, isFinished: false, finishedDate: 0, reminderDate: 0,
        rCycle: 0, rFirstDeadline: 0, rUnit: '', rValue: '', rId: '', rStartDate: 0, rEndDate: 0,
        reminders: '', remark: '', order: 0, hasSubtask: false, isExpanded: false, priority: 0, tags: '', sync: 0 });
    const subtaskDefaults = () => ({ id: randomUUID(), objType: 'SUBTASK', creationDate: now(), name: '', state: 0,
        estimatedPomoNum: 0, taskId: '', isFinished: false, finishedDate: 0, order: 0, sync: 0 });
    const command = async (request, committed) => {
        invariant(!disposed, 'Service disposed', 'disposed'); let input = structuredClone(request);
        const batch = input.type === 'batch' ? input.commands : null;
        if (batch) invariant(Array.isArray(batch) && batch.length > 0 && batch.length <= 2000 && batch.every(item => ['updateTask','addSubtask','updateSubtask','removeSubtask','updateProject','removeProject'].includes(item.type)), 'Invalid atomic command batch');
        const deletingProjects=new Set(batch?.filter(item=>item.type==='removeProject').map(item=>item.id));
        const write=['confirmPermanentTaskDeletion','confirmPermanentTaskBatch','purgeSchedules','restoreFocusRecords','purgeFocusRecords',
            'purgeSubtasks','confirmEmptyTrash'].includes(request.type)?data.writePermanentTrash:data.write;
        const withForest=['removeRecord','restoreFocusRecords','purgeFocusRecords','confirmEmptyTrash',
            'confirmTaskDeletion','removeTask','confirmTrashRestore','removeProject','restoreProjectTrash'].includes(request.type)||
            batch?.some(item=>item.type==='removeProject');
        let forestWrite;
        const result = await write(tables, (tx, done, fail) => collect(tx, value=>done(value,forestWrite), fail, values => {
            const find = (name, id) => { const row = values[name].find(row => row.id === id && row.state !== -1); invariant(row, 'Record no longer exists', 'conflict'); return row; };
            const put = (table, row) => { tx.objectStore(table).put(row); const list = values[names[tables.indexOf(table)]]; const index = list.findIndex(item => item.id === row.id); if (index >= 0) list[index] = row; else list.push(row); return row; };
            const update = (table, row, changes) => put(table, { ...row, ...changes, id: row.id, sync: 0 });
            const writeLedger=state=>{
                const raw=JSON.stringify(state);
                inspectForest({[forestStorageKey]:raw},{Task:values.tasks,Subtask:values.subtasks,Pomodoro:values.records});
                tx.objectStore('LocalMeta').put({id:forestLedgerId,raw});forestWrite=raw;values.ledger=raw;
            };
            const eraseTaskGroup = review => {
                for(const child of review.children){
                    const fence=groupChildFence(child.id,review.task.id);
                    invariant(permanentChildFence(fence),'Invalid permanent subtask fence');
                    put('Subtask',fence);
                }
                const fence=taskFence(review.task.id);
                invariant(permanentTaskFence(fence),'Invalid permanent task fence');
                return put('Task',fence);
            };
            const check = row => {
                if (input.expected) invariant(Object.entries(input.expected).every(([key, value]) => JSON.stringify(row[key]) === JSON.stringify(value)), 'Record changed; refresh and retry', 'conflict');
            };
            const detach = predicate => {
                const session = values.sessions.find(row => row.id === 'active');
                if (session && predicate(session)) {
                    const result = core.reduce(session, { type: 'detach', expectedSession: session.sessionId }, now());
                    invariant(result.session.state !== 'recovery', translate('请先处理待确认的中断时间。'), 'conflict');
                    for (const row of result.records) tx.objectStore('Pomodoro').add(row);
                    tx.objectStore('TimerSession').put(result.session);
                    values.records.push(...result.records); values.sessions = [result.session];
                }
            };
            const spawnRepetition = task => {
                let next;
                    const deadline = repetitionDeadline(task, now());
                    next = { ...taskDefaults(), ...Object.fromEntries(['name','estimatePomoNum','projectId','rCycle','rFirstDeadline','rUnit','rValue','tags','remark','priority','pomodoroInterval'].map(key => [key, task[key]])),
                        deadline, rId: task.rId || randomUUID() };
                    if (task.reminderDate) next.reminderDate = task.reminderDate + new Date(deadline).setHours(23,59,59,999) - new Date(task.deadline).setHours(23,59,59,999);
                    const peers = values.tasks.filter(row => row.projectId === task.projectId && row.state === 0 && !row.isFinished);
                    if (peers.length) next.order = peers.reduce((minimum, task) => Math.min(minimum, task.order), Infinity) - 10000;
                    tx.objectStore('Task').add(next);
                    for (const child of values.subtasks.filter(child => child.taskId === task.id && child.state === 0)) tx.objectStore('Subtask').add({ ...subtaskDefaults(), name: child.name, order: child.order, taskId: next.id });
                return next;
            };
            const trashTask = task => {
                const group = trashMembers(task, values);
                invariant(group, 'Task has history or unsupported relationships', 'trash-unavailable');
                const {children,version}=group;
                const marker = { version, id: randomUUID(), deletedAt: now(), children: children.map(child => child.id) };
                invariant(validTrashMarker(marker), 'Invalid deletion marker');
                for (const child of children) update('Subtask', child, { state: -1, trashGroup: marker.id });
                return update('Task', task, { state: -1, trash: marker });
            };
            const trashComplexTask=(task,preserveHistory)=>{
                const before=complexTrashMembers(task,values);
                invariant(before,'Task relationships cannot be recycled safely','trash-unavailable');
                const childIds=new Set(before.children.map(child=>child.id));
                detach(session=>session.taskId===task.id||childIds.has(session.subtaskId));
                const group=complexTrashMembers(task,values);
                invariant(group&&!group.sessions.length,'Task relationships changed during deletion','trash-unavailable');
                const records=preserveHistory?[]:group.records;
                const marker={version:4,id:randomUUID(),deletedAt:now(),children:group.children.map(row=>row.id),records:records.map(row=>row.id)};
                invariant(validTrashMarker(marker),'Invalid linked deletion group');
                let ledger;
                if(records.length){
                    ledger=readForestState(values.ledger,true);
                    if(ledger.version===1)reconcileForest(ledger,now(),{Task:values.tasks,Pomodoro:[...values.records]});
                }
                for(const row of records){
                    const common={deletedAt:marker.deletedAt,previousState:row.state??null,groupId:marker.id};
                    const focusTrash=row.emergencyHistory===true?{...common,version:1}:{...common,version:3,entitlement:pauseFocusReward(ledger,row)};
                    const next={...row,state:-1,focusTrash};
                    invariant(isRecycledFocus(next),'Invalid linked focus record','trash-unavailable');
                    update('Pomodoro',row,next);
                }
                for(const child of group.children)update('Subtask',child,{state:-1,trashGroup:marker.id});
                const deleted=update('Task',task,{state:-1,trash:marker});
                invariant(!inspectTrashGroups(values).invalidTasks.has(deleted),'Linked deletion group failed verification','trash-unavailable');
                if(ledger)writeLedger(ledger);
                return deleted;
            };
            const restoreFocusRow=row=>{
                const {focusTrash,...restored}=row;
                if(focusTrash.previousState===null)delete restored.state;
                else restored.state=focusTrash.previousState;
                return put('Pomodoro',restored);
            };
            const restoreTrash = (task, destination, members, destinationOrder) => {
                const ids = new Set(task.trash.children);
                for (const child of members) if (child.taskId === task.id && ids.has(child.id)) {
                    const { trashGroup, ...restored } = child;
                    update('Subtask', restored, { state: 0 });
                }
                const { trash, ...restored } = task;
                const order = destinationOrder === undefined ? {} : { order: destinationOrder };
                return update('Task', restored, { ...order, state: 0, projectId: destination.id });
            };
            const removeTask = (task, preserveHistory = false) => {
                detach(session => session.taskId === task.id);
                update('Task', task, { state: -1 });
                for (const row of values.subtasks.filter(row => row.taskId === task.id && row.state === 0)) update('Subtask', row, { state: -1 });
                if (!preserveHistory) for (const row of values.records.filter(row => row.taskId === task.id && row.state !== -1)) update('Pomodoro', row, { state: -1 });
                return { ...task, state: -1, sync: 0 };
            };
            const assertOutsideTrash = row => invariant(
                !values.tasks.some(task => task.id === row.taskId && Object.hasOwn(task, 'trash')) &&
                !values.subtasks.some(child => child.id === row.subtaskId && (Object.hasOwn(child, 'trashGroup')||isSubtaskFence(child))) &&
                !values.projects.some(project=>project.id===row.projectId&&isProjectFence(project)),
                'Cannot attach history to a task in Trash', 'trash-unavailable');
            const title = row => invariant(typeof row.name === 'string' && row.name.trim() && row.name.length <= 1000, 'Name must contain 1–1000 characters');
            const apply = request => { input = request; switch (input.type) {
            case 'addProject': {
                const row = { ...projectDefaults(), ...input.values }; title(row);
                invariant([1000, 2000, 3000].includes(row.type), 'Unsupported project type');
                tx.objectStore('Project').add(row); return row;
            }
            case 'updateProject': {
                const row = find('projects', input.id); check(row);
                if (input.orderContext) for (const previous of input.orderContext) {
                    const peer = find('projects', previous.id);
                    invariant(['order', 'parentId', 'state'].every(key => peer[key] === previous[key]), 'List order changed', 'conflict');
                }
                const changes = input.changes || {}; if ('name' in changes) title(changes);
                if (changes.parentId) {
                    invariant(row.type !== 2000 && changes.parentId !== row.id && find('projects', changes.parentId).type === 2000, 'Invalid folder parent');
                }
                return update('Project', row, changes);
            }
            case 'removeProject': {
                const row = find('projects', input.id); check(row); invariant(row.type < 4000, 'Preset views cannot be deleted');
                const tasks=[],edges=[];
                if (row.type === 1000) for (const task of values.tasks.filter(task => task.projectId === row.id && task.state === 0)) {
                    const deleted=trashMembers(task,values)?trashTask(task):trashComplexTask(task,false);
                    tasks.push({id:deleted.id,groupId:deleted.trash.id});
                }
                if (row.type === 2000) for (const child of values.projects.filter(child => child.parentId === row.id && child.state !== -1&&!deletingProjects.has(child.id))) {
                    edges.push(child.id);update('Project', child, { parentId: '' });
                }
                if (row.type === 3000) for (const task of values.tasks.filter(task => (task.state !== -1 || validTrashMarker(task.trash)) && taskTagIds(task).includes(row.id))) {
                    edges.push(task.id);
                    update('Task', task, { tags: String(task.tags || '').split(',').filter(id => id && id.trim() !== row.id).join(',') });
                }
                const projectTrash={version:1,id:randomUUID(),deletedAt:now(),previousState:row.state,tasks,edges};
                const next={...row,state:-1,projectTrash};
                invariant(isRecycledProject(next),'Project deletion group cannot be verified','trash-unavailable');
                return update('Project',row,next);
            }
            case 'restoreProjectTrash': {
                const reviewed=projectRestoreReview(values,input.id);
                invariant(sameValue(reviewed,input.review),'List or related data changed; review restoration again','conflict');
                const {projectTrash,...body}=reviewed.row;
                const project=update('Project',body,{state:projectTrash.previousState,parentId:reviewed.parent?.id??''});
                for(const entry of reviewed.tasks.entries)restoreTrash(entry.task,project,entry.members);
                for(const row of reviewed.edges){
                    if(project.type===2000)update('Project',row,{parentId:project.id});
                    else update('Task',row,{tags:[...taskTagIds(row),project.id].join(',')});
                }
                const records=reviewed.tasks.entries.flatMap(entry=>entry.records);
                for(const row of records)restoreFocusRow(row);
                if(reviewed.tasks.focusRewards.length){
                    const ledger=readForestState(values.ledger,true);
                    settleFocusTrash(ledger,records,reviewed.tasks.focusRewards);writeLedger(ledger);
                }
                return project;
            }
            case 'setProjectHidden': {
                const row = find('projects', input.id); check(row); const state = input.hidden ? 1 : 0;
                for (const task of values.tasks.filter(task => row.id !== trashProjectId && task.projectId === row.id && task.state === (input.hidden ? 0 : 1))) {
                    detach(session => session.taskId === task.id); update('Task', task, { state });
                    for (const child of values.subtasks.filter(child => child.taskId === task.id && child.state === (input.hidden ? 0 : 1))) update('Subtask', child, { state });
                }
                return update('Project', row, { state });
            }
            case 'reorderProjects': {
                const rows = input.snapshot.map(expected => { const row = find('projects', expected.id); invariant(row.order === expected.order, 'List order changed', 'conflict'); return row; });
                const slots = rows.map(row => row.order).sort((a, b) => a - b);
                invariant(slots.every((order, index) => Number.isFinite(order) && (!index || order !== slots[index - 1])), 'Invalid order slots');
                const from = rows.findIndex(row => row.id === input.from), to = rows.findIndex(row => row.id === input.to);
                invariant(from >= 0 && to >= 0, 'Unknown list in reorder'); rows.splice(to, 0, rows.splice(from, 1)[0]);
                return rows.map((row, index) => put('Project', { ...row, order: slots[index] }));
            }
            case 'restoreProjectOrder': {
                const defaults = new Map(data.defaultProjects().map(row => [row.id, row]));
                return values.projects.filter(row => defaults.get(row.id)?.type === row.type).map(row => put('Project', { ...row, order: defaults.get(row.id).order }));
            }
            case 'reorderTasks': {
                const rows = input.snapshot.map(previous => {
                    const row = find('tasks', previous.id);
                    invariant(row.state === 0 && !row.isFinished && ['order', 'projectId', 'deadline', 'priority', 'tags'].every(key => row[key] === previous[key]),
                        'Task order changed', 'conflict');
                    return row;
                });
                const source = rows.find(row => row.id === input.from);
                const project = source && values.projects.find(row => row.id === source.projectId && row.state === 0);
                invariant(project && [1000, 7005].includes(project.type) && rows.every(row => row.projectId === project.id),
                    'Task order must stay within an active list', 'conflict');
                return taskMoveOrders(rows, input.from, input.to, input.after)
                    .map(({ id, order }) => update('Task', find('tasks', id), { order }));
            }
            case 'trashTask': {
                const task = find('tasks', input.id); check(task);
                return trashTask(task);
            }
            case 'confirmTaskDeletion': {
                const reviewed = deletionReview(values,input.id);
                invariant(sameValue(reviewed,input.review),'Task or related data changed; review deletion again','conflict');
                if (reviewed.trashing&&!reviewed.complex) return trashTask(reviewed.task);
                const row=reviewed.task;
                if(input.repeat==='current'&&row.rCycle&&!row.isFinished)spawnRepetition(row);
                return reviewed.complex?trashComplexTask(row,input.preserveHistory===true):removeTask(row);
            }
            case 'confirmPermanentTaskDeletion':
            case 'confirmPermanentTaskBatch': {
                const batch=input.type==='confirmPermanentTaskBatch';
                const reviewed=batch?permanentBatchReview(values,input.ids,readPurgeLedger):permanentDeletionReview(values,input.id,readPurgeLedger);
                invariant(sameValue(reviewed,input.review),'Task, related data or reward state changed; review permanent deletion again','conflict');
                const reviews=batch?reviewed.entries.map(entry=>entry.review):[reviewed];
                invariant((!batch||!reviewed.overLimit)&&reviews.every(review=>review&&!review.reason),
                    'Permanent deletion is unavailable for this selection','trash-unavailable');
                // Validate every group before the first write. All fences share
                // this one protected transaction, never independent commands.
                const erased=reviews.map(eraseTaskGroup);
                return batch?erased:erased[0];
            }
            case 'confirmEmptyTrash': {
                const review=emptyTrashReview(values,input.selection?()=>values.ledger:readPurgeLedger,input.selection&&checkedTrashSelection(input.selection));
                invariant(sameValue(review,input.review),'Trash or reward state changed; review emptying again','conflict');
                invariant(!review.reason,'Trash contains items that cannot be permanently deleted','trash-unavailable');
                const tasks=new Set(review.tasks.map(row=>row.id));
                for(const row of review.tasks)put('Task',taskFence(row.id));
                for(const row of [...review.children,...review.childFences])put('Subtask',tasks.has(row.taskId)?
                    groupChildFence(row.id,row.taskId):subtaskFence(row.id,row.taskId));
                for(const row of review.lists)put('Project',projectFence(row.id));
                for(const row of review.owners)update('Project',row,{projectTrash:{...row.projectTrash,tasks:row.projectTrash.tasks.filter(item=>!tasks.has(item.id))}});
                for(const row of review.schedules)put('Schedule',scheduleFence(row.id));
                for(const row of review.records)put('Pomodoro',focusFence(row.id));
                for(const {table,row,changes} of review.detach)update(table,row,changes);
                if(review.focusRewards.length){
                    const ledger=readForestState(values.ledger,true);
                    settleFocusTrash(ledger,review.records,review.focusRewards);writeLedger(ledger);
                }
                return review.total;
            }
            case 'restoreTask': {
                const task = values.tasks.find(row => row.id === input.id && row.state === -1);
                invariant(task && validTrashMarker(task.trash), 'No verified deletion group', 'conflict');
                invariant(task.trash.version!==4,'Review linked records and reward restoration first','conflict');
                invariant(!inspectProjectTrash(values.projects,values.tasks).members.has(task.id),'Restore the task through its list','conflict');
                check(task);
                invariant(!inspectTrashGroups(values).invalidTasks.has(task), 'Deletion group has changed', 'trash-unavailable');
                invariant(activeTaskTags(task,values.projects),'A tag is no longer available','conflict');
                const destination = values.projects.find(row => row.id === (input.projectId ?? task.projectId));
                invariant(trashDestination(destination), 'Select an active list', 'conflict');
                return restoreTrash(task, destination, values.subtasks);
            }
            case 'confirmTrashRestore': {
                const review = trashRestoreReview(values, input.ids);
                invariant(sameValue(review, input.review), 'Tasks, lists or related data changed; review restoration again', 'conflict');
                invariant(!review.entries.some(entry => entry.reason) || input.acceptExcluded === true, 'Confirm excluded tasks');
                const entries = review.entries.filter(entry => !entry.reason);
                invariant(entries.length, 'No verified deletion groups', 'conflict');
                const fallback = review.destinations.find(row => row.id === input.fallback);
                invariant(!review.needsDestination || fallback, 'Select an active list', 'conflict');
                const transfer = new Map();
                if (fallback) {
                    let end = new Map(review.ends).get(fallback.id);
                    const moving = orderedTasks(entries.filter(entry => !trashDestination(entry.original)).map(entry => entry.task));
                    for (const task of moving) {
                        const order = end + Math.max(10000, Math.abs(end) * Number.EPSILON);
                        invariant(Number.isFinite(order) && order > end, 'No available task order', 'conflict');
                        transfer.set(task.id, order);
                        end = order;
                    }
                }
                const restored=entries.map(entry => transfer.has(entry.id)
                    ? restoreTrash(entry.task, fallback, entry.members, transfer.get(entry.id))
                    : restoreTrash(entry.task, entry.original, entry.members));
                const records=entries.flatMap(entry=>entry.records);
                for(const row of records)restoreFocusRow(row);
                if(review.focusRewards.length){
                    const ledger=readForestState(values.ledger,true);
                    settleFocusTrash(ledger,records,review.focusRewards);writeLedger(ledger);
                }
                return restored;
            }
            case 'dropTaskOnSidebar': {
                const row = find('tasks', input.id); check(row);
                const project = find('projects', input.projectId);
                const changes = sidebarTaskChanges(row, project, now());
                invariant(row.state === 0 && !row.isFinished && changes, 'Task cannot be dropped here', 'conflict');
                return Object.keys(changes).length ? update('Task', row, changes) : row;
            }
            case 'addTask': {
                const row = { ...taskDefaults(), ...input.values }; title(row);
                if (input.folderId !== undefined) {
                    const folder = values.projects.find(project => project.id === input.folderId && project.state === 0 && project.type === 2000);
                    if (!folder || !folderProjects(values.projects, folder.id).some(project => project.id === row.projectId)) {
                        row.projectId = values.projects.find(project => project.type === 7005 && project.state === 0)?.id || '';
                    }
                }
                invariant(!row.projectId || [1000, 7005].includes(find('projects', row.projectId).type), 'Invalid task project');
                invariant(!taskTagIds(row).some(id=>values.projects.some(project=>project.id===id&&isProjectFence(project))),'Tag was permanently deleted','trash-unavailable');
                tx.objectStore('Task').add(row); return row;
            }
            case 'updateTask': {
                const row = find('tasks', input.id); check(row); const changes = input.changes || {};
                if ('name' in changes) title(changes);
                if (changes.projectId) invariant([1000, 7005].includes(find('projects', changes.projectId).type), 'Invalid task project');
                if(Object.hasOwn(changes,'tags'))invariant(!taskTagIds(changes).some(id=>values.projects.some(project=>project.id===id&&isProjectFence(project))),
                    'Tag was permanently deleted','trash-unavailable');
                return update('Task', row, changes);
            }
            case 'removeTask': {
                const row=find('tasks',input.id);check(row);
                if(input.repeat==='current'&&row.rCycle&&!row.isFinished)spawnRepetition(row);
                if(!trashMembers(row,values)&&complexTrashMembers(row,values))return trashComplexTask(row,input.preserveHistory===true);
                return removeTask(row,!!input.preserveHistory);
            }
            case 'completeTask': {
                const row = find('tasks', input.id); check(row); let next = null;
                invariant(!row.isFinished, 'Task already completed', 'conflict');
                detach(session => session.taskId === row.id);
                if (row.rCycle) {
                    next = spawnRepetition(row);
                }
                const finished = update('Task', row, { isFinished: true, finishedDate: now(), rCycle: 0, rUnit: '', rValue: '', rFirstDeadline: 0 });
                return { finishedTask: finished, newTask: next };
            }
            case 'uncompleteTask': { const row = find('tasks', input.id); check(row); return update('Task', row, { isFinished: false, finishedDate: 0 }); }
            case 'addSubtask': {
                invariant(!Object.hasOwn(input.values||{},'subtaskTrash'),'Reserved subtask trash marker');
                const row = { ...subtaskDefaults(), ...input.values }; title(row); find('tasks', row.taskId);
                tx.objectStore('Subtask').add(row); return row;
            }
            case 'updateSubtask': case 'toggleSubtask': case 'removeSubtask': {
                const row = find('subtasks', input.id); check(row);
                invariant(!Object.hasOwn(row,'subtaskTrash')&&!Object.hasOwn(input.changes||{},'subtaskTrash'),'Reserved subtask trash marker');
                const changes = input.type === 'toggleSubtask' ? { isFinished: !row.isFinished, finishedDate: row.isFinished ? 0 : now() }
                    : input.type === 'removeSubtask' ? { state: -1, subtaskTrash:{version:1,deletedAt:now(),previousState:row.state} } : input.changes || {};
                if(input.type==='removeSubtask')invariant(isRecycledSubtask({...row,...changes}),'Invalid subtask trash marker');
                if ('name' in changes) title(changes);
                if(Object.hasOwn(changes,'taskId'))find('tasks',changes.taskId);
                if (input.type === 'removeSubtask' || changes.isFinished === true) detach(session => session.subtaskId === row.id);
                return update('Subtask', row, changes);
            }
            case 'restoreSubtasks': case 'purgeSubtasks': {
                const purge=input.type==='purgeSubtasks',selection=input.rows;
                invariant(Array.isArray(selection)&&selection.length>0&&selection.length<=2000&&new Set(selection.map(row=>row.id)).size===selection.length,'Invalid subtask selection','conflict');
                const byId=new Map(values.subtasks.map(row=>[row.id,row]));
                const {canRestore,canPurge}=subtaskTrashAvailability(values);
                const rows=selection.map(expected=>{
                    const row=byId.get(expected.id);
                    invariant(isRecycledSubtask(row)&&sameValue(row,expected),'Subtask trash changed','conflict');
                    invariant(purge?canPurge(row):canRestore(row),'Subtask trash operation unavailable','trash-unavailable');
                    return row;
                });
                if(purge){
                    const rewards=pendingPurgeReward(readPurgeLedger,new Set(rows.map(row=>row.id)),new Set());
                    invariant(rewards&&rewards.count===0,'Subtask reward state could not be verified','trash-unavailable');
                    return rows.map(row=>{
                        const fence=subtaskFence(row.id,row.taskId);
                        invariant(isSubtaskFence(fence),'Invalid subtask fence');
                        return put('Subtask',fence);
                    });
                }
                for(const id of new Set(rows.map(row=>row.taskId))){
                    const task=values.tasks.find(row=>row.id===id);
                    if(!task.hasSubtask)update('Task',task,{hasSubtask:true});
                }
                return rows.map(row=>{
                    const {subtaskTrash,...restored}=row;
                    return put('Subtask',{...restored,state:subtaskTrash.previousState});
                });
            }
            case 'addSchedule': {
                invariant(!Object.hasOwn(input.values||{},'scheduleTrash'),'Reserved schedule trash marker');
                const row = { id: randomUUID(), objType: 'SCHEDULE', creationDate: now(), state: 0, isAllDay: false, subtaskId: '', taskId: '', sync: 0, ...input.values };
                invariant(Number.isFinite(row.endDate) && row.interval >= 60 && row.interval <= 28800, 'Invalid schedule');
                assertOutsideTrash(row);
                tx.objectStore('Schedule').add(row); return row;
            }
            case 'updateSchedule': case 'removeSchedule': {
                const row = find('schedules', input.id); check(row);
                invariant(!Object.hasOwn(row,'scheduleTrash')&&!Object.hasOwn(input.changes||{},'scheduleTrash'),'Reserved schedule trash marker');
                const deleting=input.type==='removeSchedule';
                const next = { ...row, ...(deleting ? { state: -1 } : input.changes) };
                invariant(Number.isFinite(next.endDate) && next.interval >= 60 && next.interval <= 28800, 'Invalid schedule');
                if(deleting&&[0,1].includes(row.state)){
                    next.scheduleTrash={version:1,deletedAt:now(),previousState:row.state};
                    invariant(isRecycledSchedule(next),'Invalid schedule trash marker');
                }
                if(input.type==='updateSchedule')assertOutsideTrash(next);
                return update('Schedule', row, next);
            }
            case 'restoreSchedules': case 'purgeSchedules': {
                const purge=input.type==='purgeSchedules',selection=input.rows;
                invariant(Array.isArray(selection)&&selection.length>0&&new Set(selection.map(row=>row.id)).size===selection.length,'Invalid schedule selection','conflict');
                const rows=selection.map(expected=>{
                    const row=values.schedules.find(item=>item.id===expected.id);
                    invariant(isRecycledSchedule(row)&&sameValue(row,expected),'Schedule trash changed','conflict');
                    invariant(purge?schedulePurgeAvailable(row):scheduleRestoreAvailable(row,values),'Schedule trash operation unavailable','trash-unavailable');
                    return row;
                });
                return rows.map(row=>{
                    if(purge){
                        const fence=scheduleFence(row.id);
                        invariant(isScheduleFence(fence),'Invalid schedule fence');
                        return put('Schedule',fence);
                    }
                    const {scheduleTrash,...restored}=row;
                    return update('Schedule',restored,{state:scheduleTrash.previousState});
                });
            }
            case 'addRecord': case 'updateRecord': case 'removeRecord': {
                invariant(!Object.hasOwn(input.values||{},'emergencyHistory')&&!Object.hasOwn(input.changes||{},'emergencyHistory'),
                    'Emergency history reward exclusion cannot be edited');
                invariant(!Object.hasOwn(input.values||{},'focusTrash')&&!Object.hasOwn(input.changes||{},'focusTrash'),'Reserved focus trash marker');
                const row = input.type === 'addRecord' ? { id: randomUUID(), objType: 'POMODORO', creationDate: now(), state: 0,
                    endDate: now(), isManual: true, subtaskId: '', taskId: '', sync: 0, ...input.values } : find('records', input.id);
                check(row);
                invariant(!Object.hasOwn(row,'focusTrash'),'Reserved focus trash marker');
                const next = { ...row, ...(input.type === 'removeRecord' ? { state: -1 } : input.changes || {}) };
                invariant(visibleRecord({ ...next, state: 0 }) && next.interval <= 28800 && next.pomodoroInterval > 0 && next.pomodoroInterval <= 28800, 'Invalid focus record');
                if(input.type==='removeRecord'){
                    invariant(row.state===undefined||[0,1].includes(row.state),'Unsupported focus state');
                    if(row.emergencyHistory===true)next.focusTrash={version:1,deletedAt:now(),previousState:row.state??null};
                    else {
                        const ledger=readForestState(values.ledger,true);
                        if(ledger.version===1)reconcileForest(ledger,now(),{Task:values.tasks,Pomodoro:[...values.records]});
                        next.focusTrash={version:3,deletedAt:now(),previousState:row.state??null,entitlement:pauseFocusReward(ledger,row)};
                        invariant(isRecycledFocus(next),'Invalid focus trash marker');
                        update('Pomodoro',row,next);writeLedger(ledger);return next;
                    }
                    invariant(isRecycledFocus(next),'Invalid focus trash marker');
                }
                if (input.type !== 'removeRecord') assertOutsideTrash(next);
                if (input.type === 'addRecord') tx.objectStore('Pomodoro').add(next); else update('Pomodoro', row, next);
                return next;
            }
            case 'restoreFocusRecords': case 'purgeFocusRecords': {
                const purge=input.type==='purgeFocusRecords',selection=input.rows;
                invariant(Array.isArray(selection)&&selection.length>0&&selection.length<=2000&&new Set(selection.map(row=>row.id)).size===selection.length,'Invalid focus selection','conflict');
                const ledger=readFocusTrashLedger(readPurgeLedger?.());
                const rows=selection.map(expected=>{
                    const row=values.records.find(item=>item.id===expected.id);
                    invariant(isRecycledFocus(row)&&sameValue(row,expected),'Focus trash changed','conflict');
                    invariant(!focusTrashReason(row,values,ledger,purge),'Focus trash operation unavailable','trash-unavailable');
                    return row;
                });
                const rewardReview=focusEntitlementReview(rows,ledger,purge);
                invariant(rows.every(row=>row.focusTrash.version===1)||sameValue(rewardReview,input.rewardReview),
                    'Focus reward allocation changed; review again','conflict');
                const restored=rows.map(row=>{
                    if(purge){
                        const fence=focusFence(row.id);
                        invariant(isFocusFence(fence),'Invalid focus fence');
                        return put('Pomodoro',fence);
                    }
                    return restoreFocusRow(row);
                });
                if(rewardReview.length){
                    const state=readForestState(values.ledger,true);
                    settleFocusTrash(state,rows,rewardReview);writeLedger(state);
                }
                return restored;
            }
            default: invariant(false, 'Unknown business command');
            }}; return batch ? batch.map(apply) : apply(input);
        }, tx => fault('business-commit', { transaction: tx }),withForest));
        if(forestWrite)try{await data.publishForestLedger()}catch(error){onError?.(error)}
        try { committed?.(result); } catch (error) { onError?.(error); }
        if (request.type === 'completeTask') {
            try { onTaskCompleted(); } catch (error) { onError?.(error); }
        }
        await refresh(); data.changed('timer'); return result;
    };
    return Object.freeze({
        async prepareTaskDeletion(id) {
            const review=immutable(await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>deletionReview(values,id))));
            return Object.freeze({
                name:review.task.name,
                trashing:review.trashing,
                repeating:!!review.task.rCycle&&!review.task.isFinished,
                history:review.history,
                confirm:(repeat,preserveHistory)=>command({type:'confirmTaskDeletion',id,review,repeat,preserveHistory}),
            });
        },
        async inspectTrashDeletion(id) {
            return immutable(await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>trashDeletionInspection(values,id))));
        },
        async preparePermanentDeletion(id) {
            const review=immutable(await data.themeStorageOperation(async guard=>{
                const result=await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>permanentDeletionReview(values,id,readPurgeLedger)));
                guard();return result;
            },{inspect:true,resourcePreparation:true}));
            const original=review.projects.find(row=>row.id===review.task.projectId);
            return Object.freeze({...review.summary,originalList:original??null,reason:review.reason,
                pendingSunlight:review.rewards?.grams??null,
                ...(!review.reason?{confirm:()=>command({type:'confirmPermanentTaskDeletion',id,review})}:{})});
        },
        async preparePermanentBatchDeletion(selection) {
            const ids=Array.isArray(selection)?[...selection]:[];
            // Bound inputs before any database collection.
            invariant(ids.length>0&&ids.length<=permanentBatchLimit&&new Set(ids).size===ids.length&&
                ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=160),'Invalid permanent deletion selection','conflict');
            const review=immutable(await data.themeStorageOperation(async guard=>{
                const result=await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>permanentBatchReview(values,ids,readPurgeLedger)));
                guard();return result;
            },{inspect:true,resourcePreparation:true}));
            return Object.freeze({entries:Object.freeze(review.entries.map(entry=>Object.freeze({
                id:entry.id,name:entry.name,reason:entry.reason,
                groupChildren:entry.review?.summary.groupChildren??null,
                originalList:entry.review?.projects.find(row=>row.id===entry.review.task.projectId)??null,
                pendingSunlight:entry.review?.rewards?.grams??null,
            }))),children:review.children,overLimit:review.overLimit,
                ...(!review.overLimit&&review.entries.every(entry=>!entry.reason)?{
                    confirm:()=>command({type:'confirmPermanentTaskBatch',ids,review})
                }:{})});
        },
        async prepareTrashRestore(selection) {
            invariant(selection.length && new Set(selection).size === selection.length &&
                selection.every(id => typeof id === 'string' && id), 'Invalid restore selection');
            const ids = [...selection];
            const review = immutable(await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>trashRestoreReview(values,ids),undefined,true)));
            return Object.freeze({
                entries: Object.freeze(review.entries.map(({id,task,reason,original}) => Object.freeze({
                    id, name: String(task?.name ?? ''), reason, original: trashDestination(original) ? original : null,
                }))),
                destinations: Object.freeze(orderedProjects(review.destinations)),
                needsDestination: review.needsDestination,
                focusRewards:review.focusRewards.map(item=>({...item,endDate:review.entries.flatMap(entry=>entry.records).find(row=>row.id===item.id).endDate})),
                confirm: (fallback, acceptExcluded) => command({type:'confirmTrashRestore',ids,review,fallback,acceptExcluded}),
            });
        },
        async prepareProjectTrashRestore(id){
            const review=immutable(await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>projectRestoreReview(values,id),undefined,true)));
            return Object.freeze({name:String(review.row.name??''),tasks:review.tasks.entries.length,edges:review.edges.length,
                relocated:!!review.row.parentId&&!review.parent,focusRewards:review.tasks.focusRewards,
                confirm:()=>command({type:'restoreProjectTrash',id,review})});
        },
        async prepareEmptyTrash(selection) {
            if(selection)selection=immutable(checkedTrashSelection(structuredClone(selection)));
            const review=immutable(await data.themeStorageOperation(async guard=>{
                const result=await data.read(tables,(tx,done,fail)=>collect(tx,done,fail,values=>emptyTrashReview(values,selection?()=>values.ledger:readPurgeLedger,selection),undefined,!!selection));
                guard();return result;
            },{inspect:true,resourcePreparation:true}));
            return Object.freeze({counts:review.counts,total:review.total,reason:review.reason,
                names:selection&&!review.reason?[...review.lists,...review.tasks].map(row=>String(row.name??row.id)):[],
                forfeitedSunlight:review.focusRewards?.reduce((sum,item)=>sum+item.forfeited,0)??0,
                detachedRecords:review.detach?.length??0,
                updatedLists:review.owners?.length??0,
                ...(!review.reason?{confirm:()=>command({type:'confirmEmptyTrash',review,selection})}:{})});
        },
        getSnapshot: state.getSnapshot, subscribe: state.subscribe, refresh, command,
        batch: commands => command({type:'batch',commands}),
        search(keyword) {
            const query = String(keyword).trim().toLowerCase(); if (!query) return [];
            const cached = searchCache.get(query);
            if (cached) return cached;
            searchIndex ??= indexTaskSearch(state.getSnapshot());
            const matches = [];
            for (const { task, fields } of searchIndex) {
                if (fields.some(field => field.includes(query))) matches.push(task);
            }
            if (searchCache.size >= 16) searchCache.delete(searchCache.keys().next().value);
            searchCache.set(query, Object.freeze(matches));
            return matches;
        },
        report(start, end) {
            const key = `${start}:${end}`;
            if (!reportCache.has(key)) {
                if (reportCache.size >= 2048) reportCache.clear();
                const value = state.getSnapshot();
                if (reportSnapshot !== value) {
                    reportSnapshot = value;
                    reportFromSnapshot = createSnapshotReporter(value.records, value.tasks);
                }
                const report = reportFromSnapshot(start, end);
                Object.freeze(report.byTask); Object.freeze(report.byProject);
                reportCache.set(key, Object.freeze(report));
            }
            return reportCache.get(key);
        },
        tasksInView(view, finished = false) {
            const snapshot = state.getSnapshot();
            if (view.type === trashProjectType) {
                const deletedAt = row => validTrashMarker(row.trash) ? row.trash.deletedAt : -1;
                return snapshot.tasks.filter(row => row.state === -1 && !permanentTaskFence(row))
                    .sort((a,b) => deletedAt(b)-deletedAt(a) || a.id.localeCompare(b.id));
            }
            // Folders aggregate their visible direct lists in the legacy workspace.
            const folderLists = view.type === 2000 ? new Set(folderProjects(snapshot.projects, view.id).map(project => project.id)) : undefined;
            const {start,end} = calendarRange(now()), tomorrow = calendarRange(end), week = calendarRange(now(),'week');
            const seven = new Date(start); seven.setDate(seven.getDate()+7);
            const match = row => {
                switch (view.type) {
                case 1000: case 7005: return row.projectId === view.id;
                case 2000: return folderLists.has(row.projectId);
                case 7000: return true;
                case 4000: {
                    // Legacy folds overdue tasks into Today only while the Overdue preset is hidden.
                    const overdueVisible = state.getSnapshot().projects.some(row => row.state === 0 && row.type === 4006);
                    return row.deadline >= (overdueVisible ? start : 1) && row.deadline < end;
                }
                case 4001: return row.deadline >= tomorrow.start && row.deadline < tomorrow.end;
                case 4002: return row.deadline > 0;
                case 4003: return row.deadline === 0;
                case 4004: return row.deadline >= start && row.deadline < seven.getTime();
                case 4006: return row.deadline > 0 && row.deadline < start;
                case 4007: return row.deadline >= week.start && row.deadline < week.end;
                case 5001: case 5002: case 5003: return row.priority === view.type - 5000;
                default: return false;
                }
            };
            return snapshot.tasks.filter(row=>row.state===0&&row.isFinished===finished&&match(row)).slice().sort((a,b)=>
                view.type>=4000&&view.type<5000?(a.deadline-b.deadline||a.id.localeCompare(b.id)):a.id.localeCompare(b.id));
        },
        history({start = 0, end = Infinity, taskId, subtaskId} = {}) {
            return state.getSnapshot().records.filter(row=>visibleRecord(row)&&row.endDate>=start&&row.endDate<end&&
                (taskId===undefined||row.taskId===taskId)&&(subtaskId===undefined||row.subtaskId===subtaskId)).slice().sort((a,b)=>b.endDate-a.endDate||a.id.localeCompare(b.id));
        },
        progress(taskId) { return state.getSnapshot().records.filter(row=>visibleRecord(row)&&row.taskId===taskId).map(row=>Math.max(0,Math.min(row.interval/row.pomodoroInterval,1))); },
        buckets(start, end, unit) { const value = state.getSnapshot(); return reportBuckets(value.records, start, end, unit, value.tasks); },
        reminders(read = []) { return reminderState(state.getSnapshot().tasks, read, now()); },
        dispose() {
            disposed = true;
            revision++;
            reportSnapshot = undefined;
            reportFromSnapshot = undefined;
            reportCache.clear();
            state.dispose();
        },
    });
}
