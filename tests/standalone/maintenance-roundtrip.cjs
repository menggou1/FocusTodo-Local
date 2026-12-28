const {listenMaintenance}=require('./maintenance-helpers.cjs');
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib');
const {launch,contextFor}=require('./helpers.cjs');
const evidence=path.resolve('dist/acceptance/2.99.0');
const released=version=>path.join(evidence,'released',version,'FocusTodo-'+version);
const createOld=()=>require(path.join(released('2.2.1'),'scripts/app-server.cjs')).createAppServer();
const createModern=()=>require(path.join(released('3.0.0'),'scripts/app-server.cjs')).createAppServer();
const createCandidate=()=>require('../../scripts/app-server.cjs').createAppServer();
async function addTask(p,name){
    await p.locator('.workspace-add-task input').fill(name);
    await p.locator('.workspace-add-task input').press('Enter');
    await p.getByText(name,{exact:true}).waitFor();
}
async function profile(p){
    await p.locator('[data-view=settings]').click();
    await p.getByRole('button',{name:'Profile',exact:true}).click();
}
async function rows(p){
    return p.evaluate(()=>new Promise((resolve,reject)=>{
        const req=indexedDB.open('PomodoroDB6');
        req.onerror=()=>reject(req.error);
        req.onsuccess=()=>{
            const db=req.result,tx=db.transaction('Task'),q=tx.objectStore('Task').getAll();
            q.onsuccess=()=>{const result={version:db.version,stores:[...db.objectStoreNames],tasks:q.result,forest:JSON.parse(localStorage.getItem('FocusTodo.forestState'))};db.close();resolve(result)};
        };
    }));
}
async function exportV2(p){
    await profile(p);
    await p.getByRole('button',{name:'Export data',exact:true}).click();
    await p.locator('.legacy-backup-analysis').waitFor();
    const [download]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:'Create and download',exact:true}).click()]);
    const bytes=fs.readFileSync(await download.path());
    const json=JSON.parse(download.suggestedFilename().endsWith('.gz')?gunzipSync(bytes):bytes);
    assert.equal(json.meta.exportVersion,2);assert.equal(json.meta.dbVersion,3);
    await p.locator('.legacy-backup-export').getByRole('button',{name:'Close',exact:true}).click();
    await p.getByTestId('close-page').click();
    return json;
}
async function inspect(p, name, buffer){
    await profile(p);
    const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.getByRole('button',{name:'Import data',exact:true}).click()]);
    await chooser.setFiles({name,mimeType:'application/octet-stream',buffer});
    const dialog=p.locator('.legacy-backup-restore');
    await dialog.locator('.legacy-backup-analysis').waitFor();
    return dialog;
}
async function confirm(p,dialog){
    const [safety]=await Promise.all([p.waitForEvent('download'),dialog.getByRole('button',{name:'Replace data and import',exact:true}).click()]);
    const bytes=fs.readFileSync(await safety.path());
    const data=JSON.parse(safety.suggestedFilename().endsWith('.gz')?gunzipSync(bytes):bytes);
    assert.equal(data.meta.exportVersion,2);
    await p.locator('.legacy-task-delete button.primary').click();
    await dialog.waitFor({state:'hidden'});
    await p.getByTestId('close-page').click();
}
(async()=>{
    let app=createOld();
    const server=http.createServer((req,res)=>app.emit('request',req,res));
    const origin=await listenMaintenance(server);
    const browser=await launch(process.env.FOCUS_MAINTENANCE_ENGINE || 'chromium');
    try{
        const h=await contextFor(browser,origin,{locale:'en'});let p=h.page;
        await h.context.addInitScript(()=>{if(!localStorage.getItem('FocusTodo.language'))localStorage.setItem('FocusTodo.language','en')});
        async function open(){await p.goto(origin);await p.getByTestId('app-shell').waitFor()}
        async function swap(make){await p.close();app=make();p=await h.context.newPage();await open()}
        await open();await addTask(p,'2.2.1 native task');
        const initial=await rows(p), backup=await exportV2(p);
        await swap(createCandidate);
        assert.deepEqual((await rows(p)).tasks,initial.tasks);
        await addTask(p,'2.99.0 native task');
        const candidate=await rows(p);assert.equal(candidate.version,3);assert.deepEqual(candidate.stores,initial.stores);
        await swap(createOld);assert.deepEqual((await rows(p)).tasks,candidate.tasks);
        await addTask(p,'2.2.1 after downgrade');
        console.log('PASS isolated same-origin 2.2.1 -> 2.99.0 -> 2.2.1');
        await swap(createCandidate);
        await confirm(p,await inspect(p,'native-v2.json',Buffer.from(JSON.stringify(backup))));
        const v2=await exportV2(p);
        await swap(createOld);
        await confirm(p,await inspect(p,'candidate-v2.json',Buffer.from(JSON.stringify(v2))));
        assert.deepEqual((await rows(p)).tasks,initial.tasks);
        console.log('PASS native V2 roundtrip through both released and candidate runtime');
        for(const ext of ['json','gzip']){
            await swap(createCandidate);
            const v3=fs.readFileSync(path.join(evidence,'official-v3-'+ext+'.ftbackup'));
            const before=await rows(p);
            const dialog=await inspect(p,'official.ftbackup',v3);
            await dialog.getByTestId('v3-downgrade-preview').waitFor();
            await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
            await p.getByTestId('close-page').click();
            assert.deepEqual((await rows(p)).tasks,before.tasks);
            await confirm(p,await inspect(p,'official.ftbackup',v3));
            const converted=await rows(p);
            assert.equal(converted.version,3);assert.deepEqual(converted.stores,initial.stores);
            assert.equal(converted.forest.version,1);
            assert(converted.tasks.some(row=>row.name==='Real V3 export task'));
            const convertedV2=await exportV2(p);
            await swap(createOld);assert.deepEqual((await rows(p)).tasks,converted.tasks);
            await confirm(p,await inspect(p,'converted-v2.json',Buffer.from(JSON.stringify(convertedV2))));
            assert.deepEqual((await rows(p)).tasks,converted.tasks);
            await p.reload();await p.getByTestId('app-shell').waitFor();
            assert.deepEqual((await rows(p)).tasks,converted.tasks);
            console.log('PASS official V3 '+ext+' -> 2.99.0 -> same-origin 2.2.1 and V2 import');
        }
        // Load a rich, legal native V2 fixture via the released 2.2.1 UI.
        // Version switches themselves never alter the physical database.
        const rich=await exportV2(p), stamp=Date.now(), day=86400000;
        const parent=rich.indexedDB.Task.find(row=>row.name==='Real V3 export task');
        const tag={id:'maintenance-tag',objType:'PROJECT',creationDate:stamp,state:0,sync:0,name:'Maintenance tag',type:3000,
            color:'4670F6',parentId:'',order:10,orderingRule:0,imageName:'',expanded:true,isDefault:false};
        rich.indexedDB.Project.push(tag);
        Object.assign(parent,{hasSubtask:true,isExpanded:true,tags:tag.id,remark:'Native note'});
        rich.indexedDB.Subtask.push({id:'maintenance-child',objType:'SUBTASK',creationDate:stamp,state:0,sync:0,name:'Native child',taskId:parent.id,
            estimatedPomoNum:1,isFinished:false,finishedDate:0,order:1});
        const record=(id,date)=>({id,objType:'POMODORO',creationDate:date,state:0,sync:0,name:parent.name,taskId:parent.id,subtaskId:'maintenance-child',
            projectId:parent.projectId,endDate:date,interval:120, pomodoroInterval:1500,isManual:true});
        rich.indexedDB.Pomodoro.push(record('claimed-focus',stamp-day-60000),record('pending-focus',stamp-60000),record('mature-focus',stamp-day-120000),record('historical-focus',stamp-3*day));
        rich.indexedDB.Schedule.push({id:'native-plan',objType:'SCHEDULE',creationDate:stamp,state:0,sync:0,taskId:parent.id,subtaskId:'maintenance-child',
            projectId:parent.projectId,endDate:stamp+3600000,interval:1800,isAllDay:false,name:parent.name});
        rich.indexedDB.Group.push({groupId:'native-group',groupLeader:'legacy'});
        rich.indexedDB.GroupUser.push({id:'native-member',groupId:'native-group',uuid:'legacy'});
        rich.indexedDB.Message.push({messageId:'native-message',groupId:'native-group',state:0});
        const portrait='data:image/png;base64,'+fs.readFileSync(path.resolve('public/img/focus-app_30.png')).toString('base64');
        rich.localStorage.Portrait=portrait;
        rich.localStorage['lexible-custom-themes']=JSON.stringify({custom_maintenance:{name:'Test wall',originalName:'Test wall',createdAt:stamp,type:'custom',dataUrl:portrait,thumbnail:portrait}});
        rich.localStorage['lexible-active-custom-theme']='custom_maintenance';
        rich.localStorage.Theme='custom_maintenance';rich.localStorage.WorkInterval='1800';
        const claims=JSON.stringify([{id:'claimed-focus',completedDate:stamp-day-60000}]);
        rich.localStorage['FocusTodo.forestState']=JSON.stringify({version:1,day:'',awarded:0,fields:{Sunlight:'700000',LaunchReward:'[]',DailyTaskReward:'[]',PomodoroReward:claims,TaskReward:'[]'}});
        await confirm(p,await inspect(p,'rich-native-v2.json',Buffer.from(JSON.stringify(rich))));
        // Upgrade an actual released 2.2.1 database in place, then export from
        // official 3.0.0. A clean context is required for the 2.x downgrade.
        await swap(createModern);
        assert.equal((await rows(p)).version,4);
        await p.locator('[data-view=settings]').click();
        await p.locator('[data-settings-tab=account]').click();
        await p.getByTestId('data-export-menu').click();
        await p.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
        const v3dialog=p.getByRole('dialog',{name:'Download full V3 backup',exact:true});
        const [modernDownload]=await Promise.all([p.waitForEvent('download'),v3dialog.getByRole('button',{name:'Download backup'}).click()]);
        const upgraded=fs.readFileSync(await modernDownload.path());
        await p.close();app=createCandidate();p=await h.context.newPage();await p.goto(origin);
        await p.locator('#prototype-startup[data-state=error]').waitFor();
        assert((await p.locator('body').innerText()).includes('newer version'));
        assert.equal((await rows(p)).version,4);
        await h.context.close();
        const clean=await contextFor(browser,origin,{locale:'en'});p=clean.page;
        await clean.context.addInitScript(()=>{if(!localStorage.getItem('FocusTodo.language'))localStorage.setItem('FocusTodo.language','en')});
        await open();
        await confirm(p,await inspect(p,'upgraded.ftbackup',upgraded));
        const firstNative=await rows(p);
        await confirm(p,await inspect(p,'upgraded.ftbackup',upgraded));
        assert.deepEqual(await rows(p),firstNative,'Repeated V3 import keeps the same native state');
        await p.locator('[data-view=forest]').click();
        await p.getByTestId('forest-page').waitFor();
        const mature=p.locator('[data-reward^="0:mature-focus:"]'),immature=p.locator('[data-reward^="0:pending-focus:"]');
        await mature.waitFor();await immature.waitFor();
        assert.equal(await mature.getAttribute('data-mature'),'true');
        assert.equal(await immature.getAttribute('data-mature'),'false');
        assert.equal(await p.locator('[data-reward^="0:claimed-focus:"]').count(),0);
        assert.equal(await p.locator('[data-reward^="0:historical-focus:"]').count(),0);
        await p.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).achievements?.['days-3']);
        const initialBalance=Number((await rows(p)).forest.fields.Sunlight);
        await mature.click();
        await p.waitForFunction(value=>Number(JSON.parse(localStorage.getItem('FocusTodo.forestState')).fields.Sunlight)===value,initialBalance+2);
        await mature.waitFor({state:'hidden'});
        await p.getByTestId('close-page').click();
        const native=await rows(p);
        assert(native.tasks.some(row=>row.name==='Real V3 export task'));
        const nativeV2=await exportV2(p);
        for(const [table,key] of [['Subtask','id'],['Pomodoro','id'],['Schedule','id'],['Group','groupId'],['GroupUser','id'],['Message','messageId']]){
            assert.deepEqual(nativeV2.indexedDB[table].sort((a,b)=>a[key].localeCompare(b[key])),rich.indexedDB[table].sort((a,b)=>a[key].localeCompare(b[key])),table);
        }
        assert.equal(nativeV2.localStorage.Portrait,portrait);
        assert.equal(JSON.parse(nativeV2.localStorage['lexible-custom-themes']).custom_maintenance.dataUrl,portrait);
        assert.equal(nativeV2.localStorage.WorkInterval,'1800');
        assert(Number(native.forest.fields.Sunlight)>=700000);
        assert(JSON.parse(native.forest.fields.PomodoroReward).some(row=>row.id==='claimed-focus'));
        assert(native.tasks.some(row=>row.tags===tag.id&&row.remark==='Native note'));
        assert(!['FocusTodo.settingPresets','ForestScene','ForestStage'].some(key=>Object.hasOwn(nativeV2.localStorage,key)));
        assert(!Object.hasOwn(native.forest,'focusPaid'));
        assert(!Object.hasOwn(native.forest,'pending'));
        assert(!Object.hasOwn(native.forest,'lifetime'));
        assert(JSON.parse(native.forest.fields.PomodoroReward).some(row=>row.id==='mature-focus'));


        await p.close();app=createOld();p=await clean.context.newPage();await open();
        assert.deepEqual((await rows(p)).tasks,native.tasks);
        await clean.context.close();
        console.log('PASS 2.2.1 -> 3.0.0 -> official V3 -> clean 2.99.0 -> same-origin 2.2.1; schema 4 rejected safely');
        app=createModern();
        const modern=await contextFor(browser,origin,{locale:'en'});p=modern.page;
        await modern.context.addInitScript(()=>{if(!localStorage.getItem('FocusTodo.language'))localStorage.setItem('FocusTodo.language','en')});
        await open();
        await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click();
        const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.getByRole('button',{name:'Import data',exact:true}).click()]);
        await chooser.setFiles({name:'maintenance-v2.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(nativeV2))});
        const oldImport=p.locator('.legacy-backup-restore');
        await oldImport.locator('.legacy-backup-analysis').waitFor();
        const [modernSafety]=await Promise.all([p.waitForEvent('download'),oldImport.getByRole('button',{name:'Replace data and import',exact:true}).click()]);
        assert.equal(fs.readFileSync(await modernSafety.path()).subarray(0,8).toString(),'FTBACKUP');
        await p.locator('.legacy-task-delete button.primary').click();
        await oldImport.waitFor({state:'hidden'});
        const modernRows=await rows(p);
        assert.equal(modernRows.version,4);assert.deepEqual(modernRows.tasks,native.tasks);
        console.log('PASS 2.99.0 native V2 -> official 3.0.0');
        await modern.context.close();
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error);process.exitCode=1});
