/* Built entry performance and correctness with disposable synthetic history. */
const { assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');
const { createStandaloneServer } = require('../../scripts/standalone-server.cjs');

const baseline = process.env.FOCUS_HISTORY_BASELINE;
const standalone = process.env.FOCUS_HISTORY_STANDALONE === '1';
const build = baseline ? 'baseline' : standalone ? 'standalone' : 'production';
const profileReturn = process.env.FOCUS_HISTORY_PROFILE === '1';
const fixed = Date.parse('2026-12-06T19:00:00Z');

async function seed(page, database) {
    return page.evaluate(async database => {
        const rows = [];
        for (let day = 0; day < 1096; day++) {
            for (let slot = 0; slot < 6; slot++) {
                const ordinal = day * 6 + slot;
                const endDate = new Date(2026, 11, 6 - day, 0, slot * 7).getTime();
                rows.push({ id: 'history-' + ordinal, state: ordinal % 131 === 0 ? -1 : 0, endDate,
                    interval: 1500, pomodoroInterval: 1500, taskId: 'history-done', subtaskId: '' });
            }
        }
        for (const [id, end] of [
            ['before-local-midnight', '2026-10-31T23:59:59-04:00'],
            ['dst-first', '2026-11-01T01:10:00-04:00'],
            ['dst-second', '2026-11-01T01:10:00-05:00'],
        ]) rows.push({ ...rows[1], id, endDate: Date.parse(end) });
        await new Promise((resolve, reject) => {
            const request = indexedDB.open(database);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                const tx = db.transaction(['Task', 'Pomodoro'], 'readwrite');
                const store = tx.objectStore('Pomodoro');
                for (const record of rows) store.put(record);
                const tasks = tx.objectStore('Task');
                const finishedDate = new Date(2026, 11, 6, 0, 7).getTime();
                tasks.put({ id: 'history-done', projectId: '', name: 'Synthetic completed task', state: 0,
                    isFinished: true, finishedDate });
                tasks.put({ id: 'history-trash', projectId: '', name: 'Synthetic trashed task', state: -1,
                    isFinished: true, finishedDate });
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onabort = () => { db.close(); reject(tx.error); };
            };
        });
        // Derive the expected groups from fixture order, with an independent
        // local-date formatter and stable order for equal end timestamps.
        const dayKey = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });
        const live = rows.filter(row => row.state !== -1).sort((a, b) => b.endDate - a.endDate);
        const days = new Map();
        for (const row of live) {
            const key = dayKey.format(row.endDate);
            if (!days.has(key)) days.set(key, []);
            days.get(key).unshift(row.id);
        }
        days.values().next().value.unshift('task');
        return [...days.values()];
    }, database);
}

async function exercise(browser, url, zh) {
    const width = zh ? 375 : 1280;
    const { page, context, errors, external } = await contextFor(browser, new URL(url).origin, {
        locale: zh ? 'zh-CN' : 'en', colorScheme: zh ? 'dark' : 'light',
        timezoneId: 'America/New_York', viewport: { width, height: 850 },
    });
    const open = page.getByRole('button', { name: zh ? '已完成' : 'Completed', exact: true });
    const inbox = page.getByRole('button', { name: zh ? '今天' : 'Today', exact: true });
    const history = page.getByTestId('history-page');
    const samples = [];
    try {
        await page.clock.setFixedTime(fixed);
        await page.goto(url);
        await open.click();
        await history.locator('.legacy-history-empty').waitFor();
        const expected = await seed(page, standalone ? 'FocusTodoStandalone.PomodoroDB6' : 'PomodoroDB6');
        for (let round = 1; round <= (profileReturn ? 1 : 3); round++) {
            await page.reload();
            await page.getByTestId('app-shell').waitFor();
            await page.locator('#workspace-content').getByRole('heading', { name: zh ? '今天' : 'Today', exact: true, level: 1 }).waitFor();
            await page.evaluate(() => {
                const probe = window.historyProbe = { start: 0, long: [] };
                document.addEventListener('click', () => { probe.start = performance.now(); }, true);
                new PerformanceObserver(list => probe.long.push(...list.getEntries().map(({startTime, duration}) => ({startTime, duration}))))
                    .observe({ type: 'longtask' });
            });
            for (const state of ['cold', 'warm']) {
                const profiler = profileReturn && state === 'warm' ? await context.newCDPSession(page) : null;
                if (profiler) {
                    await profiler.send('Profiler.enable');
                    await profiler.send('Profiler.start');
                }
                await open.click();
                await history.locator('.legacy-history-day').first().waitFor();
                samples.push(await page.evaluate(async ({ round, state }) => {
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    const end = performance.now(), { start, long } = window.historyProbe;
                    return { round, state, ms: Math.round(end - start),
                        longTasks: long.filter(task => task.startTime < end && task.startTime + task.duration > start)
                            .map(task => task.duration) };
                }, { round, state }));
                if (profiler) {
                    const { profile } = await profiler.send('Profiler.stop');
                    await profiler.detach();
                    fs.writeFileSync(path.join(evidence, build + '-' + width + '.cpuprofile'), JSON.stringify(profile));
                }
                if (state === 'cold') {
                    if (zh) await page.getByRole('button', { name: '清单', exact: true }).click();
                    await inbox.click();
                }
            }
        }
        const actual = await history.locator('.legacy-history-day').evaluateAll(days => days.map(day =>
            [...day.querySelectorAll('[data-record-id],.legacy-history-task')].map(row => row.dataset.recordId || 'task')));
        assert.deepEqual(actual, expected, 'Every day and every live row must appear in chronological order');
        assert.equal(await history.getByText('Synthetic trashed task', { exact: true }).count(), 0);
        await page.screenshot({ path: path.join(evidence, build + '-' + width + '.png') });
        // The very oldest fixture must remain reachable and editable.
        await history.locator('.domain-history-row').last().getByRole('button').click();
        const editor = page.getByRole('dialog', { name: zh ? '编辑番茄记录' : 'Edit Pomodoro Record' });
        await editor.waitFor();
        await page.keyboard.press('Escape');
        await editor.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        fs.writeFileSync(path.join(evidence, build + '-' + width + '.json'), JSON.stringify(samples, null, 2) + '\n');
        console.log('PASS', build, width, expected.length, 'days,', actual.flat().length, 'rows,', JSON.stringify(samples));
    } catch (error) {
        await page.screenshot({ path: path.join(evidence, build + '-' + width + '-failure.png') }).catch(() => {});
        console.error('History entry diagnostics', build, width, errors);
        throw error;
    } finally {
        await context.close();
    }
}

async function main() {
    fs.mkdirSync(evidence, { recursive: true });
    const server = standalone ? createStandaloneServer() : createAppServer({
        basePath: '/FocusTodo-Local/', ...(baseline && { root: path.resolve(baseline) }),
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + (standalone ? '/' : '/FocusTodo-Local/');
    const browser = await launch('chromium');
    try {
        await exercise(browser, url, false);
        if (!baseline && !profileReturn) await exercise(browser, url, true);
    } finally {
        await browser.close();
        server.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
