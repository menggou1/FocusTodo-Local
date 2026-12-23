import { checkProtocol, checkStoredVersion, protocolKey, readVersionRecords, siteVersionKey, storageProtocol, versionError, versionRecord } from './storage-version.mjs';
import { trashProjectId, trashProjectType, isPermanentTrashMarker } from '../domain/task-trash.mjs';
import {isProjectFence} from '../domain/project-trash.mjs';
import { presetJournalKey } from './preset-journal.mjs';
import { ServiceError } from './errors.mjs';
import { preferenceDefinitions } from './preferences.mjs';
import { backupDbVersion, backupBaseTables as BASE, backupRowKeys as keys, validDate, validateBackup } from './backup-validation.mjs';
import { imageResourceStores } from './image-resources.mjs';
import { forestFromSettings, forestLegacyFields, forestStorageKey, forestLedgerId, migrateRecycledFocus } from './forest.mjs';
import { inspectForest } from './backup-v3.mjs';
export const DB_VERSION=4;
const DATA = BASE.concat('TimerSession');
const LEGACY_STORES=DATA.concat('LocalMeta');
const ALL = LEGACY_STORES.concat(imageResourceStores);
const forestSourceId='forest-ledger-source';
const indexes = {
    Project: ['state', 'sync', 'parentId'], Task: ['projectId', 'deadline', 'reminderDate', 'finishedDate', 'sync'],
    Subtask: ['taskId', 'sync', 'finishedDate'], Pomodoro: ['taskId', 'subtaskId', 'endDate', 'sync'],
    Schedule: ['taskId', 'subtaskId', 'endDate', 'sync'], Group: ['groupLeader', 'createdDate', 'secret', 'membersNum'],
    GroupUser: ['groupId', 'uuid', 'sync', 'name', 'todayPomodoroTime', 'weekPomodoroTime', 'focusEndDate'],
    Message: ['groupId', 'userId', 'state', 'sync', 'creationDate', 'replyUserId', 'replyMessageId', 'parentId', 'username']
};
export function checkSchema(db, tx) {
    const legacy = db.version < 3;
    const expected=db.version<DB_VERSION?LEGACY_STORES:ALL;
    const stores = Array.from(db.objectStoreNames);
    if (stores.some(name => !expected.includes(name)) || (!legacy && expected.some(name => !stores.includes(name))))
        throw versionError('unsupported');
    for (const name of stores) {
        const store = tx.objectStore(name);
        if (store.keyPath !== (keys[name] || 'id') || store.autoIncrement) throw versionError('unsupported');
        for (const key of indexes[name] || []) {
            if (!store.indexNames.contains(key)) {
                if (!legacy) throw versionError('unsupported');
                continue;
            }
            const index = store.index(key);
            if (index.keyPath !== key || index.unique || index.multiEntry) throw versionError('unsupported');
        }
    }
}

// Open without requesting a version, and abort if the catalog entry vanished
// or its initial creation was rolled back. Preflight cannot create databases.
function inspectExistingDatabase(indexedDB, databaseName, signal, inspect) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        let db, settled = false;
        const finish = error => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', abort);
            db?.close();
            if (error) reject(error); else resolve();
        };
        const abort = () => finish(signal.reason);
        signal?.addEventListener('abort', abort, { once: true });
        request.onupgradeneeded = () => { request.transaction.abort(); finish(versionError('unverified')); };
        request.onerror = () => finish(versionError('unverified'));
        request.onblocked = () => finish(versionError('busy'));
        request.onsuccess = () => {
            db = request.result;
            if (settled) { db.close(); return; }
            try { inspect(db, finish); }
            catch (error) { finish(error); }
        };
    });
}

export async function checkDataVersion(indexedDB, databaseName, storageVersion, signal) {
    signal?.throwIfAborted();
    let catalog;
    try { catalog = await indexedDB.databases(); }
    catch { throw versionError('unverified'); }
    signal?.throwIfAborted();
    const existing = catalog.find(row => row.name === databaseName);
    const lock = catalog.find(row => row.name === databaseName + '-maintenance-lock');
    // Firefox can report version 0 while another tab commits the first
    // creation. Wait for the actual database; zero is not a supported schema.
    if (lock && lock.version !== 1) {
        if (lock.version !== 0) throw versionError('unsupported');
        await inspectExistingDatabase(indexedDB, lock.name, signal, (db, finish) => {
            if (db.version !== 1) throw versionError('unsupported');
            finish();
        });
    }
    if (!existing) return;
    const supported = [1, 2, 3, DB_VERSION];
    if (existing.version !== 0 && !supported.includes(existing.version)) throw versionError('unsupported');
    await inspectExistingDatabase(indexedDB, databaseName, signal, (db, finish) => {
        if (!supported.includes(db.version)) throw versionError('unsupported');
        if (existing.version !== 0 && db.version !== existing.version) throw versionError('busy');
        if (!db.objectStoreNames.length) { checkSchema(db); finish(); return; }
        const tx = db.transaction(Array.from(db.objectStoreNames), 'readonly');
        tx.onabort = () => finish(versionError('unverified'));
        tx.oncomplete = () => finish();
        checkSchema(db, tx);
        if (db.objectStoreNames.contains('LocalMeta')) {
            readVersionRecords(tx.objectStore('LocalMeta'), (protocol, site) => {
                try {
                    checkStoredVersion(protocol, storageVersion, db.version);
                    checkStoredVersion(site, storageVersion, db.version);
                }
                catch (error) { finish(error); }
            });
        }
    });
}

/* Data algorithms migrated from local-data.js at 139d0f9.
 * Explicit capabilities only: no globals, legacy identity hooks, or DB monkey patches.
 * Candidate storage stays namespaced. Backup metadata retains the legacy format.
 */
export function createDataService({ indexedDB, storage: localStorage, timerCore, backupCodec,
    databaseName, allowLegacyData = false, now: clockNow, randomUUID, appVersion, storageVersion, startupSignal, encodeBase64, translate = value => value, locks = null, channel = null,
    emit: onEvent = () => {}, saveBackup, preserveUnrecognized, recoverTheme, recoverPresets, imageResources, fault = () => {} }) {
    if (!(databaseName?.startsWith('FocusTodoStandalone.') || allowLegacyData === true && databaseName === 'PomodoroDB6') || !indexedDB || !localStorage ||
        !timerCore || !backupCodec || ![clockNow, randomUUID, encodeBase64].every(value => typeof value === 'function')) {
        throw new Error('Explicit isolated data-service capabilities are required.');
    }
    const DB_NAME = 'PomodoroDB6';
    const LOCK_DB_NAME = databaseName + '-maintenance-lock';
    const rawSet = localStorage.setItem.bind(localStorage);
    const rawRemove = localStorage.removeItem.bind(localStorage);
    const nativeTransaction = function (...args) { return this.transaction(...args); };
    let versionPublished = false, versionFailure;
    let imagesReady=false;
    let forestReady=false, forestCache=null;
    let dbPromise, lockPromise, tail = Promise.resolve(), maintenance = false;
    let localOperation = null, remoteOperation = null, invalidated = false, initializing = true, disposed = false;
    const connections = new Set();
    const transactions = new Set();
    // Notification failures cannot turn a committed write into a failed command.
    const emit = (...args) => { try { onEvent(...args); } catch (_) { /* Observer only. */ } };
    const ownerId = randomUUID();
    // Same preset IDs/types/default visibility as the legacy ProjectManager.
    // Keep navigation rows inside the reset transaction instead of relying on
    // the settings Version flag to rerun a legacy migration after reload.
    function defaultProjects(now = clockNow()) {
        return [
            ['id-task-search', 'PRJ_SEARCH', 7002, 0, -2100],
            ['id-deadline-today', 'PRJ_TODAY', 4000, 0, -2090],
            ['id-deadline-overdue', 'PRJ_DEADLINE_OVERDUE', 4006, 1, -2085, 1],
            ['id-deadline-tomorrow', 'PRJ_TOMORROW', 4001, 0, -2080],
            ['id-deadline-week', 'PRJ_DEADLINE_WEEK', 4007, 1, -2078],
            ['id-deadline-last7days', 'PRJ_DEADLINE_LAST7DAYS', 4004, 1, -2076, 1],
            ['id-priority-high', 'PRJ_PRIORITY_HIGH', 5003, 0, -2074, 1],
            ['id-priority-medium', 'PRJ_PRIORITY_MEDIUM', 5002, 0, -2073, 1],
            ['id-priority-low', 'PRJ_PRIORITY_LOW', 5001, 0, -2072, 1],
            ['id-deadline-upcoming', 'PRJ_UPCOMING', 4002, 1, -2070],
            ['id-task-all', 'PRJ_ALL', 7000, 0, -2065, 1],
            ['id-deadline-someday', 'PRJ_SOMEDAY', 4003, 0, -2060, 1],
            ['id-task-schedule', 'PRJ_SCHEDULE', 7001, 3, -1090],
            ['id-task-history', 'PRJ_HISTORY', 7003, 3, -1080],
            [trashProjectId, 'PRJ_TRASH', trashProjectType, 3, -1070],
            ['id-task-tasks', 'PRJ_TASKS', 7005, 3, -1000]
        ].map(([id, name, type, orderingRule, order, state = 0]) => ({
            id, name, type, orderingRule, order, state, objType: 'PROJECT', creationDate: now,
            color: type === 7005 ? '4670F6' : 'AEBDC3', isDefault: false, parentId: '',
            imageName: '', expanded: true, sync: 1
        }));
    }
    async function ensureSystemProjects(db) {
        await transaction(db, ['Project'], 'readwrite', tx => {
            const store = tx.objectStore('Project'), request = store.getAll();
            request.onsuccess = () => {
                // Preserve custom lists and the user's existing visibility/order.
                const rows = request.result;
                defaultProjects().forEach(row => {
                    if (!rows.some(existing => existing.id === row.id || existing.type === row.type)) store.add(row);
                });
            };
        });
    }
    function notify(message) { emit('notice', message); }
    function open() {
        if (versionFailure) return Promise.reject(versionFailure);
        if (disposed || invalidated) return Promise.reject(new Error('Service closed or invalidated; create a new service after checking compatibility.'));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(databaseName, DB_VERSION);
            request.onupgradeneeded = () => {
                if (disposed || invalidated || startupSignal?.aborted) { request.transaction.abort(); return; }
                const db = request.result;
                ALL.forEach(name => {
                    const store = db.objectStoreNames.contains(name) ? request.transaction.objectStore(name) : db.createObjectStore(name, { keyPath: keys[name] || 'id' });
                    (indexes[name] || []).forEach(key => { if (!store.indexNames.contains(key)) store.createIndex(key, key, { unique: false }); });
                });
            };
            request.onsuccess = () => {
                const db = request.result;
                if (disposed) { db.close(); reject(new Error('Service closed')); return; }
                try {
                    checkSchema(db, nativeTransaction.call(db, Array.from(db.objectStoreNames), 'readonly'));
                } catch (error) { db.close(); reject(error); return; }
                connections.add(db);
                db.onversionchange = () => { db.close(); dbPromise = null; maintenance = true; invalidated = true; emit('versionchange'); notify(translate('数据库已更新，请刷新本标签页后继续。')); };
                resolve(db);
            };
            request.onerror = () => { dbPromise = null; reject(request.error); };
            request.onblocked = () => {
                // Do not hang startup behind an older connection. The pending
                // request is aborted if it later reaches onupgradeneeded.
                invalidated = true; maintenance = true; emit('blocked');
                reject(storageVersion ? versionError('busy') : new Error(translate('数据库升级等待中：请关闭其他旧版本专注清单标签页。数据会保留。')));
            };
        });
        return dbPromise;
    }
    function exclusive(fn, signal) {
        if (versionFailure) return Promise.reject(versionFailure);
        if (disposed || invalidated) return Promise.reject(new Error('Service closed or invalidated'));
        const run = () => {
            signal?.throwIfAborted();
            if (versionFailure) throw versionFailure;
            if (disposed || invalidated) throw new Error('Service closed or invalidated');
            if (!locks) return fn();
            return signal ? locks.request(databaseName + ':write', {signal}, fn) : locks.request(databaseName + ':write', fn);
        };
        const result = tail.then(run, run);
        tail = result.catch(() => {});
        return result;
    }
    function transaction(db, names, mode, body) {
        return new Promise((resolve, reject) => {
            let tx, result, failure, abortRequested = false;
            try {
                const scope = mode === 'readwrite' ? [...new Set([...(typeof names === 'string' ? [names] : names), 'LocalMeta'])] : names;
                tx = nativeTransaction.call(db, scope, mode);
                transactions.add(tx);
                tx.oncomplete = () => { transactions.delete(tx); if(mode==='readwrite'&&(typeof names==='string'?names==='Task':names.includes('Task')))tasksChanged();resolve(result); };
                tx.onabort = () => { transactions.delete(tx); reject(failure || tx.error || new Error(translate('数据库事务已取消。'))); };
                tx.onerror = event => {
                    failure ||= event.target?.error || tx.error;
                    if (failure && event.target?.source?.name) failure.store = event.target.source.name;
                };
                fault('transaction-start', { stores: names, mode, transaction: tx });
                const fail = error => {
                    failure ||= error;
                    // A native success event already being dispatched may still
                    // reach its guard after dispose() aborted the transaction.
                    // Let onabort settle it; never request a second abort.
                    if (disposed || abortRequested) return;
                    abortRequested = true;
                    tx.abort();
                };
                const run = () => {
                    if (disposed || abortRequested) return;
                    try { body(tx, value => { result = value; }, fail); } catch (error) { fail(error); }
                };
                if (tx.objectStoreNames.contains('LocalMeta')) {
                    const meta = tx.objectStore('LocalMeta');
                    const guard = (protocol, site) => {
                        try {
                            checkProtocol(protocol);
                            if(forestReady&&protocol?.protocol!==storageProtocol)throw versionError('unverified');
                            if (storageVersion) {
                                checkStoredVersion(protocol, storageVersion, db.version);
                                checkStoredVersion(site, storageVersion, db.version, versionPublished);
                            }
                        } catch (error) {
                            fail(error);
                            if (storageVersion && versionPublished && !versionFailure) {
                                versionFailure = error; invalidated = true; maintenance = true;
                                emit('invalidated');
                                emit('storage-incompatible', error);
                            }
                            return;
                        }
                        run();
                    };
                    if (storageVersion) readVersionRecords(meta, guard);
                    else {
                        const request = meta.get(protocolKey);
                        request.onsuccess = () => guard(request.result);
                    }
                } else run();
            } catch (error) { if (tx) { try { tx.abort(); } catch (_) {} } reject(error); }
        });
    }
    // A live readwrite transaction is the fallback ownership primitive. It is in
    // a separate database so its lifetime can cover the main database journal
    // and synchronous localStorage updates. Closing/crashing the owner releases
    // it automatically; a suspended owner keeps it. No heartbeat timeout can
    // authorize stealing an active operation.
    function openMaintenanceLock() {
        if (!lockPromise) lockPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(LOCK_DB_NAME, 1);
            request.onupgradeneeded = () => {
                if (disposed || invalidated) { request.transaction.abort(); return; }
                request.result.createObjectStore('ownership');
            };
            request.onsuccess = () => {
                const db = request.result;
                if (disposed) { db.close(); reject(new Error('Service closed')); return; }
                connections.add(db);
                db.onversionchange = () => { db.close(); lockPromise = null; invalidated = true; maintenance = true; emit('versionchange'); };
                resolve(db);
            };
            request.onerror = () => { lockPromise = null; reject(request.error); };
            request.onblocked = () => { invalidated = true; maintenance = true; emit('blocked'); reject(new Error('Maintenance lock database is blocked')); };
        });
        return lockPromise;
    }
    async function maintenanceLock(body, signal) {
        signal?.throwIfAborted();
        if (disposed || invalidated) throw new Error('Service closed or invalidated');
        const db = await openMaintenanceLock();
        signal?.throwIfAborted();
        return new Promise((resolve, reject) => {
            const tx = nativeTransaction.call(db, ['ownership'], 'readwrite');
            transactions.add(tx);
            let active = true, started = false, released = false, result, failure;
            const lease = { assert() { if (!active || disposed || invalidated) throw new Error(translate('数据维护事务锁已失效，请刷新后恢复。')); } };
            const abort = () => { try { tx.abort(); } catch { /* Already settled. */ } };
            const cleanup = () => signal?.removeEventListener('abort', abort);
            signal?.addEventListener('abort', abort, { once: true });
            tx.onabort = () => { cleanup(); transactions.delete(tx); active = false; reject(signal?.reason || tx.error || new Error(translate('数据维护事务锁已取消。'))); };
            tx.onerror = () => {};
            tx.oncomplete = () => {
                cleanup();
                transactions.delete(tx);
                active = false;
                if (!released) reject(new Error(translate('数据维护事务锁意外结束，请刷新后恢复。')));
                else if (failure) reject(failure);
                else resolve(result);
            };
            function hold() {
                const request = tx.objectStore('ownership').get('active');
                request.onsuccess = () => {
                    if (!released) hold();
                    if (!started) {
                        started = true;
                        Promise.resolve().then(() => body(lease)).then(value => { result = value; released = true; }, error => { failure = error; released = true; });
                    }
                };
            }
            hold();
        });
    }
    const imageTransaction=db=>(stores,mode,body)=>transaction(db,stores,mode,body);
    async function refreshImages(db,verify=false){
        if(imagesReady&&await imageResources.refresh(imageTransaction(db),verify))emit('image-stage-changed');
    }
    async function withImageSettings(db,lease,body,purge=false){
        if(!imagesReady)return body(async()=>{});
        imageResources.begin();
        const flush=async()=>{
            if(await imageResources.commit(imageTransaction(db),lease,purge)){emit('image-stage-changed');broadcast('image-stage')}
        };
        try{const result=await body(flush);await flush();return result}
        finally{imageResources.finish()}
    }
    async function recoverPresetSettings(db,lease){
        await withImageSettings(db,lease,flush=>recoverPresets?.(flush));
    }
    function themeStorageOperation(body, {inspect=false, resourcePreparation=false}={}) {
        return exclusive(()=>maintenanceLock(async lease=>{
            if(maintenance || invalidated)throw new Error(translate('本地数据维护中，请等待完成后刷新。'));
            const db=await open();
            await transaction(db,['LocalMeta'],'readonly',(tx,done,fail)=>{
                const meta=tx.objectStore('LocalMeta');
                if(resourcePreparation){
                    // A preparation manifest must describe a fully published,
                    // exact current schema/client, not merely a readable older one.
                    const maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal');
                    readVersionRecords(meta,(protocol,site)=>{
                        if(!storageVersion||!versionPublished||[protocol,site].some(row=>
                            row?.appVersion!==storageVersion||row.schemaVersion!==DB_VERSION))
                            fail(new ServiceError('resource-version','Resource preparation requires the published current storage version.'));
                        else if(maintenance.result!==undefined||journal.result!==undefined)
                            fail(new ServiceError('locked','Data maintenance is pending.'));
                        else done();
                    });
                    return;
                }
                const maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal');
                journal.onsuccess=()=>maintenance.result!==undefined||journal.result!==undefined
                    ?fail(new Error(translate('存在待恢复的数据维护，请刷新。'))):done();
            });
            lease.assert();
            await refreshImages(db);
            if(resourcePreparation)await refreshForestLedger();
            if ((inspect||resourcePreparation) && localStorage.getItem(presetJournalKey)!==null)
                throw new ServiceError('preset-recovery', 'A preset update needs recovery. Reload to retry.');
            if (!inspect&&!resourcePreparation) await recoverPresetSettings(db,lease);
            return withImageSettings(db,lease,flush=>resourcePreparation?body(()=>lease.assert()):body(flush));
        }));
    }
    function sameOperation(marker, operation) {
        return marker && marker.operationId === operation.operationId && marker.ownerId === operation.ownerId;
    }
    function ownedTransaction(db, operation, names, body) {
        operation.lease.assert();
        const scope = Array.from(new Set(names.concat('LocalMeta')));
        return transaction(db, scope, 'readwrite', (tx, done, fail) => {
            const request = tx.objectStore('LocalMeta').get('maintenance');
            request.onsuccess = () => {
                try {
                    operation.lease.assert();
                    if (!sameOperation(request.result, operation)) throw new Error(translate('数据维护归属已变化，请刷新后恢复。'));
                    body(tx, done, fail, request.result);
                } catch (error) { fail(error); }
            };
        });
    }
    function journalOwned(journal, operation) {
        if (!sameOperation(journal, operation)) throw new Error(translate('数据恢复日志与维护归属不一致，请保留当前数据库。'));
    }
    function storageSnapshot() {
        const result = Object.create(null);
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key !== 'setItem' && key !== 'removeItem' && key !== 'FocusTodo.themeJournal' && key !== presetJournalKey) result[key] = localStorage.getItem(key);
        }
        return result;
    }
    function requireForest(row){
        if(row?.id!==forestLedgerId||typeof row.raw!=='string')throw new ServiceError('forest-ledger','The authoritative forest ledger is unavailable.');
        return row.raw;
    }
    function projectForest(raw){
        forestCache=raw;
        // Legacy keys are retained as a compatibility projection. Failure to
        // write a mirror cannot invalidate the already committed database row.
        try{if(localStorage.getItem(forestStorageKey)!==raw)rawSet(forestStorageKey,raw)}catch{/* Authority is the database. */}
    }
    async function initializeForest(db,lease){
        const raw=await transaction(db,['LocalMeta','Task','Subtask','Pomodoro'],'readwrite',(tx,done,fail)=>{
            const meta=tx.objectStore('LocalMeta'),ledger=meta.get(forestLedgerId),source=meta.get(forestSourceId),protocol=meta.get(protocolKey);
            protocol.onsuccess=()=>{
                try{
                    lease.assert();
                    if(ledger.result){
                        if(!source.result||protocol.result?.protocol!==storageProtocol)throw versionError('unverified');
                        const raw=requireForest(ledger.result);
                        inspectForest({[forestStorageKey]:raw},{Task:[],Subtask:[],Pomodoro:[]});
                        done(raw);return;
                    }
                    if(source.result||protocol.result?.protocol===storageProtocol)throw versionError('unverified');
                    const legacy=Object.fromEntries([forestStorageKey,...forestLegacyFields].flatMap(key=>{
                        const value=localStorage.getItem(key);return value===null?[]:[[key,value]];
                    }));
                    const raw=forestFromSettings(legacy);
                    const tables={};
                    for(const name of ['Task','Subtask','Pomodoro'])tables[name]=tx.objectStore(name).getAll();
                    tables.Pomodoro.onsuccess=()=>{
                        try{
                            lease.assert();
                            const records=Object.fromEntries(Object.entries(tables).map(([name,request])=>[name,request.result]));
                            inspectForest({[forestStorageKey]:raw},records);
                            const migrated=migrateRecycledFocus(raw,records,clockNow());
                            inspectForest({[forestStorageKey]:migrated.raw},{...records,Pomodoro:migrated.records});
                            // Copy the original bytes and publish the new protocol in
                            // the same transaction. Older protected clients reject
                            // protocol 2 before their next write.
                            meta.add({id:forestSourceId,settings:legacy});
                            meta.add({id:forestLedgerId,raw:migrated.raw});
                            for(const row of migrated.changed)tx.objectStore('Pomodoro').put(row);
                            meta.put(versionRecord(protocolKey,storageVersion||appVersion,DB_VERSION));
                            const verify=meta.get(forestLedgerId);
                            verify.onsuccess=()=>{
                                try{
                                    if(requireForest(verify.result)!==migrated.raw)throw versionError('unverified');
                                    fault('forest-cutover',{transaction:tx});
                                    done(migrated.raw);
                                }catch(error){fail(error)}
                            };
                        }catch(error){fail(error)}
                    };
                }catch(error){fail(error)}
            };
        });
        forestReady=true;
        forestCache=raw;
        if(localStorage.getItem(forestStorageKey)!==null)projectForest(raw);
    }
    async function refreshForestLedger(project=false){
        if(maintenance||invalidated)return;
        const raw=await transaction(await open(),['LocalMeta'],'readonly',(tx,done,fail)=>{
            const request=tx.objectStore('LocalMeta').get(forestLedgerId);
            request.onsuccess=()=>{try{done(requireForest(request.result))}catch(error){fail(error)}};
        });
        if(project)projectForest(raw);else forestCache=raw;
    }
    async function mutateForestLedger(withRecords,action){
        return exclusive(()=>maintenanceLock(async lease=>{
            if(maintenance||invalidated)throw new ServiceError('conflict','Data maintenance is pending.');
            const result=await transaction(await open(),withRecords?['LocalMeta','Task','Pomodoro']:['LocalMeta'],'readwrite',(tx,done,fail)=>{
                const meta=tx.objectStore('LocalMeta'),maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal'),ledger=meta.get(forestLedgerId);
                const records={};
                if(withRecords)for(const name of ['Task','Pomodoro'])records[name]=tx.objectStore(name).getAll();
                const last=withRecords?records.Pomodoro:ledger;
                last.onsuccess=()=>{
                    try{
                        lease.assert();
                        if(maintenance.result!==undefined||journal.result!==undefined)throw new ServiceError('conflict','Data maintenance is pending.');
                        const before=requireForest(ledger.result);
                        const {raw,value}=action(before,Object.fromEntries(Object.entries(records).map(([name,request])=>[name,request.result])));
                        if(raw!==before){
                            inspectForest({[forestStorageKey]:raw},{Task:records.Task?.result||[],Pomodoro:records.Pomodoro?.result||[],Subtask:[]});
                            meta.put({id:forestLedgerId,raw});
                            fault('forest-ledger-commit',{transaction:tx});
                        }
                        done({raw,value,changed:raw!==before});
                    }catch(error){fail(error)}
                };
            });
            projectForest(result.raw);
            if(result.changed){emit('achievements-changed');broadcast('achievements')}
            return result.value;
        }));
    }
    function applySettings(data) {
        fault('settings-apply');
        const old = storageSnapshot();
        try {
            rawRemove('FocusTodo.themeJournal');
            rawRemove(presetJournalKey);
            Object.keys(old).forEach(rawRemove);
            Object.keys(data).forEach(key => rawSet(key, data[key]));
        } catch (error) {
            try {
                Object.keys(storageSnapshot()).forEach(rawRemove);
                Object.keys(old).forEach(key => rawSet(key, old[key]));
            } catch (rollbackError) {
                throw new Error(error.message + translate('；设置回滚待重试：') + rollbackError.message);
            }
            throw error;
        }
    }
    async function snapshotUnlocked(operation, readOnly = false, signal,lease=operation?.lease) {
        signal?.throwIfAborted();
        const db = await open();
        await refreshImages(db,true);
        if (readOnly) {
            if (localStorage.getItem('FocusTodo.themeJournal') !== null) throw new Error(translate('主题设置有待恢复，请刷新后重试。'));
            if (localStorage.getItem(presetJournalKey)!==null)
                throw new ServiceError('preset-recovery', 'A preset update needs recovery. Reload to retry.');
        } else {
            if (storageVersion) await transaction(db, ['LocalMeta'], 'readonly', () => {});
            await recoverPresetSettings(db,lease);
            await withImageSettings(db,lease,()=>recoverTheme?.());
        }
        signal?.throwIfAborted();
        let committedForest;
        const indexedDBData = await transaction(db, DATA.concat('LocalMeta'), 'readonly', (tx, done, fail) => {
            signal?.throwIfAborted();
            if (signal) {
                const abort = () => { try { fail(signal.reason); } catch { /* Already completed. */ } };
                const cleanup = () => signal.removeEventListener('abort', abort);
                signal.addEventListener('abort', abort, {once:true});
                tx.addEventListener('complete', cleanup, {once:true});
                tx.addEventListener('abort', cleanup, {once:true});
            }
            const result = {}; let remaining = DATA.length;
            const ledger=tx.objectStore('LocalMeta').get(forestLedgerId);
            ledger.onsuccess=()=>{try{committedForest=requireForest(ledger.result)}catch(error){fail(error)}};
            ['maintenance', 'settings-journal'].forEach(id => {
                const check = tx.objectStore('LocalMeta').get(id);
                check.onsuccess = () => { if (check.result && (!operation || !sameOperation(check.result, operation))) fail(new Error(translate('存在进行中或待恢复的数据维护，请等待或刷新。'))); };
            });
            DATA.forEach(name => {
                const request = tx.objectStore(name).getAll();
                request.onsuccess = () => { result[name] = request.result; if (!--remaining) done(result); };
            });
        });
        signal?.throwIfAborted();
        return {
            meta: { app: 'FocusTodo', exportVersion: 2, exportDate: new Date(clockNow()).toISOString(), dbName: DB_NAME, dbVersion: backupDbVersion, patch: appVersion },
            indexedDB: indexedDBData, localStorage: {...storageSnapshot(),[forestStorageKey]:committedForest}
        };
    }
    function portableSettings(settings) {
        const [networkKey] = preferenceDefinitions.externalNetwork;
        const { [networkKey]: _localConsent, ...portable } = settings;
        return portable;
    }
    async function download(snapshot, prefix) {
        if (!saveBackup) throw new Error('A pre-import backup sink is required.');
        await saveBackup({ ...snapshot, localStorage: portableSettings(snapshot.localStorage) }, prefix);
    }
    const validate = (input, options) => validateBackup(input, { timerCore, validateScope: backupCodec.validateScope, translate }, options);
    async function replaceRows(db, dataset, journal, operation, phase, onProgress) {
        journalOwned(journal, operation);
        return ownedTransaction(db, operation, DATA, (tx, done, fail, marker) => {
            const total = DATA.reduce((sum, name) => sum + (dataset.indexedDB[name]?.length ?? 0), 0);
            let written = 0;
            function* writes() {
                for (const name of DATA) {
                    const store = tx.objectStore(name);
                    yield store.clear();
                    for (const row of dataset.indexedDB[name] || []) {
                        written++;
                        yield store.add(row);
                    }
                }
            }
            const pending = writes();
            function writeBatch() {
                try {
                    operation.lease.assert();
                    let last;
                    for (let i = 0; i < 128; i++) {
                        const next = pending.next();
                        if (next.done) break;
                        last = next.value;
                    }
                    // Bound outstanding native requests. Schedule the next batch
                    // in a success callback so the transaction stays atomic.
                    if (last) {
                        last.onsuccess = () => {
                            if (written && onProgress) {
                                try { onProgress(written, total); } catch { /* Observers cannot cancel the transaction. */ }
                            }
                            writeBatch();
                        };
                        return;
                    }
                    const meta = tx.objectStore('LocalMeta'), request = meta.get('settings-journal'), forest=meta.get(forestLedgerId);
                    forest.onsuccess = () => {
                        try {
                            operation.lease.assert();
                            if (request.result) journalOwned(request.result, operation);
                            if(forest.result){
                                const raw=forestFromSettings(dataset.localStorage);
                                inspectForest({[forestStorageKey]:raw},dataset.indexedDB);
                                meta.put({id:forestLedgerId,raw});
                            }
                            meta.put({ ...journal, phase });
                            meta.put({ ...marker, phase });
                            fault('replacement-rows', { transaction: tx, phase });
                            done();
                        } catch (error) { fail(error); }
                    };
                } catch (error) { fail(error); }
            }
            writeBatch();
        });
    }
    async function clearOperation(db, operation, allowJournal, replaceForestSource=false) {
        return ownedTransaction(db, operation, ['LocalMeta'], (tx, done, fail) => {
            const meta = tx.objectStore('LocalMeta'), request = meta.get('settings-journal'), forestSource=meta.getKey(forestSourceId);
            forestSource.onsuccess = () => {
                try {
                    if (request.result) {
                        journalOwned(request.result, operation);
                        if (!allowJournal) { done(false); return; }
                        if(replaceForestSource&&forestSource.result!==undefined)meta.put({id:forestSourceId,settings:{}});
                        meta.delete('settings-journal');
                    }
                    meta.delete('maintenance'); done(true);
                } catch (error) { fail(error); }
            };
        });
    }
    async function finishJournal(db, journal, operation) {
        journalOwned(journal, operation);
        operation.lease.assert();
        if (journal.phase === 'rollback') {
            await withImageSettings(db,operation.lease,()=>applySettings(journal.backup.localStorage));
            await clearOperation(db, operation, true);
            return;
        }
        // Older interrupted imports may still have consent in their journal.
        try { await withImageSettings(db,operation.lease,()=>applySettings(portableSettings(journal.target)),journal.reset===true); }
        catch (error) {
            // Persist the rollback decision with the original rows. A crash or a
            // second settings failure must resume rollback, never replay target.
            try {
                await replaceRows(db, journal.backup, journal, operation, 'rollback');
                operation.lease.assert();
                await withImageSettings(db,operation.lease,()=>applySettings(journal.backup.localStorage));
                await clearOperation(db, operation, true);
            } catch (rollbackError) {
                const failure = new Error(translate('设置恢复与回滚未完成，请刷新重试；恢复日志已保留：') + rollbackError.message, { cause: rollbackError });
                failure.restorePhase = 'rollback';
                failure.restoreFailure = error;
                throw failure;
            }
            const failure = new Error(translate('设置恢复失败，数据库与设置已回滚：') + error.message, { cause: error });
            failure.rolledBack = true;
            throw failure;
        }
        await clearOperation(db, operation, true, true);
    }
    async function recoverLocked(db, lease) {
        // Reaching this transaction proves that the previous lock transaction
        // ended. A marker here is orphaned, even if its timestamp is recent.
        const recovered = await transaction(db, ['LocalMeta'], 'readwrite', (tx, done, fail) => {
            const meta = tx.objectStore('LocalMeta'), markerRequest = meta.get('maintenance'), journalRequest = meta.get('settings-journal');
            let remaining = 2;
            function inspect() {
                if (--remaining) return;
                try {
                    lease.assert();
                    const marker = markerRequest.result, journal = journalRequest.result;
                    if (!marker && !journal) { done(null); return; }
                    if (!journal) { meta.delete('maintenance'); done(null); return; }
                    if (journal.operationId && (!marker || !sameOperation(marker, journal))) throw new Error(translate('数据恢复日志归属冲突，请保留当前数据库。'));
                    const operation = { operationId: journal.operationId || randomUUID(), ownerId, lease };
                    const phase = journal.phase === 'rollback' ? 'rollback' : 'settings';
                    const adopted = { ...journal, operationId: operation.operationId, ownerId, phase };
                    meta.put({ id: 'maintenance', operationId: operation.operationId, ownerId, phase, startedAt: marker && marker.startedAt || clockNow(), recoveredAt: clockNow() });
                    meta.put(adopted);
                    done({ operation, journal: adopted });
                } catch (error) { fail(error); }
            }
            markerRequest.onsuccess = journalRequest.onsuccess = inspect;
        });
        if (recovered) {
            try { await finishJournal(db, recovered.journal, recovered.operation); }
            catch (error) { if (!error.rolledBack) throw error; notify(error.message); }
        }
    }
    async function recoverJournal() {
        return maintenanceLock(async lease => {
            if (storageVersion) await checkDataVersion(indexedDB, databaseName, storageVersion, startupSignal);
            const db = await open();
            // Reject a concurrently claimed version before touching recovery journals.
            await transaction(db, ['LocalMeta'], 'readonly', () => {});
            // A legacy import or preset journal must settle before copying the
            // legacy source. After cutover recovery uses the authoritative graph.
            const hasImageState=imageResources&&await transaction(db,['ImageSettings'],'readonly',(tx,done)=>{
                const request=tx.objectStore('ImageSettings').getKey('settings');request.onsuccess=()=>done(request.result!==undefined);
            });
            if(imageResources&&!hasImageState&&storageVersion)await transaction(db,['LocalMeta'],'readonly',(tx,done,fail)=>{
                const request=tx.objectStore('LocalMeta').get(siteVersionKey);
                request.onsuccess=()=>{
                    if(request.result?.schemaVersion===DB_VERSION)fail(versionError('unverified'));
                    else done();
                };
            });
            if(imageResources&&hasImageState){await imageResources.initialize(imageTransaction(db),lease);imagesReady=true;}
            await recoverPresetSettings(db,lease);
            await recoverLocked(db, lease);
            await withImageSettings(db,lease,()=>recoverTheme?.());
            if(imageResources&&!imagesReady){await imageResources.initialize(imageTransaction(db),lease);imagesReady=true;}
            await initializeForest(db,lease);
            await ensureSystemProjects(db);
            if (!storageVersion) await transaction(db, ['LocalMeta'], 'readwrite', tx => {
                tx.objectStore('LocalMeta').put(versionRecord(protocolKey, appVersion, DB_VERSION));
            });
            lease.assert();
            maintenance = false; remoteOperation = null; invalidated = false; initializing = false;
        }, startupSignal);
    }
    async function publishStorageVersion(signal) {
        if (!storageVersion) return;
        return exclusive(() => maintenanceLock(async lease => {
            await transaction(await open(), ['LocalMeta'], 'readwrite', tx => {
                signal?.throwIfAborted();
                const abort = () => { try { tx.abort(); } catch { /* Already settled. */ } };
                const cleanup = () => signal?.removeEventListener('abort', abort);
                signal?.addEventListener('abort', abort, { once: true });
                tx.addEventListener('complete', cleanup, { once: true });
                tx.addEventListener('abort', cleanup, { once: true });
                lease.assert();
                fault('storage-version-commit', { transaction: tx });
                const meta = tx.objectStore('LocalMeta');
                meta.put(versionRecord(siteVersionKey, storageVersion, DB_VERSION));
                meta.put(versionRecord(protocolKey, storageVersion, DB_VERSION));
            });
            versionPublished = true;
            emit('storage-version-published');
            broadcast('storage-version');
        }, signal), signal);
    }
    async function replace(input, options) {
        options = options || {};
        const target = validate(input, { restoreParsedJson: options.restoreParsedJson === true });
        return exclusive(() => maintenanceLock(async lease => {
            if (localOperation || invalidated) throw new Error(translate('本页数据已变化，请刷新后重试。'));
            const db = await open();
            await transaction(db, ['LocalMeta'], 'readonly', () => {});
            await refreshImages(db);
            await recoverPresetSettings(db,lease);
            await recoverLocked(db, lease);
            const operation = { operationId: randomUUID(), ownerId, lease };
            const stores = options.requireIdleTimer ? ['LocalMeta', 'TimerSession'] : ['LocalMeta'];
            await transaction(db, stores, 'readwrite', (tx, done, fail) => {
                const meta = tx.objectStore('LocalMeta'), maintenance = meta.getKey('maintenance'), journal = meta.getKey('settings-journal');
                journal.onsuccess = () => {
                    if (maintenance.result!==undefined||journal.result!==undefined) { fail(new Error(translate('存在待恢复的数据维护，请刷新。'))); return; }
                    const mark = () => meta.put({ id: 'maintenance', operationId: operation.operationId, ownerId, phase: 'snapshot', startedAt: clockNow() });
                    if (!options.requireIdleTimer) { mark(); return; }
                    const timer = tx.objectStore('TimerSession').get('active');
                    timer.onsuccess = () => {
                        if (timer.result && timer.result.state !== 'initial') {
                            fail(new ServiceError('v3-active-timer', 'End the current timer session before restoring a V3 backup.'));
                        } else mark();
                    };
                };
            });
            localOperation = operation; maintenance = true;
            emit('maintenance');
            broadcast('maintenance', null, operation);
            let succeeded = false, settled = false, restorePhase = 'safety-backup', restoreFailure;
            try {
                fault('maintenance-marker');
                const backup = await snapshotUnlocked(operation);
                fault('pre-import-snapshot');
                // A V3 safety file omits unknown settings. Keep their local values;
                // replacing an unequal legacy value would not be reversible.
                if (preserveUnrecognized) for (const [key, value] of Object.entries(backup.localStorage)) {
                    if (!preserveUnrecognized(key) || (options.reset && Object.hasOwn(target.localStorage, key))) continue;
                    if (Object.hasOwn(target.localStorage, key) && target.localStorage[key] !== value) {
                        throw new ServiceError('backup-setting-conflict', 'A legacy setting conflicts with local data.');
                    }
                    Object.defineProperty(target.localStorage, key, { value, enumerable: true, writable: true, configurable: true });
                }
                if (options.backup !== false) await download(backup, options.reset ? 'FocusTodo-pre-reset-backup' : 'FocusTodo-pre-import-backup');
                restorePhase = 'business-rows';
                if (options.preserveForest) {
                    for (const key of ['FocusTodo.forestState', 'Sunlight', 'LaunchReward', 'DailyTaskReward', 'PomodoroReward', 'TaskReward']) {
                        if (Object.hasOwn(backup.localStorage, key)) target.localStorage[key] = backup.localStorage[key];
                    }
                }
                const forestMigration=migrateRecycledFocus(forestFromSettings(target.localStorage),target.indexedDB,clockNow());
                target.localStorage[forestStorageKey]=forestMigration.raw;
                target.indexedDB.Pomodoro=forestMigration.records;
                const journal = { id: 'settings-journal', operationId: operation.operationId, ownerId, phase: 'settings', target: target.localStorage, backup,reset:options.reset===true };
                await replaceRows(db, target, journal, operation, 'settings', options.onProgress);
                restorePhase = 'settings-and-resources';
                fault('replacement-committed');
                await finishJournal(db, journal, operation);
                projectForest(target.localStorage[forestStorageKey]);
                succeeded = settled = true;
                broadcast('replaced', null, operation);
                return backup;
            } catch (error) {
                if (error.rolledBack) settled = true;
                error.restorePhase ??= restorePhase;
                restoreFailure = error;
                throw error;
            } finally {
                // Only clear our own marker when no recovery log exists. If
                // settings/rollback failed the durable journal remains blocked
                // until a new owner acquires the transaction lock and recovers.
                try {
                    if (!settled) settled = await clearOperation(db, operation, false);
                } catch (error) {
                    error.restorePhase = 'journal-cleanup';
                    error.recoveryRequired = true;
                    if (restoreFailure) error.restoreFailure = restoreFailure;
                    throw error;
                } finally {
                    if (!settled && restoreFailure) restoreFailure.recoveryRequired = true;
                    localOperation = null;
                    maintenance = !settled || invalidated || !!remoteOperation;
                    emit('maintenance-end', { succeeded, recoveryRequired: !settled });
                    if (!succeeded && settled) broadcast('maintenance-failed', null, operation);
                }
            }
        }));
    }
    function defaultBackup() {
        const empty = { meta: { app: 'FocusTodo', exportVersion: 2, dbVersion: 3 }, indexedDB: {}, localStorage: {} };
        BASE.forEach(name => { empty.indexedDB[name] = []; });
        empty.indexedDB.Project = defaultProjects();
        ['ServerAccessInfo', 'ServerUrls', 'app_language', 'FocusTodo.language', 'PK1', 'OverseaServerUrl', 'RegionCode'].forEach(key => {
            const value = localStorage.getItem(key); if (value !== null) empty.localStorage[key] = value;
        });
        empty.localStorage['cookie.ACCT'] = encodeBase64('local@local');
        empty.localStorage['cookie.NAME'] = encodeBase64(translate('本地用户'));
        empty.localStorage['cookie.PID'] = 'local-' + randomUUID();
        empty.localStorage['cookie.UID'] = 'local-' + randomUUID();
        empty.localStorage.Portrait = 'img/header-portrait.png';
        return empty;
    }
    async function reset() {
        return replace(defaultBackup(), { backup: true, reset: true });
    }
    async function timerAction(action, now) {
        return exclusive(async () => {
            if (maintenance) throw new Error(translate('数据维护中，计时操作尚未保存。'));
            const db = await open();
            const result = await transaction(db, ['TimerSession', 'Pomodoro', 'Task', 'Subtask', 'LocalMeta'], 'readwrite', (tx, done, fail) => {
                const marker = tx.objectStore('LocalMeta').get('maintenance');
                const journal = tx.objectStore('LocalMeta').get('settings-journal');
                journal.onsuccess = () => {
                    if (marker.result || journal.result) { fail(new Error(translate('存在进行中或待恢复的数据导入，请刷新页面。'))); return; }
                    const request = tx.objectStore('TimerSession').get('active');
                    request.onsuccess = () => {
                        const commit = () => { try {
                            const result = timerCore.reduce(request.result, action, now);
                            result.records.forEach(record => tx.objectStore('Pomodoro').add(record));
                            tx.objectStore('TimerSession').put(result.session);
                            fault('timer-commit', { transaction: tx, result }); done(result);
                        } catch (error) { fail(error); } };
                        if (['start','switchTask'].includes(action.type) && action.taskId) {
                            const task = tx.objectStore('Task').get(action.taskId);
                            task.onsuccess = () => {
                                if (!task.result || task.result.state !== 0 || task.result.isFinished) { fail(new ServiceError('conflict', 'Task no longer available')); return; }
                                if (!action.subtaskId) { commit(); return; }
                                const subtask = tx.objectStore('Subtask').get(action.subtaskId);
                                subtask.onsuccess = () => {
                                    if (!subtask.result || subtask.result.taskId !== action.taskId || subtask.result.state !== 0 || subtask.result.isFinished) fail(new ServiceError('conflict', 'Subtask no longer available'));
                                    else commit();
                                };
                            };
                        } else commit();
                    };
                };
            });
            broadcast('timer', result.records); if(result.records.length) emit('achievements-input'); return result;
        });
    }
    async function session() {
        return read(['TimerSession'], (tx, done) => {
            const req = tx.objectStore('TimerSession').get('active'); req.onsuccess = () => done(req.result || null);
        });
    }
    function writeOutsideTrash(tx, record, write, fail) {
        const references = [['Task','taskId','trash'],['Subtask','subtaskId','trashGroup'],['Project','projectId','projectTrash']]
            .filter(([,key])=>typeof record[key]==='string'&&record[key]);
        if (!references.length) { write(); return; }
        let pending=references.length;
        for (const [table,key,marker] of references) {
            const request=tx.objectStore(table).get(record[key]);
            request.onsuccess=()=>{
                const parent=request.result;
                if (parent&&(table==='Project'?isProjectFence(parent):table==='Subtask'&&isPermanentTrashMarker(parent.subtaskTrash)||
                    Object.hasOwn(parent,marker)&&(record.state!==-1||isPermanentTrashMarker(parent[marker])))) {
                    fail(new ServiceError('trash-unavailable','Cannot add a reference to a task in Trash'));
                } else if (!--pending) write();
            };
        }
    }
    async function putPomodoro(record) {
        return exclusive(async () => {
            if (maintenance) throw new Error(translate('数据维护中，无法保存专注记录。'));
            const db = await open();
            const stored=await transaction(db, ['Pomodoro', 'Task', 'Subtask', 'Project', 'LocalMeta'], 'readwrite', (tx, done, fail) => {
                const marker = tx.objectStore('LocalMeta').get('maintenance'), journal = tx.objectStore('LocalMeta').get('settings-journal');
                journal.onsuccess = () => {
                    if (marker.result || journal.result) { fail(new Error(translate('存在进行中或待恢复的数据导入，请刷新页面。'))); return; }
                    writeOutsideTrash(tx,record,()=>{
                        const store=tx.objectStore('Pomodoro'),previous=store.get(record.id);
                        previous.onsuccess=()=>{
                            if(Object.hasOwn(record,'focusTrash')||previous.result&&Object.hasOwn(previous.result,'focusTrash')){
                                fail(new ServiceError('conflict','Cannot overwrite a focus record in Trash'));return;
                            }
                            const next=previous.result?.emergencyHistory===true?{...record,emergencyHistory:true}:record;
                            if(Object.hasOwn(next,'emergencyHistory')&&next.emergencyHistory!==true){fail(new Error('Invalid emergency history flag'));return}
                            store.put(next);done(next);
                        };
                    },fail);
                };
            });
            calendarChanged();
            return stored;
        });
    }
    function calendarChanged() {
        emit('calendar-changed');
        broadcast('calendar');
    }
    // Calendar task creation shares one transaction with every planned block.
    // Readers and import/reset see either the complete result or no change.
    async function calendarWrite(stores, body, onCommit = calendarChanged) {
        return exclusive(async () => {
            if (maintenance || invalidated) throw new Error(translate('本地数据维护中，请等待完成后刷新。'));
            const db = await open();
            const result = await transaction(db, [...new Set([...stores, 'LocalMeta'])], 'readwrite', (tx, done, fail) => {
                let waiting = 2;
                for (const id of ['maintenance', 'settings-journal']) {
                    const request = tx.objectStore('LocalMeta').get(id);
                    request.onsuccess = () => {
                        if (request.result) fail(new Error(translate('存在进行中或待恢复的数据维护，请等待或刷新。')));
                        else if (!--waiting) { try { body(tx, done, fail); } catch (error) { fail(error); } }
                    };
                }
            });
            onCommit();
            return result;
        });
    }
    // A permanent task erasure is narrower than ordinary business writes:
    // version/maintenance and the read-only ledger review must be held together.
    async function writePermanentTrash(stores,body){
        let committed=false,result;
        try{
            await exclusive(()=>maintenanceLock(async lease=>{
                if(maintenance||invalidated)throw new ServiceError('conflict','Data maintenance is pending');
                const db=await open();
                result=await transaction(db,[...new Set([...stores,'LocalMeta'])],'readwrite',(tx,done,fail)=>{
                    const meta=tx.objectStore('LocalMeta'),maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal'),forest=meta.get(forestLedgerId);
                    readVersionRecords(meta,(protocol,site)=>{
                        try{
                            lease.assert();
                            if(!storageVersion||!versionPublished||[protocol,site].some(row=>
                                row?.appVersion!==storageVersion||row.schemaVersion!==DB_VERSION)||
                                maintenance.result!==undefined||journal.result!==undefined||
                                localStorage.getItem('FocusTodo.themeJournal')!==null||localStorage.getItem(presetJournalKey)!==null)
                                throw new ServiceError('conflict','Current protected data version or maintenance state changed');
                            const reviewedLedger=requireForest(forest.result);
                            forestCache=reviewedLedger;
                            body(tx,(value,expectedLedger=reviewedLedger)=>{
                                // Verify the ledger inside the committing transaction.
                                // A stale legacy mirror has no authority here.
                                const checked=meta.getKey('maintenance'),ledger=meta.get(forestLedgerId);
                                ledger.onsuccess=()=>{
                                    try {
                                        lease.assert();
                                        if(checked.result!==undefined||requireForest(ledger.result)!==expectedLedger)
                                            throw new ServiceError('conflict','Reward state changed during permanent deletion');
                                        done(value);
                                    } catch(error){fail(error)}
                                };
                            },fail);
                        }catch(error){fail(error)}
                    });
                });
                committed=true;
            }));
        }catch(error){if(!committed)throw error}
        calendarChanged();return result;
    }
    function createCalendarTask(input) {
        const name = String(input.name || '').trim(), count = Number(input.count), interval = Number(input.interval);
        const start = Number(input.startTime), pause = Number(input.shortBreak || 0);
        if (!name || name.length > 1000 || !Number.isInteger(count) || count < 0 || count > 1000 ||
            !Number.isInteger(interval) || interval < 60 || interval > 28800 || !Number.isFinite(start) ||
            !Number.isFinite(new Date(start).getTime()) || !Number.isFinite(pause) || pause < 0 || pause > 10800) {
            return Promise.reject(new Error(translate('请填写有效的任务、时间和预计番茄数。')));
        }
        return calendarWrite(['Project', 'Task', 'Schedule'], (tx, done, fail) => {
            const request = tx.objectStore('Project').get(input.projectId);
            request.onsuccess = () => {
                const project = request.result;
                if (!project || project.state === -1 || ![1000, 7005].includes(project.type)) {
                    fail(new Error(translate('清单已变化，请重试。'))); return;
                }
                const tasks = tx.objectStore('Task').getAll();
                tasks.onsuccess = () => {
                    try {
                        const now = clockNow(), orders = tasks.result.filter(row => row.projectId === project.id && row.state !== -1).map(row => Number(row.order) || 0);
                        const deadline = new Date(start); deadline.setHours(23, 59, 59, 999);
                        const task = { id: randomUUID(), objType: 'TASK', creationDate: now, name, state: 0,
                            estimatePomoNum: count, actualPomoNum: 0, pomodoroInterval: interval, projectId: project.id,
                            deadline: deadline.getTime(), isFinished: false, finishedDate: 0, reminderDate: 0,
                            rCycle: 0, rFirstDeadline: 0, rUnit: '', rValue: '', rId: '', rStartDate: 0, rEndDate: 0,
                            reminders: '', remark: '', order: input.addToTop ? orders.reduce((a, b) => Math.min(a, b), 0) - 10000 : orders.reduce((a, b) => Math.max(a, b), 0) + 10000,
                            hasSubtask: false, isExpanded: false, priority: 0, tags: '', sync: 0 };
                        const schedules = Array.from({ length: Math.max(1, Math.min(5, count)) }, (_, index) => ({
                            id: randomUUID(), objType: 'SCHEDULE', creationDate: now, state: 0,
                            taskId: task.id, subtaskId: '', projectId: project.id, interval, isAllDay: false, sync: 0,
                            endDate: start + (index * (interval + pause) + interval) * 1000
                        }));
                        tx.objectStore('Task').add(task);
                        schedules.forEach(row => tx.objectStore('Schedule').add(row));
                        done({ task, schedules });
                    } catch (error) { fail(error); }
                };
            };
        });
    }
    function putSchedule(record, expected) {
        if (!record || typeof record.id !== 'string' || !record.id || !validDate(record.endDate) ||
            !Number.isFinite(record.interval) || record.interval < 60 || !validDate(record.endDate - record.interval * 1000) ||
            (expected && expected.id !== record.id)) return Promise.reject(new Error('Invalid schedule'));
        return calendarWrite(['Schedule', 'Task', 'Subtask', 'Project'], (tx, done, fail) => {
            const store = tx.objectStore('Schedule'), request = store.get(record.id);
            request.onsuccess = () => {
                const current = request.result;
                // Compare inside the same write transaction as the update. A
                // stale drag/delete must not undo another tab's committed edit.
                const changed = expected && (!current || ['endDate', 'interval', 'state', 'taskId', 'subtaskId', 'projectId', 'isAllDay'].some(key => current[key] !== expected[key]));
                if (changed || Object.hasOwn(record,'scheduleTrash') || current && (Object.hasOwn(current,'scheduleTrash') || current.state === -1 && record.state !== -1)) {
                    fail(new ServiceError('conflict', translate('数据已在另一个标签页更新，请刷新本页。'))); return;
                }
                writeOutsideTrash(tx,record,()=>{store.put(record);done(record)},fail);
            };
        });
    }

    function broadcast(type, records, operation) {
        if (!channel || disposed) return;
        try { channel.postMessage({ type, records: records || [], operationId: operation && operation.operationId }); }
        catch (_) { emit('coordination-unavailable'); }
    }
    function tasksChanged(){emit('tasks-changed');broadcast('tasks')}
    if (channel) channel.onmessage = event => {
        const message = event.data;
        if (!message || typeof message !== 'object') return;
        if (message.type === 'maintenance') {
            remoteOperation = message.operationId || 'legacy'; maintenance = true;
            emit('maintenance');
        } else if (message.type === 'maintenance-failed') {
            if (remoteOperation && remoteOperation !== (message.operationId || 'legacy')) return;
            remoteOperation = null; maintenance = !!localOperation || invalidated;
            if (!maintenance) emit('maintenance-end', { succeeded: false });
        } else if (message.type === 'replaced') {
            remoteOperation = null; maintenance = true; invalidated = !initializing;
            if (invalidated) emit('invalidated');
            emit('maintenance'); notify(translate('数据已在另一个标签页更新，请刷新本页。'));
        } else if (message.type === 'calendar') emit('calendar-changed');
        else if (message.type === 'achievements') void exclusive(refreshForestLedger).then(()=>emit('achievements-changed')).catch(()=>{});
        else if (message.type === 'tasks') emit('tasks-changed');
        else if (message.type === 'settings') emit('settings-changed');
        else if (message.type === 'image-stage') emit('image-stage-changed');
        else if (message.type === 'backup-save') emit('backup-save-changed');
        else if (message.type === 'storage-version' && storageVersion && !initializing)
            void open().then(db => transaction(db, ['LocalMeta'], 'readonly', () => {})).catch(() => {});

        else emit('timer-changed', { records: message.records || [] });
    };
    let ready;
    const initialize = () => ready ||= exclusive(recoverJournal, startupSignal);
    const initialized = fn => async (...args) => { await initialize(); return fn(...args); };
    const read = async (stores, body) => {
        const db = await open();
        const scope = [...new Set([...stores, 'LocalMeta'])];
        return transaction(db, scope, 'readonly', (tx, done, fail) => {
            // Recovery diagnostics may inspect LocalMeta. Business readers
            // cannot observe replacement rows paired with the old settings.
            if (stores.every(name => name === 'LocalMeta')) { body(tx, done, fail); return; }
            const meta=tx.objectStore('LocalMeta'),maintenance=meta.getKey('maintenance'),journal=meta.getKey('settings-journal');
            journal.onsuccess = () => {
                if (maintenance.result!==undefined||journal.result!==undefined) {
                    fail(new Error(translate('存在进行中或待恢复的数据维护，请等待或刷新。'))); return;
                }
                try { body(tx, done, fail); } catch (error) { fail(error); }
            };
        });
    };
    function inspectLocalRecords() {
        // Inspection is available only after normal application startup. Never
        // open a new database, initialize defaults or recover a journal here.
        if (!ready || !dbPromise || maintenance || invalidated || disposed)
            return Promise.reject(new Error(translate('本地数据维护中，请等待完成后刷新。')));
        const stores = ['Project', 'Task', 'Subtask', 'Schedule', 'Pomodoro'];
        return read(stores, (tx, done) => {
            const counts = {};
            for (const name of stores) {
                const request = tx.objectStore(name).count();
                request.onsuccess = () => {
                    counts[name] = request.result;
                    if (Object.keys(counts).length === stores.length) done({ schema: tx.db.version, counts });
                };
            }
        });
    }
    return Object.freeze({ DB_NAME, DB_VERSION, BASE: Object.freeze(BASE), DATA: Object.freeze(DATA), ALL: Object.freeze(ALL),
        initialize, publishStorageVersion: initialized(publishStorageVersion), defaultProjects, validate, inspectLocalRecords,
        changed(type) { emit(type + '-changed'); broadcast(type); },
        getForestSnapshot:()=>forestCache,
        refreshForestLedger:initialized(()=>exclusive(refreshForestLedger)),
        publishForestLedger:initialized(()=>exclusive(async()=>{
            await refreshForestLedger(true);emit('achievements-changed');broadcast('achievements');
        })),
        mutateForestLedger:initialized(mutateForestLedger),
        // Only domain services receive this repository capability. All writes
        // include the maintenance/journal check in their committing transaction.
        read: initialized(read), write: initialized(calendarWrite), writePermanentTrash: initialized(writePermanentTrash),
        timerAction: initialized(timerAction), session: initialized(session),
        replace: initialized(replace), reset: initialized(reset), defaultBackup, putPomodoro: initialized(putPomodoro),
        createCalendarTask: initialized(createCalendarTask), putSchedule: initialized(putSchedule),
        themeStorageOperation: initialized(themeStorageOperation),
        refreshImageSettings:initialized(()=>exclusive(()=>maintenanceLock(async()=>{if(!maintenance)await refreshImages(await open())}))),
        inspectImageResources:initialized(()=>themeStorageOperation(async()=>imageResources.inspect(imageTransaction(await open())),{inspect:true})),
        clearImageOrphans:initialized(expected=>themeStorageOperation(async assert=>imageResources.clearOrphans(imageTransaction(await open()),expected,{assert}),{inspect:true,resourcePreparation:true})),
        snapshot: initialized(() => exclusive(() => maintenanceLock(lease => snapshotUnlocked(undefined,false,undefined,lease)))),
        snapshotForInspection: initialized(signal => exclusive(
            () => maintenanceLock(lease => snapshotUnlocked(undefined, true, signal,lease),signal), signal)),
        get maintenance() { return maintenance || invalidated || disposed; },
        dispose() {
            disposed = true; maintenance = true;
            if (channel) { channel.onmessage = null; channel.close(); }
            for (const tx of transactions) { try { tx.abort(); } catch (_) { /* Already committed. */ } }
            for (const db of connections) db.close();
            connections.clear();
        }
    });
}
