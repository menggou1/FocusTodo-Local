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

async function sameCopy(existing, expected, contents, signal) {
    if (existing?.version !== 1 || existing.activeTheme !== expected.activeTheme ||
        !Array.isArray(existing.refs) || existing.refs.length !== expected.refs.length ||
        !Array.isArray(existing.resources) || existing.resources.length !== expected.resources.length) return false;
    if (!expected.refs.every((ref, i) => Object.keys(ref).every(key => ref[key] === existing.refs[i]?.[key]))) return false;
    const rows = new Map(existing.resources.map(row => [row?.digest, row?.blob]));
    for (const [digest, bytes] of contents) {
        const blob = rows.get(digest);
        if (!(blob instanceof Blob) || blob.size !== bytes.length || !sameBytes(new Uint8Array(await untilAbort(blob.arrayBuffer(), signal)), bytes)) return false;
        signal.throwIfAborted();
    }
    return true;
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

export function createImageStage({indexedDB, name, crypto, protectSource, capture, scan}) {
    async function coordinated(signal, work) {
        const budget = AbortSignal.any([signal, AbortSignal.timeout(transactionLimit)]);
        let entered = false;
        try {
            return await untilAbort(protectSource(async () => {
                entered = true;
                budget.throwIfAborted();
                return work(budget);
            }), budget);
        } catch (error) {
            if (!entered || error.name === 'TimeoutError') throw stageError('locked');
            if (error.name === 'QuotaExceededError') throw stageError('quota');
            throw error;
        }
    }
    const readGeneration = (db, signal) => untilAbort(requestResult(db.transaction(storeName).objectStore(storeName).get(generationKey)), signal);
    async function prepare(signal) {
        if (!crypto?.subtle) throw stageError('unavailable');
        signal.throwIfAborted();
        let source;
        try { source = capture(); } catch { throw stageError('source-changed'); }
        const previous = await openStage(indexedDB, name, signal, false);
        let generation = 0;
        if (previous) {
            try { generation = (await readGeneration(previous, signal)) ?? 0; }
            finally { previous.close(); }
        }
        const contents = new Map(), refs = [];
        const inventory = await scan(source, signal, async ({kind, themeId, bytes, mime}) => {
            if (themeId?.length > 256) return;
            const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                n => n.toString(16).padStart(2, '0')).join('');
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
        function checkSource() {
            let latest;
            try { latest = capture(); } catch { throw stageError('source-changed'); }
            if (Object.keys(source).some(key => source[key] !== latest[key])) throw stageError('source-changed');
        }
        return {preview, async commit(signal, available) {
            if (!refs.length) throw stageError('empty');
            signal.throwIfAborted();
            checkSource();
            if (available !== null && available < preview.reserve) throw stageError('quota');
            return coordinated(signal, async budget => {
                const db = await openStage(indexedDB, name, budget, true);
                try {
                    if (((await readGeneration(db, budget)) ?? 0) !== generation) throw stageError('cleared');
                    checkSource();
                    const expected = {
                        version: 1, activeTheme, refs,
                        resources: [...contents].map(([digest, bytes]) => ({digest, blob:new Blob([bytes])})),
                    };
                    const reading = db.transaction(storeName);
                    const old = await untilAbort(requestResult(reading.objectStore(storeName).get(copyKey)), budget);
                    if (await sameCopy(old, expected, contents, budget)) {
                        checkSource();
                        return 'reused';
                    }
                    budget.throwIfAborted();
                    checkSource();
                    await replaceVerified(db, expected, contents, checkSource, budget);
                    return 'created';
                } finally { db.close(); }
            });
        }};
    }
    async function clear(signal) {
        return coordinated(signal, async budget => {
            const db = await openStage(indexedDB, name, budget, false);
            if (!db) return 'empty';
            try { return await clearVerified(db, budget); }
            finally { db.close(); }
        });
    }
    return {prepare, clear};
}
