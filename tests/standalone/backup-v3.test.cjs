const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { createApplication, createHarness, seedForest } = require('./core-helpers.cjs');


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

test('V3 safety and ordinary exports repair only an invalid legacy Sunlight mirror from the authoritative ledger', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    await h.app.business.command({ type: 'addTask', values: { id: 'retained-task', name: 'Retained task' } });
    const ledger = JSON.stringify({ version: 1, awarded: 0, fields: { Sunlight: '123', LaunchReward: '[]',
        DailyTaskReward: '[]', PomodoroReward: '[]', TaskReward: '[]' } });
    await seedForest(h.app.repository,h.storage,ledger);
    h.storage.setItem('Sunlight', 'NaN');
    const before = await h.app.backup.export({ format: 'json' });
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({ crypto: webcrypto, validate: h.data.validate });
    for (const file of [await h.app.backupV3.export(), await codec.encode(before.data)]) {
        const { data } = await codec.open(file);
        assert.equal(data.localStorage.Sunlight, '123');
        assert.equal(data.localStorage['FocusTodo.forestState'], ledger);
        assert.deepEqual(data.indexedDB, before.data.indexedDB);
    }
    assert.equal(h.storage.getItem('Sunlight'), 'NaN');
    assert.equal(h.storage.getItem('FocusTodo.forestState'), ledger);
    const malformed = structuredClone(before.data);
    delete malformed.localStorage['FocusTodo.forestState'];
    await assert.rejects(codec.encodeChunked(malformed), { code: 'v3-content', field: 'localStorage.Sunlight' });
    malformed.localStorage['FocusTodo.forestState'] = JSON.stringify({ version: 1, fields: { Sunlight: 'NaN' }, awarded: 0 });
    await assert.rejects(codec.encodeChunked(malformed), { code: 'v3-content' });
    const invalidPayload = { schema: before.data.meta.dbVersion, created: before.data.meta.exportDate,
        indexedDB: before.data.indexedDB, localStorage: { Sunlight: 'NaN', 'FocusTodo.forestState': ledger } };
    const signed = Buffer.concat([Buffer.from('FTBACKUP'), Buffer.from([3, 2]), Buffer.from(JSON.stringify(invalidPayload))]);
    await assert.rejects(codec.open(new Blob([signed, createHash('sha256').update(signed).digest()])),
        { code: 'v3-content', field: 'localStorage.Sunlight' });
    await h.app.backup.restoreImport('{}');
    assert.equal(h.backups.length, 1);
    assert.equal(h.backups[0].localStorage.Sunlight, '123');
    assert.equal(h.backups[0].localStorage['FocusTodo.forestState'], ledger);
    assert.deepEqual(h.backups[0].indexedDB, before.data.indexedDB);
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

test('V3 logical size stays exact at the UTF-8 limit across a surrogate pair', async t => {
    const harness = await createHarness();
    t.after(harness.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({crypto:webcrypto,validate:harness.data.validate});
    const snapshot=await harness.data.snapshotForInspection();
    snapshot.indexedDB.Task=[{id:'size-fixture',remark:''}];
    snapshot.localStorage={};
    const payload={schema:snapshot.meta.dbVersion,created:snapshot.meta.exportDate,indexedDB:snapshot.indexedDB,localStorage:{}};
    const prefix=JSON.stringify(payload).indexOf('"remark":""')+'"remark":"'.length;
    const filler=codec.maxBytes-42-Buffer.byteLength(JSON.stringify(payload))-4;
    const first=16384-prefix-1;
    const row=snapshot.indexedDB.Task[0];
    row.remark='x'.repeat(first)+'🌲'+'x'.repeat(filler-first);
    assert.equal(Buffer.byteLength(JSON.stringify(payload))+42,codec.maxBytes);
    const sizeAccepted=new Error('reached validation with exact limit');
    const phase=name=>{if(name==='validating')throw sizeAccepted};
    await assert.rejects(codec.encodeChunked(snapshot,false,undefined,phase),error=>error===sizeAccepted);
    row.remark+='x';
    await assert.rejects(codec.encodeChunked(snapshot,false,undefined,phase),{code:'v3-size'});
});

test('V3 inspection leaves active timer data unchanged while normal restore validation requires recovery', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const { createV3Backup } = await import('../../standalone/services/backup-v3.mjs');
    const codec = createV3Backup({crypto:webcrypto,validate:h.data.validate});
    await h.app.timer.command({type:'start',sessionId:'archived-running-session'});
    const snapshot=await h.data.snapshotForInspection(), source=snapshot.indexedDB.TimerSession[0];
    assert.equal(source.state,'work');
    for(const file of [await codec.encode(snapshot),(await codec.encodeChunked(snapshot,false)).file]){
        const {data}=await codec.open(file);
        assert.deepEqual(data.indexedDB.TimerSession,[source]);
        assert.equal(h.data.validate(data).indexedDB.TimerSession[0].pendingRecovery.source,'import');
        const restored = h.data.validate(data, { restoreParsedJson: true });
        assert.deepEqual(restored, h.data.validate(data));
        assert.notEqual(restored.indexedDB.TimerSession[0], data.indexedDB.TimerSession[0]);
        assert.equal(restored.indexedDB.Project, data.indexedDB.Project);
        assert.deepEqual(data.indexedDB.TimerSession,[source]);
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

test('marker 3 records, typed settings, raw deduplicated image bytes, gzip and strict bounds', async t => {
    const h = await createHarness(); t.after(h.dispose);
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const codec=createV3Backup({crypto:webcrypto,validate:h.data.validate});
    const snapshot=await h.data.snapshotForInspection();
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z1sAAAAASUVORK5CYII=';
    snapshot.localStorage={...snapshot.localStorage,NewTskOnTop:'false',RtnVol:'0',Widgets:'',DefaultDeadline:'123.5',Unknown:'leave locally',
        Portrait:png, Theme:'custom_fixture','lexible-active-custom-theme':'custom_fixture',
        'lexible-custom-themes':JSON.stringify({custom_fixture:{dataUrl:png,originalDataUrl:png,thumbnail:png}})};
    delete snapshot.localStorage.AutoWork;
    const {data:expected}=await codec.open(await codec.encode(snapshot));
    function blocks(bytes){
        const result=[];let offset=10;
        while(offset<bytes.length-32){
            const size=bytes.readUInt32BE(offset+4);
            result.push({offset,type:bytes[offset],flags:bytes[offset+1],data:bytes.subarray(offset+44,offset+44+size)});
            offset+=44+size;
        }
        assert.equal(offset,bytes.length-32);return result;
    }
    const seal=body=>new Blob([body,createHash('sha256').update(body).digest()]);
    const noGzip=createV3Backup({crypto:webcrypto,validate:h.data.validate,compression:{
        get CompressionStream(){assert.fail('disabled gzip may not be accessed')},
    }});
    const plain=await noGzip.encodeChunked(snapshot,false),zip=await codec.encodeChunked(snapshot,true);
    assert.equal(plain.compressed,false);assert.equal(plain.fallback,false);assert.equal(zip.compressed,true);
    const bytes=Buffer.from(await plain.file.arrayBuffer());
    assert.equal(bytes[9],3);
    const chunks=blocks(bytes),resources=chunks.filter(block=>block.type===4);
    assert.equal(resources.length,1);
    assert.deepEqual(resources[0].data,Buffer.from(png.split(',')[1],'base64'));
    assert(chunks.filter(block=>block.type>=16).every(block=>block.flags===0));
    const settingRows=new Map(),settingBytes=chunks.find(block=>block.type===2).data;
    for(let offset=0;offset<settingBytes.length;){
        const nameLength=settingBytes.readUInt16BE(offset),tag=settingBytes[offset+2],size=settingBytes.readUInt32BE(offset+3);
        const name=settingBytes.subarray(offset+7,offset+7+nameLength).toString();
        settingRows.set(name,{tag,value:settingBytes.subarray(offset+7+nameLength,offset+7+nameLength+size)});
        offset+=7+nameLength+size;
    }
    assert.equal(settingRows.get('NewTskOnTop').tag,1);
    assert.equal(settingRows.get('NewTskOnTop').value[0],0);
    assert.equal(settingRows.get('RtnVol').tag,2);
    assert.equal(settingRows.get('RtnVol').value.readBigInt64BE(),0n);
    assert.equal(settingRows.get('Widgets').tag,0);
    assert.equal(settingRows.get('Widgets').value.toString(),'""');
    assert.equal(settingRows.get('Portrait').tag,4);
    assert.equal(settingRows.get('DefaultDeadline').tag,3);
    assert.equal(settingRows.get('DefaultDeadline').value.readDoubleBE(),123.5);
    assert.equal(settingRows.has('AutoWork'),false);
    assert.equal(settingRows.has('Unknown'),false);

    assert(blocks(Buffer.from(await zip.file.arrayBuffer())).filter(block=>block.type>=16).every(block=>block.flags===2));
    for(const file of [plain.file,zip.file])assert.deepEqual((await codec.open(file)).data,expected);
    const missing=createV3Backup({crypto:webcrypto,validate:h.data.validate,compression:{}});
    const fallback=await missing.encodeChunked(snapshot,true);
    assert.equal(fallback.fallback,true);assert.equal(fallback.compressed,false);
    assert.deepEqual((await missing.open(fallback.file)).data,expected);
    await assert.rejects(missing.open(zip.file),{code:'v3-gzip-unavailable'});
    const body=bytes.subarray(0,-32),resigned=mutate=>{const copy=Buffer.from(body);mutate(copy);return seal(copy)};
    await assert.rejects(codec.open(new Blob([bytes.subarray(0,-1)])),{code:'v3-checksum'});
    await assert.rejects(codec.open(resigned(b=>b[resources[0].offset+44]^=1)),{code:'v3-checksum'});
    const index=chunks.find(block=>block.type===3);
    await assert.rejects(codec.open(resigned(b=>{
        const data=b.subarray(index.offset+44,index.offset+44+index.data.length);
        const pos=data.indexOf(Buffer.from(createHash('sha256').update(resources[0].data).digest('hex')));
        assert(pos>=0);data[pos]=data[pos]===48?49:48;
        createHash('sha256').update(data).digest().copy(b,index.offset+12);
    })),{code:'v3-content'});

    await assert.rejects(codec.open(resigned(b=>b.writeUInt32BE(0xffffffff,10+4))),{code:'v3-content'});
    const first=chunks[0],firstSize=44+first.data.length;
    const extra=Buffer.from(body.subarray(first.offset,first.offset+firstSize));extra[0]=240;
    await assert.rejects(codec.open(seal(Buffer.concat([body,extra]))),{code:'v3-format'});
    extra[1]=1;
    assert.deepEqual((await codec.open(seal(Buffer.concat([body,extra])))).data,expected);
    await assert.rejects(codec.open(seal(Buffer.concat([body,body.subarray(first.offset,first.offset+firstSize)]))),{code:'v3-content'});
    const zipped=Buffer.from(await zip.file.arrayBuffer()),recordBlock=blocks(zipped).find(block=>block.flags===2);
    zipped.writeUInt32BE(32*1024*1024+1,recordBlock.offset+8);
    await assert.rejects(codec.open(seal(zipped.subarray(0,-32))),{code:'v3-size'});
    zipped.writeUInt32BE(1,recordBlock.offset+8);
    await assert.rejects(codec.open(seal(zipped.subarray(0,-32))),{code:'v3-size'});
});

test('record blocks are decoded row by row with strict syntax across gzip boundaries', async t => {
    const h=await createHarness();t.after(h.dispose);
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const {gzipSync}=require('node:zlib');
    const codec=createV3Backup({crypto:webcrypto,validate:h.data.validate});
    const snapshot=await h.data.snapshotForInspection();
    snapshot.indexedDB.Task=[
        {id:'first',state:-1,name:'First',remark:('跨段 Unicode 🌳 \\ " [ ] { }\r\n').repeat(10000),extra:{nodes:[{id:'inner'}]}},
        {id:'last',state:-1,name:'Last',remark:'tail'},
    ];
    const {file}=await codec.encodeChunked(snapshot,true);
    assert.deepEqual((await codec.open(file)).data.indexedDB.Task,snapshot.indexedDB.Task);
    const bytes=Buffer.from(await file.arrayBuffer()),body=bytes.subarray(0,-32);
    let offset=10;
    while(body[offset]!==17)offset+=44+body.readUInt32BE(offset+4);
    const end=offset+44+body.readUInt32BE(offset+4);
    function replaceBlock(raw, compressed) {
        raw=Buffer.from(raw);
        const stored=compressed?gzipSync(raw):raw;
        const header=Buffer.from(body.subarray(offset,offset+44));
        header[1]=compressed?2:0;header.writeUInt32BE(stored.length,4);header.writeUInt32BE(raw.length,8);
        createHash('sha256').update(stored).digest().copy(header,12);
        const signed=Buffer.concat([body.subarray(0,offset),header,stored,body.subarray(end)]);
        return new Blob([signed,createHash('sha256').update(signed).digest()]);
    }
    const valid=' \r\n[{"id":"one","state":-1,"remark":"{}[],\\\""}, {"id":"two","state":-1}]\t';
    for(const compressed of [false,true]){
        assert.equal((await codec.open(replaceBlock(valid,compressed))).data.indexedDB.Task.length,2);
        for(const malformed of ['[{"id":"one","id":"two"}]','[{"id":"one"},]','[{"id":"one"}{"id":"two"}]',
            '[{"id":"one","value":[1,2}}]','[{"id":"one"}]{}','[null]',Buffer.from([91,123,34,105,100,34,58,34,255,34,125,93])]){
            await assert.rejects(codec.open(replaceBlock(malformed,compressed)),{code:'v3-content'});
        }
    }
});

test('both maintenance safety downloads use marker 3 without gzip and require a successful handoff', async t => {
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    // An encoder-only environment must not produce a safety copy it cannot read.
    const compression={CompressionStream:class {constructor(){assert.fail('Safety must not attempt gzip without a decoder')}}}, captured=[];
    let cancel=true;
    const h=await createApplication({application:{compression,saveBackup:async(file,prefix,fallback)=>{
        const bytes=Buffer.from(await file.arrayBuffer());
        assert.equal(bytes[9],3);
        assert.equal(fallback,true);
        for(let offset=10;offset<bytes.length-32;offset+=44+bytes.readUInt32BE(offset+4))
            assert.equal(bytes[offset+1],0);
        const {data}=await createV3Backup({crypto:webcrypto,validate:h.data.validate,compression}).open(file);
        captured.push({prefix,data});
        if(cancel)throw Object.assign(new Error('Synthetic cancellation'),{code:'cancelled'});
    }}});
    t.after(h.dispose);
    const source=await createApplication();t.after(source.dispose);
    await source.app.business.command({type:'addTask',values:{name:'Incoming marker 2 task'}});
    const old=await createV3Backup({crypto:webcrypto,validate:source.data.validate}).encode(await source.data.snapshotForInspection());
    assert.equal(new Uint8Array(await old.arrayBuffer())[9],2);
    await h.app.business.command({type:'addTask',values:{name:'Current task'}});
    await h.app.settings.set('workInterval',1800);
    await h.app.settings.set('ringtoneVolume',0);
    const before=await h.data.snapshotForInspection();
    const preview=await h.app.backupV3.prepareRestore(old);
    await assert.rejects(preview.restore(),{code:'cancelled'});
    assert.deepEqual(await h.data.snapshotForInspection(),before);
    await assert.rejects(h.app.backup.reset(),{code:'cancelled'});
    assert.deepEqual(await h.data.snapshotForInspection(),before);
    assert.equal(h.app.repository.maintenance,false);
    assert.deepEqual(captured.map(row=>row.prefix),['FocusTodo-pre-import-backup','FocusTodo-pre-reset-backup']);
    for(const {data} of captured){
        assert.equal(data.indexedDB.Task[0].name,'Current task');
        assert.equal(data.localStorage.WorkInterval,'1800');
        assert.equal(data.localStorage.RtnVol,'0');
    }
    cancel=false;
    await preview.restore();
    assert.equal(h.app.business.getSnapshot().tasks[0].name,'Incoming marker 2 task');
    await h.app.backup.reset();
    assert.equal(h.app.business.getSnapshot().tasks.length,0);
    assert.equal(h.app.repository.maintenance,false);
});

test('marker 3 assembles a single complete signed envelope without a second full-size body buffer', async t => {
    const h=await createApplication();t.after(h.dispose);
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const snapshot=await h.data.snapshotForInspection();
    snapshot.indexedDB.Task.push({id:'copy-regression',projectId:'id-task-tasks',state:-1,name:'Synthetic',remark:'x'.repeat(2*1024*1024)});
    const codec=createV3Backup({crypto:webcrypto,validate:h.data.validate});
    const allocations=[],NativeArray=globalThis.Uint8Array;
    // Track explicit JS-owned buffers; encoded record bytes and native Blob
    // storage are separate, and this is not a GC/heap measurement.
    globalThis.Uint8Array=new Proxy(NativeArray,{construct(target,args,newTarget){
        const value=Reflect.construct(target,args,newTarget);
        if(typeof args[0]==='number'&&value.byteLength>=1024*1024)allocations.push(value.byteLength);
        return value;
    }});
    let result;
    try{result=await codec.encodeChunked(snapshot,false)}
    finally{globalThis.Uint8Array=NativeArray}
    const bytes=Buffer.from(await result.file.arrayBuffer());
    assert.deepEqual(allocations.filter(size=>size>=bytes.length-42&&size<=bytes.length),[bytes.length-32]);
    assert.deepEqual(bytes.subarray(0,10),Buffer.from([70,84,66,65,67,75,85,80,3,3]));
    assert.deepEqual(bytes.subarray(-32),createHash('sha256').update(bytes.subarray(0,-32)).digest());
    assert.equal((await codec.open(result.file)).data.indexedDB.Task[0].remark,snapshot.indexedDB.Task[0].remark);
});
