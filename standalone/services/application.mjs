import { createPresetJournal, presetJournalKey } from './preset-journal.mjs';
import { createPresetService } from './preset-service.mjs';
import { presetImageOwners,presetKey } from './preset-model.mjs';
import { projectBackupFor221 } from './backup-v2-compat.mjs';
import { createDataService } from './data.mjs';
import { createTimerCore } from '../domain/timer-core.mjs';
import { createEmergencyFocusService } from './emergency-focus.mjs';
import { createEmergencyListService } from './emergency-list.mjs';
import { createEmergencySettingsService } from './emergency-settings.mjs';
import { createEmergencyWallpaper,prepareWallpaperCopy } from './emergency-wallpaper.mjs';
import { createV3Backup, unrecognizedBackupSetting, v3Version } from './backup-v3.mjs';
import { createBackupCodec } from './backup-codec.mjs';
import { prepareLegacyRecovery } from './legacy-recovery.mjs';
import { createThemeJournal } from './theme-journal.mjs';
import { createScopedStorage, dataDatabaseName, dataStoragePrefix } from './scoped-storage.mjs';
import { createTimerService } from './timer.mjs';
import { createPreferencesService } from './preferences.mjs';
import { createLanguageService } from './language.mjs';
import { createBusinessService } from './business.mjs';
import { createNetworkService } from './network.mjs';
import { createWallpaperService } from './wallpaper.mjs';
import { captureImageSettings, inspectLocalImages } from './image-integrity.mjs';
import { createImageResourceStorage } from './image-resources.mjs';
import { createImageStage } from './image-stage.mjs';
import { createAudioService } from './audio.mjs';
import { createNotificationService, createReminderService } from './notifications.mjs';
import { createForestService } from './forest.mjs';
import { releaseMetadata, createReleaseService } from '../domain/release.mjs';
import { immutable, invariant, snapshotSource } from './errors.mjs';
import { layoutEvents, deadlineInSevenDays } from '../domain/calendar.mjs';
import catalog from '../shared/catalog.json' with { type: 'json' };
import releaseConfig from '../../release.json' with { type: 'json' };

/** Frozen C contracts; browser resources/lifecycle are injected at the edge. */
export async function createCoreServices({ storage: physicalStorage, indexedDB, now, randomUUID, random,
    appVersion, storageVersion, startupSignal, databaseName = dataDatabaseName, storagePrefix = dataStoragePrefix, releaseConfig: metadataSource = releaseConfig, encodeBase64, decodeBase64 = value => decodeURIComponent(escape(atob(value))),
    compression, backupCrypto, keyRange, locks, channel, saveBackup, translate, languages = ['en'],
    origin = 'http://127.0.0.1', fetch: transport = () => Promise.reject(new Error('Network transport unavailable')),
    createAudio, image = () => Promise.reject(new Error('Image converter unavailable')), notification, notificationIcon,
    visible = () => true, focus = () => {}, setTimeout: schedule = setTimeout, clearTimeout: cancel = clearTimeout,
    decodeStoredImage, inspectV3InWorker, exportV3InWorker, observe = () => () => {}, onEvent = () => {}, onError = () => {}, fault }) {
    const imageResources=createImageResourceStorage(createScopedStorage(physicalStorage,storagePrefix),backupCrypto??globalThis.crypto);
    const storage=imageResources.storage, releases = releaseMetadata(metadataSource);
    invariant(!appVersion || appVersion === releases.version, 'Application/release metadata mismatch');
    const report = error => { try { onError(error); } catch (_) { /* Observer. */ } };
    const core = createTimerCore({ translate }), codec = createBackupCodec({ compression, translate });
    const themeFactory = createThemeJournal({ now, random, translate });
    let timer, data, settings, business, audio, reminders, forest, ready = false, disposed = false, halted = false, poll;
    let lastWallpaperCheck = null, imageStageRevision = 0;
    const imageHealthListeners = new Set();
    const confirmationId = 'confirmed-backup-save';
    const confirmedSave = snapshotSource(undefined);
    let confirmationRead = 0;
    async function refreshConfirmedSave() {
        const revision = ++confirmationRead;
        let result;
        try {
            result = await data.read(['LocalMeta'], (tx, done) => {
                const request = tx.objectStore('LocalMeta').get(confirmationId);
                request.onsuccess = () => done(request.result);
            });
        } catch { result = 'unavailable'; }
        if (revision !== confirmationRead || disposed) return;
        if (result === undefined) confirmedSave.publish(null);
        else if (Number.isSafeInteger(result.confirmedAt) && Number.isFinite(new Date(result.confirmedAt).getTime()) && result.version === v3Version)
            confirmedSave.publish({ confirmedAt: result.confirmedAt, version: result.version });
        else confirmedSave.publish('unavailable');
    }
    const refreshWallpaper = () => {
        if (disposed || halted || !ready || data.maintenance || !settings.getSnapshot().externalNetwork) return;
        const time = now();
        if (lastWallpaperCheck !== null && time >= lastWallpaperCheck && time - lastWallpaperCheck < 5 * 60 * 1000) return;
        lastWallpaperCheck = time;
        void wallpaper.refreshActive().catch(error => {
            if (error.code !== 'cancelled') report(error);
        });
    };
    const presetJournal = createPresetJournal(storage,fault,imageResources.committedValue);
    const journal = themeFactory.create({ get: key => storage.getItem(key), set: (key, value) => storage.setItem(key, value), remove: key => storage.removeItem(key),
        assertWritable() { invariant(!data.maintenance, 'Recover data maintenance before changing themes', 'conflict'); } });
    const refreshWorkspace = async () => {
        if (disposed || halted || !ready || data.maintenance) return;
        await Promise.all([business.refresh(), timer.refresh()]);
        reminders.refresh();
    };
    const refresh = async () => {
        if (disposed || halted || !ready || data.maintenance) return;
        await data.refreshImageSettings();
        await data.refreshForestLedger();
        forest?.notifyChanged();
        settings.refresh(); presets.refresh();
        await refreshWorkspace();
    };
    data = createDataService({ indexedDB, storage, databaseName, allowLegacyData: databaseName === 'PomodoroDB6' && storagePrefix === '', timerCore: core, backupCodec: codec,
        now, randomUUID, appVersion: appVersion || releases.version, storageVersion, startupSignal, encodeBase64, locks, channel,
        preserveUnrecognized: unrecognizedBackupSetting,
        // The maintenance operation owns this exact pre-change snapshot until the
        // download and confirmation succeed. Never acquire a second snapshot here.
        saveBackup: saveBackup && (async (snapshot, prefix) => {
            // A safety copy must also be readable here. If the decoder is
            // unavailable (even with an encoder present), write raw records.
            const streams = compression ?? globalThis;
            let readableGzip = false;
            if (typeof streams.DecompressionStream === 'function') {
                try { new streams.DecompressionStream('gzip'); readableGzip = true; }
                catch (error) {
                    if (!['TypeError', 'NotSupportedError'].includes(error?.name)) throw error;
                }
            }
            const result = await v3.encodeChunked(snapshot, readableGzip);
            await saveBackup(result.file, prefix, result.fallback || !readableGzip);
        }), translate, fault,
        recoverTheme: () => journal.recover(), recoverPresets: presetJournal.recover,imageResources,
        emit(type, detail) {
            if (['image-stage-changed','maintenance','versionchange','blocked','invalidated'].includes(type)) {
                imageStageRevision++;
                for (const listener of imageHealthListeners) listener();
            }
            if (type === 'maintenance' || type === 'versionchange' || type === 'blocked') audio?.suspend();
            if (['versionchange','blocked','invalidated'].includes(type)) { halted = true; cancel(poll); network?.cancel(); }
            if (ready && !data.maintenance) {
                // Business commits do not change the image or preset graph.
                // Keep the full locked refresh for settings and lifecycle events.
                if (type==='settings-changed') Promise.resolve().then(refresh).catch(report);
                else if (['timer-changed','tasks-changed','calendar-changed'].includes(type)) Promise.resolve().then(refreshWorkspace).catch(report);
            }
            if (type === 'achievements-changed') forest?.notifyChanged();
            if (type === 'backup-save-changed') void refreshConfirmedSave();
            if (type === 'storage-version-published') activate();
            onEvent(type, detail);
        },
    });
    settings = createPreferencesService({ data, storage, now, randomUUID, encodeBase64, decodeBase64, onError: report,
        committedSettings: presetJournal.committedSettings,
        onIntent(field, value) { if (field === 'externalNetwork' && !value) { network.cancel();wallpaper.cancel(); } } });
    const language = createLanguageService({ settings, catalog, languages, encodeBase64 });
    const notifications = createNotificationService({ api: notification, focus, onError: report, icon: notificationIcon });
    business = createBusinessService({ data, core, now, randomUUID, settings, translate, onError: report, fault, readPurgeLedger:data.getForestSnapshot, onTaskCompleted() {
        if (settings.getSnapshot().completeSoundEnabled) audio?.effect('Complete.m4a');
    } });
    if (createAudio) audio = createAudioService({ createAudio, locks, settings, visible, onError: report, notice: message => onEvent('notice', message) });
    timer = createTimerService({ data, core, now, randomUUID, onError: report, onCommit(result) {
        for (const event of result.events) {
            const preferences = settings.getSnapshot(), alarm = event.type === 'work' ? preferences.workAlarm : preferences.breakAlarm;
            if (alarm !== 'alm_None') { try { audio?.effect(alarm + '.mp3'); } catch (error) { report(error); } }
            notifications.show(language.text(event.type === 'work' ? '专注完成' : '休息结束'), 'FocusTodo');
        }
    } });
    const presets = createPresetService({ data, storage, settings, journal:presetJournal, themeJournalKey:themeFactory.JOURNAL_KEY, randomUUID });
    const unsubscribeTimer = timer.subscribe(() => { if (ready) audio?.setTimerState(timer.getSnapshot()?.state || 'initial'); });
    const themes = Object.freeze({ read() {
        const get=presetJournal.committedSettings();
        return Object.fromEntries(Object.entries(themeFactory.KEYS).map(([field,key])=>[field,get(key)]));
    },
        async commit(changes, guard = () => true) {
            const expected = journal.read();
            const result=await data.themeStorageOperation(() => {
                const actual = journal.read();
                invariant(Object.keys(expected).every(key => expected[key] === actual[key]), 'Theme changed; refresh and retry', 'conflict');
                invariant(guard(), 'Theme operation cancelled', 'cancelled');
                const retained=new Set(presetImageOwners(storage.getItem(presetKey)).map(owner=>owner.themeId));
                if(retained.size||actual.themes?.includes('presetOnly')){
                    const before=JSON.parse(actual.themes||'{}'),next=JSON.parse(Object.hasOwn(changes,'themes')?changes.themes||'{}':actual.themes||'{}');
                    const active=Object.hasOwn(changes,'active')?changes.active:actual.active;
                    for(const id of retained)if(!Object.hasOwn(next,id)&&Object.hasOwn(before,id))next[id]={...before[id],presetOnly:true};
                    for(const [id,row] of Object.entries(next))if(row?.presetOnly===true&&!retained.has(id)&&active!==id)delete next[id];
                    const library=JSON.stringify(next);
                    if(library!==(actual.themes||'{}')||Object.hasOwn(changes,'themes'))changes={...changes,themes:library};
                }
                return journal.commit(changes);
            });
            data.changed('settings');return result;
        },
    });
    const network = createNetworkService({ fetch: transport, origin, settings, setTimeout: schedule, clearTimeout: cancel });
    const wallpaper = createWallpaperService({ themes, settings, network, image, parseImage: themeFactory.bingImageFromResponse, now, randomUUID });
    reminders = createReminderService({ business, storage, data, notifications, now, setTimeout: schedule, clearTimeout: cancel, onError: report, title: () => language.locale.startsWith('zh') ? '任务到时提醒' : 'Task reminder' });
    const release = createReleaseService({ metadata: releases, storage, data, language });
    forest = createForestService({ data, now });
    const refreshObserved = () => { refresh().catch(report); if (!channel) void refreshConfirmedSave(); };
    const unobserve = observe({ refresh: refreshObserved, suspend: () => audio?.suspend(),
        resume: () => { audio?.resume(); refreshObserved(); }, visibility: () => { audio?.update(); if (visible()) refreshObserved(); },
        interaction: () => audio?.update() });
    const dispose = () => {
        disposed = true; ready = false; cancel(poll); unobserve(); unsubscribeTimer();
        confirmedSave.dispose(); wallpaper.dispose(); network.dispose(); reminders.dispose(); notifications.dispose(); audio?.dispose();
        business.dispose(); presets.dispose(); settings.dispose(); timer.dispose(); data.dispose();
    };
    function activate() {
        if (ready || disposed || halted) return;
        ready = true;
        audio?.setTimerState(timer.getSnapshot()?.state || 'initial');
        reminders.refresh();
        refreshWallpaper();
        void refreshConfirmedSave();
        const polling = async () => {
            if (disposed || halted) return;
            try {
                if (!data.maintenance) {
                    if (!channel && visible()) await refresh();
                    refreshWallpaper();
                    const session = timer.getSnapshot();
                    if (session && core.running(session)) await timer.command({type:'tick',expectedSession:session.sessionId});
                }
            } catch (error) { report(error); }
            if (!disposed && !halted) { poll = schedule(polling, 1000); poll?.unref?.(); }
        };
        poll = schedule(polling, 1000); poll?.unref?.();
    }
    try {
        await data.initialize(); await data.themeStorageOperation(() => journal.recover());
        settings.refresh(); await settings.initializeIdentity(language.text('本地用户'));
        await timer.recover(); await business.refresh();
        if (!storageVersion) activate();
    } catch (error) { dispose(); throw error; }
    const captureImages = () => {
        imageResources.checkLegacy();
        return captureImageSettings(key => storage.getItem(key), themeFactory.KEYS, themeFactory.JOURNAL_KEY,
            () => disposed || halted || data.maintenance || storage.getItem(presetJournalKey) !== null);
    };
    const yieldTurn = () => new Promise(resolve => schedule(resolve, 0));
    const scanImages = (snapshot, signal, onReadable) => inspectLocalImages(snapshot, { decode: decodeStoredImage, signal, yieldTurn, onReadable });
    const imageStage = createImageStage({
        indexedDB, name: databaseName + '-image-stage', crypto: backupCrypto, keyRange,
        protectSource: data.themeStorageOperation, capture: captureImages, scan: scanImages,
        protectImport: body=>data.themeStorageOperation(body,{inspect:true,resourcePreparation:true}),
        resourceVersion: {clientVersion:storageVersion,schemaVersion:data.DB_VERSION},
    });
    const imageStorageKeys = new Set(['Portrait',presetKey, presetJournalKey, themeFactory.JOURNAL_KEY, ...Object.values(themeFactory.KEYS)]
        .map(key => storagePrefix + key));
    const v3 = createV3Backup({ crypto: backupCrypto, validate: data.validate, compression });
    async function exportChunked(compressRecords, signal, phase) {
        signal?.throwIfAborted();
        phase?.('snapshot');
        const snapshot = await data.snapshotForInspection(signal);
        signal?.throwIfAborted();
        if (exportV3InWorker) return exportV3InWorker(snapshot, compressRecords, signal, phase);
        return v3.encodeChunked(snapshot, compressRecords, signal, phase && (async value => {
            phase(value);
            await yieldTurn();
        }));
    }
    async function inspectImport(input) {
        const t = (zh, en) => language.locale.startsWith('zh') ? zh : en;
        let decoded;
        try { decoded = await codec.decodeDocument(input, { inspectLegacyKeys: true }); }
        catch (error) {
            if (error.code === 'legacy-depth') throw new Error(t('备份结构嵌套过深。', 'The backup is nested too deeply.'));
            throw error;
        }
        const prepared = prepareLegacyRecovery(decoded.data, {
            defaultBackup: data.defaultBackup, defaultProjects: data.defaultProjects,
            validate: data.validate, translate: t, repeated: decoded.repeated,
        });
        return { data: prepared.data, recovery: prepared.recovery, format: decoded.format,
            decodedBytes: decoded.decodedBytes, scope: prepared.data.meta.scope ?? 'full' };
    }

    async function restorePrepared(prepared, options, didCommit) {
        wallpaper.cancel(); network.cancel(); audio?.suspend();
        let committed = false;
        try {
            const backup = await data.replace(prepared, options);
            committed = true;
            didCommit?.();
            await refresh();
            return backup;
        } catch (error) {
            error.restorePhase ??= committed ? 'refresh' : 'preflight';
            if (data.maintenance || committed) error.recoveryRequired = true;
            throw error;
        } finally { if (!data.maintenance && !halted) audio?.resume(); }
    }
    const emergencySettingsFor=kind=>createEmergencySettingsService({kind,crypto:backupCrypto,now,storage,journal:presetJournal,decodeImage:decodeStoredImage,
        protect:body=>data.themeStorageOperation(body,{inspect:true,resourcePreparation:true}),
        onApplied:()=>{try{settings.refresh();data.changed('settings')}catch(error){report(error)}}});

    return Object.freeze({
        inspectLocalRecords: data.inspectLocalRecords,
        async inspectStoredImages(signal) {
            await yieldTurn();
            signal?.throwIfAborted();
            await data.refreshImageSettings();
            signal?.throwIfAborted();
            const source = captureImages();
            const revision = imageStageRevision, readable = [];
            const inventory = await scanImages(source, signal, ref => { readable.push(ref); });
            const {stage,space:stageSpace} = await imageStage.inspectDetailed(inventory, readable, signal);
            signal.throwIfAborted();
            let current;
            try { current = captureImages(); } catch { /* A write or recovery is in progress. */ }
            invariant(current && revision === imageStageRevision &&
                Object.keys(source).every(key => current[key] === source[key]),
                'Images changed during the check', 'image-health-stale');
            const {references, knownThemes, ...summary} = inventory;
            return {...summary, stage, stageSpace};
        },
        isImageHealthStorageKey: key => key === null || imageStorageKeys.has(key),
        inspectImageResources:data.inspectImageResources,
        async clearImageOrphans(expected){const result=await data.clearImageOrphans(expected);data.changed('image-stage');return result},
        subscribeImageHealth(listener) {
            imageHealthListeners.add(listener);
            return () => { imageHealthListeners.delete(listener); };
        },
        async prepareImageStage(signal) {
            await data.refreshImageSettings();
            const {preview, commit} = await imageStage.prepare(signal);
            return {preview, async commit(signal, available) {
                const result = await commit(signal, available);
                if (result === 'created') data.changed('image-stage');
                return result;
            }};
        },
        async prepareResourceImport(signal) {
            const {preview,commit,rehearse,saveCandidate}=await imageStage.prepareImport(signal);
            return {preview,...(rehearse?{rehearse}:{}),...(saveCandidate?{async saveCandidate(signal,available){
                const result=await saveCandidate(signal,available);
                if(result==='saved')data.changed('image-stage');
                return result;
            }}:{}),...(commit?{async commit(signal,available){
                const result=await commit(signal,available);
                if(result==='prepared')data.changed('image-stage');
                return result;
            }}:{})};
        },
        async revokeResourceCandidate(signal){
            const result=await imageStage.revokeCandidate(signal);
            data.changed('image-stage');
            return result;
        },
        async clearImageStage(signal) {
            const result = await imageStage.clear(signal);
            if (result === 'cleared') data.changed('image-stage');
            return result;
        },
        repository: data, timer, settings, presets, language, business, themes, wallpaper, network, notifications, reminders, release, audio, forest,
        calendar: Object.freeze({ layoutEvents, deadlineInSevenDays: (value = now()) => deadlineInSevenDays(value),
            events(start, end) {
                invariant(Number.isFinite(start) && Number.isFinite(end) && end > start, 'Invalid calendar range');
                const value = business.getSnapshot();
                return [...value.schedules.map(row=>({type:'schedule',...row})),...value.records.map(row=>({type:'focus',...row}))]
                    .filter(row=>row.state!==-1&&Number.isFinite(row.endDate)&&row.interval>0&&row.endDate>start&&row.endDate-row.interval*1000<end)
                    .map(({type,...record})=>({id:record.id,type,start:record.endDate-record.interval*1000,end:record.endDate,record}));
            },
            createTask: input => data.createCalendarTask(input).then(async result=>{await business.refresh();return result}),
            put: (record, expected) => data.putSchedule(record, expected).then(async result=>{await business.refresh();return result}),
        }),
        refresh, suspend: () => audio?.suspend(), resume: () => audio?.resume(),
        async startForTask(taskId, subtaskId = '', mode = settings.getSnapshot().isCountdown ? 'countdown' : 'countup') {
            await business.refresh(); const task = business.getSnapshot().tasks.find(row => row.id === taskId && row.state === 0 && !row.isFinished);
            invariant(task, 'Task no longer available', 'conflict');
            if (subtaskId) invariant(business.getSnapshot().subtasks.some(row => row.id === subtaskId && row.taskId === taskId && row.state === 0 && !row.isFinished), 'Subtask no longer available', 'conflict');
            return timer.command({ type: timer.getSnapshot()?.taskId === taskId && timer.getSnapshot()?.subtaskId === subtaskId ? 'start' : 'switchTask', taskId, subtaskId, mode,
                config: settings.timerConfig(task), expectedSession: timer.getSnapshot()?.sessionId });
        },
        emergencySettings:emergencySettingsFor('timer-defaults'),
        emergencyAppearance:emergencySettingsFor('appearance-display'),
        emergencyTimerBehavior:emergencySettingsFor('timer-behavior'),
        emergencySound:emergencySettingsFor('sound-settings'),
        emergencyAvatar:emergencySettingsFor('profile-avatar'),
        emergencyWallpaper:createEmergencyWallpaper({crypto:backupCrypto,decode:decodeStoredImage,
            add:row=>prepareWallpaperCopy({
                read:()=>themes.read().themes,randomUUID,
                async write(before,next){
                    await data.themeStorageOperation(()=>{
                        invariant(journal.read().themes===before,'Wallpaper library changed; review again','rescue-conflict');
                        journal.commit({themes:next});
                    });
                    data.changed('settings');
                },
            },row),
        }),
        emergencyList: createEmergencyListService({data,crypto:backupCrypto,now}),
        emergencyFocus: createEmergencyFocusService({data,crypto:backupCrypto,now,keyRange}),
        backupV3: Object.freeze({ supported: v3.supported, maxBytes: v3.maxBytes,
            confirmedSave: Object.freeze({
                getSnapshot: confirmedSave.getSnapshot,
                subscribe: confirmedSave.subscribe,
                confirm: () => data.write(['LocalMeta'], tx => {
                    // LocalMeta is outside all portable snapshots and replacement tables.
                    tx.objectStore('LocalMeta').put({ id: confirmationId, confirmedAt: now(), version: v3Version });
                }, () => data.changed('backup-save')),
            }),
            async export(signal, phase) { return (await exportChunked(true, signal, phase)).file; },
            exportChunked,
            inspect: v3.inspect,
            async prepareRestore(file, signal, phase) {
                const prepared = inspectV3InWorker ? await inspectV3InWorker(file, signal, phase) : null;
                const opened = prepared ?? await v3.open(file, signal, phase);
                let candidate = opened.data, restoring = false, discarded = false;
                function discard() {
                    discarded = true;
                    candidate = undefined;
                    prepared?.discard();
                }
                return Object.freeze({ summary: prepared ? immutable(opened.summary) : opened.summary, discard, async restore() {
                    invariant(!discarded && !restoring, 'Backup preview is no longer available', 'conflict');
                    restoring = true;
                    try {
                        candidate ??= await prepared.take();
                        await restorePrepared(candidate, { backup: true, requireIdleTimer: true, restoreParsedJson: true }, discard);
                    } catch (error) {
                        if (data.maintenance || discarded) {
                            discard();
                            error.recoveryRequired = true;
                        } else if (!candidate) discard();
                        throw error;
                    } finally { restoring = false; }
                } });
            } }),
        backup: Object.freeze({ maxBytes: codec.MAX_BYTES,
            async prepareCompatibilityExport() {
                const { data: projected, summary } = projectBackupFor221(await data.snapshotForInspection());
                data.validate(projected);
                const archive = await codec.encode(projected, { format: 'json' });
                return { file: new Blob([archive.bytes], { type: archive.mime }), summary };
            }, export: async options => codec.encode(await data.snapshot(), options),
            async inspect(input) { const decoded = await codec.decode(input); data.validate(decoded.data); return decoded; },
            async reset() { wallpaper.cancel();network.cancel();audio?.suspend();try { const backup=await data.reset();await refresh();return backup; } finally { if (!data.maintenance && !halted) audio?.resume(); } },
            inspectImport,
            async restoreImport(input, onProgress) {
                let prepared;
                try { prepared = await inspectImport(input); }
                catch (error) { error.restorePhase = 'preflight'; throw error; }
                return restorePrepared(prepared.data, { backup: true, preserveForest: prepared.recovery?.preserveForest === true, onProgress });
            },
            async restore(input, options) { return restorePrepared((await codec.decode(input)).data, options); },
        }),
        dispose,
    });
}
