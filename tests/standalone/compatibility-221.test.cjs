const assert = require('node:assert/strict');
const test = require('node:test');
const { createApplication } = require('./core-helpers.cjs');

test('2.2.1 export uses a read-only candidate and omits the running timer and forest state', async t => {
    const h = await createApplication();
    t.after(h.dispose);
    await h.app.business.command({ type: 'addTask', values: { name: 'Keep this task', projectId: 'id-task-tasks' } });
    const task = h.app.business.getSnapshot().tasks[0];
    await h.app.startForTask(task.id, '', 'countup');
    await h.app.settings.set('newTaskOnTop', false);
    await h.app.settings.set('ringtoneVolume', 0);
    await h.app.settings.set('forestScene', 'misty-cliffs');
    await h.app.settings.set('forestStage', '4');
    h.storage.setItem('Sunlight', '700000');
    h.storage.setItem('FocusTodo.externalNetwork', 'true');
    h.storage.setItem('FutureSetting', 'skip');
    const before = await h.data.snapshotForInspection();
    const { file, summary } = await h.app.backup.prepareCompatibilityExport();
    const data = JSON.parse(await file.text());
    assert.equal(data.localStorage.NewTskOnTop, 'false');
    assert.equal(data.localStorage.RtnVol, '0');
    assert.deepEqual(data.indexedDB.TimerSession, []);
    assert.equal(data.indexedDB.Task[0].id, task.id);
    assert.equal(summary.counts.Task, 1);
    assert.equal(summary.omittedRows, 1);
    for (const key of ['ForestScene', 'ForestStage', 'FocusTodo.forestState', 'Sunlight', 'FocusTodo.externalNetwork','FutureSetting']) {
        assert(!Object.hasOwn(data.localStorage, key));
    }
    assert.deepEqual(await h.data.snapshotForInspection(), before);
    assert.equal(h.backups.length, 0);
    assert.equal(h.app.timer.getSnapshot().state, 'work');
    await h.app.backup.inspect(await file.text());
});

test('2.2.1 projection drops malformed identities and does not resurrect invalid completion state', async () => {
    const { projectBackupFor221 } = await import('../../standalone/services/backup-v2-compat.mjs');
    const snapshot = {
        meta: { exportDate: '2026-12-05T00:00:00.000Z' },
        indexedDB: {
            Project: [], Subtask: [{ state: 0,id: 'orphan',taskId:'missing' }], Pomodoro: [], Schedule: [],
            Task: [{ id: 'duplicated', state: 0 },{ id: 'duplicated', state: -1 },
                { id: 'invalid', state: 0, isFinished: 'true' },
                { id: 'tombstone', state: -1, isFinished: false, finishedDate: 0, future: true }],
            TimerSession: [], Group: [], GroupUser: [], Message: [],
        },
        localStorage: { NewTskOnTop: 'false', RtnVol: '0', Theme:'__bing_daily__', WorkAlarm:'alm_Nonexistent',
            'lexible-custom-themes':'{}', 'cookie.ACCT':'private' },
    };
    const copy = structuredClone(snapshot);
    const { data, summary } = projectBackupFor221(snapshot);
    assert.deepEqual(data.indexedDB.Task, [{ id:'tombstone', state:-1, isFinished:false, finishedDate:0, sync:0 }]);
    assert.deepEqual(data.indexedDB.Subtask, []);
    assert.deepEqual(data.localStorage, { NewTskOnTop:'false', RtnVol:'0', Theme:'Leaf' });
    assert.equal(summary.omittedRows, 4);
    assert.equal(summary.defaultedTheme, true);
    assert.deepEqual(snapshot, copy);
});
