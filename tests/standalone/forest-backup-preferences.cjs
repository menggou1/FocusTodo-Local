const { assert, fs, path, evidence, contextFor, downloadCompatibility } = require('./helpers.cjs');
const { gzipSync } = require('node:zlib');

const v3Export = 'Download encrypted V3 backup';
const v3Inspect = 'Inspect encrypted V3 backup';
const forest = page => page.getByTestId('forest-page');
const scene = page => forest(page).getByRole('combobox', { name: 'Forest background' });
const stage = page => forest(page).getByRole('combobox', { name: 'Background stage' });
const taskOrder = page => page.getByRole('checkbox', { name: 'Add new tasks above other tasks' });
const openForest = page => page.locator('[data-view=forest]').click();
const waitReady = page => page.getByTestId('app-shell').waitFor();

async function closePage(page, panel) {
    await page.getByTestId('close-page').click();
    await panel.waitFor({ state: 'detached' });
}

async function setScene(page, id, mode) {
    await openForest(page);
    await scene(page).selectOption(id);
    await page.waitForFunction(id => localStorage.getItem('ForestScene') === id, id === 'meadow' ? null : id);
    await stage(page).selectOption(mode);
    await page.waitForFunction(mode => localStorage.getItem('ForestStage') === mode, mode === 'auto' ? null : mode);
    await closePage(page, forest(page));
}

async function download(page, button) {
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
    return fs.readFileSync(await file.path());
}

async function exportBackup(page, format, { profile, phrase }) {
    await profile(page);
    if (format === 'v3') {
        await page.getByRole('button', { name: v3Export, exact: true }).click();
        const dialog = page.getByRole('dialog', { name: v3Export, exact: true });
        await dialog.getByLabel('Backup passphrase', { exact: true }).fill(phrase);
        await dialog.getByLabel('Confirm passphrase', { exact: true }).fill(phrase);
        const bytes = await download(page, dialog.getByRole('button', { name: 'Encrypt and download', exact: true }));
        assert.equal(bytes.subarray(0, 8).toString(), 'FTBACKUP');
        return bytes;
    }
    // Legacy import also accepts historical V2s containing preferences that
    // the new, explicitly lossy compatibility export deliberately omits.
    const legacy = JSON.parse(await downloadCompatibility(page));
    for (const key of ['ForestScene', 'ForestStage']) {
        const value = await page.evaluate(key => localStorage.getItem(key), key);
        if (value !== null) legacy.localStorage[key] = value;
    }
    return Buffer.from(JSON.stringify(legacy));
}

async function importBackup(page, format, bytes, { profile, phrase }) {
    await profile(page);
    let dialog, replace, choose, name;
    if (format === 'v3') {
        await page.getByRole('button', { name: v3Inspect, exact: true }).click();
        dialog = page.getByRole('dialog', { name: v3Inspect, exact: true });
        choose = dialog.getByRole('button', { name: 'Choose V3 file', exact: true });
        replace = dialog.getByRole('button', { name: 'Replace data and restore V3', exact: true });
        name = 'forest.ftbackup';
    } else {
        dialog = page.locator('.legacy-backup-restore');
        choose = page.getByRole('button', { name: 'Import data', exact: true });
        replace = dialog.locator('footer button.primary');
        name = format === 'v1' ? 'forest.json' : 'forest.json.gz';
    }
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.click()]);
    await chooser.setFiles({ name, mimeType: 'application/octet-stream', buffer: bytes });
    if (format === 'v3') {
        await dialog.getByLabel('Backup passphrase', { exact: true }).fill(phrase);
        await dialog.getByRole('button', { name: 'Unlock and inspect', exact: true }).click();
        await dialog.getByRole('region', { name: 'Unlocked backup summary' }).waitFor();
    }
    const safetyBackup = await download(page, replace);
    const previous = JSON.parse(safetyBackup.toString('utf8'));
    assert.equal(previous.localStorage.ForestScene, 'rainforest-valley');
    assert.equal(previous.localStorage.ForestStage, '4');
    await page.locator('.legacy-task-delete button.primary').click();
    await dialog.waitFor({ state: 'detached' });
}

async function assertPicture(page, id, step) {
    const stem = 'forest-scene-' + id + '-' + step + '-';
    const extension = id === 'meadow' ? '.jpg' : '.webp';
    const panel = forest(page).locator('.domain-forest-scene');
    await page.waitForFunction(({ stem, extension }) => {
        const scene = document.querySelector('.domain-forest-scene');
        const url = getComputedStyle(scene).backgroundImage;
        return url.includes(stem) && url.includes(extension);
    }, { stem, extension });
    const url = await panel.evaluate(element => getComputedStyle(element).backgroundImage.slice(5, -2));
    const image = await page.request.get(url);
    assert.equal(image.status(), 200);
    if (id === 'meadow') {
        assert.match(image.headers()['content-type'], /^image\/jpeg/);
        assert.deepEqual(await image.body(), fs.readFileSync(path.join(__dirname, '../../public/img/forest-scene-meadow-' + step + '.jpg')));
    }
    assert.equal(await panel.getAttribute('data-stage'), String(step));
}

async function assertMeadowLevels(page) {
    // Seed synthetic balances for all four level bands, leaving preferences to the UI.
    for (const [balance, level, step] of [[0, 0, 1], [1600, 3, 2], [4900, 6, 3], [15100, 9, 4]]) {
        await page.evaluate(balance => {
            const key = 'FocusTodo.forestState';
            const ledger = JSON.parse(localStorage.getItem(key));
            ledger.fields.Sunlight = String(balance);
            ledger.lifetime = balance;
            localStorage.setItem(key, JSON.stringify(ledger));
        }, balance);
        await page.reload();
        await waitReady(page);
        await openForest(page);
        assert.equal(await stage(page).inputValue(), 'auto');
        const rank = forest(page).locator('.legacy-forest-level-top strong');
        const tree = forest(page).locator('.domain-tree');
        await rank.getByText('LV.' + level, { exact: true }).waitFor();
        const treeBefore = await tree.evaluate(element => [element.src, element.style.width, element.style.bottom]);
        await assertPicture(page, 'meadow', step);

        const fixed = step === 1 ? '4' : '1';
        await stage(page).selectOption(fixed);
        await page.waitForFunction(fixed => localStorage.getItem('ForestStage') === fixed, fixed);
        await assertPicture(page, 'meadow', fixed);
        assert.equal(await rank.innerText(), 'LV.' + level);
        assert.deepEqual(await tree.evaluate(element => [element.src, element.style.width, element.style.bottom]), treeBefore);
        await stage(page).selectOption('auto');
        await page.waitForFunction(() => localStorage.getItem('ForestStage') === null);
        await assertPicture(page, 'meadow', step);
    }
    console.log('PASS production meadow automatic JPG stages at LV.0/3/6/9; fixed mode preserves tree and rank');
}

async function forestBackupPreferences(browser, origin, url, helpers) {
    const cases = [
        { label: 'v3-non-default-auto', format: 'v3', id: 'creek-dusk', mode: 'auto', explicitFalse: true },
        { label: 'v3-meadow-fixed', format: 'v3', id: 'meadow', mode: '2', explicitFalse: true },
        { label: 'v3-missing-preferences', format: 'v3', id: 'meadow', mode: 'auto', explicitFalse: false },
        { label: 'v2-gzip-non-default-fixed', format: 'v2', id: 'snowy-foothills', mode: '3', explicitFalse: true },
        { label: 'v1-json-missing-preferences', format: 'v1', id: 'meadow', mode: 'auto', explicitFalse: false },
    ];
    for (const { label, format, id, mode, explicitFalse } of cases) {
        const source = await contextFor(browser, origin, { locale: 'en', colorScheme: 'light' });
        const target = await contextFor(browser, origin, { locale: 'en', colorScheme: 'dark', viewport: { width: 375, height: 720 } });
        try {
            for (const { page } of [source, target]) {
                await page.clock.setFixedTime(helpers.clock);
                await page.goto(url);
                await waitReady(page);
                await page.waitForFunction(() => !!localStorage.getItem('FocusTodo.forestState'));
            }
            await setScene(source.page, id, mode);
            await helpers.profile(source.page);
            await source.page.locator('[data-settings-tab=general]').click();
            if (explicitFalse) {
                await taskOrder(source.page).uncheck();
                await source.page.waitForFunction(() => localStorage.getItem('NewTskOnTop') === 'false');
            }
            const expected = [id === 'meadow' ? null : id, mode === 'auto' ? null : mode, explicitFalse ? 'false' : null];
            const preferences = () => ['ForestScene', 'ForestStage', 'NewTskOnTop'].map(key => localStorage.getItem(key));
            assert.deepEqual(await source.page.evaluate(preferences), expected);
            await closePage(source.page, source.page.getByTestId('settings-page'));
            let archive = await exportBackup(source.page, format, helpers);
            if (format === 'v1') {
                // Recreate the supported V1 shape from the application's export.
                const { meta, localStorage, indexedDB } = JSON.parse(archive.toString('utf8'));
                assert.equal(meta.exportVersion, 2);
                archive = Buffer.from(JSON.stringify({ meta: { app: meta.app, exportVersion: 1 }, localStorage, indexedDB }));
            }
            if (format === 'v2') archive = gzipSync(archive);
            await setScene(target.page, 'rainforest-valley', '4');
            await helpers.profile(target.page);
            await target.page.locator('[data-settings-tab=general]').click();
            if (!explicitFalse) {
                await taskOrder(target.page).uncheck();
                await target.page.waitForFunction(() => localStorage.getItem('NewTskOnTop') === 'false');
            }
            await closePage(target.page, target.page.getByTestId('settings-page'));
            await importBackup(target.page, format, archive, helpers);
            await target.page.reload();
            await waitReady(target.page);
            assert.deepEqual(await target.page.evaluate(preferences), expected);
            await helpers.profile(target.page);
            await target.page.locator('[data-settings-tab=general]').click();
            assert.equal(await taskOrder(target.page).isChecked(), !explicitFalse);
            await closePage(target.page, target.page.getByTestId('settings-page'));
            await openForest(target.page);
            assert.equal(await scene(target.page).inputValue(), id);
            assert.equal(await stage(target.page).inputValue(), mode);
            await assertPicture(target.page, id, mode === 'auto' ? 1 : Number(mode));
            await target.page.screenshot({ path: path.join(evidence, label + '.png') });
            if (label === 'v3-missing-preferences') await assertMeadowLevels(target.page);
            for (const side of [source, target]) {
                assert.deepEqual(side.errors, []);
                assert.deepEqual(side.external, []);
                assert(!side.requests.some(url => /forest-bg-.*\.jpg/.test(url)));
            }
            console.log('PASS production forest backup preferences: ' + label);
        } finally {
            await source.context.close();
            await target.context.close();
        }
    }
}

module.exports = { forestBackupPreferences };
