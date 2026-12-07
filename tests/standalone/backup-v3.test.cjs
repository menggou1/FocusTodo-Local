const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { createApplication, createHarness } = require('./core-helpers.cjs');


test('ordinary V3 export reports fallback stages, can abort before checksum, and preserves the snapshot', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const before = await h.data.snapshotForInspection();
    const controller = new AbortController();
    const phases = [];
    await assert.rejects(h.app.backupV3.export(controller.signal, phase => {
        phases.push(phase);
        if (phase === 'validating') controller.abort();
    }), { name: 'AbortError' });
    assert.deepEqual(phases, ['snapshot', 'encoding', 'validating']);
    phases.length = 0;
    const archive = await h.app.backupV3.export(undefined, phase => phases.push(phase));
    assert.deepEqual(phases, ['snapshot', 'encoding', 'validating', 'checksumming']);
    assert.deepEqual(await h.data.snapshotForInspection(), before);
    assert.equal((await h.app.backupV3.inspect(archive)).counts.Task, 0);
});

test('V3 rejects unrecognized envelopes before checksumming and oversize files before reading', async t => {
    const harness = await createHarness();
    t.after(harness.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({
        crypto: { subtle: { digest() { assert.fail('must reject before checksumming'); } } },
        validate: harness.data.validate,
    });
    await assert.rejects(codec.inspect({
        size: codec.maxBytes + 1,
        arrayBuffer() { assert.fail('must reject before reading'); },
    }), { code: 'v3-size' });

    for (const [version, suite] of [[2, 2], [3, 1], [3, 255]]) {
        const bytes = Buffer.alloc(54);
        bytes.write('FTBACKUP');
        bytes[8] = version;
        bytes[9] = suite;
        await assert.rejects(codec.inspect(new Blob([bytes])), { code: 'v3-format' });
    }
});

test('V3 checks structurally valid checksummed payloads and rejects unknown settings and broken references', async t => {
    const harness = await createHarness();
    t.after(harness.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({ crypto: webcrypto, validate: harness.data.validate });
    const snapshot = await harness.data.snapshotForInspection();
    const payload = {
        schema: snapshot.meta.dbVersion, created: snapshot.meta.exportDate,
        indexedDB: snapshot.indexedDB, localStorage: {},
    };

    function seal(value, raw = Buffer.from(JSON.stringify(value))) {
        const signed = Buffer.concat([Buffer.from('FTBACKUP'), Buffer.from([3, 2]), Buffer.from(raw)]);
        return new Blob([signed, createHash('sha256').update(signed).digest()]);
    }

    const good = await codec.inspect(seal(payload));
    assert.equal(good.created, snapshot.meta.exportDate);
    assert.equal(good.counts.Task, 0);
    assert.equal(good.images, 0);
    assert.equal(good.presets, 0);
    const bytes = Buffer.from(await seal(payload).arrayBuffer());
    for (const broken of [bytes.subarray(0, -1), Buffer.from(bytes)]) {
        if (broken.length === bytes.length) broken[10] ^= 1;
        await assert.rejects(codec.inspect(new Blob([broken])), { code: 'v3-checksum' });
    }
    await assert.rejects(codec.inspect(seal(payload, Buffer.from([0xff]))), { code: 'v3-content' });

    for (const mutate of [
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({version:1,items:[
            {id:'invalid',name:'Wrong',categories:['timer'],values:{workInterval:0}},
        ]}); },
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({version:1,items:[
            {id:'invalid',name:'Wrong',categories:['appearance'],values:{theme:'custom_payload'}},
        ]}); },
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({
            version:2, items:[], defaults:{workInterval:1500}, activeId:'does-not-exist',
        }); },
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({
            version:2, items:[], defaults:{theme:'custom_reference'}, activeId:null,
        }); },
        value => { value.localStorage.UnreviewedSetting = 'unexpected'; },
        value => { value.localStorage.Theme = 'custom_missing'; },
        value => { value.localStorage.Portrait = 'data:image/png;base64,not-base64!'; },
        value => { value.localStorage.Portrait = 'data:image/png;base64,AAAA'; },
        value => { value.indexedDB.Task.push({ id: 'task-1', state: 0, projectId: 'missing' }); },
        value => { value.indexedDB.Subtask.push({ id: 'child', state: 0, taskId: 'missing' }); },
        value => { value.indexedDB.Schedule.push({ id: 'schedule', endDate: 1, interval: 0 }); },
        value => { value.localStorage['FocusTodo.forestState'] = '{"version":2,"fields":{"Sunlight":"3"},"awarded":0,"log":{}}'; },
        ...[-1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 1].map(makeupCards => value => {
            value.localStorage['FocusTodo.forestState'] = JSON.stringify({
                version:2, fields:{Sunlight:'3'}, awarded:0, lifetime:3, badges:0,
                baseline:Date.parse(payload.created), pending:[], focus:{}, calendar:{}, log:[], makeupCards,
            });
        }),
    ]) {
        const malformed = structuredClone(payload);
        mutate(malformed);
        await assert.rejects(codec.inspect(seal(malformed)), { code: 'v3-content' });
    }
    const json = JSON.stringify(payload);
    for (const raw of [
        json.replace('"schema":3', '"schema":3,"schema":3'),
        json.replace('"schema":3', '"schema":3,"\\u0073chema":3'),
        json.replace('"localStorage":{}', '"localStorage":{"WorkInterval":"1200","WorkInterval":"1800"}'),
        json.replace('"localStorage":{}', '"localStorage":{"WorkInterval":1e999}'),
    ]) {
        await assert.rejects(codec.open(seal(payload, raw)), { code: 'v3-content' });
    }
});


test('prepared V3 restore binds the validated candidate and protects both timer sessions', async t => {
    const sender = await createApplication({ application: { backupCrypto: webcrypto } });
    const recipient = await createApplication({ application: { backupCrypto: webcrypto } });
    t.after(sender.dispose); t.after(recipient.dispose);
    await sender.app.business.command({ type: 'addTask', values: { name: 'Validated task' } });
    await sender.app.timer.command({ type: 'start', sessionId: 'incoming-session' });
    const archive = await sender.app.backupV3.export();
    let reads = 0;
    const file = { size: archive.size, arrayBuffer() { assert.equal(++reads, 1); return archive.arrayBuffer(); } };
    const preview = await recipient.app.backupV3.prepareRestore(file);
    assert.deepEqual(Object.keys(preview), ['summary', 'discard', 'restore']);
    assert(Object.isFrozen(preview.summary.counts));
    assert.equal(preview.summary.counts.Task, 1);
    assert.equal(recipient.backups.length, 0);
    await recipient.app.timer.command({ type: 'start', sessionId: 'current-session' });
    await assert.rejects(preview.restore(), { code: 'v3-active-timer' });
    assert.equal(recipient.backups.length, 0);
    assert.equal((await recipient.app.repository.session()).sessionId, 'current-session');
    await recipient.app.timer.command({ type: 'stop' });
    await preview.restore();
    assert.equal(reads, 1);
    assert.equal(recipient.backups.length, 1);
    assert.equal(recipient.app.business.getSnapshot().tasks[0].name, 'Validated task');
    const timer = await recipient.app.repository.session();
    assert.equal(timer.sessionId, 'incoming-session');
    assert.equal(timer.state, 'recovery');
    assert.equal(timer.pendingRecovery.source, 'import');
    await assert.rejects(preview.restore(), { code: 'conflict' });
    assert.equal(recipient.backups.length, 1);
});

test('V3 interruption resumes the existing durable restore journal after reopening', async t => {
    const sender = await createApplication({ application: { backupCrypto: webcrypto } });
    const target = await createApplication({ application: { backupCrypto: webcrypto, fault(point) {
        if (point === 'replacement-committed') throw new Error('Synthetic interruption');
    } } });
    t.after(sender.dispose); t.after(target.dispose);
    await sender.app.business.command({ type: 'addTask', values: { name: 'Recovered V3 task' } });
    await sender.app.settings.set('workInterval', 900);
    await target.app.business.command({ type: 'addTask', values: { name: 'Pre-restore task' } });
    const archive = await sender.app.backupV3.export();
    const preview = await target.app.backupV3.prepareRestore(archive);
    await assert.rejects(preview.restore(), { message: 'Synthetic interruption', recoveryRequired: true });
    assert.equal(target.backups.length, 1);
    assert.equal(target.backups[0].indexedDB.Task[0].name, 'Pre-restore task');
    assert.equal(target.app.repository.maintenance, true);
    await assert.rejects(preview.restore(), { code: 'conflict' });
    target.dispose();
    const reopened = await createApplication({ storage: target.physicalStorage, indexedDB: target.indexedDB,
        application: { backupCrypto: webcrypto } });
    t.after(reopened.dispose);
    assert.equal(reopened.app.business.getSnapshot().tasks[0].name, 'Recovered V3 task');
    assert.equal(reopened.app.settings.getSnapshot().workInterval, 900);
    assert.equal(reopened.app.repository.maintenance, false);
});

test('V3 aborts a pending fallback read and discarding a preview prevents restoration', async t => {
    const recipient=await createApplication({application:{backupCrypto:webcrypto}});
    t.after(recipient.dispose);
    const archive=await recipient.app.backupV3.export();
    const controller=new AbortController();
    let finish;
    const slow={size:archive.size,arrayBuffer:()=>new Promise(resolve=>{finish=resolve})};
    const phases=[];
    const pending=recipient.app.backupV3.prepareRestore(slow,controller.signal,phase=>phases.push(phase));
    assert.deepEqual(phases,['reading']);
    controller.abort();
    finish(await archive.arrayBuffer());
    await assert.rejects(pending,{name:'AbortError'});
    assert.deepEqual(phases,['reading']);
    const preview=await recipient.app.backupV3.prepareRestore(archive);
    preview.discard();
    preview.discard();
    await assert.rejects(preview.restore(),{code:'conflict'});
    assert.equal(recipient.backups.length,0);
});
