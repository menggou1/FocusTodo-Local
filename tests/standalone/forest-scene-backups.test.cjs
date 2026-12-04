const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { createApplication } = require('./core-helpers.cjs');

test('forest scene stays an optional preference through V1, V2 and V3', async t => {
    const options = { application: { backupCrypto: webcrypto } };
    const source = await createApplication(options);
    const target = await createApplication(options);
    t.after(source.dispose); t.after(target.dispose);
    const defaults = await source.app.backup.export({format:'json'});
    assert.equal(source.app.settings.getSnapshot().forestScene, 'meadow');
    assert.equal(defaults.data.localStorage.ForestScene, undefined);
    await assert.rejects(source.app.settings.set('forestScene','unknown-scene'), /Unsupported forest scene/);

    await source.app.settings.set('forestScene','misty-cliffs');
    const legacy = (await source.app.backup.export({format:'json'})).data;
    assert.equal(legacy.localStorage.ForestScene,'misty-cliffs');
    for (const exportVersion of [1,2]) {
        await target.app.settings.set('forestScene','snowy-foothills');
        await target.app.backup.restoreImport(JSON.stringify({...legacy,meta:{...legacy.meta,exportVersion}}));
        assert.equal(target.app.settings.getSnapshot().forestScene,'misty-cliffs');
    }

    const pass = 'synthetic forest preference';
    const encrypted = await source.app.backupV3.export(pass);
    const preview = await target.app.backupV3.prepareRestore(encrypted,pass);
    await target.app.settings.set('forestScene','rainforest-valley');
    await preview.restore();
    assert.equal(target.app.settings.getSnapshot().forestScene,'misty-cliffs');

    await target.app.backup.restoreImport(JSON.stringify(defaults.data));
    assert.equal(target.app.settings.getSnapshot().forestScene,'meadow');
    target.storage.setItem('ForestScene','future-value');
    assert.equal(target.app.settings.refresh().forestScene,'meadow');

    await source.app.settings.set('forestScene','meadow');
    assert.equal(source.storage.getItem('ForestScene'),null);
});
