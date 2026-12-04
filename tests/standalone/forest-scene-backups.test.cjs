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
    assert.equal(defaults.data.localStorage.ForestStage, undefined);
    assert.equal(source.app.settings.getSnapshot().forestStage, 'auto');
    await assert.rejects(source.app.settings.set('forestStage','invalid'), /Unsupported forest stage/);
    await assert.rejects(source.app.settings.set('forestScene','unknown-scene'), /Unsupported forest scene/);

    await source.app.settings.set('forestScene','misty-cliffs');
    await source.app.settings.set('forestStage','3');
    const legacy = (await source.app.backup.export({format:'json'})).data;
    assert.equal(legacy.localStorage.ForestScene,'misty-cliffs');
    assert.equal(legacy.localStorage.ForestStage,'3');
    for (const exportVersion of [1,2]) {
        await target.app.settings.set('forestScene','snowy-foothills');
        await target.app.backup.restoreImport(JSON.stringify({...legacy,meta:{...legacy.meta,exportVersion}}));
        assert.equal(target.app.settings.getSnapshot().forestScene,'misty-cliffs');
        assert.equal(target.app.settings.getSnapshot().forestStage,'3');
    }

    const pass = 'synthetic forest preference';
    const encrypted = await source.app.backupV3.export(pass);
    const preview = await target.app.backupV3.prepareRestore(encrypted,pass);
    await target.app.settings.set('forestScene','rainforest-valley');
    await target.app.settings.set('forestStage','1');
    await preview.restore();
    assert.equal(target.app.settings.getSnapshot().forestStage,'3');
    assert.equal(target.app.settings.getSnapshot().forestScene,'misty-cliffs');

    await target.app.backup.restoreImport(JSON.stringify(defaults.data));
    assert.equal(target.app.settings.getSnapshot().forestScene,'meadow');
    assert.equal(target.app.settings.getSnapshot().forestStage,'auto');
    target.storage.setItem('ForestStage','future-stage');
    target.storage.setItem('ForestScene','future-value');
    assert.equal(target.app.settings.refresh().forestScene,'meadow');

    assert.equal(target.app.settings.getSnapshot().forestStage,'auto');
    await source.app.settings.set('forestStage','auto');
    assert.equal(source.storage.getItem('ForestStage'),null);
    await source.app.settings.set('forestScene','meadow');
    assert.equal(source.storage.getItem('ForestScene'),null);
});


test('the real level selects the original four bands, independent of the fixed stage', async () => {
    const {forestBackgroundStage}=await import('../../standalone/domain/forest.mjs');
    for(let level=0;level<=11;level++){
        assert.equal(forestBackgroundStage(level,'auto'), [1,1,1,2,2,2,3,3,3,4,4,4][level]);
        for(const mode of ['1','2','3','4'])assert.equal(forestBackgroundStage(level,mode),Number(mode));
    }
});
