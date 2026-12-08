/* Independent origins, fresh browser contexts, and generated data only. */
const os = require('node:os');
const { assert, fs, path, root, evidence, launch, contextFor, collectFiles, assertNoLegacyRuntime } = require('./helpers.cjs');
const { exerciseStorageVersion } = require('./storage-version-browser.cjs');
const { createStandaloneServer } = require('../../scripts/standalone-server.cjs');
const { createRenderErrorServer } = require('./render-error-server.cjs');
const site = path.join(root, 'dist/standalone/site');
const results = [];
const ready = page => page.getByTestId('app-shell').waitFor();
const startupError = page => page.locator('#prototype-startup[data-state="error"]').waitFor();

async function run(browser, origin, url, name, body, options = {}) {
    const started = Date.now();
    const harness = await contextFor(browser, origin, options.context);
    try {
        await body(harness);
        if (!options.expectedErrors) assert.deepEqual(harness.errors, []);
        assert.deepEqual(harness.external, [], 'The candidate must not request remote runtime resources');
        await assertNoLegacyRuntime(harness.page, harness.requests);
        results.push({ name, passed: true, ms: Date.now() - started });
        console.log('PASS ' + name);
    } catch (error) {
        const diagnostic = await harness.page.evaluate(() => ({
            url: location.href, startup: document.querySelector('#prototype-startup')?.textContent,
            state: document.querySelector('#prototype-startup')?.getAttribute('data-state'),
            root: document.querySelector('#prototype-root')?.textContent?.slice(0, 1000)
        })).catch(() => null);
        results.push({ name, passed: false, error: error.stack, diagnostic, errors: harness.errors, failedRequests: harness.failed });
        await harness.page.screenshot({ path: path.join(evidence, 'standalone-failure-' + results.length + '.png'), timeout: 2000 }).catch(() => {});
        console.error('FAIL ' + name + ': ' + error.stack);
    } finally { await harness.context.close(); }
}

async function testDevelopmentPreview(browser) {
    const { createServer } = await import('vite');
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'FocusTodo preview deps '));
    const originalNodeEnv = process.env.NODE_ENV;
    let vite;
    try {
        // A preceding Vite build leaves production mode in the process.
        process.env.NODE_ENV = 'production';
        vite = await createServer({
            configFile: path.join(root, 'vite.standalone.config.mjs'),
            cacheDir,
            server: { host: '127.0.0.1', port: 0, strictPort: true },
        });
        await vite.listen();
        const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
        await run(browser, origin, origin + '/', 'chromium: Vite development preview loads the startup icon and enters the workspace', async ({ page }) => {
            assert.equal(vite.config.isProduction, false, 'HMR must use the development React runtime after a production build');
            await page.goto(origin, { waitUntil: 'domcontentloaded' });
            await ready(page);
            assert.equal(await page.locator('#prototype-startup').getAttribute('data-state'), 'ready');
            const icon = await page.locator('#prototype-brand').evaluate(image => ({ url: image.currentSrc, width: image.naturalWidth }));
            assert.equal(icon.width, 30);
            assert(new URL(icon.url).pathname.startsWith('/@fs/'));
            const response = await page.request.get(icon.url);
            assert.equal(response.status(), 200);
            assert((await response.body()).equals(fs.readFileSync(path.join(root, 'public/img/focus-app_30.png'))));
            const faviconUrl = await page.locator('link[rel=icon]').evaluate(link => link.href);
            assert(new URL(faviconUrl).pathname.startsWith('/@fs/'));
            const favicon = await page.request.get(faviconUrl);
            assert.equal(favicon.status(), 200);
            assert((await favicon.body()).equals(fs.readFileSync(path.join(root, 'public/focus-app.ico'))));
            await page.locator('[data-view=settings]').click();
            await page.getByRole('button', { name: '通用', exact: true }).click();
            const addOnTop = page.getByRole('checkbox', { name: '新任务添加至其他任务上方', exact: true });
            assert(await addOnTop.isChecked());
            await addOnTop.uncheck();
            await page.waitForFunction(() => localStorage.getItem('FocusTodoStandalone.data.NewTskOnTop') === 'false');
        });
        await run(browser, origin, origin + '/', 'chromium: preview errors use the shared style and copy diagnostics', async ({ page }) => {
            await page.route('**/__prototype/session.json', route => route.fulfill({ status: 404, body: '' }));
            await page.goto(origin, { waitUntil: 'domcontentloaded' });
            await startupError(page);
            const details = page.locator('#prototype-details');
            const report = await details.textContent();
            assert.match(report, /IsolationError: The preview session endpoint returned HTTP 404/);
            const style = await details.evaluate(field => ({
                font: getComputedStyle(field).fontFamily,
                scrollbar: getComputedStyle(field).scrollbarWidth,
                wrapping: getComputedStyle(field).whiteSpace,
            }));
            assert.match(style.font, /Noto Sans SC/);
            assert.equal(style.scrollbar, 'thin');
            assert.equal(style.wrapping, 'pre-wrap');
            const tile = page.locator('#prototype-diagnostics .recovery-heading img');
            assert(await tile.isVisible());
            assert.equal(await tile.evaluate(img => img.src), await page.locator('#prototype-brand').evaluate(img => img.src));
            await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
                writeText: async text => { window.testCopiedDetails = text; }
            } }));
            await page.locator('#prototype-copy').click();
            assert.equal(await page.evaluate(() => window.testCopiedDetails), report);
            await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
            await page.locator('#prototype-copy').click();
            assert.equal(await page.evaluate(() => getSelection().toString()), report);
        });
    } finally {
        try { await vite?.close(); }
        finally {
            if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = originalNodeEnv;
            fs.rmSync(cacheDir, { recursive: true, force: true });
        }
    }
}

async function main() {
    fs.mkdirSync(evidence, { recursive: true });
    const files = collectFiles(site);
    assert(files.includes('index.html'));
    assert(!files.some(name => name.endsWith('.map')), 'Production maps belong outside the served candidate');
    const html = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
    const scriptPolicy = /; script-src ([^;]+)/.exec(html)?.[1];
    assert.match(scriptPolicy, /^'self'(?: 'sha256-[A-Za-z0-9+/]{43}='){2}$/);
    const criticalJS = /<script\b[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];
    const criticalCSS = /<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/.exec(html)?.[1];
    assert(criticalJS && criticalCSS, 'A built module entry and stylesheet are required for startup-failure tests');
    const versions = {};
    const engines = process.env.FOCUS_STANDALONE_ENGINES ? process.env.FOCUS_STANDALONE_ENGINES.split(',').map(value => value.trim()).filter(Boolean) : ['chromium', 'firefox', 'webkit'];
    assert(engines.length && engines.every(engine => ['chromium', 'firefox', 'webkit'].includes(engine)), 'FOCUS_STANDALONE_ENGINES must name chromium, firefox and/or webkit');
    const renderServer = await createRenderErrorServer();
    await new Promise(resolve => renderServer.listen(0, '127.0.0.1', resolve));
    const renderOrigin = 'http://127.0.0.1:' + renderServer.address().port;
    try {
        for (const engine of engines) {
            const browser = await launch(engine);
            versions[engine] = browser.version();
            try {
                if (engine === 'chromium') await testDevelopmentPreview(browser);
                for (const basePath of ['/', '/FocusTodo-Local/']) {
                    const server = createStandaloneServer({ root: site, basePath });
                    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
                    const origin = 'http://127.0.0.1:' + server.address().port;
                    const url = origin + basePath;
                    try {
                        if (basePath === '/') await exerciseStorageVersion(browser, origin, url, 'FocusTodoStandalone.PomodoroDB6', 'standalone');
                        for (const locale of ['zh-CN', 'en']) {
                            const motion = locale === 'en' ? 'reduce' : 'no-preference';
                            await run(browser, origin, url, `${engine} ${basePath} ${locale}: cold start without external network`, async ({ page, requests }) => {
                                await page.addInitScript(() => {
                                    window.workspaceEntrances = 0;
                                    const animate = Element.prototype.animate;
                                    Element.prototype.animate = function(...args) {
                                        if (this.id === 'prototype-root') window.workspaceEntrances++;
                                        return animate.apply(this, args);
                                    };
                                });
                                await page.goto(url, { waitUntil: 'domcontentloaded' });
                                await ready(page);
                                await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
                                assert(await page.locator('.workspace-add-task input').isVisible()); assert.equal(await page.getByTestId('task-row').count(),0);
                                assert.equal(await page.locator('html').getAttribute('lang'), locale);
                                assert.equal(await page.locator('#prototype-startup').isVisible(), false);
                                assert.equal(await page.evaluate(() => window.workspaceEntrances), motion === 'reduce' ? 0 : 1);
                                assert.equal(await page.locator('#prototype-progress').evaluate(e => e.value), 8);
                                const icon = await page.locator('link[rel=icon]').getAttribute('href');
                                assert.match(icon, /^\.\/assets\/focus-app-.*\.ico$/);
                                assert.equal(await page.locator('#prototype-brand').evaluate(e => e.naturalWidth), 30);
                                if (await page.evaluate(() => typeof OfflineAudioContext === 'function')) {
                                    assert(!requests.some(request => request.includes('VolumeTip')), 'Embedded WAV must never request a media URL');
                                }
                                assert(!requests.some(request => !new URL(request).pathname.startsWith(basePath)), 'Relative resources remain within the mounted project path');
                                const databases = await page.evaluate(() => indexedDB.databases());
                                assert.deepEqual(databases.map(database => [database.name, database.version]).sort(), [
                                    ['FocusTodoStandalone.PomodoroDB6', 3], ['FocusTodoStandalone.PomodoroDB6-maintenance-lock', 1]
                                ], 'Core services open only their isolated schema and ownership databases');
                                assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => !key.startsWith('FocusTodoStandalone.'))), false);
                                await page.screenshot({ path: path.join(evidence, `standalone-${engine}-${locale}-${basePath === '/' ? 'root' : 'subpath'}.png`) });
                            }, { context: { locale, reducedMotion: motion } });
                        }

                        if (basePath !== '/') continue;
                        await run(browser, origin, url, engine + ': persisted page lifecycle keeps the restored preview interactive', async ({ page }) => {
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await ready(page);
                            await page.evaluate(() => {
                                dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                                dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
                            });
                            assert(await page.getByTestId('app-shell').isVisible());
                            await page.locator('[data-view="settings"]').click();
                            await page.locator('.legacy-settings>nav>button').filter({hasText:/^(通用|General)$/}).click(); await page.getByTestId('prototype-language').selectOption('en');
                            await page.waitForFunction(() => document.documentElement.lang === 'en');
                            assert.equal(await page.evaluate(() => localStorage.getItem('FocusTodoStandalone.data.FocusTodo.language')), 'en');
                        });
                        await run(browser, origin, url, engine + ': language, theme, keyboard navigation and reload continuity', async ({ page }) => {
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await ready(page);
                            await page.locator('[data-view="settings"]').focus();
                            await page.keyboard.press('Enter');
                            assert.equal(await page.locator('[data-view="settings"]').getAttribute('aria-current'), 'page');
                            await page.locator('.legacy-settings>nav>button').filter({hasText:/^(通用|General)$/}).click(); await page.getByTestId('prototype-language').selectOption('en');
                            await page.waitForFunction(() => document.documentElement.lang === 'en');
                            if(!await page.getByTestId('prototype-theme').isVisible())await page.getByRole('button',{name:/^(Appearance|外观)$/}).click(); await page.getByTestId('prototype-theme').selectOption('dark');
                            await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
                            const darkColor = await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor);
                            await page.getByTestId('prototype-theme').selectOption('light');
                            await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
                            const lightColor = await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor);
                            assert.notEqual(darkColor, lightColor);
                            await page.getByTestId('prototype-theme').selectOption('dark');
                            // C settings commit asynchronously; reload only after the committed snapshot is visible.
                            await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !document.querySelector('[data-testid="prototype-theme"]').disabled);
                            await page.reload({ waitUntil: 'domcontentloaded' });
                            await ready(page);
                            await page.waitForFunction(() => document.documentElement.lang === 'en' && document.documentElement.dataset.theme === 'dark');
                            assert(await page.locator('.workspace-add-task input').isVisible()); assert.equal(await page.getByTestId('task-row').count(),0);
                            assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => !key.startsWith('FocusTodoStandalone.data.')).sort()), []);
                            await page.screenshot({ path: path.join(evidence, 'standalone-' + engine + '-dark.png') });
                        });
                        await run(browser, origin, url, engine + ': narrow viewport preserves original 1000px desktop canvas', async ({ page }) => {
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await ready(page);
                            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === 1000), true);
                            await page.setViewportSize({width:1280,height:812}); await page.locator('[data-view="settings"]').click();
                            await page.locator('.legacy-settings>nav>button').filter({hasText:/^(通用|General)$/}).click(); await page.getByTestId('prototype-language').selectOption('en');
                            assert(await page.getByTestId('prototype-language').isVisible());
                            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === 1280), true);
                            await page.screenshot({ path: path.join(evidence, 'standalone-' + engine + '-narrow.png') });
                        }, { context: { viewport: { width: 375, height: 812 } } });
                        for (const [step, resource] of [
                            ['fonts', /NotoSansSC-Regular[^/]*\.ttf/],
                            ['icons', /header-setting-[^/]*\.png/],
                            ['sounds', /alm_Timer-[^/]*\.mp3/],
                        ]) {
                            await run(browser, origin, url, engine + ': required ' + step + ' wait, fail and retry', async ({ page }) => {
                                let release;
                                const hold = new Promise(resolve => release = resolve);
                                let seen;
                                const requested = new Promise(resolve => seen = resolve);
                                let fail = true;
                                await page.route(resource, async route => {
                                    if (!fail) return route.continue();
                                    seen();
                                    await hold;
                                    await route.abort();
                                });
                                try {
                                    await page.goto(url, { waitUntil: 'domcontentloaded' });
                                    await requested;
                                    await page.waitForFunction(() => document.querySelector('#prototype-progress').value >= 3, null, { polling: 50 });
                                    assert.equal(await page.locator('#prototype-startup').getAttribute('data-state'), 'loading');
                                    assert.equal(await page.getByTestId('app-shell').count(), 0);
                                    assert(await page.locator('#prototype-progress').evaluate(e => e.value < e.max));
                                    if (step === 'sounds') await page.screenshot({ path: path.join(evidence, 'startup-loading-' + engine + '.png') });
                                    release();
                                    await startupError(page);
                                    assert.equal(await page.locator('#prototype-startup').getAttribute('data-failed-step'), step);
                                    assert(await page.locator('#prototype-retry').isVisible());
                                    fail = false;
                                    await page.locator('#prototype-retry').click();
                                    await ready(page);
                                } finally { release(); }
                            });
                        }
                        await run(browser, origin, url, engine + ': a hung startup expires and cannot reveal a late workspace', async ({ page }) => {
                            let release;
                            const hold = new Promise(resolve => release = resolve);
                            await page.clock.install();
                            await page.route('**/__prototype/session.json', async route => {
                                await hold;
                                await route.continue().catch(() => {});
                            });
                            try {
                                await page.goto(url, { waitUntil: 'domcontentloaded' });
                                await page.clock.fastForward(20001);
                                await startupError(page);
                                assert.equal(await page.locator('#prototype-startup').getAttribute('data-failed-step'), 'timeout');
                                assert.equal(await page.getByTestId('app-shell').count(), 0);
                                release();
                                await page.locator('#prototype-retry').click();
                                await ready(page);
                            } finally { release(); }
                        });
                        await run(browser, origin, url, engine + ': starts on the same origin without importing or changing legacy settings', async ({ page, requests }) => {
                            await page.addInitScript(() => {
                                localStorage.setItem('FocusTodo.language', 'en');
                                localStorage.setItem('NewTskOnTop', 'false');
                            });
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await ready(page);
                            assert.equal(new URL(page.url()).origin, origin);
                            assert(!requests.some(request => /\/Complete(?:-[^/]+)?\.m4a(?:[?#]|$)/.test(request)));
                            await page.locator('[data-view=settings]').click();
                            await page.getByRole('button', { name: '通用', exact: true }).click();
                            const addOnTop = page.getByRole('checkbox', { name: '新任务添加至其他任务上方', exact: true });
                            assert(await addOnTop.isChecked());
                            await addOnTop.uncheck();
                            await page.waitForFunction(() => localStorage.getItem('FocusTodoStandalone.data.NewTskOnTop') === 'false');
                            await addOnTop.check();
                            await page.waitForFunction(() => localStorage.getItem('FocusTodoStandalone.data.NewTskOnTop') === 'true');
                            assert.equal(await page.evaluate(() => localStorage.getItem('NewTskOnTop')), 'false');
                        });
                        await run(browser, origin, url, engine + ': legacy IndexedDB stays unopened and unchanged while preview starts', async ({ page }) => {
                            // Seed from the same temporary origin before loading any candidate scripts.
                            await page.goto(origin + '/__prototype/session.json');
                            await page.evaluate(() => new Promise((resolve, reject) => {
                                const request = indexedDB.open('PomodoroDB6', 3);
                                request.onupgradeneeded = () => request.result.createObjectStore('sentinel');
                                request.onerror = () => reject(request.error);
                                request.onsuccess = () => {
                                    const db = request.result;
                                    const transaction = db.transaction('sentinel', 'readwrite');
                                    transaction.objectStore('sentinel').put('preserve', 'test');
                                    transaction.oncomplete = () => { db.close(); resolve(); };
                                    transaction.onerror = () => reject(transaction.error);
                                };
                            }));
                            await page.addInitScript(() => {
                                const open = indexedDB.open.bind(indexedDB);
                                window.openedDatabases = [];
                                indexedDB.open = (name, version) => {
                                    window.openedDatabases.push(name);
                                    return open(name, version);
                                };
                            });
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await ready(page);
                            const opened = await page.evaluate(() => window.openedDatabases);
                            assert(opened.includes('FocusTodoStandalone.PomodoroDB6'));
                            assert(opened.every(name => ['FocusTodoStandalone.PomodoroDB6', 'FocusTodoStandalone.PomodoroDB6-maintenance-lock'].includes(name)));
                            assert.equal(await page.evaluate(() => new Promise((resolve, reject) => {
                                const request = indexedDB.open('PomodoroDB6', 3);
                                request.onerror = () => reject(request.error);
                                request.onsuccess = () => {
                                    const db = request.result;
                                    const transaction = db.transaction('sentinel', 'readonly');
                                    const read = transaction.objectStore('sentinel').get('test');
                                    read.onsuccess = () => resolve(read.result);
                                    transaction.oncomplete = () => db.close();
                                };
                            })), 'preserve');
                        });
                        await run(browser, origin, url, engine + ': incompatible preview IndexedDB is protected', async ({ page }) => {
                            await page.goto(origin + '/__prototype/session.json');
                            await page.evaluate(() => new Promise((resolve, reject) => {
                                const request = indexedDB.open('FocusTodoStandalone.PomodoroDB6', 4);
                                request.onsuccess = () => { request.result.close(); resolve(); };
                                request.onerror = () => reject(request.error);
                            }));
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await startupError(page);
                            assert.match(await page.locator('#prototype-details').textContent(), /incompatible schema version/);
                            assert.equal(await page.getByTestId('app-shell').count(), 0);
                        });
                        await run(browser, origin, url, engine + ': missing session attestation blocks an ordinary static origin', async ({ page }) => {
                            await page.route('**/__prototype/session.json', route => route.fulfill({ status: 404, body: 'not a prototype origin' }));
                            await page.goto(url, { waitUntil: 'domcontentloaded' });
                            await startupError(page);
                            assert.equal(await page.getByTestId('app-shell').count(), 0);
                        });
                        for (const [kind, resource] of [['module', criticalJS], ['stylesheet', criticalCSS]]) {
                            await run(browser, origin, url, `${engine}: failed ${kind} exposes recovery; reload succeeds`, async ({ page }) => {
                                let fail = true;
                                await page.route(new URL(resource, url).href, route => fail ? route.abort() : route.continue());
                                await page.goto(url, { waitUntil: 'domcontentloaded' });
                                await startupError(page);
                                assert(await page.locator('#prototype-retry').isVisible());
                                assert((await page.locator('#prototype-details').textContent()).includes(new URL(resource, url).pathname));
                                assert.equal(await page.getByTestId('app-shell').count(), 0);
                                fail = false;
                                await page.locator('#prototype-retry').click();
                                await ready(page);
                            }, { expectedErrors: true });
                        }
                    } finally { await new Promise(resolve => server.close(resolve)); }
                }
                await run(browser, renderOrigin, renderOrigin + '/', engine + ': React render boundary exposes retry and recovers', async ({ page }) => {
                    await page.goto(renderOrigin + '/', { waitUntil: 'domcontentloaded' });
                    await page.getByTestId('error-boundary').waitFor();
                    assert(!/preview|预览/i.test(await page.getByTestId('error-boundary').innerText()), 'Production recovery wording must not describe an unfinished preview');
                    assert.match(await page.getByLabel('Error details').textContent(), /Synthetic component render failure/);
                    assert(await page.getByRole('button', { name: 'Copy details' }).isVisible());
                    await page.getByRole('button', { name: 'Reload FocusTodo' }).click();
                    await page.getByTestId('boundary-recovered').waitFor();
                    assert.equal(await page.getByTestId('error-boundary').count(), 0);
                }, { expectedErrors: true });
            } finally { await browser.close(); }
        }
    } finally {
        await new Promise(resolve => renderServer.close(resolve));
        fs.writeFileSync(path.join(evidence, 'standalone-results.json'), JSON.stringify({
            method: 'Temporary loopback origins and fresh contexts; only external networking is blocked. No service-worker or first-visit Internet-origin offline guarantee. WebKit automation is not real Safari.',
            engines, versions, results
        }, null, 2) + '\n');
    }
    if (results.some(result => !result.passed)) throw new Error('Standalone acceptance failed; see standalone-results.json');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
