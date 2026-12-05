const assert = require('node:assert/strict');
const { test } = require('node:test');
const { IDBFactory } = require('fake-indexeddb');

const signal = () => new AbortController().signal;
const name = 'isolated-image-stage';
async function fixture() {
    const {createImageStage}=await import('../../standalone/services/image-stage.mjs');
    const indexedDB = new IDBFactory();
    const source = {value:'initial', reads:0, changeAt:Infinity, blocked:false};
    let tail=Promise.resolve();
    const {prepare,clear,inspect}=createImageStage({
        indexedDB, name, crypto:globalThis.crypto,
        protectSource:body=>{
            const run=tail.then(async()=>{
                if(source.blocked)throw Error('already locked');
                await source.beforeWrite?.();
                return body();
            });
            tail=run.catch(()=>{});
            return run;
        },
        capture() {
            const portrait=++source.reads>=source.changeAt?'foreign write':source.value;
            return {portrait, active:'custom_sample', theme:null};
        },
        async scan(snapshot,_signal,accept) {
            const bytes=new TextEncoder().encode(snapshot.portrait);
            await accept({kind:'avatar',themeId:null,mime:'image/png',bytes});
            await accept({kind:'wallpaper',themeId:'custom_sample',mime:'image/png',bytes});
            return {counts:{asset:{readable:2,damaged:1,unclassified:1}},excludedEntries:1,
                unscannedEntries:0,cachedBing:true,libraryState:'readable',activeState:'present'};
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
    return {prepare,clear,inspect,indexedDB,source,read};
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
