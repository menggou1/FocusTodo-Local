const assert = require('node:assert/strict');
const { test } = require('node:test');
const { webcrypto } = require('node:crypto');
const { createApplication, rows, seed } = require('./core-helpers.cjs');

const listId='id-task-tasks', trashId='id-task-trash';

const open=options=>createApplication({...options,application:{backupCrypto:webcrypto,...options?.application}});
const add=(app,values={})=>app.business.command({type:'addTask',values:{name:'Fixture',projectId:listId,...values}});
const remove=(app,row)=>app.business.command({type:'trashTask',id:row.id,expected:row});
const restore=(app,row,projectId)=>app.business.command({type:'restoreTask',id:row.id,expected:row,projectId});
const children=(app)=>app.business.getSnapshot().subtasks;
const trash=(app)=>app.business.tasksInView({id:trashId,type:7006});

test('deletion groups keep identity and original order, and restore only children deleted together',async t=>{
    const {app,dispose,storage}=await open();t.after(dispose);
    const task=await add(app,{order:13});
    const kept=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Restore together'}});
    const older=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'An independent deletion'}});
    await app.business.command({type:'removeSubtask',id:older.id});
    const wallet=storage.getItem('FocusTodo.forestState');
    const tomb=await remove(app,task);
    assert.equal(tomb.projectId,listId);
    assert.deepEqual(tomb.trash.children,[kept.id]);
    assert.equal(children(app).find(row=>row.id===kept.id).trashGroup,tomb.trash.id);
    assert.equal(children(app).find(row=>row.id===older.id).trashGroup,undefined);
    assert.equal(app.business.tasksInView({id:listId,type:7005}).length,0);
    assert.equal(app.business.search('fixture').length,0);
    await app.business.command({type:'setProjectHidden',id:trashId,hidden:true,expected:{state:0}});
    assert.deepEqual(trash(app),[tomb]);
    const result=await restore(app,tomb);
    assert.equal(result.id,task.id);
    assert.equal(result.projectId,listId);
    assert.equal(result.order,13);
    assert(!Object.hasOwn(result,'trash'));
    assert.equal(children(app).find(row=>row.id===kept.id).state,0);
    assert.equal(children(app).find(row=>row.id===older.id).state,-1);
    assert.equal(storage.getItem('FocusTodo.forestState'),wallet);
    await assert.rejects(restore(app,tomb),{code:'conflict'});
});

test('refuses associations, older tombstones, and non-list destinations without changing their rows or ledger',async t=>{
    const {app,dispose,storage,data}=await open();t.after(dispose);
    const completed=await add(app,{isFinished:true});
    const repeat=await add(app,{rCycle:1});
    const tagged=await add(app,{tags:'tag-fixture'});
    const linked=await add(app,{name:'Has history'});
    const child=await app.business.command({type:'addSubtask',values:{taskId:linked.id,name:'History child'}});
    await app.business.command({type:'addRecord',values:{taskId:linked.id,subtaskId:child.id,interval:60,pomodoroInterval:60}});
    const scheduled=await add(app,{name:'Has schedule'});
    await app.business.command({type:'addSchedule',values:{taskId:scheduled.id,subtaskId:'missing-or-conflicting-child',endDate:1794096300000,interval:300}});
    const timing=await add(app,{name:'Has a timer'});
    await app.startForTask(timing.id);
    await app.forest.rewards();
    const ledger=storage.getItem('FocusTodo.forestState');
    for(const row of [completed,repeat,tagged,linked,scheduled,timing])await assert.rejects(remove(app,row),{code:'trash-unavailable'});
    assert.equal(storage.getItem('FocusTodo.forestState'),ledger);
    assert.equal((await app.repository.session()).taskId,timing.id);
    const historic={id:'old-removal',name:'Historical tombstone',state:-1,projectId:listId};
    await seed(data,'Task',[historic]);await app.business.refresh();
    await assert.rejects(restore(app,historic),{code:'conflict'});
    const bare=await add(app,{name:'An eligible task'});
    const tomb=await remove(app,bare);
    await assert.rejects(restore(app,tomb,'id-deadline-today'),{code:'conflict'});
    await assert.rejects(app.business.command({type:'addRecord',values:{taskId:bare.id,interval:60,pomodoroInterval:60}}),{code:'trash-unavailable'});
    await assert.rejects(app.calendar.put({id:'stale-picker',taskId:bare.id,interval:300,endDate:1794096300000,state:0}),{code:'trash-unavailable'});
    await assert.rejects(app.repository.putPomodoro({id:'stale-record',taskId:bare.id,interval:60,pomodoroInterval:60,endDate:1794096300000,state:0}),{code:'trash-unavailable'});
    assert.equal(trash(app).length,2);
});

test('rechecks a moved destination, rolls back the full write set, and rejects an old tab after restore',async t=>{
    let fail=false;
    const one=await open({application:{fault(phase,{transaction}={}){if(fail&&phase==='business-commit')transaction.abort()}}});t.after(one.dispose);
    const {app,data}=one;
    const oldList=await app.business.command({type:'addProject',values:{name:'Original list',type:1000}});
    const task=await add(app,{projectId:oldList.id});
    const child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Atomic child'}});
    fail=true;
    await assert.rejects(remove(app,task));
    assert.equal((await rows(data,'Task')).find(row=>row.id===task.id).state,0);
    assert.equal((await rows(data,'Subtask')).find(row=>row.id===child.id).state,0);
    fail=false;
    const tomb=await remove(app,task);
    const two=await open({indexedDB:one.indexedDB,clock:one.clock,storage:one.physicalStorage});t.after(two.dispose);
    await two.app.business.command({type:'removeProject',id:oldList.id});
    await assert.rejects(restore(app,tomb),{code:'conflict'});
    fail=true;
    await assert.rejects(restore(app,tomb,listId));
    assert.equal((await rows(data,'Task')).find(row=>row.id===task.id).trash.id,tomb.trash.id);
    assert.equal((await rows(data,'Subtask')).find(row=>row.id===child.id).trashGroup,tomb.trash.id);
    fail=false;
    const restored=await restore(two.app,tomb,listId);
    assert.equal(restored.id,task.id);
    await assert.rejects(restore(app,tomb,listId),{code:'conflict'});
});

test('strict V3 round trips include task and child, while 2.2.1 receives tombstones with no group',async t=>{
    const one=await open(),two=await open();t.after(one.dispose);t.after(two.dispose);
    const {app}=one;
    const task=await add(app);
    const child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Child to preserve'}});
    const tomb=await remove(app,task);
    const bytes=await app.backupV3.export();
    await (await two.app.backupV3.prepareRestore(bytes)).restore();
    assert.deepEqual(trash(two.app)[0],tomb);
    await restore(two.app,tomb);
    assert.equal(children(two.app).find(row=>row.id===child.id).state,0);
    const snapshot=await app.repository.snapshotForInspection();
    snapshot.indexedDB.Task.find(row=>row.id===task.id).trash.children.push('unknown-child');
    assert.throws(()=>app.repository.validate(snapshot),{code:'validation'});
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const checked=await createV3Backup({crypto:webcrypto,validate:()=>{}}).encode(snapshot);
    await assert.rejects(app.backupV3.inspect(checked),{code:'v3-content'});
    const legacy=await app.backup.export({format:'json'});
    const legacyCandidate=await app.backup.inspectImport(new Blob([legacy.bytes]));
    assert.deepEqual(legacyCandidate.data.indexedDB.Task.find(row=>row.id===task.id).trash,tomb.trash);
    const invalid=await app.backup.inspectImport(new Blob([JSON.stringify(snapshot)]));
    const legacyTombstone=invalid.data.indexedDB.Task.find(row=>row.id===task.id);
    assert.equal(legacyTombstone.state,-1);
    assert(!Object.hasOwn(legacyTombstone,'trash'));
    assert(!Object.hasOwn(invalid.data.indexedDB.Subtask.find(row=>row.id===child.id),'trashGroup'));
    const compat=JSON.parse(await (await app.backup.prepareCompatibilityExport()).file.text());
    assert(!compat.indexedDB.Project.some(row=>row.id===trashId));
    assert.equal(compat.indexedDB.Task.find(row=>row.id===task.id).state,-1);
    assert(!Object.hasOwn(compat.indexedDB.Task.find(row=>row.id===task.id),'trash'));
    assert(!Object.hasOwn(compat.indexedDB.Subtask.find(row=>row.id===child.id),'trashGroup'));
});

test('a reviewed deletion binds both paths and the exact task, list and child relationships',async t=>{
    const one=await open(),{app}=one;t.after(one.dispose);
    const two=await open({indexedDB:one.indexedDB,clock:one.clock,storage:one.physicalStorage});t.after(two.dispose);
    const task=await add(app);
    const child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Original child'}});
    const review=await app.business.prepareTaskDeletion(task.id);
    assert.equal(review.trashing,true);
    await two.app.business.command({type:'updateSubtask',id:child.id,changes:{name:'Changed elsewhere'}});
    await assert.rejects(review.confirm(),{code:'conflict'});
    const beforeLink=await app.business.prepareTaskDeletion(task.id);
    const schedule=await two.app.business.command({type:'addSchedule',values:{taskId:task.id,endDate:1794096300000,interval:300}});
    await assert.rejects(beforeLink.confirm(),{code:'conflict'});
    assert.equal((await rows(one.data,'Task')).find(row=>row.id===task.id).state,0);
    await two.app.business.command({type:'updateSchedule',id:schedule.id,changes:{subtaskId:'missing-or-conflicting-child'}});
    const legacy=await app.business.prepareTaskDeletion(task.id);
    assert.equal(legacy.trashing,false);
    await legacy.confirm();
    assert.equal(trash(app).find(row=>row.id===task.id).trash,undefined);
    assert.equal((await rows(one.data,'Schedule')).find(row=>row.taskId===task.id).state,0);

    const repeated=await add(app,{rCycle:1,rUnit:'day',deadline:1794096300000});
    const oldConfirmation=await app.business.prepareTaskDeletion(repeated.id);
    assert.equal(oldConfirmation.repeating,true);
    assert.equal(oldConfirmation.trashing,false);
    await two.app.business.command({type:'updateTask',id:repeated.id,changes:{rCycle:0,rUnit:''}});
    await assert.rejects(oldConfirmation.confirm('current'),{code:'conflict'});
    assert.equal((await rows(one.data,'Task')).length,2);
    const renewed=await app.business.prepareTaskDeletion(repeated.id);
    assert.equal(renewed.trashing,true);
    await renewed.confirm();
    assert.equal(trash(app).find(row=>row.id===repeated.id).trash.version,1);
});

test('confirmed task deletion rolls back before retrying, and a newly linked timer invalidates the review',async t=>{
    let fail=false;
    const h=await open({application:{fault(phase,{transaction}={}){if(fail&&phase==='business-commit')transaction.abort()}}});t.after(h.dispose);
    const {app}=h, task=await add(app);
    const child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Atomic child'}});
    const review=await app.business.prepareTaskDeletion(task.id);
    fail=true;
    await assert.rejects(review.confirm());
    assert.equal((await rows(h.data,'Task')).find(row=>row.id===task.id).state,0);
    assert.equal((await rows(h.data,'Subtask')).find(row=>row.id===child.id).state,0);
    fail=false;
    await review.confirm();
    assert.deepEqual(trash(app)[0].trash.children,[child.id]);
    await assert.rejects(review.confirm(),{code:'conflict'});

    const timed=await add(app,{name:'Timer target'});
    const early=await app.business.prepareTaskDeletion(timed.id);
    await app.startForTask(timed.id);
    const timedBefore=await app.repository.session();
    await assert.rejects(early.confirm(),{code:'conflict'});
    assert.equal((await app.repository.session()).sessionId,timedBefore.sessionId);
    assert.equal((await rows(h.data,'Task')).find(row=>row.id===timed.id).state,0);
});

test('live tags round trip, and removal of a tag updates only that edge of a recycled task',async t=>{
    const h=await open(),receiver=await open();t.after(h.dispose);t.after(receiver.dispose);
    const {app}=h;
    const tag=await app.business.command({type:'addProject',values:{type:3000,name:'Keep'}});
    const second=await app.business.command({type:'addProject',values:{type:3000,name:'Remove'}});
    const task=await add(app,{tags:tag.id+','+second.id});
    const review=await app.business.prepareTaskDeletion(task.id);
    assert.equal(review.trashing,true);
    await review.confirm();
    const tomb=trash(app)[0];
    const bytes=await app.backupV3.export();
    await (await receiver.app.backupV3.prepareRestore(bytes)).restore();
    const restored=await restore(receiver.app,trash(receiver.app)[0]);
    assert.equal(restored.tags,task.tags);
    await app.business.command({type:'removeProject',id:second.id});
    const current=trash(app)[0];
    assert.equal(current.tags,tag.id);
    assert.equal(current.trash.id,tomb.trash.id);
    await assert.rejects(restore(app,tomb),{code:'conflict'});
    assert.equal((await restore(app,current)).tags,tag.id);
    assert.equal((await rows(h.data,'Project')).find(row=>row.id===second.id).state,-1);

    const stale=await add(app,{tags:tag.id});
    const staleTomb=await remove(app,stale);
    // A direct old-writer change bypassed the tag deletion command. Refuse to
    // restore instead of silently stripping the task edge or reviving the tag.
    await seed(h.data,'Project',[{...tag,state:-1}]);
    await assert.rejects(restore(app,staleTomb),{code:'conflict'});
});

test('batch review fixes the exact roster, original slots and stable fallback order',async t=>{
    const {app,data,dispose}=await open();t.after(dispose);
    const target=await app.business.command({type:'addProject',values:{name:'Another list',type:1000}});
    const lost=await app.business.command({type:'addProject',values:{name:'Lost list',type:1000}});
    const existing=await add(app,{projectId:target.id,order:900});
    const original=await add(app,{projectId:target.id,order:42});
    const earlier=await add(app,{projectId:lost.id,order:22});
    const later=await add(app,{projectId:lost.id,order:24});
    const child=await app.business.command({type:'addSubtask',values:{taskId:earlier.id,name:'Member'}});
    const independent=await app.business.command({type:'addSubtask',values:{taskId:earlier.id,name:'Independent deletion'}});
    await app.business.command({type:'removeSubtask',id:independent.id});
    for(const row of [original,earlier,later])await remove(app,row);
    await app.business.command({type:'removeProject',id:lost.id});
    await seed(data,'Task',[{id:'unverified-old',name:'Old row',projectId:listId,state:-1}]);
    const selection=[later.id,earlier.id,'unverified-old',original.id];
    const preview=await app.business.prepareTrashRestore(selection);
    selection.pop();
    assert.equal(preview.entries.length,4);
    assert.equal(preview.entries.find(row=>row.id==='unverified-old').reason,'legacy');
    assert.equal(preview.needsDestination,true);
    assert(preview.destinations.some(row=>row.id===target.id));
    const before=await rows(data,'Task');
    await assert.rejects(preview.confirm(target.id,false),{code:'validation'});
    await assert.rejects(preview.confirm('id-deadline-today',true),{code:'conflict'});
    assert.deepEqual(await rows(data,'Task'),before);
    await preview.confirm(target.id,true);
    const stored=new Map((await rows(data,'Task')).map(row=>[row.id,row]));
    assert.deepEqual(stored.get(existing.id),existing);
    assert.equal(stored.get(original.id).order,42);
    assert.equal(stored.get(earlier.id).order,10900);
    assert.equal(stored.get(later.id).order,20900);
    assert.equal(stored.get('unverified-old').state,-1);
    for(const item of [original,earlier,later]){
        assert.equal(stored.get(item.id).projectId,target.id);
        assert.equal(stored.get(item.id).state,0);
        assert.equal(Object.hasOwn(stored.get(item.id),'trash'),false);
    }
    assert.equal(children(app).find(row=>row.id===child.id).state,0);
    assert.equal(children(app).find(row=>row.id===independent.id).state,-1);
    await assert.rejects(preview.confirm(target.id,true),{code:'conflict'});
});

test('batch rejects a changed member or original list and aborts all rows on transaction failure',async t=>{
    let fail=false;
    const {app,data,dispose}=await open({application:{fault(phase,{transaction}={}){if(fail&&phase==='business-commit')transaction.abort()}}});t.after(dispose);
    const list=await app.business.command({type:'addProject',values:{name:'Original list',type:1000}});
    const a=await add(app,{projectId:list.id}),b=await add(app);
    await app.business.command({type:'addSubtask',values:{taskId:a.id,name:'Member'}});
    for(const row of [a,b])await remove(app,row);
    const ids=[a.id,b.id];
    const first=await app.business.prepareTrashRestore(ids);
    await app.business.command({type:'updateProject',id:list.id,changes:{name:'Renamed'}});
    await assert.rejects(first.confirm('',false),{code:'conflict'});
    const second=await app.business.prepareTrashRestore(ids);
    const [member]=await rows(data,'Subtask');
    await seed(data,'Subtask',[{...member,name:'Out-of-date member'}]);
    await assert.rejects(second.confirm('',false),{code:'conflict'});
    const before=await rows(data,'Task');
    for(const roster of [[a.id],ids]){
        const prepared=await app.business.prepareTrashRestore(roster);
        fail=true;
        await assert.rejects(prepared.confirm('',false));
        assert.deepEqual(await rows(data,'Task'),before);
        assert.equal((await rows(data,'Subtask'))[0].state,-1);
    }
});

test('permanent-deletion inspection is read-only and shows the exact scope or unknown membership',async t=>{
    const {app,data,storage,dispose}=await open();t.after(dispose);
    const task=await add(app,{name:'Synthetic inspection'});
    const groupChild=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Grouped'}});
    const independent=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Independent'}});
    await app.business.command({type:'removeSubtask',id:independent.id});
    const tomb=await remove(app,task);
    const state=async()=>[await rows(data,'Task'),await rows(data,'Subtask'),await rows(data,'Pomodoro'),
        await rows(data,'Schedule'),await rows(data,'TimerSession'),storage.getItem('FocusTodo.forestState')];
    const before=await state();
    const inspection=await app.business.inspectTrashDeletion(task.id);
    assert.deepEqual(inspection,{name:task.name,groupChildren:1,olderChildren:1,focus:0,schedules:0,timers:0,repeating:false});
    assert(Object.isFrozen(inspection));
    assert.deepEqual(await state(),before);

    await seed(data,'Pomodoro',[{id:'linked-history',state:-1,taskId:'',subtaskId:groupChild.id,interval:60,pomodoroInterval:60,endDate:1794096300000}]);
    await seed(data,'Schedule',[{id:'linked-schedule',state:-1,taskId:task.id,interval:60,endDate:1794096300000}]);
    const blocked=await app.business.inspectTrashDeletion(task.id);
    assert.equal(blocked.groupChildren,null);
    assert.equal(blocked.olderChildren,1);
    assert.equal(blocked.focus,1);
    assert.equal(blocked.schedules,1);
    assert.equal((await rows(data,'Task')).find(row=>row.id===task.id).trash.id,tomb.trash.id);

    await seed(data,'Task',[{id:'unverified-history',state:-1,name:'Legacy row'}]);
    await assert.rejects(app.business.inspectTrashDeletion('unverified-history'),{code:'conflict'});
});

test('the live history guard relies on retaining the task tombstone',async t=>{
    const first=await open();t.after(first.dispose);
    const {app,data}=first;
    const task=await add(app);
    const other=await open({indexedDB:first.indexedDB,clock:first.clock,storage:first.physicalStorage});t.after(other.dispose);
    await remove(app,task);
    const history=()=>other.app.business.command({type:'addRecord',values:{taskId:task.id,interval:60,pomodoroInterval:60}});
    await assert.rejects(history(),{code:'trash-unavailable'});

    // Direct writes in fake IndexedDB model a physical purge. No production
    // purge command exists. A stale editor can now create new dangling history.
    await data.write(['Task'],tx=>{tx.objectStore('Task').delete(task.id)});
    assert.equal((await history()).taskId,task.id);
    assert.equal((await rows(data,'Task')).some(row=>row.id===task.id),false);
});

async function openProtected(options={}){
    const h=await open({...options,capabilities:{...options.capabilities,storageVersion:'3.0.0'},application:{...options.application,storageVersion:'3.0.0'}});
    await h.data.publishStorageVersion();await h.app.repository.publishStorageVersion();await h.app.forest.dailyLaunch();return h;
}
test('permanent single-group deletion erases body but retains minimal ID fences across V3, reuse and stale clients',async t=>{
    const h=await openProtected();t.after(h.dispose);
    const {app,data,storage}=h;
    const task=await add(app,{name:'Erase synthetic secret',remark:'Private fixture body'});
    const child=await app.business.command({type:'addSubtask',values:{name:'Erase child body',taskId:task.id}});
    const adjacent=await add(app,{name:'Keep active task'}),otherTrash=await add(app,{name:'Keep deleted neighbour'});
    await remove(app,otherTrash);const tomb=await remove(app,task);
    // Historical paid-task de-duplication entries survive body erasure.
    const paid=JSON.parse(storage.getItem('FocusTodo.forestState'));
    paid.fields.TaskReward=JSON.stringify([{id:task.id,date:h.clock.value-86400000}]);
    storage.setItem('FocusTodo.forestState',JSON.stringify(paid));
    const second=await openProtected({indexedDB:h.indexedDB,clock:h.clock,storage:h.physicalStorage});t.after(second.dispose);
    const wallet=storage.getItem('FocusTodo.forestState'),before=await data.snapshotForInspection();
    const trial=await app.business.preparePermanentDeletion(task.id);
    assert.equal(trial.reason,null);assert.equal(trial.pendingSunlight,0);
    assert.deepEqual(await data.snapshotForInspection(),before);
    await trial.confirm();
    const fence={id:task.id,state:-1,trash:{version:2,permanent:true}},member={id:child.id,state:-1,taskId:task.id,trashGroup:{version:2,permanent:true}};
    assert.deepEqual((await rows(data,'Task')).find(row=>row.id===task.id),fence);
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===child.id),member);
    assert.deepEqual((await rows(data,'Task')).find(row=>row.id===adjacent.id),adjacent);
    assert.deepEqual(trash(app).map(row=>row.id),[otherTrash.id]);
    await assert.rejects(trial.confirm(),{code:'conflict'});
    await assert.rejects(restore(second.app,tomb),{code:'conflict'});
    await assert.rejects(second.app.business.command({type:'addRecord',values:{taskId:task.id,interval:60,pomodoroInterval:60}}),{code:'trash-unavailable'});
    await assert.rejects(second.app.business.command({type:'addSchedule',values:{taskId:'',subtaskId:child.id,endDate:h.clock.value,interval:60}}),{code:'trash-unavailable'});
    await assert.rejects(second.data.putPomodoro({id:'stale-direct',taskId:'',subtaskId:child.id,state:-1,interval:60,pomodoroInterval:60,endDate:h.clock.value}),{code:'trash-unavailable'});
    assert.equal(storage.getItem('FocusTodo.forestState'),wallet);
    assert(JSON.parse(JSON.parse(wallet).fields.TaskReward).some(row=>row.id===task.id));
    const file=await app.backupV3.export(),target=await openProtected();t.after(target.dispose);
    await (await target.app.backupV3.prepareRestore(file)).restore();
    assert.deepEqual((await rows(target.data,'Task')).find(row=>row.id===task.id),fence);
    assert.deepEqual((await rows(target.data,'Subtask')).find(row=>row.id===child.id),member);
    assert.equal(target.storage.getItem('FocusTodo.forestState'),wallet);
    assert(!JSON.stringify(await target.data.snapshotForInspection()).includes('Erase synthetic secret'));
    await assert.rejects(target.app.business.command({type:'addRecord',values:{taskId:task.id,interval:60,pomodoroInterval:60}}),{code:'trash-unavailable'});
    // V3 rejects an attached history row and malformed ID fences.
    const invalid=await data.snapshotForInspection();
    invalid.indexedDB.Pomodoro.push({id:'illegal-link',taskId:task.id,state:-1,interval:60,pomodoroInterval:60,endDate:h.clock.value});
    assert.throws(()=>data.validate(invalid));
    invalid.indexedDB.Pomodoro.pop();invalid.indexedDB.Task.find(row=>row.id===task.id).name='Unexpected body';
    assert.throws(()=>data.validate(invalid));
    const legacyWithFence=await data.snapshotForInspection();
    await assert.rejects(app.backup.inspectImport(new Blob([JSON.stringify(legacyWithFence)])),/永久删除标记需要完整 V3|Permanent deletion markers require a complete V3/);
    const compat=JSON.parse(await (await app.backup.prepareCompatibilityExport()).file.text());
    assert(!compat.indexedDB.Task.some(row=>row.id===task.id));assert(!compat.indexedDB.Subtask.some(row=>row.id===child.id));
});

test('permanent deletion blocks unknown relations, pending or unreadable reward state, stale review, and rolls back all rows',async t=>{
    let fail=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){if(fail&&phase==='business-commit')transaction.abort()}}});t.after(h.dispose);
    const {app,data,storage}=h;
    const task=await add(app),child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Group child'}});
    await remove(app,task);
    const review=await app.business.preparePermanentDeletion(task.id),before=await data.snapshotForInspection();
    const originalWallet=storage.getItem('FocusTodo.forestState'),ledger=JSON.parse(originalWallet);
    ledger.pending.push({itemType:1,id:task.id,date:h.clock.value-86400000,powerValue:5});
    storage.setItem('FocusTodo.forestState',JSON.stringify(ledger));
    const pending=await app.business.preparePermanentDeletion(task.id);
    assert.equal(pending.pendingSunlight,5);assert.equal(pending.reason,'pending-rewards');assert.equal(pending.confirm,undefined);
    await assert.rejects(review.confirm(),{code:'conflict'});
    storage.setItem('FocusTodo.forestState','broken');assert.equal((await app.business.preparePermanentDeletion(task.id)).reason,'unverified-rewards');
    storage.setItem('FocusTodo.forestState',originalWallet);
    const member=(await rows(data,'Subtask')).find(row=>row.id===child.id);
    await seed(data,'Subtask',[{...member,name:'Changed group member'}]);
    await assert.rejects(review.confirm(),{code:'conflict'});
    const rechecked=await app.business.preparePermanentDeletion(task.id),unchanged=await data.snapshotForInspection();
    const marker=(await rows(data,'LocalMeta')).find(row=>row.id==='storage-version');
    await seed(data,'LocalMeta',[{...marker,appVersion:'2.2.1'}]);
    await assert.rejects(rechecked.confirm(),{code:'conflict'});
    await seed(data,'LocalMeta',[marker]);
    fail=true;await assert.rejects(rechecked.confirm());fail=false;
    assert.deepEqual(await data.snapshotForInspection(),unchanged);
    await seed(data,'Pomodoro',[{id:'existing-deleted-history',state:-1,taskId:'',subtaskId:child.id,endDate:h.clock.value,interval:60,pomodoroInterval:60}]);
    assert.equal((await app.business.preparePermanentDeletion(task.id)).reason,'relations');
    assert.equal(storage.getItem('FocusTodo.forestState'),originalWallet);
    const linkedLedger=JSON.parse(originalWallet);
    linkedLedger.focus['id:existing-deleted-history']=20;
    linkedLedger.pending.push({itemType:0,id:'existing-deleted-history',date:h.clock.value,powerValue:20});
    storage.setItem('FocusTodo.forestState',JSON.stringify(linkedLedger));
    const linkedReview=await app.business.preparePermanentDeletion(task.id);
    assert.equal(linkedReview.reason,'relations');assert.equal(linkedReview.pendingSunlight,20);assert.equal(linkedReview.confirm,undefined);
    storage.setItem('FocusTodo.forestState',originalWallet);
    const extra=await add(app),independent=await app.business.command({type:'addSubtask',values:{taskId:extra.id,name:'Independently removed'}});
    await app.business.command({type:'removeSubtask',id:independent.id});await remove(app,extra);
    assert.equal((await app.business.preparePermanentDeletion(extra.id)).reason,'relations');
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===independent.id).name,'Independently removed');
    const unknown=await add(app,{unknownAttachment:'unsupported'});await remove(app,unknown);
    assert.equal((await app.business.preparePermanentDeletion(unknown.id)).reason,'unsupported');
    assert.deepEqual(before.indexedDB.Task.find(row=>row.id===task.id).trash.version,1);
});

test('permanent batch validates the complete bounded selection, rechecks stale groups and rolls back all fences',async t=>{
    let fail=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){if(fail&&phase==='business-commit')transaction.abort()}}});t.after(h.dispose);
    const {app,data,storage}=h;
    const a=await add(app,{name:'Batch A'}),b=await add(app,{name:'Batch B'}),live=await add(app,{name:'Keep live'});
    const ac=await app.business.command({type:'addSubtask',values:{taskId:a.id,name:'A child'}});
    const bc=await app.business.command({type:'addSubtask',values:{taskId:b.id,name:'B child'}});
    await remove(app,a);await remove(app,b);
    const ids=[a.id,b.id],before=await data.snapshotForInspection(),wallet=storage.getItem('FocusTodo.forestState');
    await assert.rejects(app.business.preparePermanentBatchDeletion([a.id,a.id]),{code:'conflict'});
    await assert.rejects(app.business.preparePermanentBatchDeletion(Array.from({length:51},(_,i)=>'id'+i)),{code:'conflict'});
    const mixed=await app.business.preparePermanentBatchDeletion([a.id,b.id,live.id]);
    assert.deepEqual(mixed.entries.map(e=>e.reason),[null,null,'gone']);assert.equal(mixed.confirm,undefined);
    const review=await app.business.preparePermanentBatchDeletion(ids);assert.equal(review.children,2);assert(review.confirm);
    ids.pop(); // Captured identity is immutable; caller changes cannot shrink the batch.
    const pending=JSON.parse(wallet);pending.pending.push({id:b.id,itemType:1,date:h.clock.value-86400000,powerValue:5});
    storage.setItem('FocusTodo.forestState',JSON.stringify(pending));
    const rejected=await app.business.preparePermanentBatchDeletion([a.id,b.id]);
    assert.equal(rejected.entries[1].pendingSunlight,5);assert.equal(rejected.confirm,undefined);
    await assert.rejects(review.confirm(),{code:'conflict'});
    storage.setItem('FocusTodo.forestState',wallet);
    assert.deepEqual(await data.snapshotForInspection(),before);
    const member=(await rows(data,'Subtask')).find(row=>row.id===bc.id);
    await seed(data,'Subtask',[{...member,name:'New B child name'}]);
    await assert.rejects(review.confirm(),{code:'conflict'});
    const changed=await data.snapshotForInspection();
    const fresh=await app.business.preparePermanentBatchDeletion([a.id,b.id]);
    fail=true;await assert.rejects(fresh.confirm());fail=false;
    assert.deepEqual(await data.snapshotForInspection(),changed);
    await fresh.confirm();
    const after=await data.snapshotForInspection();
    for(const id of [a.id,b.id])assert.deepEqual(after.indexedDB.Task.find(row=>row.id===id),{id,state:-1,trash:{version:2,permanent:true}});
    for(const [id,taskId] of [[ac.id,a.id],[bc.id,b.id]])assert.deepEqual(after.indexedDB.Subtask.find(row=>row.id===id),{id,state:-1,taskId,trashGroup:{version:2,permanent:true}});
    assert.deepEqual(after.indexedDB.Task.find(row=>row.id===live.id),changed.indexedDB.Task.find(row=>row.id===live.id));
    assert.equal(storage.getItem('FocusTodo.forestState'),wallet);
    data.validate(after);
    await assert.rejects(fresh.confirm(),{code:'conflict'});
});

test('late reward changes from outside the maintenance lock abort all permanent fences',async t=>{
    const ledgerKey='FocusTodo.forestState';
    let incoming,changeDuringWrite=false;
    const h=await openProtected({application:{fault(phase){
        if(changeDuringWrite&&phase==='business-commit')h.storage.setItem(ledgerKey,incoming);
    }}});
    t.after(h.dispose);
    const task=await add(h.app);
    await h.app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Retain on rollback'}});
    await remove(h.app,task);
    const review=await h.app.business.preparePermanentDeletion(task.id);
    const before=await h.data.snapshotForInspection();
    const ledger=JSON.parse(h.storage.getItem(ledgerKey));
    ledger.pending.push({itemType:1,id:task.id,date:h.clock.value-86400000,powerValue:5});
    incoming=JSON.stringify(ledger);
    changeDuringWrite=true;
    await assert.rejects(review.confirm(),{code:'conflict'});
    const after=await h.data.snapshotForInspection();
    assert.deepEqual(after.indexedDB,before.indexedDB);
    assert.equal(after.localStorage[ledgerKey],incoming);
    assert.equal((await h.app.business.preparePermanentDeletion(task.id)).reason,'pending-rewards');
});

test('schedule recycle groups retain time, block missing parents, and preserve permanent fences in V3',async t=>{
    let rejectCommit=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){
        if(rejectCommit&&phase==='business-commit')transaction.abort();
    }}}),target=await openProtected();
    t.after(h.dispose);t.after(target.dispose);
    const {app,data}=h,task=await add(app);
    const schedule=await app.business.command({type:'addSchedule',values:{taskId:task.id,endDate:h.clock.value+3600000,interval:1500}});
    const second=await app.business.command({type:'addSchedule',values:{name:'Independent calendar item',endDate:h.clock.value+7200000,interval:900}});
    await app.business.command({type:'removeSchedule',id:schedule.id});
    await app.business.command({type:'removeSchedule',id:second.id});
    const trashed=await rows(data,'Schedule');
    assert(trashed.every(row=>row.scheduleTrash.version===1&&row.state===-1));
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Schedule'),trashed);
    const ledger=h.storage.getItem('FocusTodo.forestState');
    await seed(data,'Task',[{...task,state:-1}]);
    await assert.rejects(app.business.command({type:'restoreSchedules',rows:trashed}),{code:'trash-unavailable'});
    assert.deepEqual(await rows(data,'Schedule'),trashed);
    await seed(data,'Task',[task]);
    rejectCommit=true;
    await assert.rejects(app.business.command({type:'restoreSchedules',rows:trashed}));
    rejectCommit=false;
    assert.deepEqual(await rows(data,'Schedule'),trashed);
    await app.business.command({type:'restoreSchedules',rows:trashed});
    assert.deepEqual(await rows(data,'Schedule'),[schedule,second].sort((a,b)=>a.id.localeCompare(b.id)));
    for(const row of trashed)await app.business.command({type:'removeSchedule',id:row.id});
    const again=await rows(data,'Schedule');
    rejectCommit=true;
    await assert.rejects(app.business.command({type:'purgeSchedules',rows:again}));
    rejectCommit=false;
    assert.deepEqual(await rows(data,'Schedule'),again);
    await app.business.command({type:'purgeSchedules',rows:again});
    const fences=again.map(row=>({id:row.id,state:-1,scheduleTrash:{version:2,permanent:true}}));
    assert.deepEqual(await rows(data,'Schedule'),fences);
    await assert.rejects(data.putSchedule(schedule),{code:'conflict'});
    await assert.rejects(app.business.command({type:'restoreSchedules',rows:again}),{code:'conflict'});
    assert.equal(h.storage.getItem('FocusTodo.forestState'),ledger);
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Schedule'),fences);
});

test('focus trash preserves history and only opens operations for durable reward exclusions',async t=>{
    let failCommit=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){if(failCommit&&phase==='business-commit')transaction.abort()}}});
    const target=await openProtected();t.after(h.dispose);t.after(target.dispose);
    const {app,data,storage}=h,task=await add(app);
    const historical={id:'historical-focus',state:0,taskId:task.id,subtaskId:'',endDate:h.clock.value-86400000,
        interval:900,pomodoroInterval:1500,sync:0,emergencyHistory:true};
    const normal={...historical,id:'normal-focus'};delete normal.emergencyHistory;
    await seed(data,'Pomodoro',[historical,normal]);await app.business.refresh();
    await app.forest.rewards();const ledger=storage.getItem('FocusTodo.forestState');
    const before=app.business.report(historical.endDate-1800000,h.clock.value+1);
    assert.equal(before.time,1800);
    for(const row of [historical,normal])await app.business.command({type:'removeRecord',id:row.id});
    const trashed=await rows(data,'Pomodoro'),one=trashed.find(row=>row.id===historical.id);
    assert.deepEqual(one,{...historical,state:-1,focusTrash:{version:1,deletedAt:h.clock.value,previousState:0}});
    assert.equal(app.business.report(historical.endDate-1800000,h.clock.value+1).time,0);
    await assert.rejects(app.business.command({type:'restoreFocusRecords',rows:trashed}),{code:'trash-unavailable'});
    await assert.rejects(app.business.command({type:'purgeFocusRecords',rows:trashed}),{code:'trash-unavailable'});
    await assert.rejects(data.putPomodoro(historical),{code:'conflict'});
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Pomodoro'),trashed);
    await seed(data,'Task',[{...task,state:-1}]);
    await assert.rejects(app.business.command({type:'restoreFocusRecords',rows:[one]}),{code:'trash-unavailable'});
    await seed(data,'Task',[task]);
    failCommit=true;await assert.rejects(app.business.command({type:'restoreFocusRecords',rows:[one]}));failCommit=false;
    assert.deepEqual(await rows(data,'Pomodoro'),trashed);
    await app.business.command({type:'restoreFocusRecords',rows:[one]});
    assert.deepEqual((await rows(data,'Pomodoro')).find(row=>row.id===historical.id),historical);
    assert.equal(app.business.report(historical.endDate-1800000,h.clock.value+1).time,900);
    await app.forest.rewards();assert.equal(storage.getItem('FocusTodo.forestState'),ledger);
    await assert.rejects(app.business.command({type:'restoreFocusRecords',rows:[one]}),{code:'conflict'});
    await app.business.command({type:'removeRecord',id:historical.id});
    const again=(await rows(data,'Pomodoro')).find(row=>row.id===historical.id);
    const pending=JSON.parse(ledger);pending.focus['id:'+historical.id]=15;
    pending.pending.push({itemType:0,id:historical.id,date:historical.endDate,powerValue:15});
    storage.setItem('FocusTodo.forestState',JSON.stringify(pending));
    await assert.rejects(app.business.command({type:'purgeFocusRecords',rows:[again]}),{code:'trash-unavailable'});
    assert.deepEqual((await rows(data,'Pomodoro')).find(row=>row.id===historical.id),again);
    storage.setItem('FocusTodo.forestState',ledger);
    failCommit=true;await assert.rejects(app.business.command({type:'purgeFocusRecords',rows:[again]}));failCommit=false;
    assert.deepEqual((await rows(data,'Pomodoro')).find(row=>row.id===historical.id),again);
    await app.business.command({type:'purgeFocusRecords',rows:[again]});
    const fence={id:historical.id,state:-1,focusTrash:{version:2,permanent:true}};
    assert.deepEqual((await rows(data,'Pomodoro')).find(row=>row.id===historical.id),fence);
    await assert.rejects(data.putPomodoro(historical),{code:'conflict'});
    assert.equal(storage.getItem('FocusTodo.forestState'),ledger);
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Pomodoro'),await rows(data,'Pomodoro'));
});

test('independent subtask restore retains active linked records and safe erasure preserves an ID fence',async t=>{
    let failCommit=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){if(failCommit&&phase==='business-commit')transaction.abort()}}});
    const target=await openProtected();t.after(h.dispose);t.after(target.dispose);
    const {app,data,storage}=h,parent=await add(app,{hasSubtask:true,isExpanded:true});
    const linked=await app.business.command({type:'addSubtask',values:{name:'Linked child',taskId:parent.id,order:5}});
    const clean=await app.business.command({type:'addSubtask',values:{name:'Unlinked child',taskId:parent.id,order:10}});
    const focus=await app.business.command({type:'addRecord',values:{taskId:parent.id,subtaskId:linked.id,interval:60,pomodoroInterval:1500}});
    const schedule=await app.business.command({type:'addSchedule',values:{taskId:parent.id,subtaskId:linked.id,endDate:h.clock.value+3600000,interval:900}});
    await app.forest.rewards();const rewardState=storage.getItem('FocusTodo.forestState');
    await app.business.command({type:'batch',commands:[{type:'removeSubtask',id:linked.id},{type:'removeSubtask',id:clean.id},
        {type:'updateTask',id:parent.id,changes:{hasSubtask:false,isExpanded:false}}]});
    const trashRows=await rows(data,'Subtask');
    const linkedTrash=trashRows.find(row=>row.id===linked.id),cleanTrash=trashRows.find(row=>row.id===clean.id);
    assert.deepEqual(linkedTrash,{...linked,state:-1,subtaskTrash:{version:1,deletedAt:h.clock.value,previousState:0}});
    await assert.rejects(app.business.command({type:'purgeSubtasks',rows:trashRows}),{code:'trash-unavailable'});
    const currentParent=(await rows(data,'Task')).find(row=>row.id===parent.id);
    await seed(data,'Task',[{...currentParent,state:-1}]);
    await assert.rejects(app.business.command({type:'restoreSubtasks',rows:trashRows}),{code:'trash-unavailable'});
    await seed(data,'Task',[currentParent]);
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Subtask'),trashRows);
    failCommit=true;await assert.rejects(app.business.command({type:'restoreSubtasks',rows:trashRows}));failCommit=false;
    assert.deepEqual(await rows(data,'Subtask'),trashRows);
    assert.deepEqual((await rows(data,'Task')).find(row=>row.id===parent.id),currentParent);
    await app.business.command({type:'restoreSubtasks',rows:[linkedTrash]});
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===linked.id),linked);
    assert.equal((await rows(data,'Task')).find(row=>row.id===parent.id).hasSubtask,true);
    await assert.rejects(app.business.command({type:'restoreSubtasks',rows:[linkedTrash]}),{code:'conflict'});
    const pending=JSON.parse(rewardState);pending.pending.push({itemType:1,id:clean.id,date:h.clock.value,powerValue:5});
    storage.setItem('FocusTodo.forestState',JSON.stringify(pending));
    await assert.rejects(app.business.command({type:'purgeSubtasks',rows:[cleanTrash]}),{code:'trash-unavailable'});
    storage.setItem('FocusTodo.forestState',rewardState);
    failCommit=true;await assert.rejects(app.business.command({type:'purgeSubtasks',rows:[cleanTrash]}));failCommit=false;
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===clean.id),cleanTrash);
    await app.business.command({type:'purgeSubtasks',rows:[cleanTrash]});
    const fence={id:clean.id,taskId:parent.id,state:-1,subtaskTrash:{version:2,permanent:true}};
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===clean.id),fence);
    await assert.rejects(data.putPomodoro({...focus,id:'stale-focus',subtaskId:clean.id}),{code:'trash-unavailable'});
    await assert.rejects(data.putSchedule({...schedule,id:'stale-schedule',subtaskId:clean.id}),{code:'trash-unavailable'});
    assert.deepEqual(await rows(data,'Pomodoro'),[focus]);assert.deepEqual(await rows(data,'Schedule'),[schedule]);
    assert.equal(storage.getItem('FocusTodo.forestState'),rewardState);
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Subtask'),await rows(data,'Subtask'));
});

test('tasks with consistent schedule links enter a v3 trash group while schedules and rewards stay intact',async t=>{
    let failCommit=false;
    const h=await openProtected({application:{fault(phase,{transaction}={}){if(failCommit&&phase==='business-commit')transaction.abort()}}});
    const target=await openProtected();t.after(h.dispose);t.after(target.dispose);
    const {app,data,storage}=h,parent=await add(app),child=await app.business.command({type:'addSubtask',values:{name:'Planned child',taskId:parent.id}});
    const schedules=[];
    for(const subtaskId of ['',child.id])schedules.push(await app.business.command({type:'addSchedule',values:{taskId:parent.id,subtaskId,
        projectId:listId,endDate:h.clock.value+3600000,interval:900}}));
    schedules.sort((a,b)=>a.id.localeCompare(b.id));
    const wallet=storage.getItem('FocusTodo.forestState'),prepared=await app.business.prepareTaskDeletion(parent.id);
    assert.equal(prepared.trashing,true);
    const before=await data.snapshotForInspection();
    failCommit=true;await assert.rejects(prepared.confirm());failCommit=false;
    assert.deepEqual(await data.snapshotForInspection(),before);
    const tomb=await prepared.confirm();
    assert.equal(tomb.trash.version,3);assert.deepEqual(tomb.trash.children,[child.id]);
    assert.deepEqual(await rows(data,'Schedule'),schedules);
    const review=await app.business.preparePermanentDeletion(parent.id);
    assert.equal(review.reason,'relations');assert.equal(review.schedules,2);assert.equal(review.confirm,undefined);
    const invalid=await data.snapshotForInspection();
    invalid.indexedDB.Task.find(row=>row.id===parent.id).trash.version=1;
    assert.throws(()=>data.validate(invalid),/回收组/);
    await (await target.app.backupV3.prepareRestore(await app.backupV3.export())).restore();
    assert.deepEqual(await rows(target.data,'Schedule'),schedules);
    assert.deepEqual((await rows(target.data,'Task')).find(row=>row.id===parent.id),tomb);
    await seed(data,'Schedule',[{...schedules[0],subtaskId:'different-child'}]);
    await assert.rejects(restore(app,tomb),{code:'trash-unavailable'});
    await seed(data,'Schedule',[schedules[0]]);
    await restore(app,tomb);
    assert.deepEqual(await rows(data,'Schedule'),schedules);
    assert.deepEqual((await rows(data,'Task')).find(row=>row.id===parent.id),parent);
    assert.deepEqual((await rows(data,'Subtask')).find(row=>row.id===child.id),child);
    assert.equal(storage.getItem('FocusTodo.forestState'),wallet);
    await assert.rejects(restore(app,tomb),{code:'conflict'});
});

test('permanent batch rejects combined child overflow without making otherwise valid groups ineligible individually',async t=>{
    const h=await openProtected();t.after(h.dispose);const {app,data}=h;
    const ids=[];
    for(const letter of ['A','B']){
        const task=await add(app,{name:'Large '+letter});
        const child=await app.business.command({type:'addSubtask',values:{taskId:task.id,name:'Child'}});
        const tomb=await remove(app,task), original=(await rows(data,'Subtask')).find(row=>row.id===child.id);
        const extra=Array.from({length:1000},(_,i)=>({...original,id:'large-'+letter+'-'+i}));
        await seed(data,'Subtask',extra);
        await seed(data,'Task',[{...tomb,trash:{...tomb.trash,children:[child.id,...extra.map(row=>row.id)]}}]);
        ids.push(task.id);
    }
    const before=await data.snapshotForInspection();
    for(const id of ids)assert((await app.business.preparePermanentDeletion(id)).confirm);
    const batch=await app.business.preparePermanentBatchDeletion(ids);
    assert.equal(batch.children,2002);assert.equal(batch.overLimit,true);assert.equal(batch.confirm,undefined);
    assert.deepEqual(batch.entries.map(e=>e.reason),[null,null]);assert.deepEqual(await data.snapshotForInspection(),before);
});
