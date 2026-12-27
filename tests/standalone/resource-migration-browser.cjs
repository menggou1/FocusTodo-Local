/* Formal schema upgrade on an isolated random origin, including actual cutover failures. */
const {assert,fs,path,evidence,launch,contextFor,readV3Archive,waitForestReady}=require('./helpers.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const production=process.env.FOCUS_RESOURCE_PRODUCTION==='1';
const name=production?'PomodoroDB6':'FocusTodoStandalone.PomodoroDB6',prefix=production?'':'FocusTodoStandalone.data.';
const portrait='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'../../public/img/header-portrait.png'),'base64');
const wallpaper='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'../../public/img/focus-app_48.png'),'base64');
const legacyLibrary={custom_legacy:{name:'Legacy image',type:'custom',dataUrl:wallpaper,thumbnail:wallpaper,originalDataUrl:portrait,createdAt:1700000000000,opaque:{keep:true}}};
const indexes={Project:['state','sync','parentId'],Task:['projectId','deadline','reminderDate','finishedDate','sync'],Subtask:['taskId','sync','finishedDate'],Pomodoro:['taskId','subtaskId','endDate','sync'],Schedule:['taskId','subtaskId','endDate','sync'],Group:['groupLeader','createdDate','secret','membersNum'],GroupUser:['groupId','uuid','sync','name','todayPomodoroTime','weekPomodoroTime','focusEndDate'],Message:['groupId','userId','state','sync','creationDate','replyUserId','replyMessageId','parentId','username']};
const legacyRows={
    Project:{id:'legacy-project',name:'Migration list',type:1000,state:0,color:'4670F6',order:123},
    Task:{id:'legacy-task',name:'Migration task',projectId:'legacy-project',state:0,unknownField:{retain:true}},
    Subtask:{id:'legacy-subtask',name:'Migration subtask',taskId:'legacy-task',state:0},
    Group:{groupId:'legacy-group',unrecognized:'keep'},
};
const historicalRows={...legacyRows,
    Pomodoro:{id:'legacy-focus',state:0,taskId:'legacy-task',subtaskId:'legacy-subtask',endDate:1700000000000,interval:300,pomodoroInterval:1500,legacyNote:'preserve'},
    Schedule:{id:'legacy-calendar',state:0,taskId:'legacy-task',subtaskId:'legacy-subtask',endDate:1700000300000,interval:600,legacyNote:'preserve'},
    GroupUser:{id:'legacy-user',groupId:'legacy-group',uuid:'legacy-uuid',membersNum:2},
    Message:{messageId:'legacy-message',groupId:'legacy-group',userId:'legacy-user',replyUserId:'legacy-user',content:'Synthetic fixture'},
};
async function seed(page,origin,hold=false,schema=3){
    const fixtureURL=origin+'/__resource-migration-fixture';
    await page.route(fixtureURL,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated migration fixture</title>'}));
    await page.goto(fixtureURL);
    await page.evaluate(({name,prefix,portrait,legacyLibrary,indexes,hold,schema,records})=>new Promise((resolve,reject)=>{
        localStorage.setItem(prefix+'Portrait',portrait);localStorage.setItem(prefix+'Theme','custom_legacy');
        localStorage.setItem(prefix+'lexible-active-custom-theme','custom_legacy');localStorage.setItem(prefix+'lexible-custom-themes',JSON.stringify(legacyLibrary));
        localStorage.setItem(prefix+'Unknown.migration','preserved');localStorage.setItem(prefix+'WorkInterval','1800');
        const request=indexedDB.open(name,schema);
        request.onerror=()=>reject(request.error);
        request.onupgradeneeded=()=>{
            const db=request.result;
            const tables=schema===3?[...Object.keys(indexes),'TimerSession','LocalMeta']:Object.keys(indexes);
            for(const table of tables){
                const store=db.createObjectStore(table,{keyPath:table==='Group'?'groupId':table==='Message'?'messageId':'id'});
                const tableIndexes=indexes[table]||[];
                for(const key of schema===3?tableIndexes:schema===2?tableIndexes.slice(0,1):[])store.createIndex(key,key);
            }
            const tx=request.transaction;
            for(const [table,row] of Object.entries(records))tx.objectStore(table).add(row);
            if(schema===3)for(const id of ['client-protocol','storage-version'])tx.objectStore('LocalMeta').put({id,protocol:1,family:'FocusTodoStandalone',appVersion:'3.0.0',schemaVersion:3});
        };
        request.onsuccess=()=>{if(hold)window.legacyConnection=request.result;else request.result.close();resolve()};
    }),{name,prefix,portrait,legacyLibrary,indexes,hold,schema,records:schema===3?legacyRows:historicalRows});
}
async function inspect(page){return page.evaluate(async({name,prefix})=>{
    const db=await new Promise((resolve,reject)=>{const request=indexedDB.open(name);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
    try{
        const stores=[...db.objectStoreNames],tx=db.transaction(stores,'readonly');
        const rows=Object.fromEntries(await Promise.all(stores.map(table=>new Promise((resolve,reject)=>{const r=tx.objectStore(table).getAll();r.onsuccess=()=>resolve([table,r.result]);r.onerror=()=>reject(r.error)}))));
        if(rows.ImageResource)rows.ImageResource=rows.ImageResource.map(row=>({...row,bytes:[...row.bytes]}));
        return {schema:db.version,rows,settings:Object.fromEntries([...Object.keys(localStorage)].filter(key=>key.startsWith(prefix)).map(key=>[key.slice(prefix.length),localStorage.getItem(key)]))};
    }finally{db.close()}
},{name,prefix})}
async function waitForWorkspace(page,label){
    const shell=page.getByTestId('app-shell');
    try {
        await shell.or(page.locator('#prototype-startup[data-state=error]')).waitFor();
        assert(await shell.isVisible());
    }
    catch (error) {
        const startup=await page.evaluate(()=>({
            state:document.querySelector('#prototype-startup')?.dataset.state,
            details:document.querySelector('#prototype-details')?.textContent,
        }));
        await page.screenshot({path:path.join(evidence,'migration-startup-failure-'+label+'.png')});
        throw new Error('Migration did not start after '+label+': '+JSON.stringify(startup),{cause:error});
    }
}
async function ready(page,origin){await page.goto(origin);await waitForWorkspace(page,'navigation')}
async function dataPage(page){await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click()}
async function verify(page,label='initial'){
    await waitForestReady(page,prefix);
    await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
    assert.equal(await page.locator('.domain-avatar').getAttribute('src'),portrait);
    await page.locator('[data-settings-tab=appearance]').click();
    assert.equal(await page.getByRole('button',{name:'Legacy image',exact:true}).getAttribute('aria-pressed'),'true');
    const state=await inspect(page);
    assert.equal(state.schema,4);assert.equal(state.rows.ImageSettings[0].phase,'active');
    assert.equal(state.rows.ImageResource.length,2);assert.equal(state.rows.ImageReference.length,4);
    assert.deepEqual(state.rows.Task.find(row=>row.id==='legacy-task').unknownField,{retain:true});
    assert.equal(state.rows.Subtask.find(row=>row.id==='legacy-subtask').taskId,'legacy-task');
    assert.equal(state.rows.Group[0].unrecognized,'keep');assert.equal(state.settings['Unknown.migration'],'preserved');
    for(const key of ['Portrait','Theme','lexible-custom-themes','lexible-active-custom-theme'])assert(!Object.hasOwn(state.settings,key));
    await page.locator('[data-settings-tab=account]').click();
    await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Download full V3 backup',exact:true});
    const [file]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:'Download backup',exact:true}).click()]).catch(async error=>{
        await page.screenshot({path:path.join(evidence,'migration-export-failure-'+label+'.png')}).catch(()=>{});
        const status=await dialog.locator('[role=alert],[role=status]').allTextContents().catch(()=>[]);
        throw new Error('V3 download failed after '+label+': '+JSON.stringify(status),{cause:error});
    });
    const archive=await readV3Archive(fs.readFileSync(await file.path()));
    assert.equal(archive.localStorage.Portrait,portrait);assert.deepEqual(JSON.parse(archive.localStorage['lexible-custom-themes']),legacyLibrary);
    assert(archive.indexedDB.Task.some(row=>row.id==='legacy-task'));
    await dialog.getByRole('button',{name:'Close',exact:true}).click();await dialog.waitFor({state:'detached'});
    return {state,bytes:fs.readFileSync(await file.path())};
}
(async()=>{
    fs.mkdirSync(evidence,{recursive:true});const server=production?createAppServer():createStandaloneServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch(process.env.FOCUS_RESOURCE_ENGINE||'chromium');
    try{
        for(const schema of [1,2]){
            const historical=await contextFor(browser,origin,{locale:'en'});
            try{
                await seed(historical.page,origin,false,schema);
                await ready(historical.page,origin);
                const {state,bytes}=await verify(historical.page,'schema-'+schema);
                const archive=await readV3Archive(bytes);
                for(const [table,row] of Object.entries(historicalRows)){
                    const key=table==='Group'?'groupId':table==='Message'?'messageId':'id';
                    for(const actual of [state.rows[table],archive.indexedDB[table]])
                        assert.deepEqual(actual.find(value=>value[key]===row[key]),row,`schema ${schema}, ${table}`);
                }
                await historical.page.screenshot({path:path.join(evidence,'migration-historical-schema-'+schema+'.png')});
                console.log(`PASS synthetic schema ${schema} → 4, all eight legacy business tables, raw image byte graph and V3 export`);
            }finally{await historical.context.close();}
        }
        const normal=await contextFor(browser,origin,{locale:'en',viewport:{width:1280,height:850}});
        await seed(normal.page,origin);await ready(normal.page,origin);
        const initial=await verify(normal.page);
        await normal.page.screenshot({path:path.join(evidence,'migration-data-management.png')});
        await normal.page.locator('[data-settings-tab=presets]').click();
        const presetPage=normal.page.getByRole('region',{name:'Setting presets'}),selector=presetPage.getByRole('combobox',{name:'Current preset'});
        const choosePreset=async label=>{await selector.click();await normal.page.getByRole('listbox').getByRole('option',{name:label,exact:true}).click()};
        await choosePreset('Create preset');
        const create=normal.page.getByRole('dialog',{name:'Create preset',exact:true});
        await create.getByLabel('Name',{exact:true}).fill('Migrated custom preset');await create.getByLabel('Name',{exact:true}).press('Enter');await create.waitFor({state:'detached'});
        assert.equal((await inspect(normal.page)).rows.ImageReference.filter(ref=>ref.kind.startsWith('preset:')).length,3);
        await normal.page.locator('[data-settings-tab=appearance]').click();await normal.page.getByRole('button',{name:'Ocean',exact:true}).click();
        await normal.page.getByRole('button',{name:'Ocean',exact:true}).and(normal.page.locator('[aria-pressed=true]')).waitFor();
        await normal.page.locator('.legacy-custom-theme .legacy-theme-remove').click();await normal.page.locator('.legacy-task-delete button.primary').click();
        await normal.page.getByRole('button',{name:'Legacy image',exact:true}).waitFor({state:'detached'});
        await normal.page.locator('[data-settings-tab=presets]').click();await choosePreset('Migrated custom preset');
        const preview=presetPage.getByRole('region',{name:'Preview preset changes'});
        await preview.getByRole('row',{name:'Wallpaper Ocean Legacy image',exact:true}).waitFor();
        await normal.page.screenshot({path:path.join(evidence,'migration-custom-preset-preview.png')});
        await presetPage.getByRole('button',{name:'Apply selected categories'}).click();await preview.waitFor({state:'detached'});
        await normal.page.locator('[data-settings-tab=appearance]').click();
        await normal.page.getByRole('button',{name:'Legacy image',exact:true}).and(normal.page.locator('[aria-pressed=true]')).waitFor();
        await normal.page.locator('[data-settings-tab=account]').click();await normal.page.getByTestId('data-export-menu').click();
        await normal.page.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
        const full=normal.page.getByRole('dialog',{name:'Download full V3 backup',exact:true});
        const [presetFile]=await Promise.all([normal.page.waitForEvent('download'),full.getByRole('button',{name:'Download backup'}).click()]);
        const presetBytes=fs.readFileSync(await presetFile.path());await full.getByRole('button',{name:'Close',exact:true}).click();await full.waitFor({state:'detached'});
        const sourceWithPreset=await inspect(normal.page);
        assert.equal(JSON.parse((await readV3Archive(presetBytes)).localStorage['FocusTodo.settingPresets']).items[0].values.theme,'custom_legacy');
        await normal.page.locator('[data-settings-tab=presets]').click();await presetPage.getByRole('button',{name:'Delete · Migrated custom preset',exact:true}).click();
        const deletePreset=normal.page.getByRole('dialog',{name:'Delete preset',exact:true});
        await deletePreset.getByRole('button',{name:'Confirm deletion',exact:true}).click();await deletePreset.waitFor({state:'detached'});
        await normal.page.locator('[data-settings-tab=appearance]').click();await normal.page.getByRole('button',{name:'Leaf',exact:true}).click();
        await normal.page.getByRole('button',{name:'Legacy image',exact:true}).waitFor({state:'detached'});
        await normal.page.locator('[data-settings-tab=account]').click();
        await normal.page.getByRole('button',{name:'Migration storage check · Local image integrity',exact:true}).click();
        const health=normal.page.getByRole('region',{name:'Persistent image resources'});
        await health.getByRole('row',{name:/Verified orphan resources 1/}).waitFor();
        await normal.page.screenshot({path:path.join(evidence,'migration-orphan-preview.png')});
        await health.getByRole('button',{name:'Clear orphan resources'}).click();await normal.page.locator('.legacy-task-delete button.primary').click();
        await health.getByText('Cleared 1 orphan resources.',{exact:true}).waitFor();
        assert.equal((await inspect(normal.page)).rows.ImageResource.length,1);
        await normal.page.screenshot({path:path.join(evidence,'migration-orphan-cleared.png')});await normal.page.getByRole('dialog',{name:'Migration storage check · Local image integrity'}).getByRole('button',{name:'Close',exact:true}).click();
        const changed=await inspect(normal.page);assert(changed.rows.ImageSettings[0].revision>initial.state.rows.ImageSettings[0].revision);
        assert.equal(changed.settings.Theme,undefined);
        await normal.page.reload();await normal.page.getByTestId('app-shell').waitFor();
        const reopened=await inspect(normal.page);assert.deepEqual(reopened.rows.ImageSettings,changed.rows.ImageSettings);
        assert.equal(await normal.page.evaluate(name=>new Promise(resolve=>{const request=indexedDB.open(name,3);request.onerror=()=>resolve(request.error.name);request.onsuccess=()=>{request.result.close();resolve('opened')}}),name),'VersionError');
        const target=await contextFor(browser,origin,{locale:'en',viewport:{width:375,height:720}});await ready(target.page,origin);await dataPage(target.page);
        const [chooser]=await Promise.all([target.page.waitForEvent('filechooser'),target.page.getByRole('button',{name:'Import data',exact:true}).click()]);
        await chooser.setFiles({name:'legacy-resources.data',mimeType:'application/octet-stream',buffer:presetBytes});
        const restore=target.page.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
        await restore.getByRole('region',{name:'Backup summary'}).waitFor();
        const [safety]=await Promise.all([target.page.waitForEvent('download'),restore.getByRole('button',{name:'Replace data and restore V3'}).click()]);
        assert.equal(fs.readFileSync(await safety.path()).subarray(0,8).toString(),'FTBACKUP');
        await target.page.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'detached'});
        const restored=await inspect(target.page);assert.equal(restored.rows.ImageResource.length,2);assert(restored.rows.Task.some(row=>row.id==='legacy-task'));
        assert.deepEqual(restored.rows.ImageResource,sourceWithPreset.rows.ImageResource);
        assert.deepEqual(restored.rows.ImageReference,sourceWithPreset.rows.ImageReference);
        assert.equal(restored.rows.ImageReference.filter(ref=>ref.kind.startsWith('preset:')).length,3);
        assert.equal(restored.settings.Portrait,undefined);assert.equal(restored.settings['lexible-custom-themes'],undefined);
        await target.page.locator('[data-settings-tab=account]').click();assert.equal(await target.page.locator('.domain-avatar').getAttribute('src'),portrait);
        await target.page.screenshot({path:path.join(evidence,'migration-v3-restored-profile.png')});
        for(const failure of ['quota','estimate','cutover']){
            const blocked=await contextFor(browser,origin,{locale:'en'});await seed(blocked.page,origin);
            await blocked.context.addInitScript(({failure,prefix})=>{
                if(sessionStorage.getItem('retry')==='yes')return;
                if(failure==='quota'){
                    const original=IDBObjectStore.prototype.add;
                    IDBObjectStore.prototype.add=function(...args){if(this.name==='ImageResource')throw new DOMException('Synthetic quota','QuotaExceededError');return original.apply(this,args)};
                }else if(failure==='estimate'){
                    Object.defineProperty(Object.getPrototypeOf(navigator.storage),'estimate',{configurable:true,value:async()=>({usage:10000,quota:10001})});
                }else{
                    const original=Storage.prototype.removeItem;
                    Storage.prototype.removeItem=function(key){if(key===prefix+'Theme')throw new Error('Synthetic cutover interruption');return original.call(this,key)};
                }
            },{failure,prefix});
            await blocked.page.goto(origin);await blocked.page.getByRole('button',{name:/retry|reload/i}).first().waitFor();
            assert.equal(await blocked.page.getByTestId('app-shell').count(),0);
            const partial=await inspect(blocked.page);assert(partial.rows.Task.some(row=>row.id==='legacy-task'));
            if(failure!=='cutover'){assert.equal(partial.rows.ImageSettings.length,0);assert.equal(partial.settings.Portrait,portrait)}
            else{assert.equal(partial.rows.ImageSettings[0].phase,'copied');assert.equal(partial.settings.Theme,'custom_legacy')}
            await blocked.page.screenshot({path:path.join(evidence,'migration-'+failure+'-blocked.png')});
            await blocked.page.evaluate(()=>sessionStorage.setItem('retry','yes'));await blocked.page.reload();await waitForWorkspace(blocked.page,failure);
            await verify(blocked.page,failure);await blocked.context.close();
        }
        const old=await contextFor(browser,origin,{locale:'en'});await seed(old.page,origin,true);
        const other=await old.context.newPage();await other.goto(origin);
        await other.getByRole('button',{name:/retry|reload/i}).first().waitFor();
        assert.equal(await other.getByTestId('app-shell').count(),0);
        assert.equal(await old.page.evaluate(()=>window.legacyConnection.version),3);await old.page.evaluate(()=>window.legacyConnection.close());
        await other.reload();await waitForWorkspace(other,'closing-old-connection');await verify(other,'closing-old-connection');
        await other.screenshot({path:path.join(evidence,'migration-after-old-connection.png')});
        const authoritative=await inspect(normal.page);
        await normal.page.evaluate(({prefix,wallpaper})=>localStorage.setItem(prefix+'Portrait',wallpaper),{prefix,wallpaper});
        await normal.page.reload();await normal.page.getByRole('button',{name:/retry|reload/i}).first().waitFor();
        const incompatible=await inspect(normal.page);assert.deepEqual(incompatible.rows.ImageSettings,authoritative.rows.ImageSettings);
        assert.deepEqual(incompatible.rows.ImageResource,authoritative.rows.ImageResource);assert.equal(incompatible.settings.Portrait,wallpaper);
        await normal.page.screenshot({path:path.join(evidence,'migration-legacy-writer-blocked.png')});
        console.log('PASS isolated physical schema 3 → 4, deduplicated migrated images, normal theme writes, V3 round trip, quota/interruption recovery and older connection isolation');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
