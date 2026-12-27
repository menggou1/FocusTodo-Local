const {assert,fs,path,root,evidence,launch,contextFor,readV3Archive}=require('./helpers.cjs');
const {createApplication}=require('./core-helpers.cjs');
const {createHash}=require('node:crypto');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
const clock=new Date('2026-12-13T12:00:00Z'),date='2026-12-10',start=Date.parse(date+'T00:00:00+08:00'),end=start+86400000;
const label=standalone?'standalone':'formal';
const row=(id,at,extra={})=>({id,objType:'POMODORO',state:0,creationDate:at,endDate:at,interval:3600,pomodoroInterval:1500,taskId:'',subtaskId:'',isManual:true,sync:0,...extra});
async function seed(page,rows,large=false){
    return page.evaluate(({dbName,rows,large})=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(dbName,4);r.onerror=()=>reject(r.error);r.onsuccess=()=>{
            const db=r.result,tx=db.transaction(['Project','Task','Subtask','Pomodoro'],'readwrite');
            for(const [table,value]of rows)tx.objectStore(table).add(value);
            if(large)tx.objectStore('Task').add({id:'unrelated-large',name:'Synthetic oversized task',projectId:'id-task-tasks',state:-1,remark:'x'.repeat(33*1024*1024)});
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),{dbName,rows,large});
}
async function snapshot(page){
    return page.evaluate(dbName=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(dbName,4);r.onerror=()=>reject(r.error);r.onsuccess=()=>{
            const db=r.result,names=[...db.objectStoreNames],tx=db.transaction(names,'readonly'),tables={};
            for(const name of names){const q=tx.objectStore(name).getAll();q.onsuccess=()=>{tables[name]=q.result.map(value=>value.id==='unrelated-large'?{...value,remark:value.remark.length}:value)}}
            tx.oncomplete=()=>{db.close();resolve({tables,storage:{...localStorage}})};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),dbName);
}
const profile=async p=>{await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click()};
const ready=async(p,url)=>{await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();await p.waitForFunction(()=>Object.keys(localStorage).some(key=>key.endsWith('FocusTodo.forestState')))};
const close=async(dialog,zh)=>{await dialog.getByRole('button',{name:zh?'关闭':'Close',exact:true}).last().click();await dialog.waitFor({state:'detached'})};
async function layout(dialog){assert(await dialog.evaluate(el=>{const r=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1&&footer.bottom<=r.bottom+1}))}
const ledger=snapshot=>Object.entries(snapshot.storage).find(([key])=>key.endsWith('FocusTodo.forestState'))[1];
const shot=(p,name)=>p.screenshot({path:path.join(evidence,label+'-focus-rescue-'+name+'.png'),animations:'disabled'});
function broken(bytes){const p=JSON.parse(bytes.subarray(9,-32));p.parts=2;const signed=Buffer.concat([bytes.subarray(0,9),Buffer.from(JSON.stringify(p))]);return Buffer.concat([signed,createHash('sha256').update(signed).digest()])}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const h=await createApplication();let refs,records;
 try{
    const project=await h.app.business.command({type:'addProject',values:{name:'History rescue list',type:1000}});
    const task=await h.app.business.command({type:'addTask',values:{name:'History linked task',projectId:project.id}});
    const child=await h.app.business.command({type:'addSubtask',values:{name:'History linked child',taskId:task.id}});
    refs=[['Project',project],['Task',task],['Subtask',child]];
    records=[row('rescue-boundary',start),row('history-timer:1',start+7200000,{sessionId:'history-timer',blockId:'history-timer:block:1',isManual:false,sync:1,taskId:task.id,subtaskId:child.id})];
 }finally{h.dispose()}
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium');
 const source=await contextFor(browser,origin,{locale:'en',colorScheme:'light',viewport:{width:1280,height:850}});
 const target=await contextFor(browser,origin,{locale:'zh-CN',colorScheme:'dark',viewport:{width:375,height:720}});
 try{
    const p=source.page,q=target.page;await ready(p,url);await ready(q,url);
    await seed(p,[...refs,...[...records,row('outside-end',end),row('deleted-history',start+1,{state:-1})].map(value=>['Pomodoro',value])]);
    await p.reload();await p.getByTestId('app-shell').waitFor();
    await seed(p,[],true);await profile(p);const before=await snapshot(p);
    let downloads=0;p.on('download',()=>downloads++);
    await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
    const normal=p.getByRole('dialog',{name:'Download full V3 backup'});
    await normal.getByRole('button',{name:'Download backup',exact:true}).click();
    await normal.getByRole('alert').getByText(/32 MiB/).waitFor();assert.equal(downloads,0);await close(normal,false);
    await p.getByTestId('settings-page').getByRole('searchbox').fill('Emergency focus history export');
    await p.getByRole('region',{name:'Search results'}).getByRole('button',{name:'Emergency focus history export',exact:true}).click();
    await p.getByTestId('data-rescue-menu').click();await p.getByRole('button',{name:'Emergency focus history export',exact:true}).click();
    const exporter=p.getByRole('dialog',{name:'Emergency focus history export',exact:true});
    const first=exporter.getByLabel('Start date',{exact:true}),last=exporter.getByLabel('End date (inclusive)',{exact:true}),submit=exporter.getByRole('button',{name:'Download emergency batch',exact:true});
    await first.fill('2026-10-01');await last.fill(date);await submit.click();
    await exporter.getByRole('alert').getByText(/31 local calendar days/).waitFor();assert.equal(downloads,0);
    await first.fill(date);await last.fill(date);
    await layout(exporter);await p.setViewportSize({width:375,height:720});await p.emulateMedia({colorScheme:'dark'});
    await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await layout(exporter);
    assert(await last.evaluate(el=>{const r=el.getBoundingClientRect(),b=el.closest('.v3-backup-body').getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom}));
    await shot(p,'export-375');
    await p.setViewportSize({width:1280,height:850});await p.emulateMedia({colorScheme:'light'});
    await p.waitForFunction(()=>document.documentElement.dataset.theme==='light');
    // Reject actual anchor launch failure; retry the exact same read-only batch.
    await p.evaluate(()=>{const old=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(...args){if(this.download.endsWith('.ftrescue')){HTMLAnchorElement.prototype.click=old;throw Error('Synthetic failure')}return old.apply(this,args)}});
    await submit.click();await exporter.getByRole('alert').getByText(/operation did not complete/).waitFor();assert.equal(downloads,0);
    await p.evaluate(()=>{const original=SubtleCrypto.prototype.digest;SubtleCrypto.prototype.digest=function(...args){
        if(new TextDecoder().decode(new Uint8Array(args[1]).subarray(0,8))==='FTRESCUE'){
            SubtleCrypto.prototype.digest=original;return new Promise((resolve,reject)=>{window.releaseFocusRescue=()=>original.apply(this,args).then(resolve,reject)});
        }
        return original.apply(this,args);
    }});
    await submit.click();await p.waitForFunction(()=>typeof window.releaseFocusRescue==='function');
    await exporter.getByRole('button',{name:'Cancel',exact:true}).click();await p.evaluate(()=>window.releaseFocusRescue());
    assert.equal(downloads,0);

    const [file]=await Promise.all([p.waitForEvent('download'),submit.click()]);
    assert.match(file.suggestedFilename(),/\.ftrescue$/);const bytes=fs.readFileSync(await file.path()),payload=JSON.parse(bytes.subarray(9,-32));
    assert.equal(payload.kind,'focus-range');assert.equal(payload.range.start,start);assert.equal(payload.range.end,end);
    assert.deepEqual(payload.counts,{records:2,deleted:1});assert.deepEqual(payload.records,records.map(r=>({...r,sync:0,emergencyHistory:true})));
    await exporter.getByRole('status').getByText(/Download started/).waitFor();await layout(exporter);await shot(p,'export-1280');
    await close(exporter,false);assert.deepEqual(await snapshot(p),before);assert.equal(downloads,1);

    await profile(q);const original=await snapshot(q);
    const entry=q.getByRole('button',{name:'恢复应急专注历史',exact:true}),modal=q.getByRole('dialog',{name:'恢复应急专注历史',exact:true});
    await q.getByTestId('data-rescue-menu').click();await entry.click();
    const choose=modal.getByRole('button',{name:'选择应急文件',exact:true}),restore=modal.getByRole('button',{name:'确认新增批次',exact:true});
    async function pick(buffer){const chooser=q.waitForEvent('filechooser');await choose.click();await (await chooser).setFiles({name:'history.ftrescue',mimeType:'application/octet-stream',buffer})}
    const preview=()=>modal.getByRole('region',{name:'批次摘要'}).waitFor();
    await pick(broken(bytes));await modal.getByRole('alert').getByText(/批次或记录数不完整/).waitFor();assert(await restore.isDisabled());
    const bad=Buffer.from(bytes);bad[bad.length-1]^=1;await pick(bad);await modal.getByRole('alert').getByText(/校验和不匹配/).waitFor();assert(await restore.isDisabled());
    await pick(bytes);await preview();await restore.click();await modal.getByRole('alert').getByText(/必要的任务、子任务或清单引用缺失/).waitFor();
    assert.deepEqual(await snapshot(q),original);await shot(q,'missing-reference-375');await close(modal,true);
    await seed(q,refs);await q.reload();await q.getByTestId('app-shell').waitFor();
    // Capture a settled forest before adding rescued history.
    await q.locator('[data-view=forest]').click();
    await q.waitForFunction(()=>{const key=Object.keys(localStorage).find(k=>k.endsWith('FocusTodo.forestState'));return JSON.parse(localStorage.getItem(key))?.achievements!==undefined});
    await q.getByTestId('close-page').click();await profile(q);const prior=await snapshot(q);
    await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await preview();await layout(modal);await shot(q,'preview-375');
    await q.keyboard.press('Escape');await modal.waitFor({state:'detached'});assert.deepEqual(await snapshot(q),prior);
    await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await preview();
    // Abort the transaction after the first actual add; current rows stay unchanged.
    await q.evaluate(()=>{const old=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(value,...args){if(this.name==='Pomodoro'&&value.id==='history-timer:1'){IDBObjectStore.prototype.add=old;throw Error('Synthetic second add failure')}return old.call(this,value,...args)}});
    await restore.click();await modal.getByRole('alert').getByText(/无法读取文件或写入目标资料库/).waitFor();assert.deepEqual(await snapshot(q),prior);
    await restore.click();await modal.getByRole('status').getByText(/已新增此批次/).waitFor();await layout(modal);await shot(q,'restored-375');
    await close(modal,true);await q.reload();await q.getByTestId('app-shell').waitFor();
    const after=await snapshot(q);assert.deepEqual(after.tables.Pomodoro,records.map(r=>({...r,sync:0,emergencyHistory:true})).sort((a,b)=>a.id.localeCompare(b.id)));
    assert.deepEqual(after.tables.Task,prior.tables.Task);assert.deepEqual(after.tables.Subtask,prior.tables.Subtask);
    assert.equal(ledger(after),ledger(prior));
    await q.locator('[data-view=forest]').click();await q.getByTestId('forest-page').locator('.forest-capacity strong').waitFor();
    await q.getByTestId('close-page').click();
    assert.equal(ledger(await snapshot(q)),ledger(prior),'No recovered record or focus achievement may change sunlight or pending ledger');
    await q.locator('[data-view=reports]').click();await q.getByLabel('报表日期',{exact:true}).fill(date);
    await q.waitForFunction(()=>document.querySelector('[data-testid=report-total]')?.textContent==='60');
    await shot(q,'reports-375');await q.getByTestId('close-page').click();
    await profile(q);await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await preview();await restore.click();
    await modal.getByRole('alert').getByText(/全部原始记录已存在/).waitFor();assert.deepEqual((await snapshot(q)).tables.Pomodoro,after.tables.Pomodoro);await close(modal,true);
    await q.evaluate(dbName=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(dbName,4);r.onsuccess=()=>{const db=r.result,tx=db.transaction('Pomodoro','readwrite'),store=tx.objectStore('Pomodoro'),get=store.get('rescue-boundary');
            get.onsuccess=()=>store.put({...get.result,interval:5400});tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}};
    }),dbName);
    const edited=await snapshot(q);await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(bytes);await preview();await restore.click();
    await modal.getByRole('alert').getByText(/相同标识或关联冲突/).waitFor();assert.deepEqual(await snapshot(q),edited);await shot(q,'conflict-375');await close(modal,true);

    // Full V3 keeps the flag; this is not a safety backup nor a lossy legacy export.
    await q.getByTestId('data-export-menu').click();await q.getByRole('button',{name:'下载完整 V3 备份',exact:true}).click();
    const v3=q.getByRole('dialog',{name:'下载完整 V3 备份',exact:true});
    const [full]=await Promise.all([q.waitForEvent('download'),v3.getByRole('button',{name:'下载备份',exact:true}).click()]);
    const archive=await readV3Archive(fs.readFileSync(await full.path()));assert(archive.indexedDB.Pomodoro.every(r=>r.emergencyHistory===true));await close(v3,true);
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
    console.log('PASS '+label+' date-range emergency focus: unrelated V3 oversize, bounded whole records, source dates/references, download failure/retry, cancelled checksum, missing/tampered batches, missing target refs, cancellation, real mid-write rollback, restored/reloaded reports, duplicate/conflict, unchanged forest, full V3 flag, 1280 light/375 dark');
 }catch(error){await source.page.screenshot({path:path.join(evidence,label+'-focus-source-failure.png')}).catch(()=>{});await target.page.screenshot({path:path.join(evidence,label+'-focus-target-failure.png')}).catch(()=>{});throw error}
 finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
