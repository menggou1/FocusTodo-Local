const test=require('node:test');
const assert=require('node:assert/strict');
const {createHarness, rows, seed}=require('./core-helpers.cjs');

test('a protected older client cannot lower the site marker or write after a successful upgrade',async t=>{
    const old=await createHarness({capabilities:{storageVersion:'2.3.0'}});
    t.after(old.dispose);
    await old.data.publishStorageVersion();
    await seed(old.data,'Task',[{id:'keep',name:'Original'}]);
    let rejectCommit=true;
    const nextOptions={indexedDB:old.indexedDB,storage:old.physicalStorage,capabilities:{
        storageVersion:'3.0.0',
        fault(point) { if(rejectCommit&&point==='storage-version-commit')throw new Error('Synthetic stamp write failure'); },
    }};
    const next=await createHarness(nextOptions);
    t.after(next.dispose);
    await assert.rejects(next.data.publishStorageVersion(),/Synthetic stamp write failure/);
    const findMarker=async service=>(await rows(service,'LocalMeta')).find(row=>row.id==='storage-version');
    assert.equal((await findMarker(old.data)).appVersion,'2.3.0');
    rejectCommit=false;
    await next.data.publishStorageVersion();
    const failure={code:'incompatible-client',versionReason:'newer',requiredVersion:'3.0.0'};
    await assert.rejects(seed(old.data,'Task',[{id:'keep',name:'Changed'}]),failure);
    await assert.rejects(old.data.themeStorageOperation(()=>old.storage.setItem('Goals','[]')),failure);
    await assert.rejects(old.data.publishStorageVersion(),failure);
    assert.equal(old.storage.getItem('Goals'),null);
    assert.equal((await findMarker(next.data)).appVersion,'3.0.0');
    assert.equal((await rows(next.data,'Task'))[0].name,'Original');
    const reopened=await createHarness({...nextOptions,capabilities:{storageVersion:'3.0.0'}});
    t.after(reopened.dispose);
    await reopened.data.publishStorageVersion();
    assert.equal((await findMarker(reopened.data)).appVersion,'3.0.0');
    await assert.rejects(createHarness({...nextOptions,capabilities:{storageVersion:'2.3.0'}}),failure);
});

test('pending catalog versions still validate actual schema, markers and vanished databases',async t=>{
    const {IDBFactory}=require('fake-indexeddb');
    const {checkDataVersion}=await import('../../standalone/services/data.mjs');
    const {dataDatabaseName:name}=await import('../../standalone/services/scoped-storage.mjs');
    const {versionRecord}=await import('../../standalone/services/storage-version.mjs');
    const h=await createHarness({capabilities:{storageVersion:'3.0.0'}});
    t.after(h.dispose);
    await h.data.publishStorageVersion();
    const nativeCatalog=IDBFactory.prototype.databases;
    const pending=factory=>{
        factory.databases=async()=> (await nativeCatalog.call(factory)).map(row=>({...row,version:0}));
    };
    pending(h.indexedDB);
    await checkDataVersion(h.indexedDB,name,'3.0.0');
    await seed(h.data,'LocalMeta',[versionRecord('storage-version','3.10.0',3)]);
    await assert.rejects(checkDataVersion(h.indexedDB,name,'3.0.0'),{versionReason:'newer',requiredVersion:'3.10.0'});

    for(const [database,version] of [[name,3],[name,4],[name+'-maintenance-lock',2]]){
        const factory=new IDBFactory();
        await new Promise((resolve,reject)=>{
            const request=factory.open(database,version);
            request.onsuccess=()=>{request.result.close();resolve()};
            request.onerror=()=>reject(request.error);
        });
        pending(factory);
        await assert.rejects(checkDataVersion(factory,name,'3.0.0'),{versionReason:'unsupported'});
        assert.deepEqual(await nativeCatalog.call(factory),[{name:database,version}]);
    }
    for(const database of [name,name+'-maintenance-lock']){
        const factory=new IDBFactory();
        factory.databases=async()=>[{name:database,version:0}];
        await assert.rejects(checkDataVersion(factory,name,'3.0.0'),{versionReason:'unverified'});
        assert.deepEqual(await nativeCatalog.call(factory),[]);
    }
});
