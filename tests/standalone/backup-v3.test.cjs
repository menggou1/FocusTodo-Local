const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { createApplication, createHarness } = require('./core-helpers.cjs');

const phrase = 'synthetic backup passphrase';

test('V3 rejects unrecognized envelopes before derivation and oversize files before reading', async t => {
    const harness = await createHarness();
    t.after(harness.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({
        crypto: { subtle: { importKey() { assert.fail('must reject before key derivation'); } },
            getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
        validate: harness.data.validate,
    });
    await assert.rejects(codec.inspect({
        size: codec.maxBytes + 1,
        arrayBuffer() { assert.fail('must reject before reading'); },
    }, phrase), { code: 'v3-size' });

    for (const [version, suite] of [[2, 1], [3, 2]]) {
        const bytes = Buffer.alloc(54);
        bytes.write('FTBACKUP');
        bytes[8] = version;
        bytes[9] = suite;
        await assert.rejects(codec.inspect(new Blob([bytes]), phrase), { code: 'v3-format' });
    }
});

test('V3 checks authenticated payloads and rejects unknown settings and broken references', async t => {
    const harness = await createHarness();
    t.after(harness.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({ crypto: webcrypto, validate: harness.data.validate });
    const snapshot = await harness.data.snapshotForInspection();
    const payload = {
        schema: snapshot.meta.dbVersion, created: snapshot.meta.exportDate,
        indexedDB: snapshot.indexedDB, localStorage: {},
    };

    const header = Buffer.alloc(38);
    header.write('FTBACKUP');
    header[8] = 3;
    header[9] = 1;
    webcrypto.getRandomValues(header.subarray(10, 26));
    const material = await webcrypto.subtle.importKey('raw', Buffer.from(phrase), 'PBKDF2', false, ['deriveKey']);
    const key = await webcrypto.subtle.deriveKey({
        name: 'PBKDF2', salt: header.subarray(10, 26), hash: 'SHA-256', iterations: 600000,
    }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    async function seal(value, raw = JSON.stringify(value)) {
        webcrypto.getRandomValues(header.subarray(26));
        const ciphertext = await webcrypto.subtle.encrypt({
            name: 'AES-GCM', iv: header.subarray(26), additionalData: header,
        }, key, Buffer.from(raw));
        return new Blob([header, ciphertext]);
    }

    const good = await codec.inspect(await seal(payload), phrase);
    assert.equal(good.created, snapshot.meta.exportDate);
    assert.equal(good.counts.Task, 0);
    assert.equal(good.images, 0);
    assert.equal(good.presets, 0);
    for (const mutate of [
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({version:1,items:[
            {id:'invalid',name:'Wrong',categories:['timer'],values:{workInterval:0}},
        ]}); },
        value => { value.localStorage['FocusTodo.settingPresets'] = JSON.stringify({version:1,items:[
            {id:'invalid',name:'Wrong',categories:['appearance'],values:{theme:'custom_payload'}},
        ]}); },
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
        await assert.rejects(codec.inspect(await seal(malformed), phrase), { code: 'v3-content' });
    }
    const json = JSON.stringify(payload);
    for (const raw of [
        json.replace('"schema":3', '"schema":3,"schema":3'),
        json.replace('"schema":3', '"schema":3,"\\u0073chema":3'),
        json.replace('"localStorage":{}', '"localStorage":{"WorkInterval":"1200","WorkInterval":"1800"}'),
        json.replace('"localStorage":{}', '"localStorage":{"WorkInterval":1e999}'),
    ]) {
        await assert.rejects(codec.open(await seal(payload, raw), phrase), { code: 'v3-content' });
    }
});


test('prepared V3 restore binds the authenticated candidate and protects both timer sessions', async t => {
    const sender = await createApplication({ application: { backupCrypto: webcrypto } });
    const recipient = await createApplication({ application: { backupCrypto: webcrypto } });
    t.after(sender.dispose); t.after(recipient.dispose);
    await sender.app.business.command({ type: 'addTask', values: { name: 'Authenticated task' } });
    await sender.app.timer.command({ type: 'start', sessionId: 'incoming-session' });
    const archive = await sender.app.backupV3.export(phrase);
    let reads = 0;
    const file = { size: archive.size, arrayBuffer() { assert.equal(++reads, 1); return archive.arrayBuffer(); } };
    const preview = await recipient.app.backupV3.prepareRestore(file, phrase);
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
    assert.equal(recipient.app.business.getSnapshot().tasks[0].name, 'Authenticated task');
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
    const archive = await sender.app.backupV3.export(phrase);
    const preview = await target.app.backupV3.prepareRestore(archive, phrase);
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
    const archive=await recipient.app.backupV3.export(phrase);
    const controller=new AbortController();
    let finish;
    const slow={size:archive.size,arrayBuffer:()=>new Promise(resolve=>{finish=resolve})};
    const phases=[];
    const pending=recipient.app.backupV3.prepareRestore(slow,phrase,controller.signal,phase=>phases.push(phase));
    assert.deepEqual(phases,['reading']);
    controller.abort();
    finish(await archive.arrayBuffer());
    await assert.rejects(pending,{name:'AbortError'});
    assert.deepEqual(phases,['reading']);
    const preview=await recipient.app.backupV3.prepareRestore(archive,phrase);
    preview.discard();
    preview.discard();
    await assert.rejects(preview.restore(),{code:'conflict'});
    assert.equal(recipient.backups.length,0);
});
