const assert=require('node:assert/strict');
const {test}=require('node:test');
const {webcrypto}=require('node:crypto');
const {createApplication}=require('./core-helpers.cjs');

const create=options=>createApplication({...options,application:{backupCrypto:webcrypto,...options?.application}});
const presetKey='FocusTodo.settingPresets';
const journalKey='FocusTodo.presetApplyJournal';
const phrase='Synthetic preset backup passphrase';

test('preset CRUD is bounded and uses stable distinct IDs, with no credentials or image resources',async t=>{
    const {app,storage,dispose}=await create();t.after(dispose);
    await app.settings.set('ringtoneVolume',0);
    await app.settings.set('autoBreakEnabled',false);
    storage.setItem('Theme','custom_fixture');
    storage.setItem('lexible-active-custom-theme','custom_fixture');
    storage.setItem('Portrait','junk identity image');
    await app.presets.create('Deep work',['timer','sound','appearance']);
    const [created]=app.presets.list();
    assert.equal(created.values.ringtoneVolume,0);
    assert.equal(created.values.autoBreakEnabled,false);
    assert.equal(created.values.isDarkMode,null);
    assert(!Object.hasOwn(created.values,'theme'));
    assert(!storage.getItem(presetKey).includes('custom_fixture'));
    assert(!storage.getItem(presetKey).includes('junk identity image'));
    await app.presets.rename(created.id,'Renamed','Deep work');
    await app.presets.copy(created.id,'Duplicate');
    const [renamed,copied]=app.presets.list();
    assert.equal(renamed.id,created.id);
    assert.notEqual(copied.id,created.id);
    assert.deepEqual(copied.values,created.values);
    await assert.rejects(app.presets.remove(renamed.id,'Deep work'),{code:'preset-stale'});
    await app.presets.remove(renamed.id,'Renamed');
    assert.equal(app.presets.list()[0].id,copied.id);
    assert.equal(storage.getItem('Portrait'),'junk identity image');
    assert.equal(storage.getItem('RtnVol'),'0');
    await assert.rejects(app.presets.create(' ',['timer']),{code:'preset-name'});
    for(let i=1;i<24;i++)await app.presets.copy(copied.id,'Copy '+i);
    await assert.rejects(app.presets.copy(copied.id,'Overflow'),{code:'preset-limit'});
});

test('selected settings apply only from a fresh preview and never reconfigure an active timer',async t=>{
    const first=await create(),{app,storage,indexedDB,clock}=first;t.after(first.dispose);
    await app.settings.set('workInterval',2400);
    await app.settings.set('ringtoneVolume',30);
    await app.presets.create('Focused',['timer','sound']);
    const [preset]=app.presets.list();
    await app.settings.set('workInterval',1200);
    await app.settings.set('ringtoneVolume',80);
    await app.timer.command({type:'start',mode:'countdown',config:app.settings.timerConfig()});
    const preview=await app.presets.prepareApply(preset.id,['timer']);
    assert.deepEqual(preview.changes,[{field:'workInterval',from:1200,to:2400}]);
    const second=await create({storage:first.physicalStorage,indexedDB,clock});t.after(second.dispose);
    await second.app.settings.set('workInterval',1800);
    await assert.rejects(preview.apply(),{code:'preset-stale'});
    assert.equal(storage.getItem('WorkInterval'),'1800');
    const timer=await app.repository.session();
    const refreshed=await app.presets.prepareApply(preset.id,['timer']);
    await refreshed.apply();
    await assert.rejects(refreshed.apply(),{code:'preset-stale'});
    assert.equal(storage.getItem('WorkInterval'),'2400');
    assert.equal(storage.getItem('RtnVol'),'80');
    assert.deepEqual(await app.repository.session(),timer);
    await app.timer.command({type:'stop',expectedSession:timer.sessionId});
    await app.timer.command({type:'start',config:app.settings.timerConfig()});
    assert.equal((await app.repository.session()).config.interval,2400);
});

test('a failed apply rolls back, and a second failure leaves a log that startup recovers',async t=>{
    let fail=false, failUndo=false;
    const first=await create({application:{fault(phase,{key}={}){
        if (fail&&phase==='preset-setting-written'&&key==='WorkInterval')throw Error('synthetic failure');
    }}});
    t.after(first.dispose);
    const {app,storage,indexedDB,clock,physicalStorage}=first;
    await app.settings.set('workInterval',2400);
    await app.settings.set('shortBreakInterval',600);
    await app.presets.create('Recoverable',['timer']);
    const [preset]=app.presets.list();
    await app.settings.set('workInterval',1500);
    await app.settings.set('shortBreakInterval',300);
    fail=true;
    await assert.rejects((await app.presets.prepareApply(preset.id,['timer'])).apply(),/synthetic/);
    assert.equal(storage.getItem('WorkInterval'),'1500');
    assert.equal(storage.getItem('ShortBreakInterval'),'300');
    assert.equal(storage.getItem(journalKey),null);

    physicalStorage.fault=(kind,key,value)=>{
        if(failUndo&&kind==='set'&&key.endsWith('.WorkInterval')&&value==='1500')throw Error('synthetic rollback failure');
    };
    failUndo=true;
    await assert.rejects((await app.presets.prepareApply(preset.id,['timer'])).apply(),{code:'preset-recovery'});
    assert.equal(storage.getItem('WorkInterval'),'2400');
    assert.equal(app.settings.getSnapshot().workInterval,1500);
    assert(storage.getItem(journalKey));
    await assert.rejects(app.repository.snapshotForInspection(),{code:'preset-recovery'});
    failUndo=false;
    const reopened=await create({storage:physicalStorage,indexedDB,clock});t.after(reopened.dispose);
    assert.equal(storage.getItem('WorkInterval'),'1500');
    assert.equal(storage.getItem('ShortBreakInterval'),'300');
    assert.equal(storage.getItem(journalKey),null);
    assert.equal(reopened.app.presets.list()[0].id,preset.id);
});

test('V3 restores the preset library; V2 compatibility omits it and reset safety retains it',async t=>{
    const {app,storage,dispose,backups}=await create();t.after(dispose);
    const older=await app.backupV3.export(phrase);
    assert.equal((await app.backupV3.inspect(older,phrase)).presets,0);
    await app.presets.create('Backup preset',['timer','appearance']);
    const raw=storage.getItem(presetKey);
    const archive=await app.backupV3.export(phrase);
    assert.equal((await app.backupV3.inspect(archive,phrase)).presets,1);
    const compat=await app.backup.prepareCompatibilityExport();
    assert(!Object.hasOwn(JSON.parse(await compat.file.text()).localStorage,presetKey));
    const legacy=await app.backup.export({format:'json'});
    await app.backup.reset();
    assert.equal(storage.getItem(presetKey),null);
    assert.equal(backups.at(-1).localStorage[presetKey],raw);
    const v2=await app.backup.inspectImport(new Blob([legacy.bytes]));
    assert.equal(v2.data.localStorage[presetKey],raw);
    await (await app.backupV3.prepareRestore(archive,phrase)).restore();
    assert.equal(storage.getItem(presetKey),raw);
    await (await app.backupV3.prepareRestore(older,phrase)).restore();
    assert.equal(storage.getItem(presetKey),null);
});
