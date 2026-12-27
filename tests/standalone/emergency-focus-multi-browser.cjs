const {assert,fs,path,root,evidence,launch,contextFor,readV3Archive}=require('./helpers.cjs');
const {createApplication}=require('./core-helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
const large=process.argv.includes('--large');
const clock=new Date('2026-12-13T12:00:00Z'),date=large?'2026-12-02':'2026-12-10',day=86400000,start=Date.parse(date+'T00:00:00+08:00');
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
const shot=(p,name)=>p.screenshot({path:path.join(evidence,label+'-multi-focus-rescue-'+name+'.png'),animations:'disabled'});

(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const h=await createApplication();let refs,records;
 const dates=Array.from({length:large?8:2},(_,i)=>new Date(start+i*day+36000000).toISOString().slice(0,10));
 try{
    const project=await h.app.business.command({type:'addProject',values:{name:'Multi rescue list',type:1000}});
    const task=await h.app.business.command({type:'addTask',values:{name:'Multi linked task',projectId:project.id}});
    const child=await h.app.business.command({type:'addSubtask',values:{name:'Multi linked child',taskId:task.id}});
    refs=[['Project',project],['Task',task],['Subtask',child]];
    records=dates.flatMap((_,i)=>Array.from({length:large?200:1},(_,j)=>row(
        i===1&&j===0?'multi-second':!large?'multi-first':`multi-${i}-${String(j).padStart(3,'0')}`,start+i*day+3600000+j*1500,
        i%2===1?{taskId:task.id,subtaskId:child.id}:{}))).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 }finally{h.dispose()}
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium');
 const source=await contextFor(browser,origin,{locale:'en',colorScheme:'light',viewport:{width:1280,height:850}});
 const zh=standalone,t=(en,cn)=>zh?cn:en;
 const target=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:zh?{width:375,height:720}:{width:1280,height:850}});
 try{
    const p=source.page,q=target.page;await ready(p,url);await ready(q,url);
    await seed(p,[...refs,...records.map(value=>['Pomodoro',value])]);await p.reload();await p.getByTestId('app-shell').waitFor();
    await profile(p);const before=await snapshot(p);
    await p.getByTestId('data-rescue-menu').click();await p.getByRole('button',{name:'Emergency focus history export',exact:true}).click();
    const exporter=p.getByRole('dialog',{name:'Emergency focus history export',exact:true}),files=[];
    for(const date of dates){
        await exporter.getByLabel('Start date',{exact:true}).fill(date);await exporter.getByLabel('End date (inclusive)',{exact:true}).fill(date);
        const [file]=await Promise.all([p.waitForEvent('download'),exporter.getByRole('button',{name:'Download emergency batch',exact:true}).click()]);
        files.push({name:date+'.ftrescue',mimeType:'application/octet-stream',buffer:fs.readFileSync(await file.path())});
    }
    await close(exporter,false);assert.deepEqual(await snapshot(p),before);
    const firstFiles=files.slice(0,large?4:2),remainingFiles=files.slice(firstFiles.length);
    await profile(q);
    const title=t('Restore emergency focus history','恢复应急专注历史'),entry=q.getByRole('button',{name:title,exact:true}),modal=q.getByRole('dialog',{name:title,exact:true});
    const choose=modal.getByRole('button',{name:t('Choose emergency file','选择应急文件'),exact:true});
    const restore=modal.getByRole('button',{name:t('Add all checked batches','确认新增全部所选批次'),exact:true});
    const primary=modal.locator('footer .primary');
    async function pick(selected){const chooser=q.waitForEvent('filechooser');await choose.click();const event=await chooser;assert(event.isMultiple());await event.setFiles(selected)}
    const preview=async()=>{await modal.getByRole('region',{name:t('Batch summary','批次摘要')}).waitFor();await restore.waitFor();assert(await restore.isEnabled());};
    const checkError=async(en,cn)=>{await modal.getByRole('alert').getByText(t(en,cn),{exact:false}).waitFor()};
    await q.getByTestId('data-rescue-menu').click();await entry.click();
    const original=await snapshot(q);
    await pick([files[0],files[0]]);await checkError('overlapping date ranges','日期区间重叠');assert(await primary.isDisabled());
    const bad=Buffer.from(files[1].buffer);bad[bad.length-1]^=1;
    await pick([files[0],{...files[1],buffer:bad}]);await checkError('Checksum mismatch','校验和不匹配');assert(await primary.isDisabled());
    await pick(firstFiles);await checkError('reference is missing','引用缺失');assert(await primary.isDisabled());
    assert.deepEqual(await snapshot(q),original);await close(modal,zh);
    await seed(q,refs);await q.reload();await q.getByTestId('app-shell').waitFor();
    await q.locator('[data-view=forest]').click();await q.waitForFunction(()=>{const key=Object.keys(localStorage).find(k=>k.endsWith('FocusTodo.forestState'));return JSON.parse(localStorage.getItem(key))?.achievements!==undefined});
    await q.getByTestId('close-page').click();await profile(q);const prior=await snapshot(q);
    await q.getByTestId('data-rescue-menu').click();await entry.click();
    // Cancel while the second file's checksum is in flight; no late summary
    // may replace the next explicit selection.
    await q.evaluate(()=>{const old=SubtleCrypto.prototype.digest;let count=0;SubtleCrypto.prototype.digest=function(...args){
        if(new TextDecoder().decode(new Uint8Array(args[1]).subarray(0,8))==='FTRESCUE'&&++count===2){
            SubtleCrypto.prototype.digest=old;
            return new Promise((resolve,reject)=>{window.releaseMultiCheck=()=>old.apply(this,args).then(resolve,reject)});
        }return old.apply(this,args);
    }});
    await pick(firstFiles);await q.waitForFunction(()=>typeof window.releaseMultiCheck==='function');
    await modal.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
    await q.evaluate(()=>window.releaseMultiCheck());assert(await primary.isDisabled());
    assert.deepEqual(await snapshot(q),prior);
    await pick(firstFiles);await preview();await layout(modal);
    const summary=modal.getByRole('region',{name:t('Batch summary','批次摘要')});
    assert((await summary.innerText()).includes(dates[0]));assert((await summary.innerText()).includes(dates[1]));
    await shot(q,'preview-end');await modal.locator('.v3-backup-body').evaluate(el=>el.scrollTop=0);await shot(q,'preview-top');
    await q.keyboard.press('Escape');await modal.waitFor({state:'detached'});assert.deepEqual(await snapshot(q),prior);
    // Same-origin peer changes a referenced identity without altering selection.
    await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(firstFiles);await preview();
    const peer=await target.context.newPage();await ready(peer,url);
    const rename=async(page,name)=>page.evaluate(({dbName,id,name})=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(dbName,4);r.onsuccess=()=>{const db=r.result,tx=db.transaction('Task','readwrite'),store=tx.objectStore('Task'),get=store.get(id);
            get.onsuccess=()=>store.put({...get.result,name});tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}};
    }),{dbName,id:refs[1][1].id,name});
    await rename(peer,'Identity changed after preview');const changed=await snapshot(q);
    await restore.click();await checkError('identity conflicts','身份与备份不一致');
    assert(await primary.isDisabled());assert.deepEqual(await snapshot(q),changed);await shot(q,'stale');
    await rename(peer,refs[1][1].name);await peer.close();
    await pick(firstFiles);await preview();
    const preFault=await snapshot(q);
    await q.evaluate(()=>{const old=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(value,...args){if(this.name==='Pomodoro'&&value.id==='multi-second'){IDBObjectStore.prototype.add=old;throw Error('Synthetic later batch failure')}return old.call(this,value,...args)}});
    await restore.click();await checkError('Could not read the file or write','无法读取文件或写入目标资料库');
    assert.deepEqual(await snapshot(q),preFault);
    await restore.click();await modal.getByRole('status').getByText(t('Selected batches added','已新增整个选集'),{exact:false}).waitFor();await shot(q,'restored');
    if(large){
        const first=records.filter(record=>record.endDate<start+4*day).map(record=>({...record,sync:0,emergencyHistory:true}));
        assert.deepEqual((await snapshot(q)).tables.Pomodoro,first);
        await close(modal,zh);
        await q.getByTestId('data-rescue-menu').click();await entry.click();
        // Import nonconsecutive ranges first. The missing day remains absent
        // until its actual file is selected in a later independent operation.
        await pick([remainingFiles[0],...remainingFiles.slice(2)]);await preview();await restore.click();
        await modal.getByRole('status').getByText(t('Selected batches added','已新增整个选集'),{exact:false}).waitFor();
        const gap=records.filter(record=>record.endDate<start+5*day||record.endDate>=start+6*day);
        assert.deepEqual((await snapshot(q)).tables.Pomodoro,gap.map(record=>({...record,sync:0,emergencyHistory:true})));
        await shot(q,'missing-range');
        await close(modal,zh);await q.getByTestId('data-rescue-menu').click();await entry.click();
        await pick([remainingFiles[1]]);await modal.getByRole('region',{name:t('Batch summary','批次摘要')}).waitFor();
        await primary.click();await modal.getByRole('status').getByText(t('Batch added','已新增此批次'),{exact:false}).waitFor();
        await shot(q,'complete-history');
    }
    await close(modal,zh);await q.reload();await q.getByTestId('app-shell').waitFor();
    const after=await snapshot(q);assert.deepEqual(after.tables.Pomodoro,records.map(r=>({...r,sync:0,emergencyHistory:true})));
    assert.deepEqual(after.tables.Task,prior.tables.Task);assert.deepEqual(after.tables.Subtask,prior.tables.Subtask);assert.equal(ledger(after),ledger(prior));
    await q.locator('[data-view=forest]').click();await q.getByTestId('forest-page').locator('.forest-capacity strong').waitFor();
    await q.getByTestId('close-page').click();assert.equal(ledger(await snapshot(q)),ledger(prior));
    await profile(q);await q.getByTestId('data-rescue-menu').click();await entry.click();await pick(firstFiles);await checkError('All original records','全部原始记录已存在');assert(await primary.isDisabled());
    assert.deepEqual((await snapshot(q)).tables.Pomodoro,after.tables.Pomodoro);await close(modal,zh);
    await q.getByTestId('data-export-menu').click();await q.getByRole('button',{name:t('Download full V3 backup','下载完整 V3 备份'),exact:true}).click();
    const v3=q.getByRole('dialog',{name:t('Download full V3 backup','下载完整 V3 备份'),exact:true});
    const [full]=await Promise.all([q.waitForEvent('download'),v3.getByRole('button',{name:t('Download backup','下载备份'),exact:true}).click()]);
    const fullBytes=fs.readFileSync(await full.path()),archive=await readV3Archive(fullBytes);
    assert.deepEqual(archive.indexedDB.Pomodoro,after.tables.Pomodoro);await close(v3,zh);
    const portable=await contextFor(browser,origin,{locale:'en',colorScheme:'light',viewport:{width:1280,height:850}});
    try{
        const r=portable.page;await ready(r,url);await profile(r);
        await r.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
        const inspect=r.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
        const [chooser]=await Promise.all([r.waitForEvent('filechooser'),inspect.getByRole('button',{name:'Choose V3 file',exact:true}).click()]);
        await chooser.setFiles({name:'recovered.ftbackup',mimeType:'application/octet-stream',buffer:fullBytes});
        await inspect.getByRole('button',{name:'Inspect file',exact:true}).click();
        await inspect.getByRole('region',{name:'Backup summary'}).waitFor();
        const [safety]=await Promise.all([r.waitForEvent('download'),inspect.getByRole('button',{name:'Replace data and restore V3',exact:true}).click()]);
        assert.match(safety.suggestedFilename(),/^FocusTodo-pre-import-backup-.*\.ftbackup$/);
        const confirm=r.locator('.legacy-task-delete');await confirm.waitFor();await confirm.locator('button.primary').click();
        await confirm.waitFor({state:'detached'});await inspect.waitFor({state:'detached'});await r.getByTestId('app-shell').waitFor();
        await r.reload();await r.getByTestId('app-shell').waitFor();
        const roundtrip=await snapshot(r);
        assert.deepEqual(roundtrip.tables.Pomodoro,after.tables.Pomodoro);assert.deepEqual(roundtrip.tables.Task,after.tables.Task);
        assert.equal(ledger(roundtrip),ledger(after));
        assert.deepEqual(portable.external,[]);assert.deepEqual(portable.errors,[]);
    }finally{await portable.context.close()}
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
    console.log('PASS '+label+' multi-focus rescue: '+files.length+' actual exports, '+records.length+' records, cancelled second checksum, selected range preview, duplicate and corrupt file, missing reference, cancellation, stale cross-tab identity, second batch rollback, retry, refresh, unchanged forest, V3 flags and isolated V3 restore, layout');
 }catch(error){await target.page.screenshot({path:path.join(evidence,label+'-multi-focus-failure.png')}).catch(()=>{});throw error}
 finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
