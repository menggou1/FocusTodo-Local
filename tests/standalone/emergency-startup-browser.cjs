const {assert,fs,path,root,evidence,launch,contextFor,readV3Download,waitForestReady}=require('./helpers.cjs');
const {createApplication}=require('./core-helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),name=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6',label=standalone?'standalone':'formal';
const engine=process.env.FOCUS_EMERGENCY_STARTUP_ENGINE||'chromium';
const date='2026-12-10',at=Date.parse(date+'T12:00:00+08:00'),clock=new Date('2026-12-14T00:00:00Z');
const record={id:'startup-rescue-focus',objType:'POMODORO',state:0,creationDate:at,endDate:at,interval:3600,pomodoroInterval:1500,taskId:'',subtaskId:'',isManual:true,sync:0};
async function seed(page,rows){
    await page.evaluate(({name,rows})=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(name,4);r.onerror=()=>reject(r.error);r.onsuccess=()=>{
            const db=r.result,tx=db.transaction([...new Set(rows.map(r=>r[0]))],'readwrite');
            for(const [table,row] of rows)tx.objectStore(table).put(row);
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),{name,rows});
}
async function snapshot(p){
    return p.evaluate(name=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(name,4);r.onerror=()=>reject(r.error);r.onsuccess=()=>{
            const db=r.result,names=[...db.objectStoreNames],tx=db.transaction(names,'readonly'),tables={};
            for(const table of names){const q=(window.originalGetAll||IDBObjectStore.prototype.getAll).call(tx.objectStore(table));q.onsuccess=()=>tables[table]=q.result}
            tx.oncomplete=()=>{db.close();resolve({tables,storage:{...localStorage}})};tx.onabort=()=>reject(tx.error);
        };
    }),name);
}
async function ready(p,url){await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();await waitForestReady(p,standalone?'FocusTodoStandalone.data.':'')}
async function audit(context,fault=false){
    await context.addInitScript(fault=>{
        window.originalGetAll=IDBObjectStore.prototype.getAll;
        const rescue=new URLSearchParams(location.search).get('rescue')==='1';
        if(!rescue&&!fault)return;
        if(!rescue&&sessionStorage.getItem('break-startup')!=='yes')return;
        window.audit={getAll:[],writes:[],opens:[],business:[]};
        IDBObjectStore.prototype.getAll=function(...args){
            window.audit.getAll.push(this.name);if(rescue||this.name!=='LocalMeta')throw Error('Synthetic getAll failure');return window.originalGetAll.apply(this,args)
        };
        if(!rescue)return;
        const transaction=IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction=function(stores,mode,...rest){if(mode!=='readonly')window.audit.writes.push('transaction:'+mode);return transaction.call(this,stores,mode,...rest)};
        const open=IDBFactory.prototype.open;
        IDBFactory.prototype.open=function(...args){window.audit.opens.push(args);return open.apply(this,args)};
        for(const method of ['setItem','removeItem','clear']){
            const original=Storage.prototype[method];Storage.prototype[method]=function(...args){window.audit.writes.push(method);return original.apply(this,args)}
        }
        for(const method of ['get','getKey','openCursor','count']){
            const original=IDBObjectStore.prototype[method];IDBObjectStore.prototype[method]=function(...args){if(!['LocalMeta','ownership'].includes(this.name))window.audit.business.push(this.name+':'+method);return original.apply(this,args)}
        }
        const original=IDBIndex.prototype.openCursor;IDBIndex.prototype.openCursor=function(...args){window.audit.business.push(this.objectStore.name+':index');return original.apply(this,args)};
    },fault);
}
const shot=(p,s)=>p.screenshot({path:path.join(evidence,label+'-startup-rescue-'+s+'.png'),animations:'disabled'});
async function layout(p){assert(await p.locator('.rescue-card').evaluate(el=>{const r=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&f.bottom<=r.bottom+1&&el.scrollWidth<=el.clientWidth+1}))}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const h=await createApplication();let project,task,folder,nested,tag,nestedTask,nestedChild,schedule,nestedFocus;
 try{
    project=await h.app.business.command({type:'addProject',values:{name:'Startup rescue synthetic list',type:1000}});
    task=await h.app.business.command({type:'addTask',values:{name:'Startup rescue synthetic task',projectId:project.id}});
    folder=await h.app.business.command({type:'addProject',values:{name:'Startup rescue synthetic folder',type:2000}});
    nested=await h.app.business.command({type:'addProject',values:{name:'Startup rescue nested list',type:1000,parentId:folder.id}});
    tag=await h.app.business.command({type:'addProject',values:{name:'Startup rescue tag',type:3000}});
    nestedTask=await h.app.business.command({type:'addTask',values:{name:'Startup rescue nested task',projectId:nested.id,tags:tag.id}});
    nestedChild=await h.app.business.command({type:'addSubtask',values:{name:'Startup rescue scheduled child',taskId:nestedTask.id}});
    schedule=await h.app.business.command({type:'addSchedule',values:{taskId:nestedTask.id,subtaskId:nestedChild.id,projectId:nested.id,endDate:at,interval:900}});
    nestedFocus={...record,id:'startup-nested-linked-focus',taskId:nestedTask.id,subtaskId:nestedChild.id,projectId:nested.id,
        endDate:at-86400000,creationDate:at-86400000};
 }finally{h.dispose()}
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',rescue=url+'?rescue=1',browser=await launch(engine);
 const zh=standalone;
 const source=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:zh?{width:375,height:720}:{width:1280,height:850}});
 const target=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
 const absent=await contextFor(browser,origin,{locale:'en'});
 try{
    const p=source.page,q=target.page,empty=absent.page,t=(a,b)=>zh?a:b;
    await audit(source.context,true);await audit(target.context);await audit(absent.context);
    await ready(p,url);await seed(p,[['Project',project],['Task',task],['Project',folder],['Project',nested],['Project',tag],['Task',nestedTask],['Subtask',nestedChild],['Schedule',schedule],['Pomodoro',record],['Pomodoro',nestedFocus]]);
    await p.evaluate(()=>sessionStorage.setItem('break-startup','yes'));
    await p.reload();await p.locator('#prototype-startup[data-state=error]').waitFor();
    assert.equal(await p.getByTestId('app-shell').count(),0);assert((await p.evaluate(()=>window.audit.getAll)).length>0);
    const before=await snapshot(p);await shot(p,'normal-blocked');
    source.requests.length=0;
    await p.locator('#prototype-diagnostics .startup-rescue').click();
    await p.getByRole('status').getByText(t('已核实兼容的资料库','Compatible library verified'),{exact:false}).waitFor();
    assert.equal(await p.getByTestId('app-shell').count(),0);assert.equal(await p.locator('#prototype-startup').getAttribute('data-state'),'rescue');
    await layout(p);await shot(p,'entry');
    await p.getByRole('button',{name:t('应急导出清单','Emergency list export'),exact:true}).click();
    const listSelect=p.getByRole('combobox',{name:t('选择清单','Choose list'),exact:true});
    await listSelect.click();await p.getByRole('listbox').getByRole('option',{name:project.name}).click();
    assert.equal(await listSelect.inputValue(),project.id);
    await listSelect.press('Enter');await p.getByRole('listbox').waitFor();await listSelect.press('Escape');await p.getByRole('listbox').waitFor({state:'detached'});
    const [listFile]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:t('下载应急批次','Download emergency batch')}).click()]);
    const listBytes=fs.readFileSync(await listFile.path());assert.equal(JSON.parse(listBytes.subarray(9,-32)).tasks[0].id,task.id);
    await p.getByRole('status').getByText(t('已发起下载','Download started'),{exact:false}).waitFor();await layout(p);await shot(p,'list');
    await listSelect.click();await p.getByRole('listbox').getByRole('option',{name:folder.name+' / '+nested.name,exact:true}).click();
    const [nestedFile]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:t('下载应急批次','Download emergency batch')}).click()]);
    const nestedBytes=fs.readFileSync(await nestedFile.path()),nestedPayload=JSON.parse(nestedBytes.subarray(9,-32));
    assert.equal(nestedPayload.kind,'tagged-list');
    assert.deepEqual(nestedPayload.folder,folder);
    assert.deepEqual(nestedPayload.project,nested);
    assert.deepEqual(nestedPayload.tags,[tag]);
    assert.deepEqual(nestedPayload.tasks,[nestedTask]);
    assert.deepEqual(nestedPayload.subtasks,[nestedChild]);assert.deepEqual(nestedPayload.schedules,[schedule]);
    const recoveredFocus={...nestedFocus,emergencyHistory:true};
    assert.deepEqual(nestedPayload.history,[recoveredFocus]);
    await p.getByText(t('直属文件夹','Parent folder')+' · '+folder.name,{exact:true}).waitFor();await shot(p,'folder-list');
    await p.getByText(t('标签','Tags')+' 1',{exact:false}).waitFor();
    await p.getByText(t('关联日程','Linked schedules')+' 1',{exact:false}).waitFor();
    await p.getByText(t('关联专注记录','Linked focus records')+' 1',{exact:false}).waitFor();
    await p.getByRole('button',{name:t('关闭','Close'),exact:true}).click();
    await p.getByRole('button',{name:t('应急导出专注历史','Emergency focus history export'),exact:true}).click();
    await p.getByLabel(t('开始日期','Start date'),{exact:true}).fill(date);await p.getByLabel(t('结束日期（含当天）','End date (inclusive)'),{exact:true}).fill(date);
    let downloads=0;p.on('download',()=>downloads++);
    await p.evaluate(()=>{const old=SubtleCrypto.prototype.digest;SubtleCrypto.prototype.digest=function(...args){
        SubtleCrypto.prototype.digest=old;return new Promise((resolve,reject)=>{window.releaseRescueDigest=()=>old.apply(this,args).then(resolve,reject)})
    }});
    await p.getByRole('button',{name:t('下载应急批次','Download emergency batch')}).click();
    await p.waitForFunction(()=>typeof window.releaseRescueDigest==='function');
    await p.getByRole('button',{name:t('取消','Cancel'),exact:true}).click();
    await p.evaluate(()=>window.releaseRescueDigest());assert.equal(downloads,0);
    const [focusFile]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:t('下载应急批次','Download emergency batch')}).click()]);
    const focusBytes=fs.readFileSync(await focusFile.path());
    assert.deepEqual(JSON.parse(focusBytes.subarray(9,-32)).records,[{...record,emergencyHistory:true}]);
    await p.getByRole('status').getByText(t('已发起下载','Download started'),{exact:false}).waitFor();await layout(p);await shot(p,'focus');
    assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);assert.deepEqual((await p.evaluate(()=>window.audit)).getAll,[]);
    assert.deepEqual(await snapshot(p),before);
    assert(!source.requests.some(r=>/workspace-startup-|\.(?:wav|mp3)(?:$|\?)/.test(r)),JSON.stringify(source.requests));
    // Fresh origin profile with no library: never open or create either DB.
    await empty.goto(rescue);await empty.getByRole('alert').getByText(/No existing protected/).waitFor();
    assert.deepEqual(await empty.evaluate(async()=>({db:await indexedDB.databases(),storage:{...localStorage},audit:window.audit})),{db:[],storage:{},audit:{getAll:[],writes:[],opens:[],business:[]}});
    // Restore the exact downloaded bytes using the existing UI in an independent context.
    await ready(q,url);const emptyProtected=await snapshot(q);
    await q.goto(rescue);await q.getByText(/No eligible lists found/).waitFor();
    assert(await q.getByRole('button',{name:'Emergency list export',exact:true}).isDisabled());
    await q.getByRole('button',{name:'Emergency focus history export',exact:true}).click();
    await q.getByLabel('Start date',{exact:true}).fill(date);await q.getByLabel('End date (inclusive)',{exact:true}).fill(date);
    await q.getByRole('button',{name:'Download emergency batch'}).click();
    await q.getByRole('alert').getByText(/no recoverable focus records/).waitFor();
    assert.deepEqual((await q.evaluate(()=>window.audit)).writes,[]);
    assert.deepEqual(await snapshot(q),emptyProtected);
    await q.getByRole('button',{name:'Close',exact:true}).click();
    await q.getByRole('link',{name:'Return to normal startup'}).click();await q.getByTestId('app-shell').waitFor();
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    for(const [title,bytes] of [['Restore emergency list',listBytes],['Restore emergency list',nestedBytes],['Restore emergency focus history',focusBytes]]){
        await q.getByTestId('data-rescue-menu').click();await q.getByRole('button',{name:title,exact:true}).click();
        const dialog=q.getByRole('dialog',{name:title,exact:true});
        await dialog.locator('input[type=file]').setInputFiles({name:'source.ftrescue',mimeType:'application/octet-stream',buffer:bytes});
        await dialog.getByRole('region',{name:'Batch summary'}).waitFor();
        if(bytes===nestedBytes){
            await dialog.getByText('Tags 1',{exact:false}).waitFor();
            await dialog.getByText('Linked focus records 1',{exact:false}).waitFor();
            await shot(q,'history-list-preview');
        }
        await dialog.getByRole('button',{name:'Add checked batch'}).click();
        await dialog.getByRole('status').getByText(/Batch added/).waitFor();
        await dialog.getByRole('button',{name:'Close',exact:true}).last().click();await dialog.waitFor({state:'detached'});
    }
    await q.reload();await q.getByTestId('app-shell').waitFor();const restored=await snapshot(q);
    assert(restored.tables.Task.some(row=>row.id===task.id));assert.deepEqual(restored.tables.Pomodoro,[recoveredFocus,{...record,emergencyHistory:true}]);
    assert.deepEqual(restored.tables.Project.find(row=>row.id===folder.id),folder);
    assert.deepEqual(restored.tables.Project.find(row=>row.id===nested.id),nested);
    assert.deepEqual(restored.tables.Project.find(row=>row.id===tag.id),tag);
    assert.deepEqual(restored.tables.Task.find(row=>row.id===nestedTask.id),nestedTask);
    assert.deepEqual(restored.tables.Subtask.find(row=>row.id===nestedChild.id),nestedChild);
    assert.deepEqual(restored.tables.Schedule,[schedule]);
    const forestKey=(standalone?'FocusTodoStandalone.data.':'')+'FocusTodo.forestState';
    assert.equal(restored.storage[forestKey],emptyProtected.storage[forestKey]);
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    await q.getByTestId('data-export-menu').click();await q.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
    const v3=q.getByRole('dialog',{name:'Download full V3 backup'});
    const [full]=await Promise.all([q.waitForEvent('download'),v3.getByRole('button',{name:'Download backup',exact:true}).click()]);
    const portable=await readV3Download(full);
    assert.deepEqual(portable.indexedDB.Project.find(row=>row.id===folder.id),folder);
    assert.deepEqual(portable.indexedDB.Project.find(row=>row.id===nested.id),nested);
    assert.deepEqual(portable.indexedDB.Project.find(row=>row.id===tag.id),tag);
    assert.deepEqual(portable.indexedDB.Task.find(row=>row.id===nestedTask.id),nestedTask);
    assert.deepEqual(portable.indexedDB.Subtask.find(row=>row.id===nestedChild.id),nestedChild);
    assert.deepEqual(portable.indexedDB.Schedule,[schedule]);
    assert.deepEqual(portable.indexedDB.Pomodoro,[recoveredFocus,{...record,emergencyHistory:true}]);
    await v3.getByRole('button',{name:'Close',exact:true}).click();
    await ready(empty,url);
    await empty.locator('[data-view=settings]').click();await empty.locator('[data-settings-tab=account]').click();
    await empty.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
    const inspector=empty.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
    await inspector.locator('input[type=file]').setInputFiles(await full.path());
    await inspector.getByRole('button',{name:'Inspect file',exact:true}).click();
    await inspector.getByRole('region',{name:'Backup summary'}).waitFor();
    const safety=empty.waitForEvent('download');
    await inspector.getByRole('button',{name:'Replace data and restore V3',exact:true}).click();
    const safetyData=await readV3Download(await safety);
    assert.deepEqual(safetyData.indexedDB.Task,[]);
    await empty.locator('.legacy-task-delete button.primary').click();
    await empty.locator('dialog.v3-backup-dialog').waitFor({state:'detached'});
    const committed=await snapshot(empty);
    assert.deepEqual(committed.tables.Task,restored.tables.Task);
    assert(!committed.tables.LocalMeta.some(row=>['maintenance','settings-journal'].includes(row.id)));
    await empty.reload();await empty.getByTestId('app-shell').waitFor();
    const roundTrip=await snapshot(empty);
    for(const table of ['Project','Task','Subtask','Schedule','Pomodoro'])
        assert.deepEqual(roundTrip.tables[table],restored.tables[table],table);
    assert.equal(roundTrip.storage[forestKey],restored.storage[forestKey]);
    await empty.locator('button[data-project-id="'+tag.id+'"]').click();
    await empty.getByText(nestedTask.name,{exact:true}).waitFor();
    await shot(empty,'v3-tag-round-trip');
    // Mutate only the synthetic source via the test harness, then reload the reader.
    await seed(p,[['LocalMeta',{id:'maintenance',operationId:'synthetic pending'}]]);
    await p.reload();await p.getByRole('alert').getByText(t('资料维护尚未结束','Data maintenance is pending'),{exact:false}).waitFor();
    assert.deepEqual((await p.evaluate(()=>window.audit)).business,[]);assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);
    // Higher app version must be rejected before any business row read.
    await seed(p,[['LocalMeta',{id:'storage-version',protocol:1,family:'FocusTodoStandalone',appVersion:'99.0.0',schemaVersion:3}]]);
    await p.reload();await p.getByRole('alert').getByText(t('资料由更高版本写入','Data was written by a newer version'),{exact:false}).waitFor();
    assert.deepEqual((await p.evaluate(()=>window.audit)).business,[]);assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);await shot(p,'blocked-newer');
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(absent.external,[]);
    console.log('PASS '+label+' '+engine+' actual blocked startup, readonly list and focus downloads, no getAll or writes, protected sources, cancelled digest, independent restore/reload, folder/tag/schedule/focus links retained in V3 and ledger unchanged');
 }catch(e){
    for(const [key,{page,errors}] of Object.entries({source,target,absent})){
        await shot(page,key+'-failure').catch(()=>{});
        const startup=await page.locator('#prototype-diagnostics').allTextContents().catch(()=>[]);
        if(startup.length||errors.length)console.error(key,{startup,errors});
    }
    throw e;
 }
 finally{await source.context.close();await target.context.close();await absent.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
