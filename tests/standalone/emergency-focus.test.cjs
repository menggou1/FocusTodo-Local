const test=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{IDBObjectStore}=require('fake-indexeddb');
const {createApplication,seed,rows}=require('./core-helpers.cjs');
const clock={value:new Date('2026-12-13T12:00:00').valueOf()};
const date='2026-12-10',start=+new Date(date+'T00:00:00'),end=+new Date('2026-12-11T00:00:00');
const row=(id,at=start+3600000,extra={})=>({id,objType:'POMODORO',state:0,creationDate:at,endDate:at,interval:3600,pomodoroInterval:1500,taskId:'',subtaskId:'',isManual:true,sync:0,...extra});
async function mutate(file,action){
    const bytes=Buffer.from(await file.arrayBuffer()),p=JSON.parse(bytes.subarray(9,-32));action(p);
    const signed=Buffer.concat([bytes.subarray(0,9),Buffer.from(JSON.stringify(p))]);
    return new Blob([signed,createHash('sha256').update(signed).digest()]);
}
async function fixture(h){
    const project=await h.app.business.command({type:'addProject',values:{name:'Focus source list',type:1000}});
    const task=await h.app.business.command({type:'addTask',values:{name:'Linked task',projectId:project.id}});
    const child=await h.app.business.command({type:'addSubtask',values:{name:'Linked child',taskId:task.id}});
    const a=row('boundary-start',start),b=row('timer-123:1',start+7200000,{isManual:false,sessionId:'timer-123',blockId:'timer-123:block:1',taskId:task.id,subtaskId:child.id,sync:1});
    await seed(h.data,'Pomodoro',[a,b,row('deleted',start+1,{state:-1}),row('boundary-end',end),row('before-start',start-1)]);
    return {project,task,child,records:[a,b]};
}
async function addRefs(h,{project,task,child}){
    await seed(h.data,'Project',[project]);await seed(h.data,'Task',[task]);await seed(h.data,'Subtask',[child]);
}
test('bounded end-date batch preserves links and exact time, no ledger/achievement rewards and V3 roundtrip retains marker',async t=>{
    const source=await createApplication({clock}),target=await createApplication({clock});t.after(source.dispose);t.after(target.dispose);
    const f=await fixture(source);
    const prior=await source.data.snapshotForInspection();
    const {file,summary}=await source.app.emergencyFocus.exportRange(date,date);
    assert.equal(summary.records,2);assert.equal(summary.deleted,1);assert.equal(summary.taskRefs,1);assert.equal(summary.subtaskRefs,1);
    assert.deepEqual(await source.data.snapshotForInspection(),prior);
    await assert.rejects(source.app.backupV3.inspect(file),{code:'v3-format'});
    await assert.rejects(source.app.backup.inspectImport(file));
    await assert.rejects(source.app.emergencyList.prepare(file),{code:'rescue-format'});
    await target.app.forest.dailyLaunch();await target.app.forest.syncAchievements();
    const baseline=await target.data.snapshotForInspection();
    const preview=await target.app.emergencyFocus.prepare(file);
    await assert.rejects(preview.restore(),{code:'rescue-reference'});assert.deepEqual(await target.data.snapshotForInspection(),baseline);
    await addRefs(target,f);
    const before=await target.data.snapshotForInspection();
    await preview.restore();const after=await target.data.snapshotForInspection();
    assert.deepEqual(after.localStorage,before.localStorage);assert.deepEqual(after.indexedDB.Task,before.indexedDB.Task);
    assert.deepEqual(after.indexedDB.Pomodoro,f.records.map(r=>({...r,sync:0,emergencyHistory:true})));
    assert.equal((await target.app.forest.rewards()).length,0);
    const earned=await target.app.forest.syncAchievements();
    assert.equal(earned.metrics.seconds,0);assert.equal(earned.metrics.days,0);assert.equal(earned.reward,0);
    assert.deepEqual((await target.data.snapshotForInspection()).localStorage,before.localStorage);
    assert.equal((await import('../../standalone/domain/reports.mjs')).aggregateRecords(after.indexedDB.Pomodoro,start-3600000,end).time,7200);
    await assert.rejects(preview.restore(),{code:'rescue-duplicate'});
    await target.app.business.command({type:'updateRecord',id:'boundary-start',changes:{interval:5400}});
    assert.equal((await rows(target.data,'Pomodoro')).find(r=>r.id==='boundary-start').emergencyHistory,true);
    const existing=(await rows(target.data,'Pomodoro')).find(r=>r.id==='boundary-start');
    const {emergencyHistory:_marker,...withoutMarker}=existing;
    assert.equal((await target.app.repository.putPomodoro(withoutMarker)).emergencyHistory,true);
    assert.equal((await rows(target.data,'Pomodoro')).find(r=>r.id==='boundary-start').emergencyHistory,true);
    await assert.rejects(target.app.business.command({type:'updateRecord',id:'boundary-start',changes:{emergencyHistory:false}}));
    await assert.rejects(preview.restore(),{code:'rescue-conflict'});
    const portable=await target.app.backupV3.export();
    const restored=await createApplication({clock});t.after(restored.dispose);
    await (await restored.app.backupV3.prepareRestore(portable)).restore();
    assert.equal((await rows(restored.data,'Pomodoro')).length,2);
    assert((await rows(restored.data,'Pomodoro')).every(r=>r.emergencyHistory===true));
    assert.equal((await restored.app.forest.rewards()).length,0);
    assert.equal((await restored.app.forest.syncAchievements()).reward,0);
    const legacy=(await target.app.backup.export({format:'json'})).data;
    const conflicted=JSON.stringify(legacy).replace('"emergencyHistory":true','"emergencyHistory":true,"emergencyHistory":false');
    const inspected=await target.app.backup.inspectImport(conflicted);
    assert(inspected.data.indexedDB.Pomodoro.every(r=>r.emergencyHistory===true));
    const compat=await target.app.backup.prepareCompatibilityExport();
    assert.equal(compat.summary.omittedRows,2);
    const json=JSON.parse(await compat.file.text());assert.equal(json.indexedDB.Pomodoro.length,0);
    // Normal new focus still settles.
    await target.app.business.command({type:'addRecord',values:{endDate:clock.value-3600000,interval:60,pomodoroInterval:1500}});
    assert.equal((await target.app.forest.rewards()).length,1);
});
test('missing batch, malformed ref, checksum, bounds and conflicting identity fail before writes',async t=>{
    const h=await createApplication({clock}),dest=await createApplication({clock});t.after(h.dispose);t.after(dest.dispose);
    const f=await fixture(h),{file}=await h.app.emergencyFocus.exportRange(date,date);
    const bytes=Buffer.from(await file.arrayBuffer()),bad=Buffer.from(bytes);bad[bad.length-1]^=1;
    await assert.rejects(h.app.emergencyFocus.prepare(new Blob([bad])),{code:'rescue-checksum'});
    await assert.rejects(h.app.emergencyFocus.prepare({size:1024*1024+1,arrayBuffer(){assert.fail('read too big')}}),{code:'rescue-size'});
    for(const [change,code] of [
        [p=>p.parts=2,'rescue-incomplete'],[p=>p.records.pop(),'rescue-incomplete'],
        [p=>p.references.tasks=[],'rescue-reference'],[p=>p.references.subtasks[0].taskId='missing','rescue-reference'],
        [p=>p.records[0].emergencyHistory=false,'rescue-focus-scope'],[p=>p.records[0].endDate=end,'rescue-focus-scope'],
        [p=>p.range.end+=1,'rescue-range'],[p=>p.records[1].id=p.records[0].id,'rescue-focus-scope'],
    ])await assert.rejects(h.app.emergencyFocus.prepare(await mutate(file,change)),{code});
    await assert.rejects(h.app.emergencyFocus.exportRange('2026-11-01',date),{code:'rescue-range'});
    await assert.rejects(h.app.emergencyFocus.exportRange('2026-12-12','2026-12-12'),{code:'rescue-empty'});
    await addRefs(dest,{...f,task:{...f.task,name:'Different target identity'}});
    const before=await dest.data.snapshotForInspection();
    await assert.rejects((await dest.app.emergencyFocus.prepare(file)).restore(),{code:'rescue-reference-conflict'});
    assert.deepEqual(await dest.data.snapshotForInspection(),before);
    const abort=new AbortController();abort.abort();
    await assert.rejects(h.app.emergencyFocus.exportRange(date,date,abort.signal),{name:'AbortError'});
    await assert.rejects(h.app.emergencyFocus.prepare(file,abort.signal),{name:'AbortError'});
    const active=await createApplication({clock});t.after(active.dispose);await addRefs(active,f);
    await active.app.timer.command({type:'start',sessionId:'timer-123'});
    const activeBefore=await active.data.snapshotForInspection();
    await assert.rejects((await active.app.emergencyFocus.prepare(file)).restore(),{code:'rescue-focus-session'});
    assert.deepEqual(await active.data.snapshotForInspection(),activeBefore);
});
test('source dangling refs or huge date, partial destination and middle-write fault reject the entire batch',async t=>{
    const source=await createApplication({clock}),target=await createApplication({clock});t.after(source.dispose);t.after(target.dispose);
    const f=await fixture(source),{file}=await source.app.emergencyFocus.exportRange(date,date);
    await seed(source.data,'Pomodoro',[row('bad-link',start+5,{taskId:'missing'})]);
    await assert.rejects(source.app.emergencyFocus.exportRange(date,date),{code:'rescue-reference'});
    await seed(source.data,'Pomodoro',[row('bad-link',start+5,{state:-1}),...Array.from({length:197},(_,i)=>row('extra-'+i,start+6))]);
    await assert.rejects(source.app.emergencyFocus.exportRange(date,date),{code:'rescue-size'});
    await addRefs(target,f);
    const preview=await target.app.emergencyFocus.prepare(file),before=await target.data.snapshotForInspection(),add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(value,...args){if(this.name==='Pomodoro'&&value.id===f.records[1].id)throw Error('Synthetic middle write failure');return add.call(this,value,...args)};
    try{await assert.rejects(preview.restore(),/middle write failure/)}finally{IDBObjectStore.prototype.add=add}
    assert.deepEqual(await target.data.snapshotForInspection(),before);
    const peer=await createApplication({clock,storage:target.physicalStorage,indexedDB:target.indexedDB});t.after(peer.dispose);
    const other=await peer.app.emergencyFocus.prepare(file);
    const results=await Promise.allSettled([preview.restore(),other.restore()]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.code,'rescue-duplicate');
    const partial=await createApplication({clock});t.after(partial.dispose);await addRefs(partial,f);
    await seed(partial.data,'Pomodoro',[f.records[0]]);
    const prior=await partial.data.snapshotForInspection();
    await assert.rejects((await partial.app.emergencyFocus.prepare(file)).restore(),{code:'rescue-conflict'});
    assert.deepEqual(await partial.data.snapshotForInspection(),prior);
});

test('source local calendar bounds span real DST days and remain valid in another destination timezone',async t=>{
    // The neighboring fixtures capture local midnight at module load. Restore
    // the effective IANA zone explicitly, even if TZ was initially absent:
    // deleting TZ is not a portable way to restore the runtime's local zone.
    const previous=process.env.TZ||Intl.DateTimeFormat().resolvedOptions().timeZone;
    try{
        process.env.TZ='America/New_York';
        const source=await createApplication({clock});t.after(source.dispose);
        for(const [label,next,hours] of [['2026-03-08','2026-03-09',23],['2026-11-01','2026-11-02',25]]){
            const from=+new Date(label+'T00:00:00'),to=+new Date(next+'T00:00:00');
            await seed(source.data,'Pomodoro',[row(label+'-first',from),row(label+'-last',to-1),row(label+'-outside',to)]);
            const {file,summary}=await source.app.emergencyFocus.exportRange(label,label);
            assert.equal(summary.end-summary.start,hours*3600000);assert.equal(summary.records,2);
            process.env.TZ='Etc/UTC';
            const dest=await createApplication({clock});t.after(dest.dispose);
            await (await dest.app.emergencyFocus.prepare(file)).restore();
            assert.deepEqual((await rows(dest.data,'Pomodoro')).map(r=>r.id),[label+'-first',label+'-last']);
            process.env.TZ='America/New_York';
        }
    }finally{process.env.TZ=previous}
    assert.equal(+new Date(date+'T00:00:00'),start,'DST test must restore the fixed fixture start');
    assert.equal(+new Date('2026-12-11T00:00:00'),end,'DST test must restore the fixed fixture end');
});

test('multiple independently checked files are bounded, preview all references, and commit together or not at all',async t=>{
    const source=await createApplication({clock}),target=await createApplication({clock});t.after(source.dispose);t.after(target.dispose);
    const f=await fixture(source);
    const second=row('later',end+3600000,{taskId:f.task.id,subtaskId:f.child.id});
    await seed(source.data,'Pomodoro',[second]);
    const a=(await source.app.emergencyFocus.exportRange(date,date)).file;
    const b=(await source.app.emergencyFocus.exportRange('2026-12-11','2026-12-11')).file;
    const service=target.app.emergencyFocus;
    const noRead={size:1024*1024+1,arrayBuffer(){assert.fail('must not read oversized selection')}};
    const untouched=await target.data.snapshotForInspection();
    await assert.rejects(service.prepareMany([a,noRead]),{code:'rescue-selection-size'});
    await assert.rejects(service.prepareMany([a,b,a,b,a]),{code:'rescue-selection-size'});
    await assert.rejects(service.prepareMany([a,a]),{code:'rescue-selection-overlap'});
    const overlapping=await mutate(b,p=>{p.range.first=date;p.range.start=start});
    await assert.rejects(service.prepareMany([a,overlapping]),{code:'rescue-selection-overlap'});
    const dup=await mutate(b,p=>p.records[0].id='boundary-start');
    await assert.rejects(service.prepareMany([a,dup]),{code:'rescue-selection-overlap'});
    const bad=Buffer.from(await b.arrayBuffer());bad[bad.length-1]^=1;
    await assert.rejects(service.prepareMany([a,new Blob([bad])]),{code:'rescue-checksum'});
    await assert.rejects(service.prepareMany([a,b]),{code:'rescue-reference'});
    assert.deepEqual(await target.data.snapshotForInspection(),untouched);
    await addRefs(target,f);
    const wrongIdentity=await mutate(b,p=>p.references.tasks[0].name='Different identity');
    await assert.rejects(service.prepareMany([a,wrongIdentity]),{code:'rescue-reference-conflict'});
    const controller=new AbortController();controller.abort();
    await assert.rejects(service.prepareMany([a,b],controller.signal),{name:'AbortError'});
    const preview=await service.prepareMany([a,b]),before=await target.data.snapshotForInspection();
    assert.equal(preview.summary.batches.length,2);assert.equal(preview.summary.records,4);assert.equal(preview.summary.deleted,1);
    await seed(target.data,'Task',[{...f.task,name:'Changed after preview'}]);
    const changed=await target.data.snapshotForInspection();
    await assert.rejects(preview.restore(),{code:'rescue-reference-conflict'});
    assert.deepEqual(await target.data.snapshotForInspection(),changed);
    await seed(target.data,'Task',[f.task]);
    const partial=await createApplication({clock});t.after(partial.dispose);await addRefs(partial,f);
    const stale=await partial.app.emergencyFocus.prepareMany([a,b]);
    // A single previously checked batch is imported by a competing action.
    await (await partial.app.emergencyFocus.prepare(a)).restore();
    const partialBefore=await partial.data.snapshotForInspection();
    await assert.rejects(stale.restore(),{code:'rescue-duplicate'});
    assert.deepEqual(await partial.data.snapshotForInspection(),partialBefore);
    const retry=await service.prepareMany([a,b]),add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(value,...args){if(this.name==='Pomodoro'&&value.id===second.id)throw Error('Second batch write failed');return add.call(this,value,...args)};
    try{await assert.rejects(retry.restore(),/Second batch write failed/)}finally{IDBObjectStore.prototype.add=add}
    assert.deepEqual(await target.data.snapshotForInspection(),before);
    const peer=await createApplication({clock,storage:target.physicalStorage,indexedDB:target.indexedDB});t.after(peer.dispose);
    const other=await peer.app.emergencyFocus.prepareMany([a,b]);
    await retry.restore();await assert.rejects(other.restore(),{code:'rescue-duplicate'});
    const after=await target.data.snapshotForInspection();
    assert.equal(after.indexedDB.Pomodoro.length,4);assert(after.indexedDB.Pomodoro.every(row=>row.emergencyHistory===true));
    assert.deepEqual(after.localStorage,before.localStorage);
    assert.deepEqual(after.indexedDB.Task,before.indexedDB.Task);
    assert.equal((await target.app.forest.rewards()).length,0);
    assert.equal((await target.app.forest.syncAchievements()).reward,0);
    const full=await target.app.backupV3.export(),restored=await createApplication({clock});t.after(restored.dispose);
    await (await restored.app.backupV3.prepareRestore(full)).restore();
    assert.deepEqual(await rows(restored.data,'Pomodoro'),after.indexedDB.Pomodoro);
});
