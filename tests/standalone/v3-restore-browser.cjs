const {createHash}=require('node:crypto');
const {v3ExportAcceptance}=require('./v3-export-browser.cjs');
const {forestUI}=require('./forest-ui.cjs');
const {logicalSettings,seedSettingsFixture,seedForestFixture,readV3Archive,readV3Download,  assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { forestBackupPreferences } = require('./forest-backup-preferences.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');

const clock = new Date('2026-12-04T12:00:00Z');
const title = 'Inspect V3 backup';
const ready = page => page.getByTestId('app-shell').waitFor();
async function profile(page) {
    await page.locator('[data-view=settings]').click();
    await page.locator('[data-settings-tab=account]').click();
}
async function read(page) {
    const result=await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('PomodoroDB6',4);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const names = ['Task', 'Subtask', 'Pomodoro', 'TimerSession', 'LocalMeta'];
        const tx = db.transaction(names);
        try {
            const entries = await Promise.all(names.map(name => new Promise((resolve, reject) => {
                const request = tx.objectStore(name).getAll();
                request.onsuccess = () => resolve([name, request.result]);
                request.onerror = () => reject(request.error);
            })));
            return { rows: Object.fromEntries(entries), settings: { ...localStorage } };
        } finally { db.close(); }
    });
    return {...result,settings:await logicalSettings(page)};
}


// Seed only a synthetic oversized local record. Return its measured length
// rather than transferring a 33 MiB row through the Playwright connection.
async function oversizedTask(page, action) {
    return page.evaluate(action=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('PomodoroDB6',4);
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result,tx=db.transaction('Task',action==='read'?'readonly':'readwrite');
            const store=tx.objectStore('Task'),id='synthetic-safety-over-limit';
            let length;
            if(action==='add')store.put({id,name:'Synthetic over-limit task',projectId:'id-task-tasks',state:-1,remark:'x'.repeat(33*1024*1024)});
            else if(action==='remove')store.delete(id);
            else {
                const row=store.get(id);row.onsuccess=()=>{length=row.result?.remark.length};
            }
            tx.oncomplete=()=>{db.close();resolve(length)};
            tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),action);
}
function recordFlags(bytes) {
    const flags=[];
    assert.equal(bytes[9],3);
    for(let offset=10;offset<bytes.length-32;offset+=44+bytes.readUInt32BE(offset+4))
        if(bytes[offset]>=16&&bytes[offset]<=24)flags.push(bytes[offset+1]);
    assert.equal(flags.length,9);
    return flags;
}
function legacyMarker2(payload) {
    const content=Buffer.concat([Buffer.from('FTBACKUP'),Buffer.from([3,2]),Buffer.from(JSON.stringify(payload))]);
    return Buffer.concat([content,createHash('sha256').update(content).digest()]);
}
async function failNextSafety(page,kind) {
    await page.evaluate(kind=>{
        const proto=kind==='checksum'?SubtleCrypto.prototype:HTMLAnchorElement.prototype;
        const method=kind==='checksum'?'digest':'click',original=proto[method];
        proto[method]=function(...args){
            if(kind==='click'&&!this.download.endsWith('.ftbackup'))return original.apply(this,args);
            proto[method]=original;
            throw new Error('Synthetic '+kind+' failure');
        };
    },kind);
}

(async () => {
    fs.mkdirSync(evidence, { recursive: true });
    const server = createAppServer({ basePath: '/FocusTodo-Local/' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port, url = origin + '/FocusTodo-Local/';
    const browser = await launch('chromium');
    const source = await contextFor(browser, origin, { locale: 'en', colorScheme: 'light', viewport: { width: 1280, height: 850 } });
    const target = await contextFor(browser, origin, { locale: 'en', colorScheme: 'dark', viewport: { width: 375, height: 720 } });
    try {
        const sender = source.page, recipient = target.page;
        for (const page of [sender, recipient]) {
            await page.clock.setFixedTime(clock);
            await page.goto(url);
            await ready(page);
            await page.waitForFunction(() => !!localStorage.getItem('FocusTodo.forestState'));
        }
        const sourceSettings=await sender.evaluate(async () => {
            function image(width, height, color) {
                const canvas = document.createElement('canvas');
                canvas.width = width; canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, width, height);
                return canvas.toDataURL();
            }
            const presets=JSON.stringify({ version: 1, items: [
                { id: 'synthetic-v3-preset', name: 'Synthetic work preset', categories: ['timer', 'sound'],
                    values: { workInterval: 2400, autoBreakEnabled: false, ringtoneVolume: 0 } },
            ] });
            const portrait=image(4,4,'red');
            localStorage.setItem('WorkInterval','2100');
            localStorage.setItem('cookie.NAME', btoa('Restored V3 profile'));
            const themes=JSON.stringify({ custom_synthetic: {
                dataUrl: image(10, 7, 'blue'), thumbnail: image(3, 2, 'blue'), originalDataUrl: image(30, 20, 'cyan')
            } });
            const db = await new Promise(resolve => {
                const request = indexedDB.open('PomodoroDB6',4);
                request.onsuccess = () => resolve(request.result);
            });
            const tx = db.transaction(['Task','Subtask','Pomodoro'],'readwrite');
            const now = Date.now();
            tx.objectStore('Task').put({ id: 'v3-task', projectId: 'id-task-tasks', state: 0, name: 'Synthetic linked task', creationDate: now });
            tx.objectStore('Subtask').put({ id: 'v3-child', taskId: 'v3-task', state: 0, name: 'Synthetic linked child', creationDate: now });
            tx.objectStore('Pomodoro').put({ id: 'v3-focus', taskId: 'v3-task', subtaskId: 'v3-child', state: 0, endDate: now - 86400000, interval: 60, pomodoroInterval: 60 });
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            db.close();
            const ledger = JSON.parse(localStorage.getItem('FocusTodo.forestState'));
            ledger.fields.Sunlight = '100';
            ledger.lifetime = Math.max(ledger.lifetime, 100);
            ledger.focus['id:v3-focus'] = 1;
            ledger.pending.push({ itemType: 0, id: 'v3-focus', date: now - 86400000, powerValue: 1 });
            return {original:image(9,6,'maroon'),portrait,presets,themes,ledger:JSON.stringify(ledger)};
        });
        await seedForestFixture(sender,'',sourceSettings.ledger);
        const {retainAvatarSource}=await import('../../standalone/services/avatar-source.mjs');
        const cropped=retainAvatarSource(sourceSettings.portrait,Buffer.from(sourceSettings.original.split(',')[1],'base64'));
        await seedSettingsFixture(sender,'',{Portrait:cropped,Theme:'custom_synthetic','lexible-active-custom-theme':'custom_synthetic','lexible-custom-themes':sourceSettings.themes,'FocusTodo.settingPresets':sourceSettings.presets});
        await sender.reload();
        await ready(sender);
        await sender.locator('[data-view=forest]').click();
        const senderForest=sender.getByTestId('forest-page');
        await senderForest.locator('.forest-capacity strong').waitFor();
        await forestUI(sender).drawer('Shop');
        const shop=senderForest.locator('aside[data-drawer=shop]');
        await shop.getByRole('button',{name:'Buy makeup card · 30 g',exact:true}).click();
        await shop.getByText('Available sunlight · 70 g',{exact:true}).waitFor();
        await shop.getByRole('button',{name:'Close',exact:true}).click();
        await shop.waitFor({state:'detached'});
        await senderForest.getByRole('region',{name:'Backpack'}).getByText('Makeup cards 1',{exact:true}).waitFor();
        await forestUI(sender).scene.selectOption('misty-cliffs');
        await sender.waitForFunction(() => localStorage.getItem('ForestScene') === 'misty-cliffs');
        await forestUI(sender).stagePreference.selectOption('3');
        await sender.waitForFunction(() => localStorage.getItem('ForestStage') === '3');
        await sender.getByTestId('close-page').click();
        await sender.getByTestId('forest-page').waitFor({state:'detached'});
        await profile(sender);
        const expected = await read(sender);
        await sender.getByTestId('data-export-menu').click();await sender.getByRole('button', { name: 'Download full V3 backup', exact: true }).click();
        const exporter = sender.getByRole('dialog', { name: 'Download full V3 backup', exact: true });


        assert.equal(await exporter.locator('input[type=password]').count(),0);
        await sender.screenshot({ path: path.join(evidence, 'v3-source-light-1280.png') });
        const [archive] = await Promise.all([
            sender.waitForEvent('download'), exporter.getByRole('button', { name: 'Download backup', exact: true }).click(),
        ]);
        const bytes = fs.readFileSync(await archive.path());
        assert.equal(bytes.subarray(0, 8).toString(), 'FTBACKUP');
        assert.equal(bytes[9],3);
        const payload=await readV3Archive(bytes);
        assert(payload.indexedDB.Task.some(row=>row.name==='Synthetic linked task'));
        const oldArchive=legacyMarker2(payload);
        assert.equal(oldArchive[9],2);

        const recipientSettings=await recipient.evaluate(()=>{
            const canvas=document.createElement('canvas');
            canvas.width=5;canvas.height=5;const ctx=canvas.getContext('2d');
            ctx.fillStyle='green';ctx.fillRect(0,0,5,5);
            const png=canvas.toDataURL();
            localStorage.setItem('WorkInterval','1800');
            localStorage.setItem('RtnVol','0');
            localStorage.setItem('NewTskOnTop','false');
            return {Portrait:png,Theme:'custom_recipient','lexible-active-custom-theme':'custom_recipient','lexible-custom-themes':JSON.stringify({custom_recipient:{dataUrl:png,thumbnail:png,originalDataUrl:png}})};
        });
        await seedSettingsFixture(recipient,'',recipientSettings);
        await recipient.reload();await ready(recipient);
        await recipient.locator('.workspace-add-task input').fill('Preserve until confirmation');
        await recipient.locator('.workspace-add-task input').press('Enter');
        await recipient.getByRole('button', { name: 'Preserve until confirmation', exact: true }).waitFor();
        await profile(recipient);
        const before = await read(recipient);
        const dialog = recipient.getByRole('dialog', { name: title, exact: true });
        const summary = dialog.getByRole('region', { name: 'Backup summary' });
        const confirm = recipient.locator('.legacy-task-delete');
        const restore = dialog.getByRole('button', { name: 'Replace data and restore V3', exact: true });
        recipient.on('filechooser', () => {});
        async function inspect(input=bytes) {
            await recipient.getByRole('button', { name: title, exact: true }).click();
            const [chooser] = await Promise.all([
                recipient.waitForEvent('filechooser'), dialog.getByRole('button', { name: 'Choose V3 file', exact: true }).click()
            ]);
            await chooser.setFiles({name:'fixture.ftbackup', mimeType:'application/octet-stream', buffer:input});

            await dialog.getByRole('button',{name:'Inspect file',exact:true}).click();
            await summary.getByRole('row',{name:'Background originals 1',exact:true}).waitFor();
            await summary.getByRole('row',{name:'Background thumbnails 1',exact:true}).waitFor();
            await summary.getByRole('row',{name:'Pending forest rewards 1',exact:true}).waitFor();
            await summary.getByRole('row',{name:'Setting presets 1',exact:true}).waitFor();
        }
        await inspect();
        await recipient.emulateMedia({colorScheme:'light'});
        await recipient.waitForFunction(() => document.documentElement.dataset.theme === 'light');
        await restore.scrollIntoViewIfNeeded();
        await recipient.screenshot({path:path.join(evidence,'v3-restore-light-375.png')});
        await recipient.emulateMedia({colorScheme:'dark'});
        await recipient.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        assert.deepEqual(await read(recipient), before);
        await dialog.getByRole('button',{name:'Close',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        assert.deepEqual(await read(recipient), before);

        // The existing marker 2 file remains fully restorable, not just recognizable.
        await inspect(oldArchive);
        await restore.scrollIntoViewIfNeeded();
        assert(await dialog.evaluate(el => el.getBoundingClientRect().width <= innerWidth && el.scrollWidth <= el.clientWidth + 1));
        await recipient.screenshot({path:path.join(evidence,'v3-restore-dark-375.png')});
        let failedDownloads=0;
        const countFailed=()=>failedDownloads++;
        const safetyError=dialog.locator('form').getByRole('alert');
        recipient.on('download',countFailed);
        for(const kind of ['checksum','click']){
            await failNextSafety(recipient,kind);
            await restore.click();
            await safetyError.getByText(
                'The safety backup failed. Your existing data was retained. Check the backup and retry.',
                {exact:true},
            ).waitFor();
            await recipient.waitForFunction(()=>!document.querySelector('.v3-backup-dialog footer button.primary')?.disabled);
            assert.equal(failedDownloads,0);
            assert.equal(await confirm.count(),0);
            assert.deepEqual(await read(recipient),before);
        }
        await oversizedTask(recipient,'add');
        await restore.click();
        await safetyError.getByText(
            'The current data exceeds the 32 MiB full safety backup limit. No data was replaced.',
            {exact:true},
        ).waitFor();
        await recipient.waitForFunction(()=>!document.querySelector('.v3-backup-dialog footer button.primary')?.disabled);
        assert.equal(failedDownloads,0);
        assert.equal(await confirm.count(),0);
        assert.equal(await oversizedTask(recipient,'read'),33*1024*1024);
        await recipient.screenshot({path:path.join(evidence,'safety-overwrite-size-375.png')});
        await oversizedTask(recipient,'remove');
        assert.deepEqual(await read(recipient),before);
        recipient.off('download',countFailed);
        async function confirmBackup(accept) {
            const [download] = await Promise.all([recipient.waitForEvent('download'), restore.click()]);
            assert.match(download.suggestedFilename(), /^FocusTodo-pre-import-backup-.*\.ftbackup$/);
            assert(recordFlags(fs.readFileSync(await download.path())).every(flag=>flag===2),'Pre-import records use gzip');
            await confirm.waitFor();
            await recipient.screenshot({path:path.join(evidence,'safety-overwrite-confirm-'+recipient.viewportSize().width+'.png')});
            const backup = await readV3Download(download);
            assert(backup.indexedDB.Task.some(row=>row.name==='Preserve until confirmation'));
            assert(!backup.indexedDB.Task.some(row=>row.id==='v3-task'));
            for(const key of ['Portrait','Theme','WorkInterval','RtnVol','NewTskOnTop','lexible-custom-themes','lexible-active-custom-theme'])
                assert.equal(backup.localStorage[key],before.settings[key],key);
            assert.deepEqual((await read(recipient)).rows.Task, before.rows.Task);
            await confirm.locator(accept ? 'button.primary' : 'button:not(.primary)').click();
            await confirm.waitFor({state:'detached'});
        }
        await recipient.setViewportSize({width:1280,height:850});
        await recipient.emulateMedia({colorScheme:'light'});
        await recipient.waitForFunction(()=>document.documentElement.dataset.theme==='light');
        await confirmBackup(false);
        await recipient.setViewportSize({width:375,height:720});
        await recipient.emulateMedia({colorScheme:'dark'});
        await recipient.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
        await restore.waitFor();
        await recipient.waitForFunction(() => !document.querySelector('.v3-backup-dialog footer button.primary')?.disabled);
        assert.deepEqual(await read(recipient), before);
        await recipient.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(value,...args) {
                if (this.name === 'ImageSettings' && value?.settings?.Theme?.value === 'custom_synthetic') {
                    IDBObjectStore.prototype.put = put;
                    throw new DOMException('Synthetic quota failure','QuotaExceededError');
                }
                return put.call(this,value,...args);
            };
        });
        await confirmBackup(true);
        await dialog.getByRole('alert').filter({hasText:'The previous data was restored.'}).waitFor();
        await recipient.waitForFunction(() => !document.querySelector('.v3-backup-dialog footer button.primary')?.disabled);
        assert.deepEqual(await read(recipient), before);
        await confirmBackup(true);
        await dialog.waitFor({state:'detached'});
        await recipient.locator('[data-settings-tab=account]').click();
        assert.equal(await recipient.getByTestId('settings-page').getByLabel('Name',{exact:true}).inputValue(),'Restored V3 profile');
        await recipient.reload();
        await ready(recipient);
        const restored = await read(recipient);
        assert.equal(JSON.parse(restored.settings['FocusTodo.forestState']).makeupCards,1);
        for (const table of ['Task','Subtask','Pomodoro']) assert.deepEqual(restored.rows[table], expected.rows[table]);
        for (const key of ['WorkInterval','FocusTodo.settingPresets','ForestScene','ForestStage','Portrait','cookie.NAME','Theme','lexible-active-custom-theme','lexible-custom-themes','FocusTodo.forestState']) {
            assert.equal(restored.settings[key], expected.settings[key], key);
        }

        await recipient.locator('[data-view=forest]').click();
        const restoredBag=recipient.getByRole('region',{name:'Backpack'});
        await restoredBag.getByText('Makeup cards 1',{exact:true}).waitFor();
        assert.equal(await forestUI(recipient).scene.inputValue(),'misty-cliffs');
        assert.equal(await forestUI(recipient).stagePreference.inputValue(),'3');
        assert(!restored.rows.LocalMeta.some(row=>['maintenance','settings-journal'].includes(row.id)));
        await recipient.getByTestId('close-page').click();
        await profile(recipient);
        const beforeDelete=await read(recipient);
        const reset=recipient.getByRole('dialog',{name:'Reset app data',exact:true});
        const deletion=reset.getByRole('button',{name:'Confirm deletion',exact:true});
        await recipient.getByRole('button',{name:'Delete data',exact:true}).click();
        await reset.waitFor();
        assert.equal(await reset.locator('footer .primary').isDisabled(),true);
        await recipient.screenshot({path:path.join(evidence,'v3-delete-dark-375.png')});

        let downloadCount=0;
        recipient.on('download',()=>downloadCount++);
        for(const kind of ['checksum','click']){
            await failNextSafety(recipient,kind);
            await deletion.press('Enter');
            await reset.getByRole('alert').filter({hasText:'Deletion did not complete'}).waitFor();
            await recipient.waitForFunction(()=>!document.querySelector('.legacy-backup-reset footer .primary')?.disabled);
            assert.equal(downloadCount,0);
            assert.equal(await confirm.count(),0);
            assert.deepEqual(await read(recipient),beforeDelete);
        }

        await oversizedTask(recipient,'add');
        await deletion.press('Enter');
        await reset.getByRole('alert').getByText(/32 MiB/).waitFor();
        await recipient.waitForFunction(()=>!document.querySelector('.legacy-backup-reset footer .primary')?.disabled);
        assert.equal(downloadCount,0);
        assert.equal(await confirm.count(),0);
        assert.equal(await oversizedTask(recipient,'read'),33*1024*1024);
        await recipient.screenshot({path:path.join(evidence,'safety-reset-size-375.png')});
        await oversizedTask(recipient,'remove');
        assert.deepEqual(await read(recipient),beforeDelete);
        async function deleteWithBackup(accept, fallback=false) {
            const [download] = await Promise.all([recipient.waitForEvent('download'), deletion.press('Enter')]);
            assert.match(download.suggestedFilename(), /^FocusTodo-pre-reset-backup-.*\.ftbackup$/);
            const file=fs.readFileSync(await download.path());
            assert(recordFlags(file).every(flag=>flag===(fallback?0:2)));
            const backup=await readV3Archive(file);
            for(const table of ['Task','Subtask','Pomodoro'])assert.deepEqual(backup.indexedDB[table],beforeDelete.rows[table]);
            for(const key of ['Portrait','WorkInterval','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.settingPresets','FocusTodo.forestState'])
                assert.equal(backup.localStorage[key],beforeDelete.settings[key],key);
            await confirm.waitFor();
            if(fallback)await confirm.getByText(/Gzip is unavailable/).waitFor();
            await recipient.screenshot({path:path.join(evidence,'safety-reset-'+(fallback?'fallback':'gzip')+'-375.png')});
            assert.deepEqual(await read(recipient).then(value=>value.rows.Task),beforeDelete.rows.Task);
            await confirm.locator(accept?'button.primary':'button:not(.primary)').click();
            await confirm.waitFor({state:'detached'});
            return file;
        }
        await deleteWithBackup(false);
        assert.deepEqual(await read(recipient),beforeDelete);
        await recipient.evaluate(()=>{window.DecompressionStream=undefined});
        const deletionBackup=await deleteWithBackup(true,true);
        await reset.waitFor({state:'detached'});
        await recipient.reload();await ready(recipient);
        assert.equal((await read(recipient)).rows.Task.length,0);
        await profile(recipient);
        await inspect(deletionBackup);
        await recipient.evaluate(()=>{window.CompressionStream=undefined;window.DecompressionStream=undefined});
        const [preRestore]=await Promise.all([recipient.waitForEvent('download'),restore.click()]);
        assert.match(preRestore.suggestedFilename(),/^FocusTodo-pre-import-backup-.*\.ftbackup$/);
        assert(recordFlags(fs.readFileSync(await preRestore.path())).every(flag=>flag===0));
        await confirm.getByText(/Gzip is unavailable/).waitFor();
        await recipient.screenshot({path:path.join(evidence,'safety-overwrite-fallback-375.png')});
        await confirm.locator('button.primary').click();
        await dialog.waitFor({state:'detached'});
        await recipient.reload();await ready(recipient);
        const afterDeleteRestore=await read(recipient);
        for(const table of ['Task','Subtask','Pomodoro'])assert.deepEqual(afterDeleteRestore.rows[table],beforeDelete.rows[table],table);
        for(const key of ['Portrait','WorkInterval','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.settingPresets','FocusTodo.forestState'])
            assert.equal(afterDeleteRestore.settings[key],beforeDelete.settings[key],key);
        console.log('PASS production marker 3 safety reset: gzip/plain, oversize, digest/download failure, cancel, confirmed reset and restored reload');

        assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
        assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);
        console.log('PASS production marker 2 read/restore and marker 3 overwrite: gzip/plain safety backups, oversize, digest/download failure, cancel, rollback and byte-preserving reload');
        await forestBackupPreferences(browser, origin, url, { clock, profile });
        await v3ExportAcceptance(browser, origin, url, { clock, profile, read });
    } catch (error) {
        await target.page.screenshot({path:path.join(evidence,'v3-restore-failure.png')}).catch(()=>{});
        throw error;
    } finally {
        await source.context.close();await target.context.close();await browser.close();
        await new Promise(resolve=>server.close(resolve));
    }
})().catch(error=>{ console.error(error.stack);process.exitCode=1 });
