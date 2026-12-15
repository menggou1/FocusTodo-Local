const assert = require('node:assert/strict');
const { test } = require('node:test');
const { IDBFactory,IDBObjectStore,IDBKeyRange } = require('fake-indexeddb');

const signal = () => new AbortController().signal;
const name = 'isolated-image-stage';
async function fixture() {
    const {createImageStage}=await import('../../standalone/services/image-stage.mjs');
    const indexedDB = new IDBFactory();
    const source = {value:'initial', reads:0, changeAt:Infinity, blocked:false};
    let tail=Promise.resolve();
    const {prepare,prepareImport,revokeCandidate,clear,inspect,inspectDetailed}=createImageStage({
        indexedDB, name, crypto:globalThis.crypto,keyRange:IDBKeyRange,
        protectSource:body=>{
            const run=tail.then(async()=>{
                if(source.blocked)throw Error('already locked');
                await source.beforeWrite?.();
                return body();
            });
            tail=run.catch(()=>{});
            return run;
        },
        protectImport: body=>{
            const run=tail.then(async()=>{
                if(source.versionBlocked)throw Object.assign(Error('Not published'),{code:'resource-version'});
                if(source.blocked)throw Error('already locked');
                return body(()=>{if(source.leaseLost)throw Error('Lost lease')});
            });
            tail=run.catch(()=>{});
            return run;
        },
        resourceVersion:{clientVersion:'3.0.0',schemaVersion:3},
        capture() {
            const portrait=++source.reads>=source.changeAt?'foreign write':source.value;
            return {portrait, active:'custom_sample', theme:null, metadata:source.metadata??null};
        },
        async scan(snapshot,_signal,accept) {
            const bytes=new TextEncoder().encode(snapshot.portrait);
            await accept({kind:'avatar',themeId:null,mime:'image/png',bytes});
            await accept({kind:'wallpaper',themeId:'custom_sample',mime:'image/png',bytes});
            return {counts:{asset:{readable:2,damaged:source.complete?0:1,unclassified:source.complete?0:1}},excludedEntries:source.complete?0:1,
                unscannedEntries:0,cachedBing:true,libraryState:'readable',activeState:'present',knownThemes:['custom_sample'],
                references:[{kind:'avatar',themeId:null,state:'readable'},{kind:'wallpaper',themeId:'custom_sample',state:'readable'},
                    {kind:'avatarOriginal',themeId:null,state:'absent'}]};
        },
    });
    function read() {
        return new Promise((resolve,reject)=>{
            const open=indexedDB.open(name);
            open.onsuccess=()=>{
                const db=open.result, req=db.transaction('snapshots').objectStore('snapshots').get('verified');
                req.onsuccess=()=>{ db.close(); resolve(req.result); };
                req.onerror=()=>{ db.close(); reject(req.error); };
            };
            open.onerror=()=>reject(open.error);
        });
    }
    return {prepare,prepareImport,revokeCandidate,clear,inspect,inspectDetailed,indexedDB,source,read};
}

test('image staging prepares without opening IndexedDB; quota and cancellation before confirm make no writes', async()=>{
    const {prepare,indexedDB}=await fixture();
    const staging=await prepare(signal());
    assert.deepEqual(staging.preview,{refs:2,unique:1,bytes:7,reserve:65543,skipped:2,excluded:2,libraryUnknown:false,missingActive:false});
    await assert.rejects(staging.commit(signal(),staging.preview.reserve-1),{code:'quota'});
    const abort=new AbortController();
    abort.abort();
    await assert.rejects(staging.commit(abort.signal,null),{name:'AbortError'});
    assert.deepEqual(await indexedDB.databases(),[]);
});

test('image staging matches unique original bytes and keeps per-role references on reuse', async()=>{
    const {prepare,read}=await fixture();
    const staging=await prepare(signal());
    assert.equal(await staging.commit(signal(),staging.preview.reserve),'created');
    const copy=await read();
    assert.equal(copy.activeTheme,'custom_sample');
    assert.deepEqual(copy.refs.map(ref=>[ref.kind,ref.themeId]),[['avatar',null],['wallpaper','custom_sample']]);
    assert.equal(copy.resources.length,1);
    assert.equal(copy.refs[0].digest,copy.resources[0].digest);
    assert.equal(copy.refs[1].digest,copy.resources[0].digest);
    assert.equal(await copy.resources[0].blob.text(),'initial');
    assert.equal(await (await prepare(signal())).commit(signal(),null),'reused');
});

test('a late out-of-protocol source change aborts the tentative stage while retaining the verified copy',async()=>{
    const {prepare,source,read}=await fixture();
    await (await prepare(signal())).commit(signal(),null);
    source.value='replacement';
    const candidate=await prepare(signal());
    // Source check before opening, after acquiring coordination, before put,
    // then again after read-back and just before IndexedDB can commit.
    source.changeAt=source.reads+4;
    await assert.rejects(candidate.commit(signal(),null),{code:'source-changed'});
    assert.equal(await (await read()).resources[0].blob.text(),'initial');
    source.changeAt=Infinity;
    source.blocked=true;
    await assert.rejects(candidate.commit(signal(),null),{code:'locked'});
    assert.equal(await (await read()).resources[0].blob.text(),'initial');
});

test('clearing requires no database for empty storage and fences an earlier confirmation',async()=>{
    const {prepare,clear,read,indexedDB}=await fixture();
    assert.equal(await clear(signal()),'empty');
    assert.deepEqual(await indexedDB.databases(),[]);
    await (await prepare(signal())).commit(signal(),null);
    const older=await prepare(signal());
    assert.equal(await clear(signal()),'cleared');
    assert.equal(await read(),undefined);
    assert.equal(await clear(signal()),'empty');
    await assert.rejects(older.commit(signal(),null),{code:'cleared'});
    assert.equal(await read(),undefined);
    assert.equal(await (await prepare(signal())).commit(signal(),null),'created');
});

test('clear follows an in-flight write and removes its committed bytes',async()=>{
    const {prepare,clear,source,read}=await fixture();
    const candidate=await prepare(signal());
    let release, entered;
    const began=new Promise(resolve=>{entered=resolve});
    const gate=new Promise(resolve=>{release=resolve});
    source.beforeWrite=()=>{
        source.beforeWrite=null;
        entered();
        return gate;
    };
    const writing=candidate.commit(signal(),null);
    await began;
    const clearing=clear(signal());
    release();
    assert.equal(await writing,'created');
    assert.equal(await clearing,'cleared');
    assert.equal(await read(),undefined);
});

test('the existing-only probe cannot persist a new database without the listing API',async()=>{
    const {clear,indexedDB}=await fixture();
    indexedDB.databases=undefined;
    assert.equal(await clear(signal()),'empty');
    assert.deepEqual(await IDBFactory.prototype.databases.call(indexedDB),[]);
});

test('read-only staging comparison verifies bytes, known absent sources and unknown coverage',async()=>{
    const {prepare,inspect,indexedDB,read}=await fixture();
    const none={references:[],knownThemes:[],libraryState:'readable',unscannedEntries:0};
    assert.deepEqual(await inspect(none,[],signal()),{state:'empty'});
    assert.deepEqual(await indexedDB.databases(),[]);
    await (await prepare(signal())).commit(signal(),null);
    const avatar={kind:'avatar',themeId:null}, extra={kind:'thumbnail',themeId:'custom_sample'};
    const scope={...none,references:[{...avatar,state:'readable'}]};
    const usable=[{...avatar,bytes:new TextEncoder().encode('changed')},{...extra,bytes:new Uint8Array([5])}];
    const original=await read();
    const result=await inspect(scope,usable,signal());
    assert.deepEqual(result.results.map(row=>row.state).sort(),['changed','missingSource','sourceOnly']);
    assert.equal(result.unlinked,0);
    assert.deepEqual((await inspect({...scope,unscannedEntries:1},usable,signal())).results.map(row=>row.state).sort(),
        ['changed','sourceOnly','unknownSource']);
    assert.deepEqual(await read(),original);
    indexedDB.databases=undefined;
    assert.deepEqual(await inspect(none,[],signal()),{state:'unavailable'});
});

test('inspection stops before reading staged content beyond its byte limit',async()=>{
    const {prepare,read,inspect,indexedDB}=await fixture();
    await (await prepare(signal())).commit(signal(),null);
    const snapshot=await read();
    snapshot.resources[0].blob=new Blob([new Uint8Array(10*1024*1024+1)]);
    const db=await new Promise((resolve,reject)=>{
        const q=indexedDB.open(name);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
    });
    try{
        await new Promise((resolve,reject)=>{
            const tx=db.transaction('snapshots','readwrite');
            tx.objectStore('snapshots').put(snapshot,'verified');
            tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
        });
        const inventory={references:[],knownThemes:[],libraryState:'readable',unscannedEntries:0};
        assert.deepEqual(await inspect(inventory,[],signal()),{state:'limited'});
        assert.equal((await read()).resources[0].blob.size,10*1024*1024+1);
    }finally{db.close()}
});

test('resource preparation rejects incomplete sources and never creates its own database',async()=>{
    const {prepareImport,indexedDB,source}=await fixture();
    const incomplete=await prepareImport(signal());
    assert.equal(incomplete.preview.state,'blocked');assert.equal(incomplete.commit,undefined);
    source.complete=true;
    const noStage=await prepareImport(signal());
    assert.equal(noStage.preview.state,'needs-stage');assert.equal(noStage.commit,undefined);
    assert.deepEqual(await indexedDB.databases(),[]);
    source.versionBlocked=true;
    await assert.rejects(prepareImport(signal()),{code:'resource-version'});
});
test('resource preparation binds exact source and stable independent references to verified staged Blobs',async()=>{
    const {prepare,prepareImport,clear,read,source}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const original=await read(),candidate=await prepareImport(signal());
    assert.equal(candidate.preview.state,'ready');assert.equal(candidate.preview.resources,1);
    assert.equal(candidate.preview.refs,2);assert.equal((await read()).importPlan,undefined);
    const abort=new AbortController();abort.abort();
    await assert.rejects(candidate.commit(abort.signal,null),{name:'AbortError'});
    await assert.rejects(candidate.commit(signal(),1),{code:'quota'});
    assert.deepEqual(await read(),original);
    assert.equal(await candidate.commit(signal(),null),'prepared');
    const copy=await read(),plan=copy.importPlan;
    assert.deepEqual({...copy,importPlan:undefined},{...original,importPlan:undefined});
    assert.equal(plan.clientVersion,'3.0.0');assert.equal(plan.schemaVersion,3);
    assert.match(plan.sourceDigest,/^[a-f0-9]{64}$/);
    assert.equal(plan.resources[0].id,'sha256:'+copy.resources[0].digest);
    assert.deepEqual(plan.references.map(ref=>ref.id),['avatar/','wallpaper/custom_sample']);
    assert(plan.references.every(ref=>ref.resourceId===plan.resources[0].id));
    const again=await prepareImport(signal());assert.equal(again.preview.state,'prepared');
    assert.equal(await again.commit(signal(),null),'reused');
    assert.deepEqual(await read(),copy);
    source.metadata='changed metadata, identical image bytes';
    const changed=await prepareImport(signal());assert.equal(changed.preview.state,'ready');
    await assert.rejects(again.commit(signal(),null),{code:'source-changed'});
    assert.notEqual(changed.preview.sourceDigest,plan.sourceDigest);
    assert.equal(await changed.commit(signal(),null),'prepared');
    assert.deepEqual((await read()).importPlan.resources,plan.resources);
    source.metadata=null;
    const beforeClear=await prepareImport(signal());
    await clear(signal());assert.equal(await read(),undefined);
    await assert.rejects(beforeClear.commit(signal(),null),{code:'cleared'});
});
test('resource preparation rejects source drift, stale stage or failed readback and quota without changing prior staged bytes',async()=>{
    const {prepare,prepareImport,read,source}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const first=await read(),late=await prepareImport(signal());
    source.value='other';
    await assert.rejects(late.commit(signal(),null),{code:'source-changed'});
    assert.equal((await prepareImport(signal())).preview.state,'needs-stage');
    source.value='initial';
    const trial=await prepareImport(signal());
    const put=IDBObjectStore.prototype.put;
    try{
        IDBObjectStore.prototype.put=function(value,key){
            if(this.name==='snapshots'&&value?.importPlan)throw new DOMException('Synthetic quota rejection','QuotaExceededError');
            return put.call(this,value,key);
        };
        await assert.rejects(trial.commit(signal(),null),{code:'quota'});
        assert.deepEqual(await read(),first);
        IDBObjectStore.prototype.put=function(value,key){
            if(this.name==='snapshots'&&value?.importPlan)value={...value,importPlan:{...value.importPlan,sourceDigest:'wrong'}};
            return put.call(this,value,key);
        };
        await assert.rejects(trial.commit(signal(),null),{code:'verification'});
        assert.deepEqual(await read(),first);
    }finally{IDBObjectStore.prototype.put=put}
    source.versionBlocked=true;
    await assert.rejects(trial.commit(signal(),null),{code:'resource-version'});
    assert.deepEqual(await read(),first);
});
test('resource preparation requires the exact published storage version in the real maintenance coordinator',async t=>{
    const {createApplication}=require('./core-helpers.cjs');
    const h=await createApplication({capabilities:{storageVersion:'3.0.0'}});t.after(h.dispose);
    const operation=body=>h.data.themeStorageOperation(body,{inspect:true,resourcePreparation:true});
    let entered=0;
    await assert.rejects(operation(()=>{entered++}),{code:'resource-version'});
    assert.equal(entered,0);
    await h.data.publishStorageVersion();
    await operation(guard=>{guard();entered++});
    assert.equal(entered,1);
    const name='FocusTodoStandalone.PomodoroDB6';
    const db=await new Promise((resolve,reject)=>{const q=h.indexedDB.open(name,3);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
    try{
        await new Promise((resolve,reject)=>{
            const tx=db.transaction('LocalMeta','readwrite');
            tx.objectStore('LocalMeta').put({id:'storage-version',family:'FocusTodoStandalone',protocol:1,appVersion:'2.2.1',schemaVersion:3});
            tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
        });
        await assert.rejects(operation(()=>{entered++}),{code:'resource-version'});
        assert.equal(entered,1);
    }finally{db.close()}
});

async function stageKeys(factory,put){
    const db=await new Promise((resolve,reject)=>{const q=factory.open(name);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
    try{
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction('snapshots',put?'readwrite':'readonly'),store=tx.objectStore('snapshots');
            if(put)store.put(put.value,put.key);
            const req=store.getAllKeys();tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);
        });
    }finally{db.close()}
}
test('resource rehearsal writes separate content and reference rows, reads exact bytes, then intentionally rolls back; repeated runs retain no copy',async()=>{
    const {prepare,prepareImport,source,indexedDB,read}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const candidate=await prepareImport(signal()),unprepared=await read();
    await assert.rejects(candidate.rehearse(signal(),null),{code:'verification'});
    assert.deepEqual(await read(),unprepared);
    await candidate.commit(signal(),null);
    const before=await read(),keys=await stageKeys(indexedDB),writes=[],native=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(row,key){
        if(String(key).startsWith('resource-import-rehearsal/v1/'))writes.push({row,key});
        return native.call(this,row,key);
    };
    try{
        for(let i=0;i<2;i++){
            const result=await candidate.rehearse(signal(),null);
            assert.deepEqual(result,{resources:1,references:2,bytes:7,sourceDigest:before.importPlan.sourceDigest});
            assert.deepEqual(await stageKeys(indexedDB),keys);assert.deepEqual(await read(),before);
        }
    }finally{IDBObjectStore.prototype.add=native}
    const resources=writes.filter(row=>row.key.includes('/resource/')),refs=writes.filter(row=>row.key.includes('/reference/'));
    assert.equal(resources.length,2);assert.equal(refs.length,4);
    assert.deepEqual(resources[0].row.id,before.importPlan.resources[0].id);
    assert.deepEqual(new Uint8Array(await resources[0].row.blob.arrayBuffer()),new TextEncoder().encode('initial'));
    assert.equal(resources[0].row.blob.type,'image/png');assert(refs.every(row=>row.row.resourceId===resources[0].row.id));
    assert.equal((await indexedDB.databases()).length,1);
});
test('resource rehearsal rejects unknown candidate keys, stale source, quota and corrupt readback without altering stage',async()=>{
    const {prepare,prepareImport,source,indexedDB,read}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const trial=await prepareImport(signal());await trial.commit(signal(),null);
    const before=await read(),keys=await stageKeys(indexedDB),native=IDBObjectStore.prototype.add;
    await assert.rejects(trial.rehearse(signal(),1),{code:'quota'});
    source.versionBlocked=true;await assert.rejects(trial.rehearse(signal(),null),{code:'resource-version'});source.versionBlocked=false;
    source.metadata='different';await assert.rejects(trial.rehearse(signal(),null),{code:'source-changed'});source.metadata=null;
    try{
        let count=0;
        IDBObjectStore.prototype.add=function(row,key){
            if(String(key).startsWith('resource-import-rehearsal/v1/')&&++count===2)throw new DOMException('Synthetic quota','QuotaExceededError');
            return native.call(this,row,key);
        };
        await assert.rejects(trial.rehearse(signal(),null),{code:'quota'});
        assert.deepEqual(await stageKeys(indexedDB),keys);
        IDBObjectStore.prototype.add=function(row,key){
            if(String(key).includes('/resource/'))row={...row,blob:new Blob([new Uint8Array(row.bytes)],{type:row.mime})};
            return native.call(this,row,key);
        };
        await assert.rejects(trial.rehearse(signal(),null),{code:'verification'});
        assert.deepEqual(await stageKeys(indexedDB),keys);
        IDBObjectStore.prototype.add=function(row,key){
            if(String(key).includes('/reference/'))source.metadata='changed mid-transaction';
            return native.call(this,row,key);
        };
        await assert.rejects(trial.rehearse(signal(),null),{code:'source-changed'});
        source.metadata=null;
    }finally{IDBObjectStore.prototype.add=native}
    assert.deepEqual(await read(),before);assert.deepEqual(await stageKeys(indexedDB),keys);
    const occupied=await stageKeys(indexedDB,{key:'resource-import-rehearsal/v1/foreign',value:{sentinel:1}});
    await assert.rejects(trial.rehearse(signal(),null),{code:'candidate-conflict'});
    assert.deepEqual(await stageKeys(indexedDB),occupied);assert.deepEqual(await read(),before);
});
test('resource rehearsal abort during actual candidate readback restores all scratch keys and never returns a success result',async()=>{
    const {prepare,prepareImport,source,indexedDB,read}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const trial=await prepareImport(signal());await trial.commit(signal(),null);
    const before=await read(),keys=await stageKeys(indexedDB),native=IDBObjectStore.prototype.add,readBlob=Blob.prototype.arrayBuffer;
    const controller=new AbortController();let release,entered;
    const reached=new Promise(resolve=>entered=resolve);
    IDBObjectStore.prototype.add=function(row,key){
        if(String(key).includes('/resource/')){
            Blob.prototype.arrayBuffer=function(){Blob.prototype.arrayBuffer=readBlob;entered();return new Promise(resolve=>{release=()=>readBlob.call(this).then(resolve)})};
        }
        return native.call(this,row,key);
    };
    try{
        const pending=trial.rehearse(controller.signal,null);
        await reached;controller.abort();await assert.rejects(pending,{name:'AbortError'});release();
        assert.deepEqual(await stageKeys(indexedDB),keys);assert.deepEqual(await read(),before);
    }finally{IDBObjectStore.prototype.add=native;Blob.prototype.arrayBuffer=readBlob}
});

test('explicit candidate persists under the verified row, rechecks on reopen, preserves staged/source bytes and revokes only itself',async()=>{
    const {prepare,prepareImport,revokeCandidate,clear,source,indexedDB,read}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const draft=await prepareImport(signal());await assert.rejects(draft.saveCandidate(signal(),null),{code:'verification'});
    await draft.commit(signal(),null);
    const before=await read(),keys=await stageKeys(indexedDB);
    assert.equal(await draft.saveCandidate(signal(),null),'saved');
    const saved=await read();
    assert.deepEqual(saved.candidateSnapshot.plan,before.importPlan);
    assert.equal(saved.candidateSnapshot.resources[0].blob.type,'image/png');
    assert.equal(await saved.candidateSnapshot.resources[0].blob.text(),'initial');
    const {candidateSnapshot,...original}=saved;assert.deepEqual(original,before);
    assert.deepEqual(await stageKeys(indexedDB),keys);
    assert.equal((await prepareImport(signal())).preview.candidateState,'verified');
    assert.equal(await draft.saveCandidate(signal(),null),'reused');
    const damaged={...saved,candidateSnapshot:{...saved.candidateSnapshot,resources:saved.candidateSnapshot.resources.map(row=>({...row,blob:new Blob([new Uint8Array(row.bytes)],{type:row.mime})}))}};
    await stageKeys(indexedDB,{key:'verified',value:damaged});
    assert.equal((await prepareImport(signal())).preview.candidateState,'stale');
    await assert.rejects(draft.saveCandidate(signal(),null),{code:'candidate-conflict'});
    // A failed revocation must retain the prior isolated row and generation.
    const native=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
        if(key==='verified'&&!Object.hasOwn(value,'candidateSnapshot'))throw new DOMException('Synthetic revocation fault','QuotaExceededError');
        return native.call(this,value,key);
    };
    try{await assert.rejects(revokeCandidate(signal()),{code:'quota'})}finally{IDBObjectStore.prototype.put=native}
    assert.deepEqual(await read(),damaged);assert.deepEqual(await stageKeys(indexedDB),keys);
    await stageKeys(indexedDB,{key:'verified',value:saved});
    source.metadata='changed';assert.equal((await prepareImport(signal())).preview.candidateState,'stale');
    assert.equal(await revokeCandidate(signal()),'revoked');
    assert.deepEqual(await read(),before);
    source.metadata=null;assert.equal((await prepareImport(signal())).preview.candidateState,'none');
    await assert.rejects(draft.saveCandidate(signal(),null),{code:'cleared'});
    const refreshed=await prepareImport(signal());await refreshed.saveCandidate(signal(),null);
    await clear(signal());assert.equal(await read(),undefined);
});
test('candidate creation rejects stale source, quota, corrupt readback, cancellation and stale revocation without committing',async()=>{
    const {prepare,prepareImport,revokeCandidate,source,indexedDB,read}=await fixture();source.complete=true;
    await (await prepare(signal())).commit(signal(),null);
    const trial=await prepareImport(signal());await trial.commit(signal(),null);
    const before=await read(),put=IDBObjectStore.prototype.put,readBlob=Blob.prototype.arrayBuffer;
    await assert.rejects(trial.saveCandidate(signal(),1),{code:'quota'});
    source.versionBlocked=true;await assert.rejects(trial.saveCandidate(signal(),null),{code:'resource-version'});source.versionBlocked=false;
    try{
        IDBObjectStore.prototype.put=function(value,key){
            if(value?.candidateSnapshot)throw new DOMException('Synthetic quota','QuotaExceededError');
            return put.call(this,value,key);
        };
        await assert.rejects(trial.saveCandidate(signal(),null),{code:'quota'});
        IDBObjectStore.prototype.put=function(value,key){
            if(value?.candidateSnapshot)value={...value,candidateSnapshot:{...value.candidateSnapshot,resources:value.candidateSnapshot.resources.map(row=>({...row,blob:new Blob([new Uint8Array(row.bytes)],{type:row.mime})}))}};
            return put.call(this,value,key);
        };
        await assert.rejects(trial.saveCandidate(signal(),null),{code:'verification'});
        IDBObjectStore.prototype.put=function(value,key){
            if(value?.candidateSnapshot)source.metadata='changed mid-write';
            return put.call(this,value,key);
        };
        await assert.rejects(trial.saveCandidate(signal(),null),{code:'source-changed'});source.metadata=null;
        const controller=new AbortController();let release,entered;
        const reached=new Promise(resolve=>entered=resolve);
        IDBObjectStore.prototype.put=function(value,key){
            if(value?.candidateSnapshot){
                Blob.prototype.arrayBuffer=function(){Blob.prototype.arrayBuffer=readBlob;entered();return new Promise(resolve=>{release=()=>readBlob.call(this).then(resolve)})};
            }
            return put.call(this,value,key);
        };
        const pending=trial.saveCandidate(controller.signal,null);await reached;controller.abort();await assert.rejects(pending,{name:'AbortError'});release();
    }finally{IDBObjectStore.prototype.put=put;Blob.prototype.arrayBuffer=readBlob}
    assert.deepEqual(await read(),before);
    assert.equal(await revokeCandidate(signal()),'empty');
    await assert.rejects(trial.saveCandidate(signal(),null),{code:'cleared'});
    assert.equal((await prepareImport(signal())).preview.candidateState,'none');
});

test('space inventory counts known logical Blob sizes and unknown keys without reading unknown values or candidate bytes',async()=>{
    const {prepare,prepareImport,revokeCandidate,inspectDetailed,source,indexedDB,read}=await fixture();source.complete=true;
    const scope={references:[],knownThemes:[],libraryState:'readable',unscannedEntries:0};
    const inspect=()=>inspectDetailed(scope,[],signal());
    const absent={state:'absent',bytes:0,entries:0},measured={state:'measured',bytes:7,entries:1};
    assert.deepEqual((await inspect()).space,{state:'reported',staged:absent,candidate:absent,unknownKeys:0});
    assert.deepEqual(await indexedDB.databases(),[]);
    await (await prepare(signal())).commit(signal(),null);
    assert.deepEqual((await inspect()).space,{state:'reported',staged:measured,candidate:absent,unknownKeys:0});
    const trial=await prepareImport(signal());await trial.commit(signal(),null);await trial.saveCandidate(signal(),null);
    const before=await read();
    const keys=await stageKeys(indexedDB,{key:'unrecognized-fixture',value:{private:'Not read'}});
    const nativeGet=IDBObjectStore.prototype.get,nativeArray=Blob.prototype.arrayBuffer,nativePut=IDBObjectStore.prototype.put;
    try{
        IDBObjectStore.prototype.get=function(key){assert.equal(key,'verified');return nativeGet.call(this,key)};
        IDBObjectStore.prototype.put=function(){assert.fail('diagnostic must not write')};
        Blob.prototype.arrayBuffer=function(){assert.notEqual(this.type,'image/png','diagnostic must not decode retained candidate bytes');return nativeArray.call(this)};
        assert.deepEqual((await inspect()).space,{state:'reported',staged:measured,candidate:measured,unknownKeys:1});
    }finally{IDBObjectStore.prototype.get=nativeGet;Blob.prototype.arrayBuffer=nativeArray;IDBObjectStore.prototype.put=nativePut}
    assert.deepEqual(await read(),before);assert.deepEqual(await stageKeys(indexedDB),keys);
    const candidate=before.candidateSnapshot;
    await stageKeys(indexedDB,{key:'verified',value:{...before,candidateSnapshot:{...candidate,resources:[{...candidate.resources[0],blob:'not a Blob'}]}}});
    assert.deepEqual((await inspect()).space.candidate,{state:'unknown',bytes:null,entries:null});
    await stageKeys(indexedDB,{key:'verified',value:{...before,candidateSnapshot:{...candidate,resources:Array.from({length:65},()=>candidate.resources[0])}}});
    assert.deepEqual((await inspect()).space.candidate,{state:'limited',bytes:null,entries:null});
    await stageKeys(indexedDB,{key:'verified',value:before});await revokeCandidate(signal());
    assert.deepEqual((await inspect()).space,{state:'reported',staged:measured,candidate:absent,unknownKeys:1});
    indexedDB.databases=undefined;assert.deepEqual((await inspect()).space,{state:'unavailable'});
});
