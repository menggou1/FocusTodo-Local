const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {IDBObjectStore}=require('fake-indexeddb');
const {createApplication,seed,rows}=require('./core-helpers.cjs');

async function fixture(h){
    const project=await h.app.business.command({type:'addProject',values:{name:'Rescue list',type:1000}});
    const task=await h.app.business.command({type:'addTask',values:{name:'Rescue task',projectId:project.id,remark:'Notes 包含中文',deadline:Date.UTC(2026,11,15),priority:2,estimatePomoNum:3}});
    const child=await h.app.business.command({type:'addSubtask',values:{name:'Rescue child',taskId:task.id}});
    return {project,task,child};
}
async function mutate(file,action){
    const bytes=Buffer.from(await file.arrayBuffer()),payload=JSON.parse(bytes.subarray(9,-32));
    action(payload);
    const signed=Buffer.concat([bytes.subarray(0,9),Buffer.from(JSON.stringify(payload))]);
    return new Blob([signed,createHash('sha256').update(signed).digest()]);
}
test('one bounded list batch is read-only, adds exact relationships, rejects duplicate/conflict and never becomes a full backup',async t=>{
    const source=await createApplication(),target=await createApplication();t.after(source.dispose);t.after(target.dispose);
    const {project,task,child}=await fixture(source);
    const before=await source.data.snapshotForInspection();
    const {file,summary}=await source.app.emergencyList.exportList(project.id);
    assert.equal(summary.tasks,1);assert.equal(summary.subtasks,1);
    assert.deepEqual(await source.data.snapshotForInspection(),before);
    await assert.rejects(source.app.backupV3.inspect(file),{code:'v3-format'});
    await assert.rejects(source.app.backup.inspectImport(file));
    const sentinel=await target.app.business.command({type:'addTask',values:{name:'Keep existing'}});
    const prior=await target.data.snapshotForInspection(),preview=await target.app.emergencyList.prepare(file);
    assert.deepEqual(await target.data.snapshotForInspection(),prior);
    await preview.restore();
    const after=await target.data.snapshotForInspection();
    assert.deepEqual(after.localStorage,prior.localStorage);
    assert.deepEqual(after.indexedDB.Pomodoro,prior.indexedDB.Pomodoro);
    assert.deepEqual(after.indexedDB.Schedule,prior.indexedDB.Schedule);
    for(const [table,row] of [['Project',project],['Task',task],['Subtask',child],['Task',sentinel]])
        assert.deepEqual(after.indexedDB[table].find(value=>value.id===row.id),row);
    await assert.rejects(preview.restore(),{code:'rescue-duplicate'});
    assert.deepEqual(await target.data.snapshotForInspection(),after);
    await target.app.business.command({type:'updateTask',id:task.id,changes:{name:'Edited after rescue'}});
    const edited=await target.data.snapshotForInspection();
    await assert.rejects(preview.restore(),{code:'rescue-conflict'});
    assert.deepEqual(await target.data.snapshotForInspection(),edited);
    assert.equal(target.backups.length,0,'Rescue never invokes the complete safety backup or replacement path');
});
test('missing, malformed, duplicate, bad checksum and oversized rescue input never becomes a candidate',async t=>{
    const h=await createApplication();t.after(h.dispose);const {project}=await fixture(h);
    const {file}=await h.app.emergencyList.exportList(project.id);
    const before=await h.data.snapshotForInspection(),bytes=Buffer.from(await file.arrayBuffer());
    for(const value of [new Blob([bytes.subarray(0,-1)]),new Blob([Buffer.from(bytes).fill(0,10,11)])])
        await assert.rejects(h.app.emergencyList.prepare(value),{code:'rescue-checksum'});
    await assert.rejects(h.app.emergencyList.prepare({size:1024*1024+1,arrayBuffer(){assert.fail('must reject before reading')}}),{code:'rescue-size'});
    for(const [action,code] of [
        [p=>p.parts=2,'rescue-incomplete'],[p=>delete p.excluded,'rescue-incomplete'],[p=>p.subtasks=[],'rescue-incomplete'],
        [p=>{p.tasks.push({...p.tasks[0]});p.counts.tasks++},'rescue-conflict'],
        [p=>p.subtasks[0].taskId='missing','rescue-scope'],[p=>p.tasks[0].tags='unknown-tag','rescue-scope'],
        [p=>p.tasks[0].trash={id:'invalid'},'rescue-scope'],
    ])await assert.rejects(h.app.emergencyList.prepare(await mutate(file,action)),{code});
    assert.deepEqual(await h.data.snapshotForInspection(),before);
});
test('unsupported source and dangling destination links are refused, failure after first add rolls back',async t=>{
    const source=await createApplication(),target=await createApplication();t.after(source.dispose);t.after(target.dispose);
    const {project,task}=await fixture(source);
    const {file}=await source.app.emergencyList.exportList(project.id);
    await seed(source.data,'Pomodoro',[{id:'historic',taskId:task.id,endDate:source.clock.value,interval:60,pomodoroInterval:60}]);
    await assert.rejects(source.app.emergencyList.exportList(project.id),{code:'rescue-links'});
    // A dangling child link in the destination is not silently reattached.
    await seed(target.data,'Subtask',[{id:'dangling',taskId:task.id,name:'Keep dangling'}]);
    const prior=await target.data.snapshotForInspection();
    const preview=await target.app.emergencyList.prepare(file);
    await assert.rejects(preview.restore(),{code:'rescue-conflict'});
    assert.deepEqual(await target.data.snapshotForInspection(),prior);
    const clean=await createApplication();t.after(clean.dispose);
    const pending=await clean.app.emergencyList.prepare(file),before=await clean.data.snapshotForInspection();
    const add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(value,...args){if(this.name==='Task'&&value.id===task.id)throw Error('Synthetic middle write failure');return add.call(this,value,...args)};
    try{await assert.rejects(pending.restore(),/middle write failure/)}
    finally{IDBObjectStore.prototype.add=add}
    assert.deepEqual(await clean.data.snapshotForInspection(),before);
    const peer=await createApplication({storage:clean.physicalStorage,indexedDB:clean.indexedDB});t.after(peer.dispose);
    const other=await peer.app.emergencyList.prepare(file);
    const results=await Promise.allSettled([pending.restore(),other.restore()]);
    assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
    assert.equal(results.find(row=>row.status==='rejected').reason.code,'rescue-duplicate');
});
test('source bounds, unrelated oversized data and aborted reads leave original data untouched',async t=>{
    const h=await createApplication();t.after(h.dispose);const {project,task}=await fixture(h);
    const empty=await h.app.business.command({type:'addProject',values:{name:'Empty list',type:1000}});
    await assert.rejects(h.app.emergencyList.exportList(empty.id),{code:'rescue-empty'});
    // A different list can be huge without entering this bounded cursor.
    await seed(h.data,'Task',[{...task,id:'unrelated-huge',projectId:'id-task-tasks',remark:'x'.repeat(33*1024*1024)}]);
    const {file}=await h.app.emergencyList.exportList(project.id);
    assert.equal((await h.app.emergencyList.prepare(file)).summary.tasks,1);
    assert.equal((await rows(h.data,'Task')).find(row=>row.id==='unrelated-huge').remark.length,33*1024*1024);
    const abort=new AbortController();abort.abort();
    await assert.rejects(h.app.emergencyList.exportList(project.id,abort.signal),{name:'AbortError'});
    await assert.rejects(h.app.emergencyList.prepare(file,abort.signal),{name:'AbortError'});
    await seed(h.data,'Task',Array.from({length:50},(_,i)=>({...task,id:'extra-'+i})));
    await assert.rejects(h.app.emergencyList.exportList(project.id),{code:'rescue-size'});
});

test('tagged list preserves only referenced tags and restores them atomically',async t=>{
    const source=await createApplication(),destination=await createApplication();
    t.after(source.dispose);t.after(destination.dispose);
    const {project,task,child}=await fixture(source);
    const tag=await source.app.business.command({type:'addProject',values:{name:'Rescue tag',type:3000}});
    const other=await source.app.business.command({type:'addProject',values:{name:'Unrelated tag',type:3000}});
    const tagged=await source.app.business.command({type:'updateTask',id:task.id,changes:{tags:tag.id,
        rCycle:1,rUnit:'weeks',rValue:'1,3,5',rFirstDeadline:task.deadline}});
    const before=await source.data.snapshotForInspection();
    const {file,summary}=await source.app.emergencyList.exportList(project.id);
    const payload=JSON.parse(Buffer.from(await file.arrayBuffer()).subarray(9,-32));
    assert.equal(payload.kind,'tagged-list');
    assert.equal(summary.tags,1);
    assert.deepEqual(payload.tags,[tag]);
    assert.deepEqual(payload.tasks,[tagged]);
    assert(!JSON.stringify(payload).includes(other.id));
    assert.deepEqual(await source.data.snapshotForInspection(),before);
    for(const tamper of [p=>p.tasks[0].tags='absent',p=>p.tags[0].type=1000,p=>{p.tags.push(other);p.counts.tags++},
        p=>p.tasks[0].rId='unverified-series',p=>p.tasks[0].rValue='1,1,3']){
        await assert.rejects(destination.app.emergencyList.prepare(await mutate(file,tamper)), error=>
            ['rescue-scope','rescue-links'].includes(error.code));
    }

    const dangling={...task,id:'existing-destination',projectId:'id-task-tasks',tags:tag.id};
    await seed(destination.data,'Task',[dangling]);
    const pending=await destination.app.emergencyList.prepare(file);
    const original=await destination.data.snapshotForInspection();
    await assert.rejects(pending.restore(),{code:'rescue-conflict'});
    assert.deepEqual(await destination.data.snapshotForInspection(),original);
    await seed(destination.data,'Task',[{...dangling,tags:''}]);
    const clean=await destination.data.snapshotForInspection();
    const nativeAdd=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(row,...rest){
        if(this.name==='Subtask'&&row.id===child.id)throw Error('Synthetic tagged batch write failure');
        return nativeAdd.call(this,row,...rest);
    };
    try{await assert.rejects(pending.restore(),/tagged batch write failure/)}
    finally{IDBObjectStore.prototype.add=nativeAdd;}
    assert.deepEqual(await destination.data.snapshotForInspection(),clean);

    await seed(destination.data,'Project',[{...tag,name:'Different identity'}]);
    const conflicting=await destination.data.snapshotForInspection();
    await assert.rejects(pending.restore(),{code:'rescue-conflict'});
    assert.deepEqual(await destination.data.snapshotForInspection(),conflicting);
    await seed(destination.data,'Project',[tag]);
    await pending.restore();
    const after=await destination.data.snapshotForInspection();
    assert.deepEqual(after.localStorage,clean.localStorage);
    assert.deepEqual(after.indexedDB.Project.filter(row=>row.id===tag.id),[tag]);
    assert.deepEqual(after.indexedDB.Task.find(row=>row.id===task.id),tagged);
    await assert.rejects(pending.restore(),{code:'rescue-duplicate'});

    await source.app.business.command({type:'updateTask',id:task.id,changes:{tags:'missing'}});
    await assert.rejects(source.app.emergencyList.exportList(project.id),{code:'rescue-links'});
});

test('folder batches preserve the parent and exclude sibling lists, with exact-match reuse and atomic rollback',async t=>{
    const source=await createApplication(),target=await createApplication(),conflict=await createApplication();
    t.after(source.dispose);t.after(target.dispose);t.after(conflict.dispose);
    const {project,task,child}=await fixture(source);
    const folder=await source.app.business.command({type:'addProject',values:{name:'Rescue parent',type:2000}});
    const nested=await source.app.business.command({type:'updateProject',id:project.id,changes:{parentId:folder.id}});
    const sibling=await source.app.business.command({type:'addProject',values:{name:'Excluded sibling',type:1000,parentId:folder.id}});
    const {file,summary}=await source.app.emergencyList.exportList(project.id);
    const payload=JSON.parse(Buffer.from(await file.arrayBuffer()).subarray(9,-32));
    assert.equal(payload.kind,'folder-list');
    assert.equal(summary.folder,folder.name);
    assert.deepEqual(payload.folder,folder);
    assert.deepEqual(payload.project,nested);
    assert(!JSON.stringify(payload).includes(sibling.id));
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>p.folder.parentId='wrong')), {code:'rescue-scope'});

    const pending=await target.app.emergencyList.prepare(file),before=await target.data.snapshotForInspection();
    const nativeAdd=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(row,...rest){
        if(this.name==='Subtask'&&row.id===child.id)throw Error('Synthetic folder batch failure');
        return nativeAdd.call(this,row,...rest);
    };
    try{await assert.rejects(pending.restore(),/folder batch failure/);}
    finally{IDBObjectStore.prototype.add=nativeAdd;}
    assert.deepEqual(await target.data.snapshotForInspection(),before);
    await seed(target.data,'Project',[folder,{...sibling,name:'Existing destination sibling'}]);
    await pending.restore();
    const after=await target.data.snapshotForInspection();
    assert.deepEqual(after.localStorage,before.localStorage);
    assert.deepEqual(after.indexedDB.Project.find(row=>row.id===folder.id),folder);
    assert.equal(after.indexedDB.Project.find(row=>row.id===sibling.id).name,'Existing destination sibling');
    assert.deepEqual(after.indexedDB.Project.find(row=>row.id===project.id),nested);
    assert.deepEqual(after.indexedDB.Task.find(row=>row.id===task.id),task);
    assert.deepEqual(after.indexedDB.Subtask.find(row=>row.id===child.id),child);
    await assert.rejects(pending.restore(),{code:'rescue-duplicate'});
    await seed(conflict.data,'Project',[{...folder,name:'Different destination folder'}]);
    const changed=await conflict.data.snapshotForInspection();
    await assert.rejects((await conflict.app.emergencyList.prepare(file)).restore(),{code:'rescue-conflict'});
    assert.deepEqual(await conflict.data.snapshotForInspection(),changed);
});

test('scheduled-list batches preserve task and subtask links and roll back the full graph on a schedule write failure',async t=>{
    const source=await createApplication(),target=await createApplication();
    t.after(source.dispose);t.after(target.dispose);
    const {project,task,child}=await fixture(source);
    const schedule=await source.app.business.command({type:'addSchedule',values:{taskId:task.id,subtaskId:child.id,
        projectId:project.id,endDate:source.clock.value+3600000,interval:900}});
    const outside=await source.app.business.command({type:'addSchedule',values:{endDate:source.clock.value+7200000,interval:900}});
    const before=await source.data.snapshotForInspection();
    const {file,summary}=await source.app.emergencyList.exportList(project.id);
    const payload=JSON.parse(Buffer.from(await file.arrayBuffer()).subarray(9,-32));
    assert.equal(payload.kind,'scheduled-list');assert.equal(payload.folder,null);
    assert.equal(summary.schedules,1);assert.deepEqual(payload.schedules,[schedule]);
    assert(!JSON.stringify(payload).includes(outside.id));
    assert.deepEqual(await source.data.snapshotForInspection(),before);
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>p.schedules[0].subtaskId='missing')),{code:'rescue-links'});
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>p.schedules[0].projectId='wrong-list')),{code:'rescue-links'});
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>p.counts.schedules=2)),{code:'rescue-incomplete'});
    const preview=await target.app.emergencyList.prepare(file),prior=await target.data.snapshotForInspection();
    const add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(row,...args){
        if(this.name==='Schedule')throw new Error('Synthetic schedule quota failure');
        return add.call(this,row,...args);
    };
    try{await assert.rejects(preview.restore(),/schedule quota failure/)}
    finally{IDBObjectStore.prototype.add=add;}
    assert.deepEqual(await target.data.snapshotForInspection(),prior);
    await seed(target.data,'Schedule',[{...outside,taskId:task.id}]);
    const dangling=await target.data.snapshotForInspection();
    await assert.rejects(preview.restore(),{code:'rescue-links'});
    assert.deepEqual(await target.data.snapshotForInspection(),dangling);
    await target.data.write(['Schedule'],tx=>tx.objectStore('Schedule').delete(outside.id));
    await preview.restore();
    const after=await target.data.snapshotForInspection();
    assert.deepEqual(after.localStorage,prior.localStorage);
    assert.deepEqual(after.indexedDB.Schedule,[schedule]);
    for(const [table,row] of [['Project',project],['Task',task],['Subtask',child]])
        assert.deepEqual(after.indexedDB[table].find(value=>value.id===row.id),row);
    await assert.rejects(preview.restore(),{code:'rescue-duplicate'});
    await seed(source.data,'Schedule',[{...schedule,state:-1}]);
    await assert.rejects(source.app.emergencyList.exportList(project.id),{code:'rescue-links'});
});

test('history-list batches carry 200 linked focus records, remain reward-excluded, and reject a corrupt or failed batch atomically',async t=>{
    const source=await createApplication(),target=await createApplication();
    t.after(source.dispose);t.after(target.dispose);
    const {project,task,child}=await fixture(source);
    const schedule=await source.app.business.command({type:'addSchedule',values:{taskId:task.id,subtaskId:child.id,
        projectId:project.id,endDate:source.clock.value+1800000,interval:900}});
    const history=Array.from({length:200},(_,i)=>{
        const endDate=source.clock.value-(i+1)*3600000;
        return {id:'linked-focus-'+String(i).padStart(3,'0'),objType:'POMODORO',state:0,taskId:task.id,subtaskId:child.id,
            projectId:project.id,endDate,creationDate:endDate-900000,interval:900,pomodoroInterval:1500,isManual:true,sync:0};
    });
    await seed(source.data,'Pomodoro',history);
    const before=await source.data.snapshotForInspection();
    const {file,summary}=await source.app.emergencyList.exportList(project.id);
    assert.equal(summary.focusRecords,200);assert.equal(summary.schedules,1);
    assert.deepEqual(await source.data.snapshotForInspection(),before);
    const expected=history.map(row=>({...row,emergencyHistory:true}));
    const payload=JSON.parse(Buffer.from(await file.arrayBuffer()).subarray(9,-32));
    assert.equal(payload.kind,'history-list');assert.deepEqual(payload.history,expected);
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>p.history[0].subtaskId='missing')),{code:'rescue-links'});
    await assert.rejects(target.app.emergencyList.prepare(await mutate(file,p=>delete p.history[0].emergencyHistory)),{code:'rescue-links'});
    await target.app.forest.dailyLaunch();
    const initial=await target.data.snapshotForInspection(),preview=await target.app.emergencyList.prepare(file);
    const add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(row,...args){
        if(this.name==='Pomodoro'&&row.id===history[100].id)throw new Error('Synthetic linked focus write failure');
        return add.call(this,row,...args);
    };
    try{await assert.rejects(preview.restore(),/linked focus write failure/)}
    finally{IDBObjectStore.prototype.add=add;}
    assert.deepEqual(await target.data.snapshotForInspection(),initial);
    await preview.restore();await target.app.business.refresh();
    await target.app.forest.rewards();
    const restored=await target.data.snapshotForInspection();
    assert.deepEqual(restored.indexedDB.Pomodoro,expected);
    assert.deepEqual(restored.indexedDB.Schedule,[schedule]);
    assert.deepEqual(restored.localStorage,initial.localStorage);
    assert.equal(target.app.business.report(history.at(-1).creationDate-1,source.clock.value).time,180000);
    await assert.rejects(preview.restore(),{code:'rescue-duplicate'});
    await seed(source.data,'Pomodoro',[{...history[0],id:'over-the-history-limit'}]);
    await assert.rejects(source.app.emergencyList.exportList(project.id),{code:'rescue-size'});
});
