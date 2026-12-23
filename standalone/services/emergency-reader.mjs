// A deliberately separate capability: no repository initialization, writes,
// storage publication, maintenance recovery or full-table reads.
import {checkSchema,DB_VERSION} from './data.mjs';
import {backupDbVersion,backupBaseTables} from './backup-validation.mjs';
import {checkStoredVersion,readVersionRecords,versionError} from './storage-version.mjs';
import {presetJournalKey} from './preset-journal.mjs';
import {ServiceError} from './errors.mjs';
import {createEmergencyListService} from './emergency-list.mjs';
import {createEmergencyFocusService} from './emergency-focus.mjs';
import {createEmergencySettingsService} from './emergency-settings.mjs';
import {createEmergencyWallpaper} from './emergency-wallpaper.mjs';
import {imageResourceStores,capturePortraitGraph,recoverPortraitGraph,captureWallpaperGraph,recoverWallpaperGraph} from './image-resources.mjs';
import {themeLibraryKey} from './preset-model.mjs';

const allStores=[...backupBaseTables,'TimerSession','LocalMeta'];
const fail=code=>new ServiceError(code,code);

// Explicit version plus abort-on-upgrade prevents both a catalog/open race
// against deletion and opening a newer schema. Never commit creation.
function openExact(factory,name,version,signal){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
        let settled=false;
        const req=factory.open(name,version);
        const finish=(error,db)=>{
            if(settled){db?.close();return}
            settled=true;signal.removeEventListener('abort',cancel);
            if(error)reject(error);else resolve(db);
        };
        const cancel=()=>finish(signal.reason);
        signal.addEventListener('abort',cancel,{once:true});
        req.onupgradeneeded=()=>{req.transaction.abort();finish(versionError('unverified'))};
        req.onerror=()=>finish(versionError('unverified'));
        req.onblocked=()=>finish(fail('rescue-busy'));
        req.onsuccess=()=>finish(null,req.result);
    });
}

export function createEmergencyReader({indexedDB,storage,databaseName,storagePrefix,storageVersion,crypto,decodeImage,now=Date.now,waitMs=2500}){
    if(!((databaseName==='PomodoroDB6'&&storagePrefix==='')||
        (databaseName==='FocusTodoStandalone.PomodoroDB6'&&storagePrefix==='FocusTodoStandalone.data.')))throw versionError('unsupported');
    const lockName=databaseName+'-maintenance-lock';
    async function read(signal,body){
        signal.throwIfAborted();
        const controller=new AbortController(),cancel=()=>controller.abort(signal.reason);
        signal.addEventListener('abort',cancel,{once:true});
        const active=controller.signal;
        let lock,db,deadline;
        try{
            deadline=setTimeout(()=>controller.abort(fail('rescue-busy')),waitMs);
            const catalog=await indexedDB.databases();
            active.throwIfAborted();
            const row=catalog.find(r=>r.name===databaseName);
            if(!row)throw fail('rescue-no-library');
            if(![backupDbVersion,DB_VERSION].includes(row.version)||catalog.find(r=>r.name===lockName)?.version!==1)throw versionError('unsupported');
            lock=await openExact(indexedDB,lockName,1,active);
            lock.onversionchange=()=>controller.abort(versionError('busy'));
            if(lock.objectStoreNames.length!==1||!lock.objectStoreNames.contains('ownership'))throw versionError('unsupported');
            return await new Promise((resolve,reject)=>{
                const lease=lock.transaction('ownership','readonly'),store=lease.objectStore('ownership');
                let started=false,released=false,result,failure;
                const abort=()=>{try{lease.abort()}catch{/* settled */}};
                active.addEventListener('abort',abort,{once:true});
                lease.onabort=()=>{active.removeEventListener('abort',abort);controller.abort(failure||lease.error||fail('rescue-busy'));reject(active.reason)};
                lease.oncomplete=()=>{
                    active.removeEventListener('abort',abort);
                    if(!released){controller.abort(fail('rescue-busy'));reject(active.reason)}
                    else if(failure)reject(failure);else resolve(result);
                };
                if(store.keyPath!==null||store.autoIncrement){failure=versionError('unsupported');abort();return}
                function hold(){
                    const request=store.getKey('active');
                    request.onsuccess=()=>{
                        if(!released)hold();
                        if(started)return;
                        started=true;
                        // All normal maintenance uses a readwrite transaction on
                        // this store. Keep our readonly lease live until the
                        // guarded main transaction completes.
                        void (async()=>{
                            db=await openExact(indexedDB,databaseName,row.version,active);
                            db.onversionchange=()=>controller.abort(versionError('busy'));
                            return await new Promise((done,rejectMain)=>{
                                active.throwIfAborted();
                                const tx=db.transaction(db.version===DB_VERSION?allStores.concat(imageResourceStores):allStores,'readonly');
                                let value,error,consumed=false;
                                const stop=()=>{try{tx.abort()}catch{/* settled */}};
                                const failTx=e=>{error=e;stop()};
                                const cleanup=()=>active.removeEventListener('abort',stop);
                                active.addEventListener('abort',stop,{once:true});
                                tx.onabort=()=>{cleanup();rejectMain(error||active.reason||tx.error||fail('rescue-busy'))};
                                tx.oncomplete=()=>{cleanup();if(consumed&&!active.aborted)done(value);else rejectMain(active.reason||fail('rescue-busy'))};
                                try{
                                    checkSchema(db,tx);
                                    const meta=tx.objectStore('LocalMeta');
                                    readVersionRecords(meta,(protocol,site)=>{
                                        try{
                                            checkStoredVersion(protocol,storageVersion,db.version,true);
                                            checkStoredVersion(site,storageVersion,db.version,true);
                                            // A failed image migration can leave schema 4 with the
                                            // previous protected schema-3 markers. Read unchanged
                                            // business tables under the same maintenance lease.
                                            const pendingImageUpgrade=db.version===DB_VERSION&&protocol.schemaVersion===backupDbVersion&&site.schemaVersion===backupDbVersion;
                                            if(protocol.appVersion!==site.appVersion||(!pendingImageUpgrade&&
                                                (protocol.schemaVersion!==db.version||site.schemaVersion!==db.version)))throw versionError('unverified');
                                            const maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal');
                                            journal.onsuccess=()=>{
                                                try{
                                                    if(maintenance.result!==undefined||journal.result!==undefined)throw fail('rescue-busy');
                                                    // Inspect keys only, never load journal payloads.
                                                    const keyCount=storage.length;
                                                    if(keyCount>4096)throw versionError('unverified');
                                                    for(let i=0;i<keyCount;i++){
                                                        const key=storage.key(i);
                                                        if(key===storagePrefix+'FocusTodo.themeJournal'||key===storagePrefix+presetJournalKey)throw fail('rescue-busy');
                                                    }
                                                    clearTimeout(deadline);
                                                    active.throwIfAborted();
                                                    body(tx,v=>{value=v;consumed=true},failTx);
                                                }catch(e){failTx(e)}
                                            };
                                        }catch(e){failTx(e)}
                                    });
                                }catch(e){failTx(e)}
                            });
                        })().then(v=>{result=v;released=true},e=>{failure=e;released=true});
                    };
                }
                hold();
            });
        }finally{
            clearTimeout(deadline);signal.removeEventListener('abort',cancel);
            controller.abort();db?.close();lock?.close();
        }
    }
    function access(signal){
        const data={read:(_stores,body)=>read(signal,body)};
        const list=createEmergencyListService({data,crypto,now}),focus=createEmergencyFocusService({data,crypto,now});
        return {list,focus};
    }
    const settingsFor=kind=>createEmergencySettingsService({kind,crypto,now,readSource:(signal,capture)=>
        read(signal,(_tx,done)=>done(capture(key=>storage.getItem(storagePrefix+key))))});
    return Object.freeze({
        settings:settingsFor('timer-defaults'),appearance:settingsFor('appearance-display'),behavior:settingsFor('timer-behavior'),
        sound:settingsFor('sound-settings'),
        avatar:createEmergencySettingsService({kind:'profile-avatar',crypto,now,decodeImage,
            async readSource(signal,capture){
                const graph=await read(signal,(tx,done,failTx)=>capturePortraitGraph(tx,storage.getItem(storagePrefix+'Portrait'),done,failTx));
                const portrait=await recoverPortraitGraph(graph,crypto);
                signal.throwIfAborted();
                return capture(()=>portrait);
            }}),
        wallpaper:createEmergencyWallpaper({crypto,now,decode:decodeImage,async read(selection,signal){
            const captured=await read(signal,(tx,done,failTx)=>
                captureWallpaperGraph(tx,storage.getItem(storagePrefix+themeLibraryKey),selection,done,failTx));
            return selection?recoverWallpaperGraph(captured,crypto):captured;
        }}),
        discover:signal=>read(signal,(tx,done,failTx)=>{
            const req=tx.objectStore('Project').index('parentId').openCursor();
            const projects=[],folders=new Map();let scanned=0;
            req.onsuccess=()=>{
                try{
                    const cursor=req.result;
                    if(!cursor){done({projects,limited:false});return}
                    if(++scanned>500||projects.length>=100){done({projects,limited:true});return}
                    const r=cursor.value;
                    if(r.state===0&&r.isDefault===false&&typeof r.id==='string'&&r.id.length<=128&&typeof r.name==='string'&&r.name.length<=1000){
                        if(r.type===2000&&r.parentId==='')folders.set(r.id,r.name);
                        if(r.type===1000&&(r.parentId===''||folders.has(r.parentId)))projects.push({
                            id:r.id,name:r.name,type:r.type,state:r.state,parentId:r.parentId,isDefault:r.isDefault,
                            emergencyFolder:folders.get(r.parentId),
                        });
                    }
                    cursor.continue();
                }catch(e){failTx(e)}
            };
        }),
        list:{supported:typeof crypto?.subtle?.digest==='function',exportList:(id,signal=new AbortController().signal)=>access(signal).list.exportList(id,signal)},
        focus:{supported:typeof crypto?.subtle?.digest==='function'&&typeof globalThis.IDBKeyRange?.bound==='function',exportRange:(first,last,signal=new AbortController().signal)=>access(signal).focus.exportRange(first,last,signal)}
    });
}
