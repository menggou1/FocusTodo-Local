const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { createHarness } = require('./core-helpers.cjs');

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
    async function seal(value) {
        webcrypto.getRandomValues(header.subarray(26));
        const ciphertext = await webcrypto.subtle.encrypt({
            name: 'AES-GCM', iv: header.subarray(26), additionalData: header,
        }, key, Buffer.from(JSON.stringify(value)));
        return new Blob([header, ciphertext]);
    }

    const good = await codec.inspect(await seal(payload), phrase);
    assert.equal(good.created, snapshot.meta.exportDate);
    assert.equal(good.counts.Task, 0);
    assert.equal(good.images, 0);
    for (const mutate of [
        value => { value.localStorage.UnreviewedSetting = 'unexpected'; },
        value => { value.localStorage.Theme = 'custom_missing'; },
        value => { value.localStorage.Portrait = 'data:image/png;base64,not-base64!'; },
        value => { value.indexedDB.Task.push({ id: 'task-1', state: 0, projectId: 'missing' }); },
    ]) {
        const malformed = structuredClone(payload);
        mutate(malformed);
        await assert.rejects(codec.inspect(await seal(malformed), phrase), { code: 'v3-content' });
    }
});
