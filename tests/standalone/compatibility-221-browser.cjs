const {forestUI}=require('./forest-ui.cjs');
/* Use the exact released 2.2.1 archive, extracted and checksum-verified separately. */
const {logicalSettings,seedSettingsFixture,readV3Download,  assert, fs, path, evidence, launch, contextFor, downloadCompatibility } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');
const archiveRoot = process.env.FOCUS_COMPAT_221_ROOT;
const tables = ['Project','Task','Subtask','Schedule','Pomodoro','TimerSession','LocalMeta'];
const clock = new Date('2026-12-05T12:00:00Z');

const serve = async create => {
    const server = create();
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    return { server, origin: 'http://127.0.0.1:' + server.address().port };
};
const profile = async (page, legacy=false) => {
    await page.locator('[data-view=settings]').click();
    await page.locator(legacy?'[data-settings-tab=account]':'[data-settings-tab=data]').click();
};
const snapshot = async (page, names = tables) => ({...await page.evaluate(async names => {
    const db = await new Promise((resolve,reject)=>{
        const open=indexedDB.open('PomodoroDB6');
        open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
    });
    const tx=db.transaction(names);
    try {
        const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{
            const request=tx.objectStore(name).getAll();
            request.onsuccess=()=>resolve([name,request.result]);request.onerror=()=>reject(request.error);
        })));
        return {settings:{...localStorage},rows:Object.fromEntries(rows)};
    } finally { db.close(); }
},names),settings:await logicalSettings(page)});
async function verifyNarrowPreview(dialog) {
    assert(await dialog.evaluate(el=>el.getBoundingClientRect().width<=innerWidth&&el.scrollWidth<=el.clientWidth+1));
    const columns=await dialog.getByTestId('backup-compat-summary').locator('tr').first().evaluate(row=>{
        const [label,count]=row.cells;
        return {lines: label.clientHeight / parseFloat(getComputedStyle(label).lineHeight), countWidth:count.clientWidth};
    });
    assert(columns.lines<=2.55&&columns.countWidth<64,JSON.stringify(columns));
}
async function importLegacy(page, bytes, safetyVersion) {
    const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'), page.getByRole('button',{name:'Import data',exact:true}).click(),
    ]);
    await chooser.setFiles({name:'compatibility.json',mimeType:'application/json',buffer:bytes});
    const modal=page.locator('.legacy-backup-restore');
    await modal.locator('.legacy-backup-analysis').waitFor();
    const [safety]=await Promise.all([
        page.waitForEvent('download'), modal.getByRole('button',{name:'Replace data and import',exact:true}).click(),
    ]);
    if(safetyVersion===3)await readV3Download(safety);
    else {
        assert.match(safety.suggestedFilename(), /\.json$/);
        assert.equal(JSON.parse(fs.readFileSync(await safety.path(),'utf8')).meta.exportVersion,2);
    }
    await page.locator('.legacy-task-delete button.primary').click();
    await modal.waitFor({state:'detached'});
}
async function open(browser, origin, options) {
    const result=await contextFor(browser,origin,options);
    await result.page.clock.setFixedTime(clock);
    await result.page.goto(origin+'/index.html');
    await result.page.getByTestId('app-shell').waitFor();
    return result;
}
async function seed(page) {
    const fixture=await page.evaluate(async () => {
        function raster(w,h,color) {
            const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
            const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,w,h);
            return canvas.toDataURL();
        }
        const portrait=raster(4,4,'red'), background=raster(10,7,'blue'), thumb=raster(3,2,'blue'), original=raster(30,20,'cyan');
        const settings={Portrait:portrait,'cookie.NAME':btoa('Compatibility profile'),Theme:'custom_compat',
            'lexible-active-custom-theme':'custom_compat','lexible-custom-themes':JSON.stringify({custom_compat:{
                dataUrl:background,thumbnail:thumb,originalDataUrl:original,originalName:'Fixture image',type:'custom',futureFlag:'ignore'
            }}), ForestScene:'misty-cliffs',ForestStage:'3',NewTskOnTop:'false',RtnVol:'0',WNVol:'0',AvatarTimestamp:'123'};
        settings['FocusTodo.settingPresets']=JSON.stringify({version:1,items:[
            {id:'compat-preset',name:'Current-version preset',categories:['sound'],values:{ringtoneVolume:0}},
        ]});
        const db=await new Promise(resolve=>{const open=indexedDB.open('PomodoroDB6');open.onsuccess=()=>resolve(open.result)});
        const tx=db.transaction(['Project','Task','Subtask','Schedule','Pomodoro'],'readwrite');
        const now=Date.now(), common={state:0,creationDate:now,sync:1};
        for(const row of [
            {id:'compat-folder',name:'Compatibility folder',type:2000,parentId:'',expanded:true},
            {id:'compat-list',name:'Compatibility list',type:1000,parentId:'compat-folder'},
            {id:'compat-tag',name:'Compatibility tag',type:3000,parentId:''},
        ])tx.objectStore('Project').put({...common,color:'AEBDC3',order:0,orderingRule:3,...row});
        tx.objectStore('Task').put({...common,id:'compat-task',name:'Compatibility task',projectId:'compat-list',
            tags:'compat-tag',isFinished:false,finishedDate:0,estimatePomoNum:0,priority:0,unknownField:'omit'});
        tx.objectStore('Task').put({...common,id:'compat-orphan',name:'Unassigned task',projectId:'missing',tags:'missing'});
        tx.objectStore('Task').put({...common,id:'compat-deleted',name:'Deleted task',projectId:'compat-list',state:-1});
        tx.objectStore('Subtask').put({...common,id:'compat-child',name:'Compatibility subtask',taskId:'compat-task',isFinished:false});
        tx.objectStore('Subtask').put({...common,id:'compat-invalid-child',name:'Orphaned child',taskId:'missing'});
        tx.objectStore('Schedule').put({...common,id:'compat-slot',taskId:'compat-task',projectId:'compat-list',
            subtaskId:'compat-child',interval:300,endDate:now+3600000,isAllDay:false});
        tx.objectStore('Pomodoro').put({...common,id:'compat-focus',taskId:'compat-task',projectId:'compat-list',subtaskId:'compat-child',
            interval:120,pomodoroInterval:120,endDate:now-7*86400000,isManual:true});
        tx.objectStore('Pomodoro').put({...common,id:'compat-orphan-focus',taskId:'missing',subtaskId:'compat-child',
            interval:60,pomodoroInterval:60,endDate:now-7*86400000,isManual:true});
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
        db.close();
        return {portrait,background,thumb,original,settings};
    });
    await seedSettingsFixture(page,'',fixture.settings);
    return fixture;
}
function assertMapped(data, image) {
    const row=(table,id)=>data.rows[table].find(value=>value.id===id);
    assert.equal(row('Project','compat-list').parentId,'compat-folder');
    assert.equal(row('Task','compat-task').projectId,'compat-list');
    assert.equal(row('Task','compat-task').tags,'compat-tag');
    assert.equal(row('Task','compat-task').isFinished,false);
    assert.equal(row('Task','compat-task').finishedDate,0);
    assert.equal(row('Task','compat-orphan').projectId,'id-task-tasks');
    assert.equal(row('Task','compat-orphan').tags,'');
    assert.equal(row('Task','compat-deleted').state,-1);
    assert.equal(row('Subtask','compat-child').taskId,'compat-task');
    assert(!row('Subtask','compat-invalid-child'));
    assert.equal(row('Schedule','compat-slot').endDate,clock.valueOf()+3600000);
    assert.equal(row('Schedule','compat-slot').subtaskId,'compat-child');
    assert.equal(row('Pomodoro','compat-focus').taskId,'compat-task');
    assert.equal(row('Pomodoro','compat-focus').interval,120);
    assert.equal(row('Pomodoro','compat-orphan-focus').taskId,'');
    assert.equal(row('Pomodoro','compat-orphan-focus').subtaskId,'');
    assert.equal(data.settings.NewTskOnTop,'false');
    assert.equal(data.settings.RtnVol,'0');
    assert.equal(data.settings.WNVol,'0');
    assert.equal(data.settings.Portrait,image.portrait);
    const wallpaper=JSON.parse(data.settings['lexible-custom-themes']).custom_compat;
    assert.equal(wallpaper.dataUrl,image.background);
    assert.equal(wallpaper.thumbnail,image.thumb);
    assert(!Object.hasOwn(wallpaper,'originalDataUrl'));
    assert(!Object.hasOwn(wallpaper,'futureFlag'));
}

(async()=>{
    if(!archiveRoot)throw Error('Set FOCUS_COMPAT_221_ROOT to the checksum-verified published 2.2.1 package');
    const target=path.resolve(archiveRoot);
    const oldBuild=JSON.parse(fs.readFileSync(path.join(target,'build-info.json'),'utf8'));
    assert.equal(oldBuild.localVersion,'2.2.1');
    assert.equal(oldBuild.backupExportVersion,2);
    // Use the release's own server with a random origin and no installed data.
    const old=await serve(require(path.join(target,'scripts/app-server.cjs')).createAppServer);
    const current=await serve(createAppServer);
    const browser=await launch('chromium');
    fs.mkdirSync(evidence,{recursive:true});
    try {
        const source=await open(browser,current.origin,{locale:'en',colorScheme:'light',viewport:{width:375,height:720}});
        const image=await seed(source.page);
        await source.page.reload();await source.page.getByTestId('app-shell').waitFor();
        await source.page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')||'{}').focus?.['id:compat-focus']!==undefined);
        await profile(source.page);
        const before=await snapshot(source.page);
        let downloads=0;
        source.page.on('download',()=>downloads++);
        await source.page.getByTestId('data-export-menu').click();await source.page.getByTestId('backup-v2-compat').click();
        const preview=source.page.locator('.legacy-backup-export');
        await preview.getByRole('row',{name:'Subtasks 1',exact:true}).waitFor();
        await verifyNarrowPreview(preview);
        await source.page.screenshot({path:path.join(evidence,'compat-light-375.png')});
        await preview.getByRole('button',{name:'Download lossy V2'}).scrollIntoViewIfNeeded();
        await source.page.screenshot({path:path.join(evidence,'compat-light-375-actions.png')});
        await source.page.keyboard.press('Escape');await preview.waitFor({state:'detached'});
        assert(await source.page.getByTestId('data-export-menu').evaluate(el=>el===document.activeElement));
        assert.equal(downloads,0);assert.deepEqual(await snapshot(source.page),before);
        const bytes=await downloadCompatibility(source.page);
        assert.equal(downloads,1);assert.deepEqual(await snapshot(source.page),before);
        const exported=JSON.parse(bytes);
        assert.equal(exported.meta.compatibilityTarget,'2.2.1');
        assert.equal(exported.meta.exportVersion,2);
        assertMapped({rows:exported.indexedDB,settings:exported.localStorage},image);
        for(const key of ['ForestScene','ForestStage','FocusTodo.forestState','Sunlight','AvatarTimestamp','FocusTodo.externalNetwork','FocusTodo.settingPresets'])
            assert(!Object.hasOwn(exported.localStorage,key),key);
        for(const key of ['TimerSession','Group','GroupUser','Message']) assert.deepEqual(exported.indexedDB[key],[]);

        const legacy=await open(browser,old.origin,{locale:'en'});
        await profile(legacy.page,true);await importLegacy(legacy.page,bytes,2);
        await legacy.page.reload();await legacy.page.getByTestId('app-shell').waitFor();
        assertMapped(await snapshot(legacy.page),image);
        assert.equal((await snapshot(legacy.page)).settings.ForestScene,undefined);
        await legacy.page.getByRole('button',{name:'Compatibility list',exact:true}).click();
        await legacy.page.getByRole('button',{name:'Compatibility task',exact:true}).click();
        const name=legacy.page.locator('.workspace-details [data-field=name]');
        await name.fill('Edited in published 2.2.1');await name.press('Tab');
        await legacy.page.waitForFunction(()=>document.querySelector('.workspace-details')?.dataset.pending==='0');
        await legacy.page.reload();await legacy.page.getByTestId('app-shell').waitFor();
        assert((await snapshot(legacy.page)).rows.Task.some(row=>row.id==='compat-task'&&row.name==='Edited in published 2.2.1'));
        await profile(legacy.page,true);
        await legacy.page.getByRole('button',{name:'Export data',exact:true}).click();
        const oldExport=legacy.page.locator('.legacy-backup-export');
        await oldExport.locator('input[value=json]').check();
        const [resaved]=await Promise.all([legacy.page.waitForEvent('download'),oldExport.locator('footer button.primary').click()]);
        const fromOld=fs.readFileSync(await resaved.path());

        const restored=await open(browser,current.origin,{locale:'en'});
        await profile(restored.page);await importLegacy(restored.page,fromOld,3);
        await restored.page.reload();await restored.page.getByTestId('app-shell').waitFor();
        const data=await snapshot(restored.page);assertMapped(data,image);
        assert(data.rows.Task.some(row=>row.id==='compat-task'&&row.name==='Edited in published 2.2.1'));
        await restored.page.locator('[data-view=forest]').click();
        assert.equal(await forestUI(restored.page).scene.inputValue(),'meadow');
        assert.equal(await forestUI(restored.page).stagePreference.inputValue(),'auto');

        const empty=await open(browser,current.origin,{locale:'zh-CN',colorScheme:'dark',viewport:{width:375,height:720}});
        await profile(empty.page);await empty.page.getByTestId('data-export-menu').click();await empty.page.getByTestId('backup-v2-compat').click();
        const dark=empty.page.locator('.legacy-backup-export');
        await dark.getByRole('row',{name:'任务 0',exact:true}).waitFor();
        await verifyNarrowPreview(dark);
        await empty.page.screenshot({path:path.join(evidence,'compat-dark-375.png')});
        await dark.getByRole('button',{name:'下载有损 V2'}).scrollIntoViewIfNeeded();
        await empty.page.screenshot({path:path.join(evidence,'compat-dark-375-actions.png')});
        await dark.getByRole('button',{name:'取消',exact:true}).click();await dark.waitFor({state:'detached'});
        await empty.page.getByTestId('data-export-menu').click();await empty.page.getByTestId('backup-v2-compat').click();
        await dark.getByRole('row',{name:'任务 0',exact:true}).waitFor();
        const [emptyFile]=await Promise.all([empty.page.waitForEvent('download'),
            dark.getByRole('button',{name:'下载有损 V2'}).click()]);
        const emptyArchive=JSON.parse(fs.readFileSync(await emptyFile.path(),'utf8'));
        for(const table of ['Task','Subtask','Schedule','Pomodoro']) assert.deepEqual(emptyArchive.indexedDB[table],[]);
        const importedEmpty=await open(browser,old.origin,{locale:'en'});
        await profile(importedEmpty.page,true);
        await importLegacy(importedEmpty.page,fs.readFileSync(await emptyFile.path()));
        await importedEmpty.page.reload();await importedEmpty.page.getByTestId('app-shell').waitFor();
        assert.deepEqual((await snapshot(importedEmpty.page)).rows.Task,[]);
        for(const run of [source,legacy,restored,empty,importedEmpty]){assert.deepEqual(run.errors,[]);assert.deepEqual(run.external,[])}
        console.log('PASS production V2 download → published 2.2.1 import, restart, edit, export → current restore; lost/supported fields, no-write cancellation and 375 px light/dark');
    } finally {
        await browser.close();
        await Promise.all([old,current].map(({server})=>new Promise(resolve=>server.close(resolve))));
    }
})().catch(error=>{console.error(error.stack);process.exitCode=1});
