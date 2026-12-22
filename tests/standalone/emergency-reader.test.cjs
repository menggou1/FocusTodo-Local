const test=require('node:test');
const assert=require('node:assert/strict');
const {IDBFactory,IDBObjectStore,IDBDatabase}=require('fake-indexeddb');
const {createApplication,MemoryStorage}=require('./core-helpers.cjs');
const name='FocusTodoStandalone.PomodoroDB6',prefix='FocusTodoStandalone.data.',lockName=name+'-maintenance-lock';
const signal=()=>new AbortController().signal;
async function reader(indexedDB,storage,waitMs=2500){
    const {createEmergencyReader}=await import('../../standalone/services/emergency-reader.mjs');
    return createEmergencyReader({indexedDB,storage,databaseName:name,storagePrefix:prefix,storageVersion:'3.0.0',crypto:globalThis.crypto,now:()=>Date.UTC(2026,11,14),waitMs});
}
async function fixture(t){
    const h=await createApplication({capabilities:{storageVersion:'3.0.0'}});
    t.after(h.dispose);await h.data.publishStorageVersion();
    const p=await h.app.business.command({type:'addProject',values:{name:'Reader list',type:1000}});
    const task=await h.app.business.command({type:'addTask',values:{name:'Reader task',projectId:p.id}});
    return {h,p,task,r:await reader(h.indexedDB,h.physicalStorage)};
}
const open=(factory,name,version)=>new Promise((resolve,reject)=>{const q=factory.open(name,version);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
async function meta(h,action){
    const db=await open(h.indexedDB,name,4);
    await new Promise((resolve,reject)=>{const tx=db.transaction('LocalMeta','readwrite');action(tx.objectStore('LocalMeta'));tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
    db.close();
}
test('rescue reader needs an existing protected current-schema library, never creates or opens known future schema',async()=>{
    const factory=new IDBFactory(),storage=new MemoryStorage(),r=await reader(factory,storage);
    await assert.rejects(r.discover(signal()),{code:'rescue-no-library'});assert.deepEqual(await factory.databases(),[]);
    (await open(factory,name,5)).close();const before=await factory.databases();
    const original=factory.open;factory.open=()=>{throw Error('Must not open known higher schema')};
    try{await assert.rejects(r.discover(signal()),{code:'incompatible-client'});assert.deepEqual(await factory.databases(),before)}
    finally{factory.open=original}
});
test('startup reader exports from a single readonly snapshot without getAll, writes or restore capability',async t=>{
    const {h,p,task,r}=await fixture(t);
    const oldGetAll=IDBObjectStore.prototype.getAll,oldTx=IDBDatabase.prototype.transaction;
    const oldFault=h.physicalStorage.fault;let reads=0;
    IDBObjectStore.prototype.getAll=()=>{throw Error('getAll forbidden')};
    IDBDatabase.prototype.transaction=function(stores,mode,...args){assert.equal(mode,'readonly');reads++;return oldTx.call(this,stores,mode,...args)};
    h.physicalStorage.fault=()=>{throw Error('storage mutation forbidden')};
    try{
        const list=await r.discover(signal());assert.deepEqual(list.projects.map(p=>p.id),[p.id]);
        const file=await r.list.exportList(p.id,signal());assert.equal(file.summary.tasks,1);
        assert.equal(JSON.parse(Buffer.from(await file.file.arrayBuffer()).subarray(9,-32)).tasks[0].id,task.id);
        assert.equal(r.list.prepare,undefined);assert.equal(r.focus.prepare,undefined);assert(reads>=4);
    }finally{IDBObjectStore.prototype.getAll=oldGetAll;IDBDatabase.prototype.transaction=oldTx;h.physicalStorage.fault=oldFault}
});
test('missing marker, pending cross-store journal and stale higher version all fail closed',async t=>{
    const {h,p,r}=await fixture(t);
    h.physicalStorage.setItem(prefix+'FocusTodo.themeJournal','synthetic');
    await assert.rejects(r.list.exportList(p.id,signal()),{code:'rescue-busy'});
    h.physicalStorage.removeItem(prefix+'FocusTodo.themeJournal');
    await meta(h,s=>s.put({id:'settings-journal'}));await assert.rejects(r.discover(signal()),{code:'rescue-busy'});
    await meta(h,s=>{s.delete('settings-journal');s.delete('storage-version')});
    await assert.rejects(r.discover(signal()),{code:'incompatible-client'});
    await meta(h,s=>s.put({id:'storage-version',family:'FocusTodoStandalone',protocol:1,appVersion:'4.0.0',schemaVersion:4}));
    await assert.rejects(r.list.exportList(p.id,signal()),{code:'incompatible-client',versionReason:'newer'});
});
test('occupied maintenance lease stops read, cancellation releases attempt and retry succeeds',async t=>{
    const {h,p}=await fixture(t),r=await reader(h.indexedDB,h.physicalStorage,100);
    const db=await open(h.indexedDB,lockName,1),tx=db.transaction('ownership','readwrite');
    let held=true;const complete=new Promise(resolve=>tx.oncomplete=resolve);
    await new Promise(resolve=>{
        function hold(){const req=tx.objectStore('ownership').getKey('active');req.onsuccess=()=>{resolve();if(held)hold()}}
        hold();
    });
    try{
        await assert.rejects(r.discover(signal()),{code:'rescue-busy'});
        const c=new AbortController(),attempt=r.list.exportList(p.id,c.signal);c.abort();
        await assert.rejects(attempt,{name:'AbortError'});
    }finally{held=false;await complete;db.close()}
    const retry=await reader(h.indexedDB,h.physicalStorage);
    assert.equal((await retry.list.exportList(p.id,signal())).summary.tasks,1);
});
