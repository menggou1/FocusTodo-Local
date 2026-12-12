const { assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');
const { createStandaloneServer } = require('../../scripts/standalone-server.cjs');

const standalone = process.env.FOCUS_COMPLETED_STANDALONE === '1';
const baseline = process.env.FOCUS_COMPLETED_BASELINE;
const build = standalone ? 'standalone' : 'production';
const fixed = Date.parse('2026-12-06T12:00:00+08:00');

async function seed(page) {
    await page.evaluate(database => new Promise((resolve, reject) => {
        const request = indexedDB.open(database);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction(['Task', 'Pomodoro'], 'readwrite');
            tx.objectStore('Task').put({ id: 'narrow-task', name: 'Synthetic completed task', state: 0,
                projectId: '', isFinished: true, finishedDate: Date.now() - 60 * 60 * 1000 });
            for (let day = 0; day < 12; day++) {
                tx.objectStore('Pomodoro').put({ id: 'record-' + day, state: 0, interval: 1500, pomodoroInterval: 1500,
                    endDate: Date.now() - day * 86400000, taskId: 'narrow-task', subtaskId: '' });
            }
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => { db.close(); reject(tx.error); };
        };
    }), standalone ? 'FocusTodoStandalone.PomodoroDB6' : 'PomodoroDB6');
}

async function exercise(browser, url, narrow) {
    const width = narrow ? 375 : 1280;
    const t = (en, zh) => narrow ? zh : en;
    const { page, context, errors, external } = await contextFor(browser, new URL(url).origin, {
        locale: t('en', 'zh-CN'), colorScheme: t('light', 'dark'), hasTouch: narrow, viewport: { width, height: 850 },
    });
    const lists = page.getByRole('navigation', { name: t('Lists', '清单'), exact: true });
    const completed = lists.getByRole('button', { name: t('Completed', '已完成'), exact: true });
    const main = page.locator('#workspace-content');
    const title = main.getByRole('heading', { name: t('Completed', '已完成'), exact: true });
    const history = page.getByTestId('history-page');
    const menu = page.locator('.workspace-mobile-toggle');
    const record = history.locator('[data-record-id="record-0"]');
    const add = history.getByRole('button', { name: t('Add focus record', '手动补记'), exact: true });
    const imageName = (label = '') => path.join(evidence, [baseline ? 'baseline' : 'candidate', build, width].join('-') + label + '.png');
    const onScreen = async locator => {
        assert(await locator.isVisible(), 'Expected visible control');
        const box = await locator.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
        return box;
    };
    try {
        if (narrow && !baseline) await page.clock.install({ time: fixed });
        else await page.clock.setFixedTime(fixed);
        await page.goto(url);
        await page.getByTestId('app-shell').waitFor();
        if (narrow) await completed.tap();
        else await completed.click();
        await history.locator('.legacy-history-empty').waitFor();
        await seed(page);
        await page.reload();
        if (narrow) await completed.tap();
        else await completed.click();
        await record.waitFor();
        assert.equal(await history.locator('[data-record-id]').count(), 12);
        await page.evaluate(() => document.fonts.ready);
        const sidebar = await page.locator('.workspace-sidebar').boundingBox();
        const pane = await main.boundingBox();
        await page.screenshot({ path: imageName() });
        if (baseline || !narrow) {
            assert.equal(await menu.isVisible(), false);
            assert.equal(Math.round(sidebar.width), 280);
            assert.equal(Math.round(pane.x), 280);
            if (narrow) assert(pane.x + pane.width > width && await add.isVisible());
        } else {
            assert.equal(sidebar, null);
            assert.equal(Math.round((await onScreen(main)).width), width);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
            await onScreen(add);
            assert.equal(await title.evaluate(node => document.activeElement === node), true);
            assert.equal(await menu.getAttribute('aria-expanded'), 'false');
            assert.equal(await menu.getAttribute('aria-controls'), 'workspace-lists');
            await onScreen(menu);
            await menu.press('Enter');
            await lists.waitFor();
            assert.equal(await menu.getAttribute('aria-expanded'), 'true');
            assert.equal(await main.isVisible(), false);
            await onScreen(completed);
            await page.screenshot({ path: imageName('-lists') });
            await menu.press('Enter');
            await onScreen(main);
            assert.equal(await menu.evaluate(node => document.activeElement === node), true);
            await menu.tap();
            await completed.tap();
            await title.waitFor();
            assert.equal(await lists.isVisible(), false);
            assert.equal(await title.evaluate(node => document.activeElement === node), true);

            await add.tap();
            const editor = page.locator('dialog.legacy-record-modal[open]');
            await onScreen(editor);
            await page.keyboard.press('Escape');
            await editor.waitFor({ state: 'detached' });
            assert.equal(await add.evaluate(node => document.activeElement === node), true);

            await record.getByRole('button').tap();
            await onScreen(editor);
            await editor.locator('.legacy-record-field>summary').nth(2).tap();
            await editor.getByRole('option').nth(25).tap();
            await editor.locator('form>footer button').last().tap();
            await editor.waitFor({ state: 'detached' });
            assert.match(await record.textContent(), /26/);

            const oldest = history.locator('[data-record-id="record-11"]').getByRole('button');
            await oldest.tap();
            await onScreen(editor);
            await page.keyboard.press('Escape');
            await editor.waitFor({ state: 'detached' });

            const timer = page.getByTestId('timer-floating');
            await onScreen(timer);
            await timer.locator('.workspace-timer-controls button').first().tap();
            await page.waitForFunction(() => document.querySelector('[data-testid=timer-floating]')?.dataset.state === 'work');
            await timer.locator('.workspace-timer-controls button').first().tap();
            await page.waitForFunction(() => document.querySelector('[data-testid=timer-floating]')?.dataset.state === 'pause');

            await history.locator('.legacy-history-task .workspace-task-name').tap();
            const details = page.locator('.workspace-details');
            await onScreen(details);
            const name = details.locator('input[data-field=name]');
            assert.equal(await name.inputValue(), 'Synthetic completed task');
            await page.screenshot({ path: imageName('-details') });
            await name.fill('Updated completed task');
            await name.press('Tab');
            await details.and(page.locator('[data-pending="0"]')).waitFor();
            await details.locator('.legacy-detail-bottom button').first().tap();
            await details.waitFor({ state: 'detached' });
            await lists.getByRole('button', { name: '今天', exact: true }).tap();
            assert.equal(await main.getByRole('heading', { name: '今天', exact: true, level: 1 }).isVisible(), true);
            await completed.tap();
            assert.match(await record.textContent(), /26/);
            await record.getByText('Updated completed task', { exact: true }).waitFor();
            const retained = await history.elementHandle();
            const today = lists.getByRole('button', { name: '今天', exact: true });
            await menu.tap();
            await today.tap();
            await history.waitFor({ state: 'hidden' });
            assert.equal(await main.locator('.workspace-summary').isVisible(), true);
            assert.equal(await record.getByRole('button').count(), 0);
            assert.equal(await retained.evaluate(node => node.isConnected), true);

            const peer = await context.newPage();
            try {
                await peer.goto(url);
                await peer.getByRole('button', { name: '已完成', exact: true }).tap();
                await peer.locator('[data-record-id="record-0"] .legacy-history-record-title').tap();
                const peerEditor = peer.locator('dialog.legacy-record-modal[open]');
                await peerEditor.locator('.legacy-record-field>summary').nth(2).tap();
                await peerEditor.getByRole('option').nth(27).tap();
                await peerEditor.locator('form>footer button').last().tap();
                await peerEditor.waitFor({ state: 'detached' });
                await completed.tap();
                await record.getByText(/28分钟/).waitFor();
                assert.equal(await retained.evaluate(node => node === document.querySelector('[data-testid=history-page]')), true);
            } finally {
                await peer.close();
            }

            await menu.tap();
            await today.tap();
            await history.waitFor({ state: 'hidden' });
            await page.clock.fastForward(30_001);
            await history.waitFor({ state: 'detached' });
            await completed.tap();
            await record.getByText(/28分钟/).waitFor();
            assert.equal(await retained.evaluate(node => node.isConnected), false);
            await menu.tap();
            await lists.getByRole('button', { name: '明天', exact: true }).tap();
            await history.waitFor({ state: 'detached' });
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        console.log('PASS', baseline ? 'baseline' : 'candidate', build, width, 'sidebar/pane', sidebar?.width, pane.width);
    } finally {
        await context.close();
    }
}

async function main() {
    fs.mkdirSync(evidence, { recursive: true });
    const override = baseline ? { root: path.resolve(baseline) } : {};
    const server = standalone ? createStandaloneServer(override) : createAppServer({ basePath: '/FocusTodo-Local/', ...override });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + (standalone ? '/' : '/FocusTodo-Local/');
    const browser = await launch('chromium');
    try {
        await exercise(browser, url, false);
        await exercise(browser, url, true);
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
