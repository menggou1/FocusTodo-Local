/* Permanent erasure is executed only in these isolated synthetic profiles. */
const {assert,fs,path,root,evidence,launch,contextFor,readV3Download}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),zh=standalone,label=standalone?'standalone':'formal';
const dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6',prefix=standalone?'FocusTodoStandalone.data.':'';
const t=(en,cn)=>zh?cn:en,clock=new Date('2026-12-14T06:00:00Z');
const shot=(p,name)=>p.screenshot({path:path.join(evidence,label+'-purge-'+name+'.png'),animations:'disabled'});
const task=(page,name)=>page.getByTestId('task-row').filter({has:page.getByRole('button',{name,exact:true})});
const menu=(page,label)=>page.getByRole('menu').getByRole('menuitem',{name:label,exact:true});
const ready=async(p,url)=>{await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();await p.waitForFunction(key=>JSON.parse(localStorage.getItem(key)||'{}').version===2,prefix+'FocusTodo.forestState')};
const select=async(p,name)=>{await p.locator('.workspace-sidebar').getByRole('button',{name,exact:true}).click();await p.locator('main h1').getByText(name,{exact:true}).waitFor()};
const action=async(p,name,entry)=>{await task(p,name).click({button:'right'});await menu(p,entry).click()};
async function create(p,name){const input=p.locator('main .workspace-add-task input');await input.fill(name);await input.press('Enter');await task(p,name).waitFor();return task(p,name).getAttribute('data-task-id')}
async function state(p){
    return p.evaluate(dbName=>new Promise((resolve,reject)=>{
        const q=indexedDB.open(dbName,4);q.onerror=()=>reject(q.error);q.onsuccess=()=>{
            const db=q.result,names=[...db.objectStoreNames],tx=db.transaction(names,'readonly'),tables={};
            for(const name of names){const r=tx.objectStore(name).getAll();r.onsuccess=()=>tables[name]=r.result}
            tx.oncomplete=()=>{db.close();resolve({tables,storage:{...localStorage}})};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),dbName);
}
async function put(p,table,rows){
    await p.evaluate(({dbName,table,rows})=>new Promise((resolve,reject)=>{
        const q=indexedDB.open(dbName,4);q.onerror=()=>reject(q.error);q.onsuccess=()=>{
            const db=q.result,tx=db.transaction(table,'readwrite');
            for(const row of rows)tx.objectStore(table).put(row);
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),{dbName,table,rows});
}
async function layout(dialog){
    assert(await dialog.evaluate(el=>{const r=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1&&f.bottom<=r.bottom+1}));
}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium');
 const source=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:{width:1280,height:850}});
 const target=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
 const name=t('Erase synthetic group','合成永久删除任务'),neighbor=t('Keep recycled neighbor','保留回收站邻项'),active=t('Keep active neighbor','保留活动邻项'),trash=t('Trash','回收站'),tasks=t('Tasks','任务');
 const reviewTitle=t('Check permanent deletion','永久删除预检'),confirmTitle=t('Confirm permanent deletion','再次确认永久删除');
 try{
    const p=source.page,q=target.page;await ready(p,url);
    await put(p,'Project',[{id:'near-live-list',type:1000,state:0,name:'Live-list-fixture',order:10000,parentId:'',color:'4670F6'},
        {id:'near-deleted-list',type:1000,state:-1,name:'Deleted-list-fixture',order:20000,parentId:'',color:'4670F6'}]);
    await put(p,'Task',[{id:'older-legacy',projectId:'near-deleted-list',state:-1,name:'Historical tombstone'}]);
    await p.reload();await p.getByTestId('app-shell').waitFor();
    await select(p,tasks);
    const id=await create(p,name);await task(p,name).getByRole('button',{name,exact:true}).click();
    await p.locator('#new-subtask').fill('Erase synthetic child body');await p.locator('#new-subtask').press('Enter');
    await p.getByText('Erase synthetic child body',{exact:true}).waitFor();
    await p.locator('main h1').click();const near=await create(p,neighbor),live=await create(p,active);
    async function move(p,name){
        await action(p,name,t('Delete Task','删除任务'));
        const dialog=p.locator('dialog.legacy-task-delete[open]');
        await dialog.getByRole('button',{name:t('Move to Trash','移入回收站'),exact:true}).click();await dialog.waitFor({state:'detached'});
    }
    await move(p,name);await move(p,neighbor);await select(p,trash);
    if(zh)await p.setViewportSize({width:375,height:740});
    const preview=p.getByRole('dialog',{name:reviewTitle,exact:true}),confirm=p.getByRole('dialog',{name:confirmTitle,exact:true});
    const open=async()=>{await action(p,name,reviewTitle);await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).waitFor()};
    const arm=async()=>{await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).click();await confirm.waitFor()};
    const purge=()=>confirm.getByRole('button',{name:t('Permanently delete','永久删除'),exact:true}).click();
    const initial=await state(p),child=initial.tables.Subtask.find(row=>row.taskId===id);
    assert(child);assert.equal(await p.getByTestId('trash-total').textContent(),'3');
    // Legacy unclaimed task reward is explicitly excluded, not silently lost.
    const walletKey=prefix+'FocusTodo.forestState',wallet=initial.storage[walletKey],pending=JSON.parse(wallet);
    pending.pending.push({itemType:1,id,date:Date.now()-86400000,powerValue:5});
    await p.evaluate(({key,value})=>localStorage.setItem(key,value),{key:walletKey,value:JSON.stringify(pending)});
    await action(p,name,reviewTitle);await preview.getByText(t(/Linked unclaimed rewards exist/,/仍有关联未领取奖励/)).waitFor();
    assert.equal(await preview.getByRole('rowheader',{name:t('Unclaimed linked sunlight','关联未领取阳光')}).locator('..').getByRole('cell').textContent(),'5 g');
    assert.equal(await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).count(),0);await shot(p,'pending-blocked');
    await p.keyboard.press('Escape');await preview.waitFor({state:'detached'});
    await p.evaluate(({key,value})=>localStorage.setItem(key,value),{key:walletKey,value:wallet});
    assert.deepEqual(await state(p),initial);
    await open();assert.equal(await preview.getByRole('rowheader',{name:t('Original list','原清单')}).locator('..').getByRole('cell').textContent(),tasks);
    await layout(preview);await shot(p,'review');
    await p.keyboard.press('Escape');await preview.waitFor({state:'detached'});assert.deepEqual(await state(p),initial);
    await open();await arm();await layout(confirm);await shot(p,'confirmation');
    await confirm.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();await confirm.waitFor({state:'detached'});assert.deepEqual(await state(p),initial);
    await arm();
    // Another real page restores this task while the final confirmation is open.
    const other=await source.context.newPage();await ready(other,url);await select(other,trash);await action(other,name,t('Restore task','恢复任务'));
    await task(other,name).waitFor({state:'detached'});await confirm.waitFor({state:'detached'});
    await preview.getByText(t(/no longer available for inspection/,/已不可预检/)).waitFor();
    await p.keyboard.press('Escape');await preview.waitFor({state:'detached'});
    await select(other,tasks);await task(other,name).waitFor();await move(other,name);await other.close();
    await task(p,name).waitFor();await open();
    // Change the group via a synthetic stale writer without a broadcast.
    await arm();const group=await state(p),member=group.tables.Subtask.find(row=>row.id===child.id);
    await put(p,'Subtask',[{...member,name:'Changed linked child'}]);
    await purge();await confirm.waitFor({state:'detached'});await preview.getByRole('alert').getByText(t(/related data changed/,/相关资料已变化/)).waitFor();
    const changed=await state(p);assert.equal(changed.tables.Task.find(row=>row.id===id).trash.version,1);
    assert.equal(changed.tables.Subtask.find(row=>row.id===child.id).name,'Changed linked child');
    await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).waitFor();
    await arm();
    // Reject a real mid-transaction write after the child fence was queued.
    await p.evaluate(()=>{const native=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,...args){
        if(this.name==='Task'&&value?.trash?.version===2){IDBObjectStore.prototype.put=native;throw new DOMException('Synthetic quota','QuotaExceededError')}
        return native.call(this,value,...args)
    }});
    await purge();await confirm.waitFor({state:'detached'});await preview.getByRole('alert').getByText(t(/could not be confirmed/,/无法确认永久删除结果/)).waitFor();
    assert.deepEqual(await state(p),changed);
    await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).waitFor();await arm();
    const lateLedger=JSON.parse(changed.storage[walletKey]);
    lateLedger.pending.push({itemType:1,id,date:clock.valueOf(),powerValue:5});
    const foreignLedger=JSON.stringify(lateLedger);
    await p.evaluate(({walletKey,foreignLedger})=>{
        const native=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=native.call(this,value,...args);
            if(this.name==='Task'&&value?.trash?.version===2){
                IDBObjectStore.prototype.put=native;
                request.addEventListener('success',()=>localStorage.setItem(walletKey,foreignLedger),{once:true});
            }
            return request;
        };
    },{walletKey,foreignLedger});
    await purge();await confirm.waitFor({state:'detached'});
    await preview.getByRole('alert').getByText(t(/related data changed/,/相关资料已变化/)).waitFor();
    assert.deepEqual(await state(p),{...changed,storage:{...changed.storage,[walletKey]:foreignLedger}});
    await shot(p,'late-ledger-rollback');
    await p.evaluate(({walletKey,value})=>localStorage.setItem(walletKey,value),{walletKey,value:changed.storage[walletKey]});
    await p.keyboard.press('Escape');await preview.waitFor({state:'detached'});await open();
    await preview.getByRole('button',{name:t('Permanently delete…','永久删除…'),exact:true}).waitFor();await arm();await purge();
    await preview.waitFor({state:'detached'});await task(p,name).waitFor({state:'detached'});
    assert.equal(await p.getByTestId('trash-total').textContent(),'2');await shot(p,'after');
    const after=await state(p),fence={id,state:-1,trash:{version:2,permanent:true}},childFence={id:child.id,state:-1,taskId:id,trashGroup:{version:2,permanent:true}};
    assert.deepEqual(after.tables.Task.find(row=>row.id===id),fence);assert.deepEqual(after.tables.Subtask.find(row=>row.id===child.id),childFence);
    assert.deepEqual(after.tables.Task.filter(row=>row.id!==id),changed.tables.Task.filter(row=>row.id!==id));
    assert.deepEqual(after.tables.Project,changed.tables.Project);assert.deepEqual(after.tables.Pomodoro,changed.tables.Pomodoro);assert.deepEqual(after.tables.Schedule,changed.tables.Schedule);
    assert.deepEqual(after.storage,changed.storage);assert(after.tables.Task.some(row=>row.id===near)&&after.tables.Task.some(row=>row.id===live));
    // Reload and real complete V3 download/restore in a different profile.
    await p.setViewportSize({width:1280,height:850});await p.reload();await p.getByTestId('app-shell').waitFor();await select(p,trash);
    assert.equal(await p.getByTestId('trash-total').textContent(),'2');assert.equal(await task(p,name).count(),0);
    await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=data]').click();
    const title=t('Download full V3 backup','下载完整 V3 备份');await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:title,exact:true}).click();
    const v3=p.getByRole('dialog',{name:title}),[download]=await Promise.all([p.waitForEvent('download'),v3.getByRole('button',{name:t('Download backup','下载备份'),exact:true}).click()]);
    const payload=await readV3Download(download);assert.deepEqual(payload.indexedDB.Task.find(row=>row.id===id),fence);assert.deepEqual(payload.indexedDB.Subtask.find(row=>row.id===child.id),childFence);
    assert(!JSON.stringify(payload).includes(name));assert(!JSON.stringify(payload).includes('Changed linked child'));
    await v3.getByRole('button',{name:t('Close','关闭'),exact:true}).click();await v3.waitFor({state:'detached'});
    await p.getByTestId('data-export-menu').click();await p.getByTestId('backup-v2-compat').click();
    const compat=p.locator('.legacy-backup-export');
    await compat.getByText(t(/permanent deletion ID fences/,/永久删除 ID 防护标记/)).waitFor();
    const [lossy]=await Promise.all([p.waitForEvent('download'),compat.getByRole('button',{name:t('Download lossy V2','下载有损 V2'),exact:true}).click()]);
    const projected=JSON.parse(fs.readFileSync(await lossy.path(),'utf8'));
    assert(!projected.indexedDB.Task.some(row=>row.id===id));assert(!projected.indexedDB.Subtask.some(row=>row.id===child.id));
    assert.equal((await state(p)).storage[prefix+'FocusTodo.forestState'],after.storage[prefix+'FocusTodo.forestState']);
    await ready(q,url);await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=data]').click();
    await q.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();const restore=q.getByRole('dialog',{name:'Inspect V3 backup'});
    await restore.locator('input[type=file]').setInputFiles({name:'synthetic-purge.ftbackup',mimeType:'application/octet-stream',buffer:fs.readFileSync(await download.path())});
    await restore.getByRole('button',{name:'Inspect file'}).click();await restore.getByRole('region',{name:'Backup summary'}).waitFor();
    const safety=q.waitForEvent('download');await restore.getByRole('button',{name:'Replace data and restore V3'}).click();await safety;
    await q.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'hidden'});await q.reload();await q.getByTestId('app-shell').waitFor();await select(q,'Trash');
    const restored=await state(q);assert.deepEqual(restored.tables.Task.find(row=>row.id===id),fence);assert.deepEqual(restored.tables.Subtask.find(row=>row.id===child.id),childFence);
    assert.equal(await q.getByTestId('trash-total').textContent(),'2');assert.equal(await task(q,name).count(),0);
    assert.deepEqual(restored.tables.Project,after.tables.Project);assert.equal(restored.storage[prefix+'FocusTodo.forestState'],after.storage[prefix+'FocusTodo.forestState']);
    await shot(q,'restored');
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
    console.log('PASS '+label+' actual Trash two confirmations, cancellation, cross-tab restore, stale write rejection, mid-transaction rollback, permanent body erasure with ID fences, neighbours/ledger unchanged, V3 download/recovery/reload, viewport/theme');
 }catch(e){await shot(source.page,'failure').catch(()=>{});await shot(target.page,'target-failure').catch(()=>{});throw e}
 finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
