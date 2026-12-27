const {readV3Download,  assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');

async function snapshot(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('PomodoroDB6',4);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const stores = [...db.objectStoreNames];
        const tx = db.transaction(stores);
        try {
            const rows = await Promise.all(stores.map(name => new Promise((resolve, reject) => {
                const request = tx.objectStore(name).getAll();
                request.onsuccess = () => resolve([name, request.result]);
                request.onerror = () => reject(request.error);
            })));
            return { rows: Object.fromEntries(rows), settings: { ...localStorage } };
        } finally { db.close(); }
    });
}

(async () => {
    fs.mkdirSync(evidence, { recursive: true });
    const server = createAppServer({ basePath: '/FocusTodo-Local/' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port, url = origin + '/FocusTodo-Local/';
    const browser = await launch('chromium');
    try {
        for (const scheme of ['light', 'dark']) {
            const h = await contextFor(browser, origin, { locale: 'en', colorScheme: scheme, viewport: { width: 375, height: 720 } });
            try {
                const { page } = h;
                await page.goto(url);
                await page.getByTestId('app-shell').waitFor();
                await page.locator('.workspace-add-task input').fill('Keep current task');
                await page.locator('.workspace-add-task input').press('Enter');
                await page.getByRole('button', { name: 'Keep current task', exact: true }).waitFor();
                await page.waitForFunction(() => !!localStorage.getItem('FocusTodo.forestState'));
                await page.locator('[data-view=settings]').click();
                await page.locator('[data-settings-tab=account]').click();
                const modal = page.locator('.legacy-backup-restore');
                const confirm = page.locator('.legacy-task-delete');
                page.on('filechooser', () => {});
                async function choose(bytes, name = 'fixture.unknown') {
                    const [picker] = await Promise.all([
                        page.waitForEvent('filechooser'),
                        page.getByRole('button', { name: 'Import data', exact: true }).click(),
                    ]);
                    await picker.setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
                }
                const before = await snapshot(page);
                for (const bytes of ['', '{"truncated":']) {
                    await choose(bytes, 'incorrect.json');
                    await modal.locator('.legacy-backup-error').filter({ hasText: /UTF-8 JSON/ }).waitFor();
                    assert(await modal.locator('footer button.primary').isDisabled());
                    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
                    await modal.waitFor({ state: 'detached' });
                }
                await choose('FTBACKUP', 'incorrect.json');
                const v3=page.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
                await v3.getByText('The file is truncated or uses an unsupported V3 format.',{exact:true}).waitFor();
                assert.equal(await v3.getByRole('button',{name:'Replace data and restore V3'}).count(),0);
                await v3.getByRole('button',{name:'Close',exact:true}).click();
                await v3.waitFor({state:'detached'});
                assert.deepEqual(await snapshot(page),before);
                await choose('{"indexedDB":{"Task":[{"id":"t","name":"first","name":"last"}]}}');
                const conflicted = modal.getByRole('region', { name: 'Legacy recovery report' });
                await conflicted.getByText(/Export a new JSON file/).waitFor();
                await conflicted.locator('summary').click();
                await conflicted.getByText('$["indexedDB"]["Task"][0]["name"]', { exact: true }).waitFor();
                assert(await modal.getByRole('button', { name: 'Continue best-effort recovery' }).isEnabled());
                assert.deepEqual(await snapshot(page), before);
                await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
                await modal.waitFor({ state: 'detached' });
                await choose('{}');
                await modal.getByText('The empty JSON object will restore defaults.', { exact: true }).waitFor();
                await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
                await modal.waitFor({ state: 'detached' });
                assert.deepEqual(await snapshot(page), before);

                await choose('{}');
                const defaults = modal.getByRole('button', { name: 'Confirm restore defaults' });
                await defaults.waitFor();
                await page.screenshot({ path: path.join(evidence, 'defaults-' + scheme + '-375.png') });
                const [download] = await Promise.all([page.waitForEvent('download'), defaults.click()]);
                const safety = await readV3Download(download);
                assert.equal(safety.indexedDB.Task[0].name, 'Keep current task');
                await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
                await confirm.waitFor({ state: 'detached' });
                assert.deepEqual(await snapshot(page), before);
                if (scheme === 'dark') {
                    const repaired = {
                        indexedDB: {
                            Task: [{ id: 'restored', name: 'Recovered legacy task', pomodoroInterval: 900 }],
                            Subtask: [{ id: 'child', taskId: 'restored', name: 'Recovered child' }],
                            Pomodoro: [{ id: 'focus', subtaskId: 'child', interval: 60, endDate: 1700000000000 }, { id: 'damaged', interval: 10 }],
                        },
                        localStorage: { WorkInterval: '1200', DarkMode: 'true' },
                    };
                    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
                    await modal.waitFor({ state: 'detached' });
                    await choose(JSON.stringify(repaired).replace('"pomodoroInterval":900', '"pomodoroInterval":900,"pomodoroInterval":99999'));
                    const report = modal.getByRole('region', { name: 'Legacy recovery report' });
                    await report.getByText(/Filled 2 fields from verified links/).waitFor();
                    await report.getByText(/Pomodoro \(1\)/).waitFor();
                    await report.locator('summary').click();
                    await report.getByText('indexedDB.Subtask[0].taskId', { exact: true }).waitFor();
                    assert(await modal.evaluate(dialog => dialog.getBoundingClientRect().width <= innerWidth &&
                        dialog.scrollWidth <= dialog.clientWidth + 1));
                    await page.screenshot({ path: path.join(evidence, 'repair-dark-375.png') });
                    await page.evaluate(() => {
                        const set = Storage.prototype.setItem;
                        Storage.prototype.setItem = function (key, value) {
                            if (key === 'WorkInterval' && value === '1200') {
                                Storage.prototype.setItem = set;
                                throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
                            }
                            return set.call(this, key, value);
                        };
                    });
                    const replace = modal.getByRole('button', { name: 'Continue best-effort recovery', exact: true });
                    await Promise.all([page.waitForEvent('download'), replace.click()]);
                    await confirm.locator('button.primary').click();
                    await replace.waitFor();
                    await page.waitForFunction(() => !document.querySelector('.legacy-task-delete') &&
                        !document.querySelector('.legacy-backup-restore footer button.primary')?.disabled);
                    assert.deepEqual(await snapshot(page), before);
                    await Promise.all([page.waitForEvent('download'), replace.click()]);
                    await confirm.locator('button.primary').click();
                    await modal.waitFor({ state: 'detached' });
                    await page.reload();
                    await page.getByTestId('app-shell').waitFor();
                    const after = await snapshot(page);
                    assert.deepEqual(after.rows.Task.map(row => row.id), ['restored']);
                    assert.deepEqual(after.rows.Pomodoro.map(row => [row.id, row.taskId, row.pomodoroInterval]), [['focus', 'restored', 900]]);
                    assert.equal(after.settings.WorkInterval, '1200');
                } else {
                    await Promise.all([page.waitForEvent('download'), defaults.click()]);
                    await confirm.locator('button.primary').click();
                    await modal.waitFor({ state: 'detached' });
                    await page.reload();
                    await page.getByTestId('app-shell').waitFor();
                    const after = await snapshot(page);
                    assert.deepEqual(after.rows.Task, []);
                    assert(after.rows.Project.some(row => row.id === 'id-task-tasks'));
                }
                assert.deepEqual(h.external, []);
                console.log('PASS production legacy recovery at 375px, ' + scheme);
            } catch (error) {
                await h.page.screenshot({ path: path.join(evidence, 'failure-' + scheme + '.png') });
                console.error((await h.page.locator('body').innerText()).slice(-3000));
                throw error;
            } finally { await h.context.close(); }
        }
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
