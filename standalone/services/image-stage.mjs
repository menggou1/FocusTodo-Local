import { customImageThemeId, imageKinds } from './image-integrity.mjs';

// The application never reads its avatars or wallpapers from this trial store.
const storeName = 'snapshots';
const copyKey = 'verified';
const generationKey = 'clear-generation';
const reserveBytes = 64 * 1024;
const transactionLimit = 5000;
const stageError = code => Object.assign(new Error('Image staging could not finish'), {code});
const sameBytes = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const requestResult = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

function untilAbort(promise, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) { promise.catch(()=>{}); reject(signal.reason); return; }
        const stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, {once:true});
        const finish = callback => value => {
            signal.removeEventListener('abort', stop);
            callback(value);
        };
        promise.then(finish(resolve), finish(reject));
    });
}

async function openStage(indexedDB, name, signal, create) {
    signal.throwIfAborted();
    if (!create && typeof indexedDB.databases === 'function') {
        const databases = await untilAbort(indexedDB.databases(), signal);
        if (!databases.some(db => db.name === name)) return null;
    }
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const request = create ? indexedDB.open(name, 1) : indexedDB.open(name);
        let done = false, absent = false;
        function finish(error, db) {
            if (done) { db?.close(); return; }
            done = true;
            clearTimeout(timeout);
            signal.removeEventListener('abort', stop);
            if (error) reject(error); else resolve(db);
        }
        const stop = () => finish(signal.reason);
        const timeout = setTimeout(() => finish(stageError('locked')), transactionLimit);
        signal.addEventListener('abort', stop, {once:true});
        request.onupgradeneeded = () => {
            if (!create || done || signal.aborted) {
                absent = !create;
                request.transaction.abort();
            } else request.result.createObjectStore(storeName);
        };
        request.onsuccess = () => finish(null, request.result);
        request.onerror = () => finish(absent ? null : request.error, null);
        request.onblocked = () => finish(stageError('locked'));
    });
}

// A saved manifest is never trusted as readiness. Compare its exact bounded
// structure to the newly computed plan without serializing arbitrary old data.
function samePlan(a,b){
    const row=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&
        Object.keys(value).length===Object.keys(expected).length&&Object.keys(expected).every(key=>value[key]===expected[key]);
    if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).length!==Object.keys(b).length)return false;
    return Object.entries(b).every(([key,value])=>Array.isArray(value)?
        Array.isArray(a[key])&&a[key].length===value.length&&value.every((expected,i)=>row(a[key][i],expected)):
        a[key]===value);
}

// A retained candidate is a nested, non-authoritative snapshot in the
// existing verified row. Whole-stage replacement/clear removes it as well.
async function sameCandidate(candidate,plan,generation,contents,signal){
    if(!candidate||typeof candidate!=='object'||Object.keys(candidate).length!==4||
        candidate.version!==1||candidate.generation!==generation||!samePlan(candidate.plan,plan)||
        !Array.isArray(candidate.resources)||candidate.resources.length!==plan.resources.length)return false;
    for(let i=0;i<plan.resources.length;i++){
        const row=candidate.resources[i],expected=plan.resources[i];
        if(!row||typeof row!=='object')return false;
        const {blob,...metadata}=row;
        if(!samePlan(metadata,expected)||!(blob instanceof Blob)||blob.type!==expected.mime||blob.size!==expected.bytes)return false;
        if(!sameBytes(new Uint8Array(await untilAbort(blob.arrayBuffer(),signal)),contents.get(expected.digest)))return false;
    }
    return true;
}

async function sameCopy(existing, expected, contents, signal) {
    if (existing?.version !== 1 || existing.activeTheme !== expected.activeTheme ||
        !Array.isArray(existing.refs) || existing.refs.length !== expected.refs.length ||
        !Array.isArray(existing.resources) || existing.resources.length !== expected.resources.length) return false;
    if (Object.hasOwn(expected,'importPlan') && !samePlan(existing.importPlan,expected.importPlan)) return false;
    if (!expected.refs.every((ref, i) => Object.keys(ref).every(key => ref[key] === existing.refs[i]?.[key]))) return false;
    const rows = new Map(existing.resources.map(row => [row?.digest, row?.blob]));
    for (const [digest, bytes] of contents) {
        const blob = rows.get(digest);
        if (!(blob instanceof Blob) || blob.size !== bytes.length || !sameBytes(new Uint8Array(await untilAbort(blob.arrayBuffer(), signal)), bytes)) return false;
        signal.throwIfAborted();
    }
    if(Object.hasOwn(expected,'candidateSnapshot')&&!await sameCandidate(existing.candidateSnapshot,
        expected.importPlan,expected.candidateSnapshot.generation,contents,signal))return false;
    return true;
}

const referenceKey = ({kind, themeId}) => kind + '/' + (themeId ?? '');
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const digestHex = async (crypto, bytes, signal) => Array.from(
    new Uint8Array(await untilAbort(crypto.subtle.digest('SHA-256', bytes), signal)),
    byte => byte.toString(16).padStart(2, '0')).join('');

// Measure logical Blob payload lengths only. No byte reads, deduplication
// across records, browser accounting, or claim that these bytes are reclaimable.
const noPayload=()=>({state:'absent',bytes:0,entries:0});
const unknownPayload=state=>({state,bytes:null,entries:null});
function payloadSize(rows,candidate=false){
    if(!Array.isArray(rows))return unknownPayload('unknown');
    if(rows.length>64)return unknownPayload('limited');
    const ids=new Set();let bytes=0;
    for(const row of rows){
        if(!isDigest(row?.digest)||ids.has(row.digest)||!(row.blob instanceof Blob)||
            candidate&&(row.id!=='sha256:'+row.digest||row.bytes!==row.blob.size||row.mime!==row.blob.type))
            return unknownPayload('unknown');
        ids.add(row.digest);bytes+=row.blob.size;
        if(bytes>10*1024*1024)return unknownPayload('limited');
    }
    return {state:'measured',bytes,entries:rows.length};
}
function stageSpace(copy,hasCopy,unknownKeys){
    if(!hasCopy)return {state:'reported',staged:noPayload(),candidate:noPayload(),unknownKeys};
    if(copy?.version!==1)return {state:'reported',staged:unknownPayload('unknown'),candidate:unknownPayload('unknown'),unknownKeys};
    const candidate=copy.candidateSnapshot;
    return {state:'reported',staged:payloadSize(copy.resources),
        candidate:!Object.hasOwn(copy,'candidateSnapshot')?noPayload():candidate?.version===1?payloadSize(candidate.resources,true):unknownPayload('unknown'),
        unknownKeys};
}

async function compareStage(copy, inventory, readable, crypto, signal) {
    if (copy === undefined) return {state:'empty'};
    if (copy?.version !== 1 || !Array.isArray(copy.refs) || !Array.isArray(copy.resources)) return {state:'damaged'};
    if (copy.refs.length > 64 || copy.resources.length > 64) return {state:'limited'};
    const blobs = new Map(), refs = new Set();
    let total = 0;
    for (const row of copy.resources) {
        if (!isDigest(row?.digest) || blobs.has(row.digest) || !(row.blob instanceof Blob)) return {state:'damaged'};
        total += row.blob.size;
        if (total > 10 * 1024 * 1024) return {state:'limited'};
        blobs.set(row.digest, row.blob);
    }
    for (const ref of copy.refs) {
        if (!imageKinds.includes(ref?.kind) || !isDigest(ref.digest) ||
            (ref.kind.startsWith('avatar') ? ref.themeId !== null :
                typeof ref.themeId !== 'string' || ref.themeId.length > 256 || !customImageThemeId(ref.themeId))) return {state:'damaged'};
        const key = referenceKey(ref);
        if (refs.has(key)) return {state:'damaged'};
        refs.add(key);
    }
    if (!crypto?.subtle) return {state:'unavailable'};
    const classifications = Object.fromEntries(inventory.references.map(ref => [referenceKey(ref), ref.state]));
    const knownThemes = new Set(inventory.knownThemes);
    const source = new Map(readable.map(ref => [referenceKey(ref), ref.bytes]));
    const results = [];
    // Hash each staged Blob once. Keep its bytes only long enough to compare all
    // refs of that digest; a valid shared Blob may serve several distinct roles.
    const byDigest = new Map();
    for (const ref of copy.refs) {
        const members = byDigest.get(ref.digest) ?? [];
        members.push(ref);
        byDigest.set(ref.digest, members);
    }
    for (const [digest, members] of byDigest) {
        signal.throwIfAborted();
        const blob = blobs.get(digest);
        const bytes = blob ? new Uint8Array(await untilAbort(blob.arrayBuffer(), signal)) : null;
        const intact = bytes && await digestHex(crypto, bytes, signal) === digest;
        for (const ref of members) {
            const key = referenceKey(ref), canonical = source.get(key);
            const absent = classifications[key] === 'absent' || (ref.themeId !== null &&
                inventory.libraryState === 'readable' && !inventory.unscannedEntries && !knownThemes.has(ref.themeId));
            const state = !blob ? 'missingCopy' : !intact ? 'damagedCopy' :
                canonical ? (sameBytes(bytes, canonical) ? 'matching' : 'changed') : absent ? 'missingSource' : 'unknownSource';
            results.push({kind:ref.kind, themeId:ref.themeId, state});
        }
    }
    for (const ref of readable) {
        if (!refs.has(referenceKey(ref))) results.push({kind:ref.kind, themeId:ref.themeId, state:'sourceOnly'});
    }
    return {state:'checked', results, unlinked: [...blobs.keys()].filter(digest => !byDigest.has(digest)).length};
}

function replaceVerified(db, expected, contents, checkSource, signal) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite', {durability:'strict'});
        const store = tx.objectStore(storeName);
        let verified = false, failure;
        const stop = () => fail(signal.reason), timeout = setTimeout(() => fail(stageError('locked')), transactionLimit);
        signal.addEventListener('abort', stop, {once:true});
        function fail(error) {
            failure ||= error;
            try { tx.abort(); } catch { /* The transaction already completed. */ }
        }
        function cleanup() {
            clearTimeout(timeout);
            signal.removeEventListener('abort', stop);
        }
        tx.onabort = () => { cleanup(); reject(failure || tx.error || stageError('failed')); };
        tx.oncomplete = () => { cleanup(); resolve(); };
        // Keep this transaction alive only until rereading the stored Blobs
        // finishes. A crash, timeout or abort rolls back the entire replacement.
        function keepAlive() {
            store.count().onsuccess = () => {
                try {
                    signal.throwIfAborted();
                    if (verified) checkSource();
                    else keepAlive();
                } catch (error) { fail(error); }
            };
        }
        try {
            signal.throwIfAborted();
            store.put(expected, copyKey);
            const readback = store.get(copyKey);
            readback.onsuccess = () => {
                keepAlive();
                void sameCopy(readback.result, expected, contents, signal).then(equal => {
                    if (!equal) fail(stageError('verification')); else verified = true;
                }, fail);
            };
        } catch (error) { fail(error); }
    });
}

// The scratch namespace is inside the existing isolated staging store, never
// the production database. Exercise row-shaped resource/reference writes and
// readback in a real transaction; success means its intentional rollback
// was observed, not that any candidate rows or readiness marker persisted.
const rehearsalPrefix='resource-import-rehearsal/v1/';
function rehearseRows(db,expected,plan,contents,generation,checkSource,signal,keyRange,crypto){
    signal.throwIfAborted();
    if(!keyRange?.bound)throw stageError('unavailable');
    return new Promise((resolve,reject)=>{
        const tx=db.transaction(storeName,'readwrite',{durability:'strict'}),store=tx.objectStore(storeName);
        let failure,phase='checking',copy,rolledBack=false,abortRequested=false;
        const stop=()=>fail(signal.reason);
        const timer=setTimeout(()=>fail(stageError('locked')),transactionLimit);
        signal.addEventListener('abort',stop,{once:true});
        function abort(){
            if(abortRequested)return;
            abortRequested=true;tx.abort();
        }
        function fail(error){
            failure ||= error;
            try{abort()}catch{/* Native terminal event settles the operation. */}
        }
        function cleanup(){clearTimeout(timer);signal.removeEventListener('abort',stop)}
        tx.onabort=()=>{
            cleanup();
            if(rolledBack&&!failure&&!signal.aborted)resolve({resources:plan.resources.length,references:plan.references.length,
                bytes:plan.resources.reduce((n,row)=>n+row.bytes,0),sourceDigest:plan.sourceDigest});
            else reject(failure||signal.reason||tx.error||stageError('verification'));
        };
        tx.oncomplete=()=>{cleanup();reject(stageError('verification'))};
        const resourceKey=id=>rehearsalPrefix+'resource/'+id;
        const refKey=id=>rehearsalPrefix+'reference/'+id;
        function writeRows(){
            const blobs=new Map(copy.resources.map(row=>[row.digest,row.blob]));
            const resourceIds=new Set(plan.resources.map(row=>row.id)),refs=new Set(plan.references.map(row=>row.id));
            if(resourceIds.size!==plan.resources.length||refs.size!==plan.references.length||
                plan.references.some(row=>!resourceIds.has(row.resourceId)||row.ownerOriginalRef!==null&&!refs.has(row.ownerOriginalRef)))
                throw stageError('verification');
            for(const row of plan.resources){
                // Reuse the verified staged Blob bytes; MIME comes from the
                // verified manifest rather than the old Blob's empty type.
                store.add({...row,blob:new Blob([blobs.get(row.digest)],{type:row.mime})},resourceKey(row.id));
            }
            for(const row of plan.references)store.add(row,refKey(row.id));
            const resources=plan.resources.map(row=>requestResult(store.get(resourceKey(row.id))).then(async actual=>{
                if(!actual)throw stageError('verification');
                const {blob,...metadata}=actual;
                if(!samePlan(metadata,row)||!(blob instanceof Blob)||blob.type!==row.mime||blob.size!==row.bytes)
                    throw stageError('verification');
                const bytes=new Uint8Array(await untilAbort(blob.arrayBuffer(),signal));
                if(!sameBytes(bytes,contents.get(row.digest))||await digestHex(crypto,bytes,signal)!==row.digest)
                    throw stageError('verification');
            }));
            const references=plan.references.map(row=>requestResult(store.get(refKey(row.id))).then(actual=>{
                if(!samePlan(actual,row))throw stageError('verification');
            }));
            void Promise.all([...resources,...references]).then(()=>{phase='verified'},fail);
        }
        function keepAlive(){
            store.getKey(copyKey).onsuccess=()=>{
                try{
                    signal.throwIfAborted();
                    if(phase==='write'){checkSource();phase='reading';writeRows()}
                    if(phase==='verified'){
                        // Abort only within an active native event, after all
                        // readbacks and a final source/lease check.
                        checkSource();rolledBack=true;abort();return;
                    }
                    keepAlive();
                }catch(error){fail(error)}
            };
        }
        try{
            if(store.keyPath!==null||store.autoIncrement||store.indexNames.length)throw stageError('verification');
            // Reject any existing scratch key (including one from an unknown
            // writer). Never clear the store, overwrite or delete such keys.
            const occupied=store.getKey(keyRange.bound(rehearsalPrefix,rehearsalPrefix.slice(0,-1)+'0',false,true));
            const gen=store.get(generationKey),readback=store.get(copyKey);
            readback.onsuccess=()=>{
                try{
                    signal.throwIfAborted();checkSource();
                    if(occupied.result!==undefined)throw stageError('candidate-conflict');
                    if((gen.result??0)!==generation)throw stageError('cleared');
                    copy=readback.result;
                    keepAlive();
                    void sameCopy(copy,{...expected,importPlan:plan},contents,signal).then(equal=>{
                        if(!equal)fail(stageError('verification'));else phase='write';
                    },fail);
                }catch(error){fail(error)}
            };
        }catch(error){fail(error)}
    });
}

function clearVerified(db, signal) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const tx = db.transaction(storeName, 'readwrite', {durability:'strict'});
        const store = tx.objectStore(storeName);
        let present;
        const stop = () => { try { tx.abort(); } catch { /* Already settled. */ } };
        signal.addEventListener('abort', stop, {once:true});
        tx.onabort = () => {
            signal.removeEventListener('abort', stop);
            reject(signal.reason || tx.error || stageError('failed'));
        };
        tx.oncomplete = () => {
            signal.removeEventListener('abort', stop);
            resolve(present ? 'cleared' : 'empty');
        };
        const generation = store.get(generationKey);
        const existing = store.getKey(copyKey);
        existing.onsuccess = () => {
            // The generation contains no user data. It invalidates confirmations
            // prepared before this clear, including in another open tab.
            present = existing.result !== undefined;
            store.put((generation.result ?? 0) + 1, generationKey);
            if (present) store.delete(copyKey);
        };
    });
}

export function createImageStage({indexedDB, name, crypto, protectSource, protectImport, resourceVersion, capture, scan, keyRange=globalThis.IDBKeyRange}) {
    async function coordinated(signal, work, protect=protectSource) {
        const budget = AbortSignal.any([signal, AbortSignal.timeout(transactionLimit)]);
        let entered = false;
        try {
            return await untilAbort(protect(async (guard=()=>{}) => {
                entered = true;
                budget.throwIfAborted();
                return work(budget,guard);
            }), budget);
        } catch (error) {
            if (signal.aborted) throw signal.reason;
            if(error.code==='resource-version'||error.code==='incompatible-client')throw stageError('resource-version');
            if (!entered || error.name === 'TimeoutError') throw stageError('locked');
            if (error.name === 'QuotaExceededError') throw stageError('quota');
            throw error;
        }
    }
    const readGeneration = (db, signal) => untilAbort(requestResult(db.transaction(storeName).objectStore(storeName).get(generationKey)), signal);
    function captureSource(){
        try{return capture()}catch{throw stageError('source-changed')}
    }
    function checkSource(source){
        const current=captureSource();
        if(Object.keys(source).some(key=>source[key]!==current[key]))throw stageError('source-changed');
    }
    async function collect(source,signal){
        const contents = new Map(), refs = [];
        const inventory = await scan(source, signal, async ({kind, themeId, bytes, mime}) => {
            if (themeId?.length > 256) return;
            const digest = await digestHex(crypto, bytes, signal);
            const existing = contents.get(digest);
            if (existing && !sameBytes(bytes, existing)) throw stageError('verification');
            if (!existing) contents.set(digest, bytes);
            refs.push({kind, themeId, mime, digest});
        });
        signal.throwIfAborted();
        refs.sort((a,b) => (a.kind+' '+a.themeId).localeCompare(b.kind+' '+b.themeId, 'en'));
        const selected = source.active || source.theme;
        const activeTheme = refs.some(ref => ref.kind === 'wallpaper' && ref.themeId === selected) ? selected : null;
        const byteCount = [...contents.values()].reduce((total, value) => total + value.byteLength, 0);
        const skipped = Object.values(inventory.counts).reduce((total, item) => total+item.readable+item.damaged+item.unclassified, 0)-refs.length;
        const preview = {
            refs: refs.length, unique: contents.size, bytes: byteCount, reserve: byteCount + reserveBytes,
            skipped, excluded: inventory.excludedEntries + inventory.unscannedEntries + Number(inventory.cachedBing),
            libraryUnknown: inventory.libraryState !== 'readable', missingActive: inventory.activeState === 'missing',
        };
        return {refs,contents,activeTheme,preview,inventory};
    }
    async function prepare(signal) {
        if (!crypto?.subtle) throw stageError('unavailable');
        signal.throwIfAborted();
        const source=captureSource();
        const previous=await openStage(indexedDB,name,signal,false);
        let generation=0;
        if(previous){
            try{generation=(await readGeneration(previous,signal))??0}
            finally{previous.close()}
        }
        const {refs,contents,activeTheme,preview}=await collect(source,signal);
        const assertSource=()=>checkSource(source);
        return {preview, async commit(signal, available) {
            if (!refs.length) throw stageError('empty');
            signal.throwIfAborted();
            assertSource();
            if (available !== null && available < preview.reserve) throw stageError('quota');
            return coordinated(signal, async budget => {
                const db = await openStage(indexedDB, name, budget, true);
                try {
                    if (((await readGeneration(db, budget)) ?? 0) !== generation) throw stageError('cleared');
                    assertSource();
                    const expected = {
                        version: 1, activeTheme, refs,
                        resources: [...contents].map(([digest, bytes]) => ({digest, blob:new Blob([bytes])})),
                    };
                    const reading = db.transaction(storeName);
                    const old = await untilAbort(requestResult(reading.objectStore(storeName).get(copyKey)), budget);
                    if (await sameCopy(old, expected, contents, budget)) {
                        assertSource();
                        return 'reused';
                    }
                    budget.throwIfAborted();
                    assertSource();
                    await replaceVerified(db, expected, contents, assertSource, budget);
                    return 'created';
                } finally { db.close(); }
            });
        }};
    }
    // Preparation is metadata inside the existing verified trial snapshot.
    // It never changes the authoritative settings, database schema or reader.
    async function existingStage(signal){
        if(typeof indexedDB.databases!=='function')throw stageError('unavailable');
        const listing=await untilAbort(indexedDB.databases(),signal);
        const row=listing.find(db=>db.name===name);
        if(!row)return null;
        if(row.version!==1)throw stageError('verification');
        const db=await openStage(indexedDB,name,signal,false);
        if(db&&(db.version!==1||db.objectStoreNames.length!==1||!db.objectStoreNames.contains(storeName))){
            db.close();throw stageError('verification');
        }
        return db;
    }
    async function prepareImport(signal){
        if(!crypto?.subtle)throw stageError('unavailable');
        if(!resourceVersion?.clientVersion||!protectImport)throw stageError('resource-version');
        const coordinatedImport=work=>coordinated(signal,work,protectImport);
        const source=await coordinatedImport(async (budget,guard)=>{budget.throwIfAborted();guard();return captureSource()});
        const {refs,contents,activeTheme,preview,inventory}=await collect(source,signal);
        const resources=[...contents].map(([digest,bytes])=>{
            const related=refs.filter(ref=>ref.digest===digest);
            if(related.some(ref=>ref.mime!==related[0].mime))throw stageError('verification');
            return {id:'sha256:'+digest,digest,mime:related[0].mime,bytes:bytes.length};
        }).sort((a,b)=>a.id.localeCompare(b.id,'en'));
        const references=refs.map(ref=>{
            const original=ref.kind==='avatar'?'avatarOriginal/':
                ['wallpaper','thumbnail'].includes(ref.kind)?'wallpaperOriginal/'+ref.themeId:null;
            return {id:referenceKey(ref),kind:ref.kind,themeId:ref.themeId,resourceId:'sha256:'+ref.digest,
                ownerOriginalRef:original&&refs.some(row=>referenceKey(row)===original)?original:null};
        });
        const planRows=new Map(references.map(ref=>[ref.id,ref]));
        if(planRows.size!==references.length)throw stageError('verification');
        const rows=inventory.references.map(ref=>({...ref,resourceId:planRows.get(referenceKey(ref))?.resourceId??null}));
        const summary={...preview,clientVersion:resourceVersion.clientVersion,schemaVersion:resourceVersion.schemaVersion,
            rows,resources:resources.length,cachedBing:inventory.cachedBing};
        const incomplete=preview.skipped>0||inventory.libraryState!=='readable'||inventory.unscannedEntries>0||
            inventory.excludedEntries>0||['missing','damaged','unclassified'].includes(inventory.activeState)||
            preview.bytes>10*1024*1024||Object.values(source).some(value=>typeof value==='string'&&value.length>4*1024*1024)||rows.some(row=>row.state!=='readable'&&row.state!=='absent');
        if(incomplete){checkSource(source);return {preview:{...summary,state:'blocked',candidateState:'unknown'}}}
        if(!refs.length){checkSource(source);return {preview:{...summary,state:'empty',candidateState:'unknown'}}}
        // Do not hash an unbounded damaged value or store a second copy of the
        // encoded legacy settings. Only the digest binds this exact capture.
        const input=new TextEncoder().encode(JSON.stringify(source));
        const sourceDigest=await digestHex(crypto,input,signal);
        const plan={version:1,...resourceVersion,sourceDigest,resources,references};
        const expected={version:1,activeTheme,refs,resources:[...contents.keys()].map(digest=>({digest}))};
        const matches=(copy,budget)=>sameCopy(copy,expected,contents,budget);
        const result=await coordinatedImport(async (budget,guard)=>{
            const db=await existingStage(budget);
            try{
                guard();checkSource(source);
                if(!db)return {state:'needs-stage',candidateState:'none'};
                const generation=(await readGeneration(db,budget))??0;
                const copy=await untilAbort(requestResult(db.transaction(storeName).objectStore(storeName).get(copyKey)),budget);
                const matching=await matches(copy,budget);
                const health=matching?null:await compareStage(copy,inventory,refs.map(ref=>({...ref,bytes:contents.get(ref.digest)})),crypto,budget);
                const prepared=matching&&samePlan(copy.importPlan,plan);
                const candidateState=!copy||!Object.hasOwn(copy,'candidateSnapshot')?'none':
                    prepared&&await sameCandidate(copy.candidateSnapshot,plan,generation,contents,budget)?'verified':'stale';
                guard();checkSource(source);
                return {state:matching?(prepared?'prepared':'ready'):'needs-stage',
                    generation,health,candidateState};
            }finally{db?.close()}
        });
        const stageStates=new Map(result.health?.state==='checked'?result.health.results.map(ref=>[referenceKey(ref),ref.state]):[]);
        const reported={...summary,state:result.state,candidateState:result.candidateState,sourceDigest,rows:rows.map(ref=>({...ref,
            stageState:ref.state!=='readable'?null:result.state==='ready'||result.state==='prepared'?'matching':stageStates.get(referenceKey(ref))??'unknownSource'}))};
        if(result.state==='needs-stage')return {preview:reported};
        return {preview:reported,async rehearse(rehearsalSignal,available){
            rehearsalSignal.throwIfAborted();checkSource(source);
            if(available!==null&&available<preview.reserve)throw stageError('quota');
            return coordinated(rehearsalSignal,async (budget,guard)=>{
                const db=await existingStage(budget);
                if(!db)throw stageError('cleared');
                try{
                    const assertCurrent=()=>{guard();checkSource(source)};
                    assertCurrent();
                    return await rehearseRows(db,expected,plan,contents,result.generation,assertCurrent,budget,keyRange,crypto);
                }finally{db.close()}
            },protectImport);
        },async saveCandidate(candidateSignal,available){
            candidateSignal.throwIfAborted();checkSource(source);
            // The replacement may temporarily need space for both the existing
            // staged Blob rows and the new candidate rows. Estimate conservatively.
            if(available!==null&&available<preview.bytes*2+reserveBytes)throw stageError('quota');
            return coordinated(candidateSignal,async (budget,guard)=>{
                const db=await existingStage(budget);
                if(!db)throw stageError('cleared');
                try{
                    const assertCurrent=()=>{guard();checkSource(source)};
                    assertCurrent();
                    if(((await readGeneration(db,budget))??0)!==result.generation)throw stageError('cleared');
                    const copy=await untilAbort(requestResult(db.transaction(storeName).objectStore(storeName).get(copyKey)),budget);
                    if(!await sameCopy(copy,{...expected,importPlan:plan},contents,budget))throw stageError('verification');
                    assertCurrent();
                    if(Object.hasOwn(copy,'candidateSnapshot')){
                        if(await sameCandidate(copy.candidateSnapshot,plan,result.generation,contents,budget)){assertCurrent();return 'reused'}
                        throw stageError('candidate-conflict');
                    }
                    const blobs=new Map(copy.resources.map(row=>[row.digest,row.blob]));
                    const candidateSnapshot={version:1,generation:result.generation,plan,
                        resources:plan.resources.map(row=>({...row,blob:new Blob([blobs.get(row.digest)],{type:row.mime})}))};
                    await replaceVerified(db,{...copy,candidateSnapshot},contents,assertCurrent,budget);
                    return 'saved';
                }finally{db.close()}
            },protectImport);
        },async commit(commitSignal,available){
            commitSignal.throwIfAborted();checkSource(source);
            if(available!==null&&available<reserveBytes)throw stageError('quota');
            return coordinated(commitSignal,async (budget,guard)=>{
                const db=await existingStage(budget);
                if(!db)throw stageError('cleared');
                try{
                    const assertCurrent=()=>{guard();checkSource(source)};
                    assertCurrent();
                    if(((await readGeneration(db,budget))??0)!==result.generation)throw stageError('cleared');
                    const copy=await untilAbort(requestResult(db.transaction(storeName).objectStore(storeName).get(copyKey)),budget);
                    if(!await matches(copy,budget))throw stageError('verification');
                    assertCurrent();
                    if(samePlan(copy.importPlan,plan))return 'reused';
                    if(Object.hasOwn(copy,'candidateSnapshot'))throw stageError('candidate-conflict');
                    // Keep the existing Blob rows, not a new isolated database.
                    const next={...copy,importPlan:plan};
                    await replaceVerified(db,next,contents,assertCurrent,budget);
                    return 'prepared';
                }finally{db.close()}
            },protectImport);
        }};
    }
    async function revokeCandidate(signal){
        if(!protectImport)throw stageError('resource-version');
        return coordinated(signal,async (budget,guard)=>{
            const db=await existingStage(budget);
            if(!db)return 'empty';
            try{
                return await new Promise((resolve,reject)=>{
                    budget.throwIfAborted();guard();
                    const tx=db.transaction(storeName,'readwrite',{durability:'strict'}),store=tx.objectStore(storeName);
                    let result='empty',failure;
                    const stop=()=>fail(budget.reason);
                    function fail(error){failure ||= error;try{tx.abort()}catch{/* terminal event settles */}}
                    budget.addEventListener('abort',stop,{once:true});
                    const cleanup=()=>budget.removeEventListener('abort',stop);
                    tx.onabort=()=>{cleanup();reject(failure||budget.reason||tx.error||stageError('failed'))};
                    tx.oncomplete=()=>{cleanup();resolve(result)};
                    const read=store.get(copyKey),generation=store.get(generationKey);
                    generation.onsuccess=()=>{
                        try{
                            budget.throwIfAborted();guard();
                            const copy=read.result;
                            if(!copy)return;
                            if(copy.version!==1)throw stageError('verification');
                            const current=generation.result??0;
                            if(!Number.isSafeInteger(current)||current<0||current>=Number.MAX_SAFE_INTEGER)throw stageError('verification');
                            // Fence confirmations prepared before this explicit revocation
                            // even if there was no retained candidate yet.
                            store.put(current+1,generationKey);
                            if(!Object.hasOwn(copy,'candidateSnapshot'))return;
                            const {candidateSnapshot:discard,...retained}=copy;
                            store.put(retained,copyKey);
                            const verify=store.get(copyKey);
                            verify.onsuccess=()=>{
                                try{budget.throwIfAborted();guard();if(Object.hasOwn(verify.result||{},'candidateSnapshot'))throw stageError('verification');result='revoked'}
                                catch(error){fail(error)}
                            };
                        }catch(error){fail(error)}
                    };
                });
            }finally{db.close()}
        },protectImport);
    }

    async function clear(signal) {
        return coordinated(signal, async budget => {
            const db = await openStage(indexedDB, name, budget, false);
            if (!db) return 'empty';
            try { return await clearVerified(db, budget); }
            finally { db.close(); }
        });
    }
    async function inspectDetailed(inventory,readable,signal){
        const unavailable={stage:{state:'unavailable'},space:{state:'unavailable'}};
        if(typeof indexedDB.databases!=='function')return unavailable;
        const budget=AbortSignal.any([signal,AbortSignal.timeout(transactionLimit)]);
        let db;
        try{
            db=await existingStage(budget);
            if(!db)return {stage:{state:'empty'},space:stageSpace(undefined,false,0)};
            const tx=db.transaction(storeName,'readonly'),store=tx.objectStore(storeName);
            if(store.keyPath!==null||store.autoIncrement||store.indexNames.length)return unavailable;
            // Read only the known row and key presence/count from one readonly
            // transaction. Never enumerate or read unknown key payloads.
            const [copy,copyEntry,generationEntry,total]=await untilAbort(Promise.all([
                requestResult(store.get(copyKey)),requestResult(store.getKey(copyKey)),
                requestResult(store.getKey(generationKey)),requestResult(store.count()),
            ]),budget);
            const hasCopy=copyEntry!==undefined;
            const space=stageSpace(copy,hasCopy,total-Number(hasCopy)-Number(generationEntry!==undefined));
            let stage;
            try{stage=await compareStage(copy,inventory,readable,crypto,budget)}
            catch{signal.throwIfAborted();stage={state:'unavailable'}}
            return {stage,space};
        }catch{
            signal.throwIfAborted();return unavailable;
        }finally{db?.close()}
    }
    async function inspect(inventory,readable,signal){
        return (await inspectDetailed(inventory,readable,signal)).stage;
    }
    return {prepare, prepareImport, revokeCandidate, clear, inspect, inspectDetailed};
}
