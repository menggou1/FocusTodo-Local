const {test}=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{IDBObjectStore,IDBDatabase,IDBFactory}=require('fake-indexeddb');
const {createApplication,MemoryStorage,seed}=require('./core-helpers.cjs');
const name='FocusTodoStandalone.PomodoroDB6',prefix='FocusTodoStandalone.data.';
const signal=()=>new AbortController().signal;
async function open(t,options={}){
    const h=await createApplication({...options,capabilities:{storageVersion:'3.0.0'},application:{...options.application,storageVersion:'3.0.0'}});
    t.after(h.dispose);await h.data.publishStorageVersion();await h.app.repository.publishStorageVersion();return h;
}
async function reader(h){
    const {createEmergencyReader}=await import('../../standalone/services/emergency-reader.mjs');
    return createEmergencyReader({indexedDB:h.indexedDB,storage:h.physicalStorage,databaseName:name,storagePrefix:prefix,storageVersion:'3.0.0',crypto:globalThis.crypto,now:()=>Date.UTC(2026,11,14)});
}
const decode=async file=>JSON.parse(Buffer.from(await file.arrayBuffer()).subarray(9,-32));
function signed(json){
    const content=Buffer.concat([Buffer.from('FTRESCUE'),Buffer.from([1]),Buffer.from(json)]);
    return new Blob([content,createHash('sha256').update(content).digest()]);
}
async function fixture(t){
    const h=await open(t);h.storage.setItem('WorkInterval','1800');h.storage.setItem('ShortBreakInterval','420');
    h.storage.removeItem('LongBreakInterval');h.storage.setItem('LongBreakPomodoros','5');h.storage.setItem('Portrait','private fixture');
    const r=await reader(h);return {h,r};
}
test('sound rescue preserves missing values, rejects unknown audio and rolls back the entire change',async t=>{
    const source=await open(t),r=await reader(source);
    const values={TskCmpSnd:'false',WorkAlarm:'alm_Bell1',BreakAlarm:'alm_None',RtnVol:'42.5',WNVol:'20'};
    for(const [key,value] of Object.entries(values))source.storage.setItem(key,value);
    source.storage.removeItem('BgMusic');
    const sourceBefore=await source.data.snapshotForInspection();
    const {file,summary}=await r.sound.exportSettings(signal());
    assert.deepEqual(summary.values,{completeSoundEnabled:false,workAlarm:'alm_Bell1',breakAlarm:'alm_None',ringtoneVolume:42.5,whiteNoiseVolume:20});
    assert.deepEqual(summary.missing,['bgMusic']);
    assert.deepEqual(await source.data.snapshotForInspection(),sourceBefore);
    source.storage.setItem('WorkAlarm','alm_unknown');
    await assert.rejects(r.sound.exportSettings(signal()),{code:'rescue-settings-value'});
    let fault=false;
    const target=await open(t,{application:{fault(point){if(fault&&point==='preset-setting-written')throw Error('Synthetic sound failure')}}});
    target.storage.setItem('BgMusic','bgm_Rain');
    const before=await target.data.snapshotForInspection(),review=await target.app.emergencySound.prepare(file);
    assert.deepEqual(await target.data.snapshotForInspection(),before);
    fault=true;await assert.rejects(review.restore(),/Synthetic sound failure/);fault=false;
    assert.deepEqual(await target.data.snapshotForInspection(),before);
    const invalid=await decode(file);invalid.values.ringtoneVolume=101;
    await assert.rejects(target.app.emergencySound.prepare(signed(JSON.stringify(invalid))),{code:'rescue-settings-value'});
    await assert.rejects(target.app.emergencyTimerBehavior.prepare(file),{code:'rescue-format'});
    await review.restore();
    for(const [key,value] of Object.entries(values))assert.equal(target.storage.getItem(key),value);
    assert.equal(target.storage.getItem('BgMusic'),'bgm_Rain');
    const after=await target.data.snapshotForInspection();
    for(const key of Object.keys(values)){delete after.localStorage[key];delete before.localStorage[key]}
    assert.deepEqual(after,before);
});
test('startup settings rescue is bounded, only reads allowlisted values under existing gates, marks missing values and never writes',async t=>{
    const {h,r}=await fixture(t);
    const before=[...h.physicalStorage.values.entries()],getAll=IDBObjectStore.prototype.getAll,tx=IDBDatabase.prototype.transaction;
    const writes=h.physicalStorage.fault;const get=h.physicalStorage.getItem.bind(h.physicalStorage),readKeys=[];
    IDBObjectStore.prototype.getAll=()=>{throw Error('getAll forbidden')};
    IDBDatabase.prototype.transaction=function(stores,mode,...rest){assert.equal(mode,'readonly');return tx.call(this,stores,mode,...rest)};
    h.physicalStorage.fault=()=>{throw Error('write forbidden')};
    h.physicalStorage.getItem=key=>{readKeys.push(key);return get(key)};
    try{
        const {file,summary}=await r.settings.exportSettings(signal()),p=await decode(file);
        assert(file.size<4096);assert.deepEqual(summary.values,{workInterval:1800,shortBreakInterval:420,longBreakPomodoros:5});
        assert.deepEqual(summary.missing,['longBreakInterval']);assert.equal(p.kind,'timer-defaults');
        assert(!JSON.stringify(p).includes('private fixture'));assert.deepEqual(readKeys.map(k=>k.slice(prefix.length)),['WorkInterval','ShortBreakInterval','LongBreakInterval','LongBreakPomodoros']);
        assert.equal(r.settings.prepare,undefined);assert.deepEqual([...h.physicalStorage.values.entries()],before);
    }finally{IDBObjectStore.prototype.getAll=getAll;IDBDatabase.prototype.transaction=tx;h.physicalStorage.fault=writes;h.physicalStorage.getItem=get}
    h.storage.setItem('ShortBreakInterval','7e2');await assert.rejects(r.settings.exportSettings(signal()),{code:'rescue-settings-value'});
    for(const key of ['WorkInterval','ShortBreakInterval','LongBreakInterval','LongBreakPomodoros'])h.storage.removeItem(key);
    await assert.rejects(r.settings.exportSettings(signal()),{code:'rescue-empty'});
    h.storage.setItem('WorkInterval','1800');h.storage.setItem('FocusTodo.presetApplyJournal','pending');
    await assert.rejects(r.settings.exportSettings(signal()),{code:'rescue-busy'});h.storage.removeItem('FocusTodo.presetApplyJournal');
    await seed(h.data,'LocalMeta',[{id:'storage-version',protocol:1,family:'FocusTodoStandalone',appVersion:'4.0.0',schemaVersion:3}]);
    await assert.rejects(r.settings.exportSettings(signal()),{code:'incompatible-client'});
    const absent=await reader({indexedDB:new IDBFactory(),physicalStorage:new MemoryStorage()});
    await assert.rejects(absent.settings.exportSettings(signal()),{code:'rescue-no-library'});
});
test('restore previews exact present settings, rejects stale confirmation, journal rolls back all fields and preserves active timer and other data',async t=>{
    const {r}=await fixture(t),{file}=await r.settings.exportSettings(signal());
    let fault=false,writes=0;
    const h=await open(t,{application:{fault(point){if(fault&&point==='preset-setting-written'&&++writes===2)throw Error('Synthetic failure')}}});
    const {app,data,storage}=h;
    await app.settings.set('workInterval',1200);await app.settings.set('shortBreakInterval',300);await app.settings.set('longBreakInterval',660);
    await app.timer.command({type:'start',sessionId:'keep-active',config:app.settings.timerConfig()});await app.timer.command({type:'pause'});
    const live=await data.session(),before=await data.snapshotForInspection(),review=await app.emergencySettings.prepare(file);
    assert.deepEqual(review.changes,[{field:'workInterval',from:1200,to:1800},{field:'shortBreakInterval',from:null,to:420},{field:'longBreakPomodoros',from:null,to:5}]);
    assert.deepEqual(await data.snapshotForInspection(),before);
    await app.settings.set('workInterval',1320);await assert.rejects(review.restore(),{code:'rescue-conflict'});
    const checked=await app.emergencySettings.prepare(file),unchanged=await data.snapshotForInspection();
    fault=true;await assert.rejects(checked.restore(),/Synthetic failure/);fault=false;
    assert.deepEqual(await data.snapshotForInspection(),unchanged);assert.equal(storage.getItem('FocusTodo.presetApplyJournal'),null);
    await checked.restore();assert.equal(storage.getItem('WorkInterval'),'1800');assert.equal(storage.getItem('ShortBreakInterval'),'420');assert.equal(storage.getItem('LongBreakPomodoros'),'5');
    assert.equal(storage.getItem('LongBreakInterval'),'660');assert.deepEqual(await data.session(),live);
    const after=await data.snapshotForInspection(),keys=['WorkInterval','ShortBreakInterval','LongBreakPomodoros'];
    for(const key of keys){delete after.localStorage[key];delete unchanged.localStorage[key]}
    assert.deepEqual(after,unchanged);assert.equal(app.settings.getSnapshot().workInterval,1800);
    await assert.rejects(checked.restore(),{code:'rescue-conflict'});
});
test('strict settings rescue rejects wrong kind, duplicate keys, contradictory missing fields, unknown keys, malformed values, corruption and oversize',async t=>{
    const {r}=await fixture(t),{file}=await r.settings.exportSettings(signal()),h=await open(t),payload=await decode(file);
    const prepare=blob=>h.app.emergencySettings.prepare(blob),before=await h.data.snapshotForInspection();
    // An emergency file is not a full backup or a route to destructive replacement.
    await assert.rejects(h.app.backupV3.prepareRestore(file));
    await assert.rejects(h.app.backup.inspectImport(file));
    for(const mutate of [
        p=>p.kind='root-list',p=>p.values.workInterval='1800',p=>p.values.workInterval=0,p=>p.values.workInterval=28801,
        p=>p.values.longBreakPomodoros=101,p=>p.values.Portrait='private',p=>p.missing=[],p=>p.missing.push('longBreakInterval'),
        p=>{p.values={};p.missing=['workInterval','shortBreakInterval','longBreakInterval','longBreakPomodoros']},
    ]){
        const changed=structuredClone(payload);mutate(changed);await assert.rejects(prepare(signed(JSON.stringify(changed))));
    }
    await assert.rejects(prepare(signed(JSON.stringify(payload).replace('"workInterval":1800','"workInterval":1800,"workInterval":1800'))),{code:'rescue-format'});
    const bytes=new Uint8Array(await file.arrayBuffer());bytes[12]^=1;
    await assert.rejects(prepare(new Blob([bytes])),{code:'rescue-checksum'});
    await assert.rejects(prepare(new Blob([new Uint8Array(4097)])),{code:'rescue-size'});
    const c=new AbortController();c.abort();await assert.rejects(h.app.emergencySettings.prepare(file,c.signal),{name:'AbortError'});
    assert.deepEqual(await h.data.snapshotForInspection(),before);
    h.storage.setItem('WorkInterval','oops');await assert.rejects(prepare(file),{code:'rescue-settings-value'});
});

test('running timer retains captured settings; a failed rollback keeps durable old values and blocks further rescue until recovery',async t=>{
    const {r}=await fixture(t),{file}=await r.settings.exportSettings(signal()),h=await open(t);
    const {app,data,storage,physicalStorage}=h;
    await app.settings.set('workInterval',1200);await app.settings.set('shortBreakInterval',360);
    await app.timer.command({type:'start',sessionId:'running-unchanged',config:app.settings.timerConfig()});
    const current=await data.session(),review=await app.emergencySettings.prepare(file);
    // Simulate a full disk both during the second write and on rollback of the first.
    physicalStorage.fault=(method,key,value)=>{
        if(method==='set'&&(key===prefix+'ShortBreakInterval'&&value==='420'||key===prefix+'WorkInterval'&&value==='1200'))
            throw Error('Synthetic persistent write failure');
    };
    await assert.rejects(review.restore(),{code:'preset-recovery'});
    assert(storage.getItem('FocusTodo.presetApplyJournal'));assert.equal(app.settings.getSnapshot().workInterval,1200);
    await assert.rejects(app.emergencySettings.prepare(file),{code:'preset-recovery'});
    assert.deepEqual(await data.session(),current);
    physicalStorage.fault=()=>{};
    // The application's existing journal recovery runs under the normal protected setting operation.
    await app.repository.themeStorageOperation(()=>{});
    assert.equal(storage.getItem('FocusTodo.presetApplyJournal'),null);
    assert.equal(storage.getItem('WorkInterval'),'1200');assert.equal(storage.getItem('ShortBreakInterval'),'360');
    await (await app.emergencySettings.prepare(file)).restore();
    assert.equal(app.settings.getSnapshot().workInterval,1800);assert.deepEqual(await data.session(),current);
});


test('target preview cannot authorize writes after the exact published version marker changes',async t=>{
    const {r}=await fixture(t),{file}=await r.settings.exportSettings(signal()),h=await open(t);
    const review=await h.app.emergencySettings.prepare(file),raw=h.storage.getItem('WorkInterval');
    await seed(h.data,'LocalMeta',[{id:'storage-version',protocol:1,family:'FocusTodoStandalone',appVersion:'2.2.1',schemaVersion:3}]);
    await assert.rejects(review.restore(),{code:'resource-version'});assert.equal(h.storage.getItem('WorkInterval'),raw);
});

test('appearance rescue captures only explicit light/dark, distinguishes false from missing, retains all protected startup gates',async t=>{
    const {h,r}=await fixture(t);
    h.storage.setItem('DarkMode','false');h.storage.setItem('Theme','private-theme');h.storage.setItem('FocusTodo.externalNetwork','true');
    const snapshot=[...h.physicalStorage.values.entries()],get=h.physicalStorage.getItem.bind(h.physicalStorage),keys=[],fault=h.physicalStorage.fault;
    h.physicalStorage.getItem=key=>{keys.push(key);return get(key)};
    h.physicalStorage.fault=()=>{throw Error('write forbidden')};
    let file;
    try{
        const exported=await r.appearance.exportSettings(signal());file=exported.file;
        assert.deepEqual(exported.summary.values,{isDarkMode:false});assert.deepEqual(exported.summary.missing,[]);
        const payload=await decode(file);assert.equal(payload.kind,'appearance-display');assert.deepEqual(payload.values,{isDarkMode:false});
        assert.deepEqual(keys,[prefix+'DarkMode']);assert.deepEqual([...h.physicalStorage.values.entries()],snapshot);assert.equal(r.appearance.prepare,undefined);
        assert(file.size<4096);
    }finally{h.physicalStorage.getItem=get;h.physicalStorage.fault=fault}
    h.storage.setItem('DarkMode','true');assert.deepEqual((await r.appearance.exportSettings(signal())).summary.values,{isDarkMode:true});
    for(const value of ['','false ','0','null','dark']){h.storage.setItem('DarkMode',value);await assert.rejects(r.appearance.exportSettings(signal()),{code:'rescue-settings-value'})}
    h.storage.removeItem('DarkMode');await assert.rejects(r.appearance.exportSettings(signal()),{code:'rescue-empty'});
    h.storage.setItem('DarkMode','false');h.storage.setItem('FocusTodo.presetApplyJournal','pending');
    await assert.rejects(r.appearance.exportSettings(signal()),{code:'rescue-busy'});h.storage.removeItem('FocusTodo.presetApplyJournal');
    await seed(h.data,'LocalMeta',[{id:'storage-version',protocol:1,family:'FocusTodoStandalone',appVersion:'4.0.0',schemaVersion:3}]);
    await assert.rejects(r.appearance.exportSettings(signal()),{code:'incompatible-client'});
    const absent=await reader({indexedDB:new IDBFactory(),physicalStorage:new MemoryStorage()});
    await assert.rejects(absent.appearance.exportSettings(signal()),{code:'rescue-no-library'});
});
test('appearance preview accepts only its own boolean kind, rechecks target, rolls back and preserves other data, timer and backup compatibility',async t=>{
    const {h:source,r}=await fixture(t);source.storage.setItem('DarkMode','false');
    const {file}=await r.appearance.exportSettings(signal()),payload=await decode(file),timerFile=(await r.settings.exportSettings(signal())).file;
    let fault=false;
    const h=await open(t,{application:{fault(point){if(fault&&point==='preset-setting-written')throw Error('Synthetic appearance failure')}}});
    const {app,data,storage}=h;
    await app.settings.set('isDarkMode',true);
    await app.timer.command({type:'start',sessionId:'appearance-running',config:app.settings.timerConfig()});await app.timer.command({type:'pause'});
    const unchanged=await data.snapshotForInspection(),prepare=blob=>app.emergencyAppearance.prepare(blob);
    await assert.rejects(prepare(timerFile),{code:'rescue-format'});
    await assert.rejects(app.emergencySettings.prepare(file),{code:'rescue-format'});
    await assert.rejects(app.backupV3.prepareRestore(file));await assert.rejects(app.backup.inspectImport(file));
    for(const mutate of [
        p=>p.values.isDarkMode=null,p=>p.values.isDarkMode='false',p=>p.values.isDarkMode=0,p=>p.values.Theme='Leaf',
        p=>p.values.externalNetwork=true,p=>p.missing=['isDarkMode'],p=>{p.values={};p.missing=['isDarkMode']},
    ]){const changed=structuredClone(payload);mutate(changed);await assert.rejects(prepare(signed(JSON.stringify(changed))))}
    await assert.rejects(prepare(signed(JSON.stringify(payload).replace('"isDarkMode":false','"isDarkMode":true,"isDarkMode":false'))),{code:'rescue-format'});
    const bad=new Uint8Array(await file.arrayBuffer());bad[12]^=1;
    await assert.rejects(prepare(new Blob([bad])),{code:'rescue-checksum'});await assert.rejects(prepare(new Blob([new Uint8Array(4097)])),{code:'rescue-size'});
    assert.deepEqual(await data.snapshotForInspection(),unchanged);
    const stale=await prepare(file);assert.deepEqual(stale.changes,[{field:'isDarkMode',from:true,to:false}]);
    assert.deepEqual(await data.snapshotForInspection(),unchanged);
    await app.settings.set('isDarkMode',null);await assert.rejects(stale.restore(),{code:'rescue-conflict'});
    assert.equal(storage.getItem('DarkMode'),null);
    const before=await data.snapshotForInspection(),checked=await prepare(file);assert.deepEqual(checked.changes,[{field:'isDarkMode',from:null,to:false}]);
    fault=true;await assert.rejects(checked.restore(),/Synthetic appearance failure/);fault=false;
    assert.deepEqual(await data.snapshotForInspection(),before);assert.equal(storage.getItem('FocusTodo.presetApplyJournal'),null);
    await checked.restore();const after=await data.snapshotForInspection();
    assert.equal(storage.getItem('DarkMode'),'false');assert.equal(app.settings.getSnapshot().isDarkMode,false);
    delete after.localStorage.DarkMode;assert.deepEqual(after,before);
    const v3=await app.backupV3.export();const imported=await open(t);await (await imported.app.backupV3.prepareRestore(v3)).restore();
    assert.equal(imported.app.settings.getSnapshot().isDarkMode,false);
    const v1=(await app.backup.export({format:'json'})).data;assert.equal(v1.localStorage.DarkMode,'false');
});
