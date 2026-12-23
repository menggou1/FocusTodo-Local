const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { webcrypto } = require('node:crypto');
const { createApplication, MemoryStorage } = require('./core-helpers.cjs');

const date = 1796000000000;
function fixture() {
    return {
        meta: { app: 'FocusTodo', exportVersion: 2, dbVersion: 3, exportDate: new Date(date).toISOString() },
        indexedDB: {
            Project: [{ id: 'p', name: 'List', type: 1000, state: 0, parentId: '', order: 2, orderingRule: 3, color: 'AEBDC3' }],
            Task: [{ id: 't', projectId: 'p', name: '', state: 0, priority: 0, order: 0, estimatePomoNum: 0, pomodoroInterval: 900, isFinished: false }],
            Subtask: [{ id: 's', taskId: 't', name: 'Subtask', state: 0, order: 0, estimatedPomoNum: 0 }],
            Pomodoro: [{ id: 'f', taskId: 't', subtaskId: 's', endDate: date, interval: 60.25, pomodoroInterval: 900 }],
            Schedule: [], Group: [], GroupUser: [], Message: [], TimerSession: [],
        },
        localStorage: { WorkInterval: '600', ShortBreakInterval: '300', AutoWork: 'false', Widgets: '', Sunlight: '0' },
    };
}

function coveringRows(dimensions) {
    const grid = dimensions.reduce((rows, size) => rows.flatMap(row => Array.from({ length: size }, (_, value) => [...row, value])), [[]]);
    function pairs(row) {
        return row.flatMap((value, i) => row.slice(i + 1).map((other, j) => [i, i + j + 1, value, other].join('/')));
    }
    const remaining = new Set(grid.flatMap(pairs));
    const initial = remaining.size;
    const candidates = grid.map(row => ({ row, pairs: pairs(row) }));
    const selected = [];
    while (remaining.size) {
        let best, score = 0;
        for (const candidate of candidates) {
            const covered = candidate.pairs.filter(pair => remaining.has(pair)).length;
            if (covered > score) { best = candidate; score = covered; }
        }
        assert(best);
        selected.push(best.row);
        for (const pair of best.pairs) remaining.delete(pair);
    }
    return { selected, covered: new Set(selected.flatMap(pairs)).size, initial };
}

test('deterministic coverage of all strength-two legacy recovery combinations', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    // Version (V1/V2/unlabelled), container (JSON/gzip), parent link
    // (present/missing/conflicting), numeric value (valid/missing/overflow/wrong
    // type), and user value (present/missing/explicit falsy).
    const dimensions = [3, 2, 3, 4, 3];
    const { selected, covered, initial } = coveringRows(dimensions);
    const expected = dimensions.reduce((n, size, i) => n + size * dimensions.slice(i + 1).reduce((sum, other) => sum + other, 0), 0);
    assert.equal(covered, expected);
    assert.equal(initial, expected);
    t.diagnostic(`${selected.length} fixtures cover ${covered} pairs across [${dimensions}]; 216 possible full tuples not enumerated`);
    for (const [version, format, link, numeric, value] of selected) {
        const document = fixture();
        if (version === 0) document.meta.exportVersion = 1;
        if (version === 2) delete document.meta;
        const [focus] = document.indexedDB.Pomodoro;
        if (link === 1) delete focus.taskId;
        if (link === 2) focus.taskId = 'orphan';
        if (numeric === 1) delete focus.pomodoroInterval;
        if (numeric === 2) focus.pomodoroInterval = Number.MAX_VALUE;
        if (numeric === 3) focus.pomodoroInterval = '900';
        if (value === 1) delete document.indexedDB.Task[0].name;
        if (value === 2) document.indexedDB.Task[0].name = 'kept';
        const raw = JSON.stringify(document);
        const bytes = format ? gzipSync(raw) : Buffer.from(raw);
        const before = Buffer.from(bytes);
        const { data, recovery } = await h.app.backup.inspectImport(bytes);
        assert.deepEqual(bytes, before);
        assert.equal(data.indexedDB.Pomodoro[0].taskId, link === 2 ? 'orphan' : 't');
        assert.equal(data.indexedDB.Pomodoro[0].interval, 60.25);
        assert.equal(data.indexedDB.Pomodoro[0].pomodoroInterval, numeric && link === 2 ? 600 : 900);
        assert.equal(data.indexedDB.Task[0].name, value === 2 ? 'kept' : '');
        assert.equal(data.indexedDB.Task[0].priority, 0);
        assert.equal(data.indexedDB.Task[0].isFinished, false);
        assert.equal(data.localStorage.Widgets, '');
        if (link === 2) assert.equal(recovery.orphaned, 1);
    }
});

test('cross-table repair excludes conflicting duplicates and noncredible evidence', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const document = fixture();
    delete document.indexedDB.Subtask[0].taskId;
    document.indexedDB.Pomodoro.push({ ...document.indexedDB.Pomodoro[0], interval: 1e20 });
    document.indexedDB.Pomodoro.push({ id: 'valid', taskId: 't', subtaskId: 's', endDate: date, interval: 90 });
    document.indexedDB.Pomodoro.push({ id: 'needs-parent', subtaskId: 's', endDate: date, interval: 40 });
    document.indexedDB.Pomodoro.push({ id: 'no-date', taskId: 't', interval: 40 });
    document.indexedDB.Task[0].priority = Number.MAX_SAFE_INTEGER + 1;
    document.localStorage.arbitraryKey = 'not imported';
    const { data, recovery } = await h.app.backup.inspectImport(JSON.stringify(document));
    assert.equal(data.indexedDB.Subtask[0].taskId, 't');
    assert.deepEqual(data.indexedDB.Pomodoro.map(row => [row.id,row.taskId,row.pomodoroInterval]), [['valid','t',900],['needs-parent','t',900]]);
    assert.equal(recovery.omitted.Pomodoro, 3);
    assert.equal(recovery.ignoredSettings, 1);
    assert.equal(data.indexedDB.Task[0].priority, 0);
    assert(!('arbitraryKey' in data.localStorage));
});

test('seeded numeric and missing-key probes preserve valid evidence and reject unknown input', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    let rng = 0x516be42;
    function next() { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng; }
    const numbers = ['1e309', '-1e309', '9007199254740993', 'null', 'false', '[]', '"0"', '0', '1', '28800', '28801', '0.25'];
    for (let round = 0; round < 72; round++) {
        const document = fixture(), rawNumber = numbers[next() % numbers.length];
        document.indexedDB.Pomodoro[0].interval = 'SUBSTITUTE';
        if (next() & 1) delete document.indexedDB.Pomodoro[0].endDate;
        if (next() & 2) delete document.indexedDB.Pomodoro[0].pomodoroInterval;
        if (next() & 4) delete document.indexedDB.Pomodoro[0].taskId;
        const input = JSON.stringify(document).replace('"SUBSTITUTE"',rawNumber);
        const { data, recovery } = await h.app.backup.inspectImport(input);
        const value = JSON.parse(rawNumber);
        const valid = typeof value === 'number' && value > 0 && value <= 28800 && 'endDate' in document.indexedDB.Pomodoro[0];
        assert.equal(data.indexedDB.Pomodoro.length, Number(valid));
        if (valid) {
            assert.equal(data.indexedDB.Pomodoro[0].interval, value);
            assert.equal(data.indexedDB.Pomodoro[0].taskId, 't');
        } else assert.equal(recovery.omitted.Pomodoro, 1);
    }
    for (const input of ['', ' ', '{', '[]', 'null', '{"anything":true}', '{"meta":{"app":"FocusTodo","exportVersion":3}}',
        '{"indexedDB":{"Task":[]},"localStorage":{}}',
        '{"indexedDB":{"Task":[{"id":"t","__proto__":{"polluted":false}}]}}']) {
        await assert.rejects(h.app.backup.inspectImport(input), Error);
    }
    const oversized = { size: h.app.backup.maxBytes + 1, arrayBuffer() { assert.fail('oversize must be rejected before reading'); } };
    await assert.rejects(h.app.backup.inspectImport(oversized), Error);
    const expected = fixture();
    expected.indexedDB.Pomodoro[0].emergencyHistory = true;
    assert.deepEqual((await h.app.backup.inspectImport(JSON.stringify(fixture()))).data, expected);
});

test('defaults require a safety backup and rollback restores earlier settings and tasks', async t => {
    let denyBackup = true;
    let failResource=false,failed=false;
    const safety = [];
    const h = await createApplication({ application: { fault(point,detail){
        if(failResource&&!failed&&point==='transaction-start'&&detail.mode==='readwrite'&&detail.stores.includes('ImageResource')){
            failed=true;throw new Error('simulated quota');
        }
    },saveBackup: async data => {
        if (denyBackup) throw new Error('backup disk unavailable');
        assert.equal(new Uint8Array(await data.arrayBuffer())[9],3);
        const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
        safety.push((await createV3Backup({crypto:webcrypto,validate:h.data.validate}).open(data)).data);
    } } });
    t.after(h.dispose);
    await h.app.business.command({ type: 'addTask', values: { name: 'Keep task' } });
    await h.app.settings.set('workInterval', 600);
    const before = (await h.app.backup.export({ format: 'json' })).data;
    assert.equal((await h.app.backup.inspectImport('{}')).recovery.kind, 'defaults');
    await assert.rejects(h.app.backup.restoreImport('{}'), error =>
        /disk unavailable/.test(error.message) && error.restorePhase === 'safety-backup' && !error.recoveryRequired);
    assert.deepEqual((await h.app.backup.export({ format: 'json' })).data, before);
    denyBackup = false;
    failResource=true;
    await assert.rejects(h.app.backup.restoreImport('{}'), error =>
        /simulated quota/.test(error.message) && error.restorePhase === 'settings-and-resources' && error.rolledBack === true);
    assert(failed);
    assert.deepEqual((await h.app.backup.export({ format: 'json' })).data, before);
    await h.app.backup.restoreImport('{}');
    assert.equal(safety.length, 2);
    assert.equal(safety[1].indexedDB.Task[0].name, 'Keep task');
    assert.equal(h.app.settings.getSnapshot().workInterval, 1500);
    assert.equal(h.app.business.getSnapshot().tasks.length, 0);
});

test('V3 containers and modified bytes stay outside tolerant restore', async t => {
    const h = await createApplication({application:{backupCrypto:webcrypto}});
    t.after(h.dispose);

    const backup = await h.app.backupV3.export();
    const changed = new Uint8Array(await backup.arrayBuffer());
    changed[changed.length - 1] ^= 1;
    await assert.rejects(h.app.backupV3.inspect(new Blob([changed])), { code: 'v3-checksum' });
    for (const input of [backup, changed]) await assert.rejects(h.app.backup.restoreImport(input), Error);
    assert.equal(h.backups.length, 0);
});

test('root, nested, escaped and compressed conflict previews safely choose, omit or retain', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const paths = [
        ['{"meta":{},"meta":false,"indexedDB":{"Task":[{"id":"t"}]}}', '$["meta"]', 'selectedConflict'],
        ['{"indexedDB":{"Task":[{"id":"t","name":"first","name":"last"}]}}', '$["indexedDB"]["Task"][0]["name"]', 'omittedConflict'],
        ['{"indexedDB":{"Task":[{"id":"t","name":"first","n\\u0061me":false}]}}', '$["indexedDB"]["Task"][0]["name"]', 'selectedConflict'],
        ['{"indexedDB":{"Task":[{"id":"t","priority":170,"priority":2}]}}', '$["indexedDB"]["Task"][0]["priority"]', 'selectedConflict'],
    ];
    for (const [source, location, kind] of paths) for (const format of [Buffer.from, gzipSync]) {
        const preview = await h.app.backup.inspectImport(format(source));
        const issue = preview.recovery.details.find(issue => issue.position === location);
        assert.equal(issue.kind, kind);
        assert(!JSON.stringify(issue).includes('"first"'));
        assert(!JSON.stringify(issue).includes('"last"'));
    }
    assert.equal(h.backups.length, 0);
    assert.equal(h.app.business.getSnapshot().tasks.length, 0);
    const salvage = '{"indexedDB":{"Task":[{"id":"t","priority":170,"priority":2},{"id":"a","id":"b"}]}}';
    const preview = await h.app.backup.inspectImport(salvage);
    assert.equal(preview.recovery.omitted.Task, 1);
    assert.equal(preview.recovery.details.find(issue => issue.selected).selected, '2');
    await h.app.backup.restoreImport(salvage);
    assert.deepEqual(h.app.business.getSnapshot().tasks.map(row => [row.id,row.priority]), [['t',2]]);
    await assert.rejects(h.app.backup.restoreImport('{"indexedDB":{},"indexedDB":{"Task":[]}}'), Error);
    assert.equal(h.backups.length, 1);
    const merged = await h.app.backup.inspectImport('{"indexedDB":{"Task":[{"id":"t","order":1.5}]},"indexedDB":{"Subtask":[{"id":"s","taskId":"t"}]}}');
    assert.equal(merged.data.indexedDB.Task[0].order, 1.5);
    assert.equal(merged.data.indexedDB.Subtask[0].taskId, 't');
    assert(merged.recovery.details.some(issue => issue.kind === 'mergedConflict'));
    const saturated = Array.from({ length: 10 }, (_, i) => '"name":"'+i+'"').join(',');
    const limit = await h.app.backup.inspectImport('{"indexedDB":{"Task":[{"id":"t",'+saturated+'}]}}');
    assert.equal(limit.data.indexedDB.Task[0].name, '');
});

test('scope and lexing preserve normal strings and fold only verified identical duplicates', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const normal = fixture();
    normal.indexedDB.Task[0].name = 'Quoted "id": false, rows brackets { } \\ and emoji 🌲';
    normal.indexedDB.Task.push({ ...normal.indexedDB.Task[0], id: 'second' });
    const expected = structuredClone(normal);
    expected.indexedDB.Pomodoro[0].emergencyHistory = true;
    assert.deepEqual((await h.app.backup.inspectImport(JSON.stringify(normal))).data, expected);
    const duplicate = JSON.stringify(normal).replace('"id":"t"', '"id":"t","\\u0069d":"t"');
    const preview = await h.app.backup.inspectImport(duplicate);
    assert.deepEqual(preview.data, expected);
    assert.deepEqual(preview.recovery.details, [{ kind: 'repeat', position: '$["indexedDB"]["Task"][0]["id"]', selected: undefined }]);
    assert.equal(h.backups.length, 0);
});

test('cross-table competing evidence reports both positions and never chooses a parent', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    const document = fixture();
    document.indexedDB.Task.push({ ...document.indexedDB.Task[0], id: 'another' });
    delete document.indexedDB.Subtask[0].taskId;
    document.indexedDB.Pomodoro.push({ ...document.indexedDB.Pomodoro[0], id: 'other', taskId: 'another' });
    const preview = await h.app.backup.inspectImport(JSON.stringify(document));
    assert.deepEqual(preview.data.indexedDB.Subtask, []);
    assert.deepEqual(preview.data.indexedDB.Pomodoro.map(row => row.taskId), ['t', 'another']);
    assert.deepEqual(preview.recovery.details.find(issue => issue.kind === 'conflict'), {
        kind: 'conflict', position: 'indexedDB.Subtask[0].taskId',
        source: 'indexedDB.Pomodoro[0].taskId / indexedDB.Pomodoro[1].taskId',
    });
    assert.equal(h.backups.length, 0);
});

test('uncertain forest settlement preserves the ledger and restores history without focus rewards', async t => {
    const storage=new MemoryStorage();storage.setItem('FocusTodoStandalone.data.Sunlight','456');
    const h = await createApplication({storage});
    t.after(h.dispose);
    const input = JSON.stringify(fixture()).replace('"Sunlight":"0"', '"Sunlight":"0","Sunlight":"900"');
    const preview = await h.app.backup.inspectImport(input);
    assert.equal(preview.recovery.preserveForest, true);
    assert.equal(preview.recovery.rewardExcluded, 1);
    const expected = [{ ...fixture().indexedDB.Pomodoro[0], emergencyHistory: true }];
    for (let attempt = 0; attempt < 2; attempt++) {
        await h.app.backup.restoreImport(input);
        assert.equal(h.app.forest.get('Sunlight'), 456);
        assert.equal(h.app.business.getSnapshot().tasks.length, 1);
        assert.deepEqual(h.app.business.getSnapshot().records, expected);
        assert.deepEqual((await h.app.forest.rewards()).filter(row => row.itemType === 0), []);
    }
    const v3 = await h.app.backupV3.export();
    await (await h.app.backupV3.prepareRestore(v3)).restore();
    assert.deepEqual(h.app.business.getSnapshot().records, expected);
});

test('history replacement rolls back every request batch after a mid-write failure', async t => {
    const h=await createApplication();
    t.after(h.dispose);
    const baseline=fixture();
    await h.app.backup.restoreImport(JSON.stringify(baseline));
    const before=h.app.business.getSnapshot();
    const input=fixture();
    input.indexedDB.Pomodoro=Array.from({length:400},(_,i)=>({...input.indexedDB.Pomodoro[0],id:'history-'+i}));
    const {IDBObjectStore}=require('fake-indexeddb');
    const add=IDBObjectStore.prototype.add;
    let blocked=false;
    const progress=[];
    IDBObjectStore.prototype.add=function(row,...rest){
        if(this.name==='Pomodoro'&&row.id==='history-257'){
            blocked=true;
            throw new DOMException('Synthetic later-batch quota failure','QuotaExceededError');
        }
        return add.call(this,row,...rest);
    };
    try {
        await assert.rejects(h.app.backup.restoreImport(JSON.stringify(input),(written,total)=>progress.push([written,total])),/later-batch quota failure/);
    } finally { IDBObjectStore.prototype.add=add; }
    assert(blocked);
    assert(progress.length>0);
    assert(progress.every(([written,total])=>written<total));
    await h.app.business.refresh();
    assert.deepEqual(h.app.business.getSnapshot(),before);
    progress.length=0;
    await h.app.backup.restoreImport(JSON.stringify(input),(written,total)=>progress.push([written,total]));
    assert(progress.length>1);
    const [written,total]=progress.at(-1);
    assert.equal(written,total);
    assert.deepEqual(h.app.business.getSnapshot().records.map(row=>row.id).sort(),input.indexedDB.Pomodoro.map(row=>row.id).sort());
});
