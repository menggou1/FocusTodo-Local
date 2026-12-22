const assert=require('node:assert/strict');
const {test}=require('node:test');
const {webcrypto}=require('node:crypto');
const {createApplication,MemoryStorage}=require('./core-helpers.cjs');

const create=options=>createApplication({...options,application:{backupCrypto:webcrypto,...options?.application}});
const presetKey='FocusTodo.settingPresets';
const journalKey='FocusTodo.presetApplyJournal';
const rawPreset=async app=>(await app.repository.snapshot()).localStorage[presetKey]??null;


test('preset CRUD is bounded and uses stable distinct IDs, with no credentials or image resources',async t=>{
    const physical=new MemoryStorage();
    physical.setItem('FocusTodoStandalone.data.Theme','custom_fixture');
    physical.setItem('FocusTodoStandalone.data.flexible-active-custom-theme','custom_fixture');
    physical.setItem('FocusTodoStandalone.data.Portrait','junk identity image');
    const {app,storage,dispose}=await create({storage:physical});t.after(dispose);
    await app.settings.set('ringtoneVolume',0);
    await app.settings.set('autoBreakEnabled',false);
    await app.presets.create('Deep work',['timer','sound','appearance']);
    const [created]=app.presets.list();
    assert.equal(created.values.ringtoneVolume,0);
    assert.equal(created.values.autoBreakEnabled,false);
    assert.equal(created.values.isDarkMode,null);
    assert(!Object.hasOwn(created.values,'theme'));
    assert(!(await rawPreset(app)).includes('custom_fixture'));
    assert(!(await rawPreset(app)).includes('junk identity image'));
    assert.equal(storage.getItem(presetKey),null);
    await app.presets.rename(created.id,'Renamed','Deep work');
    await app.presets.copy(created.id,'Duplicate');
    const [renamed,copied]=app.presets.list();
    assert.equal(renamed.id,created.id);
    assert.notEqual(copied.id,created.id);
    assert.deepEqual(copied.values,created.values);
    await assert.rejects(app.presets.remove(renamed.id,'Deep work'),{code:'preset-stale'});
    await app.presets.remove(renamed.id,'Renamed');
    assert.equal(app.presets.list()[0].id,copied.id);
    assert.equal(app.settings.profile().avatar,'junk identity image');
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
    const older=await app.backupV3.export();
    assert.equal((await app.backupV3.inspect(older)).presets,0);
    await app.presets.create('Backup preset',['timer','appearance']);
    const raw=await rawPreset(app);
    const archive=await app.backupV3.export();
    assert.equal((await app.backupV3.inspect(archive)).presets,1);
    const compat=await app.backup.prepareCompatibilityExport();
    assert(!Object.hasOwn(JSON.parse(await compat.file.text()).localStorage,presetKey));
    const legacy=await app.backup.export({format:'json'});
    await app.backup.reset();
    assert.equal(await rawPreset(app),null);
    assert.equal(backups.at(-1).localStorage[presetKey],raw);
    const v2=await app.backup.inspectImport(new Blob([legacy.bytes]));
    assert.equal(v2.data.localStorage[presetKey],raw);
    await (await app.backupV3.prepareRestore(archive)).restore();
    assert.equal(await rawPreset(app),raw);
    await (await app.backupV3.prepareRestore(older)).restore();
    assert.equal(await rawPreset(app),null);
});

test('Default follows effective settings, identity changes only on confirmation, and active removal keeps settings',async t=>{
    const h=await create(),{app,storage}=h;t.after(h.dispose);
    assert.equal(app.presets.activeId(),'');
    assert.equal(storage.getItem(presetKey),null);
    await app.settings.set('workInterval',1800);
    await app.presets.create('Manual',['timer']);
    const [preset]=app.presets.list();
    assert.equal(app.presets.activeId(),'');
    const confirm=await app.presets.prepareApply(preset.id,['timer']);
    assert.deepEqual(confirm.changes,[]);
    assert.equal(app.presets.activeId(),'');
    await confirm.apply();
    assert.equal(app.presets.activeId(),preset.id);
    assert.equal(JSON.parse(await rawPreset(app)).defaults.workInterval,1800);
    await app.settings.set('workInterval',2100);
    assert.equal(app.presets.list()[0].values.workInterval,1800);
    await app.presets.save(preset.id,JSON.stringify(preset));
    assert.equal(app.presets.list()[0].values.workInterval,2100);
    await assert.rejects(app.presets.remove(preset.id,preset.name,''),{code:'preset-stale'});
    await app.presets.remove(preset.id,preset.name,preset.id);
    assert.equal(app.presets.activeId(),null);
    assert.equal(app.settings.getSnapshot().workInterval,2100);
    const back=await app.presets.prepareApply('',['timer']);
    assert.deepEqual(back.changes,[{field:'workInterval',from:2100,to:1800}]);
    await back.apply();
    assert.equal(app.presets.activeId(),'');
    assert.equal(app.settings.getSnapshot().workInterval,1800);
    await assert.rejects(app.presets.create('Default',['timer']),{code:'preset-name'});
    await assert.rejects(app.presets.remove('','Default'),{code:'preset-stale'});
});

test('identity write failures roll back the settings and preserve v1 libraries across V3 upgrade',async t=>{
    let inject=false;
    const old={version:1,items:[{id:'old-settings',name:'Old preset',categories:['timer'],values:{workInterval:2100}}]};
    const physical=new MemoryStorage();physical.setItem('FocusTodoStandalone.data.'+presetKey,JSON.stringify(old));
    const h=await create({storage:physical,application:{fault(point,{key}={}){
        if(inject&&point==='preset-setting-written'&&key===presetKey)throw Error('identity write failed');
    }}});
    const {app,storage}=h;t.after(h.dispose);
    assert.equal(app.presets.activeId(),'');
    assert.deepEqual(app.presets.list(),old.items);
    const prior=await app.backupV3.export();
    await app.settings.set('workInterval',1500);
    const preview=await app.presets.prepareApply('old-settings',['timer']);
    inject=true;
    await assert.rejects(preview.apply(),/identity write failed/);
    assert.equal(await rawPreset(app),JSON.stringify(old));
    assert.equal(app.settings.getSnapshot().workInterval,1500);
    assert.equal(app.presets.activeId(),'');
    inject=false;
    await preview.apply();
    const current=await app.backupV3.export();
    const receiver=await create();t.after(receiver.dispose);
    await (await receiver.app.backupV3.prepareRestore(current)).restore();
    assert.equal(receiver.app.presets.activeId(),'old-settings');
    assert.equal(receiver.app.settings.getSnapshot().workInterval,2100);
    await (await receiver.app.backupV3.prepareRestore(prior)).restore();
    assert.equal(receiver.app.presets.activeId(),'');
    assert.deepEqual(receiver.app.presets.list(),old.items);
});

test('legacy V1 and gzipped V2 without identity adopt effective settings as Default',async t=>{
    const {gzipSync}=require('node:zlib');
    const {app,storage,dispose}=await create();t.after(dispose);
    const original=(await app.backup.export({format:'json'})).data;
    for(const version of [1,2]){
        const data=structuredClone(original);
        data.meta.exportVersion=version;
        delete data.localStorage[presetKey];
        data.localStorage.WorkInterval=String(1500+version*300);
        const json=JSON.stringify(data);
        await app.backup.restoreImport(new Blob([version===1?json:gzipSync(json)]));
        assert.equal(app.presets.activeId(),'');
        assert.equal(app.settings.getSnapshot().workInterval,1500+version*300);
        assert.equal(storage.getItem(presetKey),null);
    }
});

test('applying a different preset keeps an existing paused timer configuration',async t=>{
    const {app,dispose}=await create();t.after(dispose);
    await app.settings.set('workInterval',2100);
    await app.presets.create('Different configuration',['timer']);
    const [item]=app.presets.list();
    await app.settings.set('workInterval',1500);
    await app.timer.command({type:'start',config:app.settings.timerConfig()});
    const started=await app.repository.session();
    await app.timer.command({type:'pause',expectedSession:started.sessionId});
    const paused=await app.repository.session();
    assert.equal(paused.state,'pause');
    await (await app.presets.prepareApply(item.id,['timer'])).apply();
    assert.deepEqual(await app.repository.session(),paused);
    assert.equal(app.settings.getSnapshot().workInterval,2100);
});
