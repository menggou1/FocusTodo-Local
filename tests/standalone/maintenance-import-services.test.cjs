const test=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createApplication}=require('./core-helpers.cjs');
const day=86400000, now=Date.UTC(2026,11,28,12);
const focus={id:'focus',state:0,endDate:now-day-60000,interval:120,pomodoroInterval:1500};
function ledger(overrides={}){
    return {version:2,fields:{Sunlight:'500',LaunchReward:'[]',DailyTaskReward:'[]',PomodoroReward:'[]',TaskReward:'[]'},
        day:'',awarded:0,baseline:now-3*day,lifetime:36500,badges:1,makeupCards:1,focus:{'id:focus':2},
        pending:[],calendar:{},log:[],achievements:{},...overrides};
}
const empty=()=>({Task:[],Pomodoro:[]});
const source=state=>({'FocusTodo.forestState':JSON.stringify(state)});
function envelope(payload,marker=2){
    // Test-only signed encoding-2 fixture. Production backup writers remain V2.
    const bytes=Buffer.concat([Buffer.from('FTBACKUP'),Buffer.from([3,marker]),Buffer.from(JSON.stringify(payload))]);
    return new Blob([bytes,createHash('sha256').update(bytes).digest()]);
}
test('V3 cumulative source is converted to native growth with proven payment deduplication',async()=>{
    const {convertForest}=await import('../../standalone/services/v3-import/forest-conversion.mjs');
    const state=ledger({focusPaid:{'id:focus':2}});
    const original={Task:[],Pomodoro:[focus]};
    const converted=convertForest(source(state),original,original,now);
    const native=JSON.parse(converted.settings['FocusTodo.forestState']);
    assert.equal(native.version,1);
    assert.equal(native.fields.Sunlight,'36500');
    assert.deepEqual(JSON.parse(native.fields.PomodoroReward),[{id:'focus',completedDate:focus.endDate}]);
    for(const key of ['lifetime','badges','log','focus','focusPaid','pending','calendar','makeupCards'])assert(!Object.hasOwn(native,key));
    assert.equal(converted.summary.current,500);
    assert.equal(converted.summary.badges,1);
});
test('unsafe paid, forfeited or excluded focus sources never generate new receipts',async()=>{
    const {convertForest}=await import('../../standalone/services/v3-import/forest-conversion.mjs');
    const original={Task:[],Pomodoro:[focus]};
    for(const state of [ledger(),ledger({focus:{'id:focus':0}}),ledger({focusForfeited:{'id:focus':2}})]){
        assert.throws(()=>convertForest(source(state),original,original,now),{code:'v3-forest-conflict'});
    }
    const pending={itemType:0,id:focus.id,date:focus.endDate,powerValue:2};
    const state=ledger({pending:[pending]});
    const converted=convertForest(source(state),original,original,now);
    assert.equal(converted.summary.pendingRetained,1);
    const expired=convertForest(source(state),original,original,now+2*day);
    assert.equal(expired.summary.pendingLost,1);
    assert.equal(expired.summary.pendingLostGrams,2);
    assert.equal(JSON.parse(JSON.parse(expired.settings['FocusTodo.forestState']).fields.PomodoroReward).length,0);
});
test('V3 inspection, corruption, unsupported markers, mandatory backup and failure rollback',async t=>{
    let faultPoint='';
    const h=await createApplication({clock:{value:now},application:{fault(point){if(point===faultPoint){faultPoint='';throw Error('injected '+point)}}}});
    t.after(h.dispose);
    await h.app.business.command({type:'addTask',values:{id:'original',name:'Original'}});
    const snapshot=(await h.app.backup.export({format:'json'})).data;
    const input={schema:3,created:new Date(now).toISOString(),indexedDB:structuredClone(snapshot.indexedDB),localStorage:{...source(ledger({focus:{}})),WorkInterval:'600'}};
    input.indexedDB.Task[0].name='Replacement';
    const file=envelope(input), before=(await h.app.backup.export({format:'json'})).data;
    const check=async()=>{const after=(await h.app.backup.export({format:'json'})).data;assert.deepEqual(after.indexedDB,before.indexedDB);assert.deepEqual(after.localStorage,before.localStorage)};
    await assert.rejects(h.app.backup.restore(file),/not reviewed/);await check();
    await assert.rejects(h.app.backup.inspect(envelope(input,9)),{code:'v3-format'});await check();
    const corrupt=Buffer.from(await file.arrayBuffer());corrupt[corrupt.length-1]^=1;
    await assert.rejects(h.app.backup.inspect(new Blob([corrupt])),{code:'v3-checksum'});await check();
    await assert.rejects(h.app.backup.inspect(new Blob([corrupt.subarray(0,40)])));await check();
    const preview=await h.app.backup.inspect(file);assert.equal(preview.compatibility.forest.nativeSunlight,36500);await check();
    for(const point of ['pre-import-snapshot','replacement-rows','settings-apply']){
        faultPoint=point;
        await assert.rejects(h.app.backup.restore(file),/injected/);await check();
    }
    await h.app.backup.restore(file,{backup:false});
    assert(h.backups.length>0);
    assert(h.backups.every(row=>row.meta.exportVersion===2));
    const converted=(await h.app.backup.export({format:'json'})).data;
    assert.equal(converted.meta.exportVersion,2);
    assert.equal(converted.indexedDB.Task[0].name,'Replacement');
    assert.equal(JSON.parse(converted.localStorage['FocusTodo.forestState']).version,1);
});
