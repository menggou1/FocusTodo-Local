const {assert,fs,path,root,evidence,launch,contextFor}=require('./helpers.cjs');
const {createApplication}=require('./core-helpers.cjs');
const {createHash}=require('node:crypto');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');

const standalone=process.argv.includes('--standalone'),dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
const clock=new Date('2026-12-13T10:00:00Z');
async function seed(page,rows,large=false) {
    return page.evaluate(({dbName,rows,large})=>new Promise((resolve,reject)=>{
        const request=indexedDB.open(dbName,4);
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result,tx=db.transaction(['Project','Task','Subtask'],'readwrite');
            for(const [table,row] of rows)tx.objectStore(table).add(row);
            if(large)tx.objectStore('Task').add({id:'unrelated-large',name:'Unrelated huge synthetic task',projectId:'id-task-tasks',state:-1,remark:'x'.repeat(33*1024*1024)});
            tx.oncomplete=()=>{db.close();resolve()};
            tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),{dbName,rows,large});
}
async function snapshot(page){
    return page.evaluate(dbName=>new Promise((resolve,reject)=>{
        const request=indexedDB.open(dbName,4);
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result,names=[...db.objectStoreNames],tx=db.transaction(names,'readonly'),tables={};
            for(const name of names){
                const q=tx.objectStore(name).getAll();
                q.onsuccess=()=>{tables[name]=q.result.map(row=>row.id==='unrelated-large'?{...row,remark:row.remark.length}:row)};
            }
            tx.oncomplete=()=>{db.close();resolve({tables,storage:{...localStorage}})};
            tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),dbName);
}
async function profile(page){
    await page.locator('[data-view=settings]').click();
    await page.locator('[data-settings-tab=account]').click();
}
async function ready(page,url){
    await page.clock.setFixedTime(clock);await page.goto(url);await page.getByTestId('app-shell').waitFor();
    await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.endsWith('FocusTodo.forestState')));
}
async function close(page,dialog,zh){
    await dialog.getByRole('button',{name:zh?'关闭':'Close',exact:true}).last().click();
    await dialog.waitFor({state:'detached'});
}
async function layout(dialog){
    assert(await dialog.evaluate(el=>{const r=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1&&footer.bottom<=r.bottom+1}));
}
function reseal(bytes){
    const payload=JSON.parse(bytes.subarray(9,-32));payload.parts=2;
    const signed=Buffer.concat([bytes.subarray(0,9),Buffer.from(JSON.stringify(payload))]);
    return Buffer.concat([signed,createHash('sha256').update(signed).digest()]);
}
(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const h=await createApplication();let records,unsupported;
    try{
        const project=await h.app.business.command({type:'addProject',values:{name:'Rescue sample',type:1000}});
        const task=await h.app.business.command({type:'addTask',values:{name:'Rescue task',projectId:project.id,remark:'Synthetic 中文 note',priority:2,estimatePomoNum:3,
            rCycle:1,rUnit:'weeks',rValue:'1,3,5',deadline:clock.getTime(),rFirstDeadline:clock.getTime()}});
        const child=await h.app.business.command({type:'addSubtask',values:{name:'Rescue child',taskId:task.id}});
        records=[['Project',project],['Task',task],['Subtask',child]];
        const other=await h.app.business.command({type:'addProject',values:{name:'Unsupported sample',type:1000}});
        const otherTask=await h.app.business.command({type:'addTask',values:{name:'Repeating task',projectId:other.id,rCycle:1,rUnit:'DAY',rValue:'1'}});
        unsupported=[['Project',other],['Task',otherTask]];
    }finally{h.dispose()}
    const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium');
    const source=await contextFor(browser,origin,{locale:'en',colorScheme:'light',viewport:{width:1280,height:850}});
    const target=await contextFor(browser,origin,{locale:'zh-CN',colorScheme:'dark',viewport:{width:375,height:720}});
    try{
        const p=source.page,q=target.page;
        await ready(p,url);await ready(q,url);
        await seed(p,[...records,...unsupported]);await p.reload();await p.getByTestId('app-shell').waitFor();
        // The unrelated 33 MiB row is never loaded by the emergency cursor.
        await seed(p,[],true);await profile(p);
        const before=await snapshot(p);
        await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
        const normal=p.getByRole('dialog',{name:'Download full V3 backup'});
        let downloads=0;p.on('download',()=>downloads++);
        await normal.getByRole('button',{name:'Download backup',exact:true}).click();
        await normal.getByRole('alert').getByText(/32 MiB/).waitFor();
        assert.equal(downloads,0);
        await p.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-full-overlimit.png'),animations:'disabled'});
        await close(p,normal,false);
        await p.getByTestId('settings-page').getByRole('searchbox').fill('Emergency list export');
        await p.getByRole('region',{name:'Search results'}).getByRole('button',{name:'Emergency list export',exact:true}).click();
        await p.getByTestId('data-rescue-menu').click();await p.getByRole('button',{name:'Emergency list export',exact:true}).click();
        const exporter=p.getByRole('dialog',{name:'Emergency list export',exact:true});
        assert.equal(await exporter.locator('.legacy-dialog-tile').count(),1);
        const select=exporter.getByRole('combobox',{name:'Choose list',exact:true});
        await select.click();await exporter.getByRole('listbox').getByRole('option',{name:'Unsupported sample',exact:true}).click();
        await exporter.getByRole('button',{name:'Download emergency batch',exact:true}).click();
        await exporter.getByRole('alert').getByText(/outside the supported scope/).waitFor();
        assert.equal(downloads,0);
        await select.click();await exporter.getByRole('listbox').getByRole('option',{name:'Rescue sample',exact:true}).click();
        assert.equal(await select.inputValue(),records[0][1].id);
        await layout(exporter);
        await p.setViewportSize({width:375,height:720});await p.emulateMedia({colorScheme:'dark'});
        await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
        await select.click();await exporter.getByRole('listbox').getByRole('option',{name:'Rescue sample',exact:true}).click();
        await layout(exporter);
        await p.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-export-375.png'),animations:'disabled'});
        await p.setViewportSize({width:1280,height:850});await p.emulateMedia({colorScheme:'light'});
        await p.waitForFunction(()=>document.documentElement.dataset.theme==='light');
        // Download initiation failure is a read-only, retryable operation.
        await p.evaluate(()=>{const original=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(...args){if(this.download.endsWith('.ftrescue')){HTMLAnchorElement.prototype.click=original;throw Error('Synthetic failure')}return original.apply(this,args)}});
        const downloadBtn=exporter.getByRole('button',{name:'Download emergency batch',exact:true});
        await downloadBtn.click();await exporter.getByRole('alert').getByText(/operation did not complete/).waitFor();assert.equal(downloads,0);
        // Hold the real checksum result and cancel before it can launch a download.
        await p.evaluate(()=>{const original=SubtleCrypto.prototype.digest;SubtleCrypto.prototype.digest=function(...args){
            if(new TextDecoder().decode(new Uint8Array(args[1]).subarray(0,8))==='FTRESCUE'){
                SubtleCrypto.prototype.digest=original;
                return new Promise((resolve,reject)=>{window.releaseRescueDigest=()=>original.apply(this,args).then(resolve,reject)});
            }
            return original.apply(this,args);
        }});
        await downloadBtn.click();await p.waitForFunction(()=>typeof window.releaseRescueDigest==='function');
        await exporter.getByRole('button',{name:'Cancel',exact:true}).click();
        await p.evaluate(()=>window.releaseRescueDigest());
        assert.equal(downloads,0);

        const [file]=await Promise.all([p.waitForEvent('download'),downloadBtn.click()]);
        assert.match(file.suggestedFilename(),/\.ftrescue$/);
        const bytes=fs.readFileSync(await file.path());assert.equal(bytes.subarray(0,8).toString(),'FTRESCUE');
        const payload=JSON.parse(bytes.subarray(9,-32));
        assert(payload.excluded.includes('forest-ledger')&&payload.excluded.includes('other-lists'));
        assert.deepEqual(payload.counts,{lists:1,tasks:1,subtasks:1});assert.equal(payload.part,1);assert.equal(payload.parts,1);
        assert.deepEqual(payload.project,records[0][1]);assert.deepEqual(payload.tasks,[records[1][1]]);assert.deepEqual(payload.subtasks,[records[2][1]]);
        await exporter.getByRole('status').getByText(/Download started/).waitFor();
        await p.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-export-1280.png'),animations:'disabled'});
        await close(p,exporter,false);assert.deepEqual(await snapshot(p),before);
        assert.equal(downloads,1);

        await q.locator('.workspace-add-task input').fill('Existing target task');await q.locator('.workspace-add-task input').press('Enter');
        await profile(q);
        const original=await snapshot(q);
        const entry=q.getByRole('button',{name:'恢复应急清单',exact:true}),modal=q.getByRole('dialog',{name:'恢复应急清单',exact:true});
        await q.getByTestId('data-rescue-menu').click();await entry.click();
        const choose=modal.getByRole('button',{name:'选择应急文件',exact:true}),restore=modal.getByRole('button',{name:'确认新增批次',exact:true});
        async function pick(buffer){
            const chooser=q.waitForEvent('filechooser');await choose.click();
            await (await chooser).setFiles({name:'synthetic.ftrescue',mimeType:'application/octet-stream',buffer});
        }
        await pick(reseal(bytes));await modal.getByRole('alert').getByText(/批次或记录数不完整/).waitFor();assert(await restore.isDisabled());
        const bad=Buffer.from(bytes);bad[bad.length-1]^=1;
        await pick(bad);await modal.getByRole('alert').getByText(/校验和不匹配/).waitFor();assert(await restore.isDisabled());
        await pick(bytes);await modal.getByRole('region',{name:'批次摘要'}).waitFor();
        await layout(modal);await q.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-preview-375.png'),animations:'disabled'});
        assert.deepEqual(await snapshot(q),original);
        await q.keyboard.press('Escape');await modal.waitFor({state:'detached'});assert.deepEqual(await snapshot(q),original);
        await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await modal.getByRole('region',{name:'批次摘要'}).waitFor();
        await restore.click();const success=modal.getByRole('status').getByText(/已新增此批次/);await success.waitFor();
        assert(await success.evaluate(el=>{const r=el.getBoundingClientRect(),b=el.closest('.v3-backup-body').getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1}));

        await layout(modal);await q.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-restored-375.png'),animations:'disabled'});
        await close(q,modal,true);await q.reload();await q.getByTestId('app-shell').waitFor();
        const after=await snapshot(q);
        for(const [table,row] of records)assert.deepEqual(after.tables[table].find(value=>value.id===row.id),row);
        assert(after.tables.Task.some(row=>row.name==='Existing target task'));
        assert.deepEqual(after.tables.Pomodoro,original.tables.Pomodoro);
        assert.deepEqual(after.tables.Schedule,original.tables.Schedule);
        assert.deepEqual(after.storage,original.storage);
        // The restored rows are usable from the actual workspace, not just IDB.
        await q.setViewportSize({width:1280,height:850});
        await q.getByRole('button',{name:'Rescue sample',exact:true}).click();
        await q.getByRole('button',{name:'Rescue task',exact:true}).click();
        await q.locator('.workspace-details .legacy-subtask-name').waitFor();
        assert((await q.locator('.workspace-details .legacy-subtask-name').evaluate(el=>el.value||el.textContent)).includes('Rescue child'));
        await q.setViewportSize({width:375,height:720});
        await profile(q);await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await modal.getByRole('region',{name:'批次摘要'}).waitFor();
        await restore.click();await modal.getByRole('alert').getByText(/全部原始记录已存在/).waitFor();
        assert.deepEqual(await snapshot(q),after);
        await close(q,modal,true);
        // Different content under an existing original ID is a conflict,
        // not a duplicate or a license to replace.
        await q.evaluate(({dbName,id})=>new Promise((resolve,reject)=>{
            const r=indexedDB.open(dbName,4);r.onsuccess=()=>{const db=r.result,tx=db.transaction('Task','readwrite'),store=tx.objectStore('Task'),get=store.get(id);
              get.onsuccess=()=>store.put({...get.result,name:'Edited target task'});
              tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}};
        }),{dbName,id:records[1][1].id});
        const edited=await snapshot(q);
        await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await modal.getByRole('region',{name:'批次摘要'}).waitFor();
        await restore.click();await modal.getByRole('alert').getByText(/相同标识或关联冲突/).waitFor();
        await q.screenshot({path:path.join(evidence,(standalone?'standalone':'formal')+'-rescue-conflict-375.png'),animations:'disabled'});
        assert.deepEqual(await snapshot(q),edited);
        await close(q,modal,true);
        assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
        console.log('PASS '+(standalone?'standalone':'formal')+' emergency list: full V3 over limit, unsupported list rejected, settings search, isolated export, download failure/retry, cancelled checksum, missing/tampered batch, preview cancel, atomic add, reload, duplicate/conflict, no settings/history/forest writes, 1280 light & 375 dark');
    }catch(error){
        await source.page.screenshot({path:path.join(evidence,'rescue-source-failure.png')}).catch(()=>{});
        await target.page.screenshot({path:path.join(evidence,'rescue-target-failure.png')}).catch(()=>{});
        throw error;
    }finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
