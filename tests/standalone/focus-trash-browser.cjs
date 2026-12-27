const {assert,fs,path,evidence,launch,contextFor,readV3Download,waitForestReady}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const clock=Date.parse('2026-12-22T08:00:00+08:00');
const sample=['a-history','b-history','c-normal'].map((id,i)=>({id,objType:'POMODORO',state:0,taskId:'',subtaskId:'',
    creationDate:clock,endDate:i===2?clock-3600000:clock+(i+1)*3600000,interval:900,pomodoroInterval:1500,sync:0,
    ...(i<2?{emergencyHistory:true}:{})}));

async function rows(page,seed){
    return page.evaluate(async seed=>{
        const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('PomodoroDB6',4);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        try{
            if(seed)await new Promise((resolve,reject)=>{const tx=db.transaction('Pomodoro','readwrite');for(const row of seed)tx.objectStore('Pomodoro').add(row);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
            return await new Promise((resolve,reject)=>{const q=db.transaction('Pomodoro').objectStore('Pomodoro').getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        }finally{db.close()}
    },seed);
}

async function open(browser,origin){
    const {page}=await contextFor(browser,origin,{locale:'en'});
    await page.clock.setFixedTime(clock);
    await page.goto(origin);await page.getByTestId('app-shell').waitFor();
    await waitForestReady(page);
    return page;
}

async function main(){
    fs.mkdirSync(evidence,{recursive:true});const server=createAppServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch(process.env.FOCUS_FOCUS_TRASH_ENGINE||'chromium');
    try{
        const page=await open(browser,origin);await rows(page,sample);await page.reload();await page.getByTestId('app-shell').waitFor();
        await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).pending.some(item=>item.id==='c-normal'));
        const ledger=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
        const section=page.getByRole('region',{name:'Deleted focus records'});
        async function recycle(ids){
            await page.getByRole('button',{name:'Schedule',exact:true}).click();await page.getByLabel('Schedule view',{exact:true}).selectOption('day');
            for(const id of ids){
                await page.locator('[data-event-id="'+id+'"] .legacy-event-title').click();
                await page.locator('.legacy-record-inspector footer').getByRole('button',{name:'Delete',exact:true}).click();
                await page.getByRole('dialog',{name:'Delete this focus record?'}).getByRole('button',{name:'Delete',exact:true}).click();
                await page.locator('[data-event-id="'+id+'"]').waitFor({state:'detached'});
            }
            await page.getByRole('button',{name:'Trash',exact:true}).click();await section.waitFor();
        }
        await recycle(sample.map(row=>row.id));
        const deleted=await rows(page);assert.deepEqual(deleted,sample.map((row,i)=>({...row,state:-1,focusTrash:i<2?
            {version:1,deletedAt:clock,previousState:0}:{version:3,deletedAt:clock,previousState:0,entitlement:{kind:'paused',date:row.endDate,powerValue:15}}})));
        const paused=JSON.parse(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')));
        assert(!paused.pending.some(item=>item.id==='c-normal'));
        assert.equal(await page.getByTestId('trash-total').textContent(),'3');
        await section.getByRole('button',{name:'Select all focus records'}).click();
        assert(await section.getByRole('button',{name:'Restore selected focus records'}).isEnabled());
        assert(await section.getByRole('button',{name:'Permanently delete selected focus records'}).isEnabled());
        await page.screenshot({path:path.join(evidence,'focus-trash-selection.png')});
        await section.getByRole('button',{name:'Restore selected focus records'}).click();
        const restoreReview=page.getByRole('dialog',{name:'Restore focus records'});
        await restoreReview.getByText(/Restore 15 g sunlight, permanently forfeit 0 g/).waitFor();
        await restoreReview.getByRole('button',{name:'Cancel'}).click();await restoreReview.waitFor({state:'detached'});assert.deepEqual(await rows(page),deleted);
        await section.getByRole('button',{name:'Restore selected focus records'}).click();
        await restoreReview.getByRole('button',{name:'Restore focus records'}).click();
        await section.waitFor({state:'detached'});
        assert.deepEqual(await rows(page),sample);
        await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).pending.some(item=>item.id==='c-normal'));
        await recycle(sample.map(row=>row.id));
        await section.getByRole('button',{name:'Select all focus records'}).click();
        await section.getByRole('button',{name:'Permanently delete selected focus records'}).click();
        const confirm=page.getByRole('dialog',{name:'Permanently delete focus records'});
        await confirm.getByText(/permanently forfeit 15 g/).waitFor();
        await page.screenshot({path:path.join(evidence,'focus-trash-purge-confirm.png')});
        await confirm.getByRole('button',{name:'Cancel'}).click();await confirm.waitFor({state:'detached'});assert.deepEqual(await rows(page),deleted);
        await section.getByRole('button',{name:'Permanently delete selected focus records'}).click();
        await confirm.getByRole('button',{name:'Permanently delete focus records'}).click();await section.waitFor({state:'detached'});
        const expected=sample.map(row=>({id:row.id,state:-1,focusTrash:{version:2,permanent:true}}));
        assert.deepEqual(await rows(page),expected);
        await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).focusForfeited?.['id:c-normal']===15);
        const settled=JSON.parse(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')));
        assert.equal(settled.fields.Sunlight,JSON.parse(ledger).fields.Sunlight);
        assert.equal(settled.lifetime,JSON.parse(ledger).lifetime);
        await page.reload();await page.getByTestId('app-shell').waitFor();
        await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
        await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
        const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download backup'}).click()]);
        assert.deepEqual((await readV3Download(file)).indexedDB.Pomodoro,expected);
        const target=await open(browser,origin);await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=account]').click();
        const [picker]=await Promise.all([target.waitForEvent('filechooser'),target.getByRole('button',{name:'Import data',exact:true}).click()]);
        await picker.setFiles({name:'focus-trash.ftbackup',mimeType:'application/octet-stream',buffer:fs.readFileSync(await file.path())});
        const restore=target.getByRole('dialog',{name:'Inspect V3 backup'});await restore.getByRole('region',{name:'Backup summary'}).waitFor();
        const [safety]=await Promise.all([target.waitForEvent('download'),restore.getByRole('button',{name:'Replace data and restore V3'}).click()]);
        await readV3Download(safety);await target.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'detached'});
        await target.reload();await target.getByTestId('app-shell').waitFor();assert.deepEqual(await rows(target),expected);
        console.log('PASS actual focus deletion, restored ordinary and reward-excluded history, pause and forfeit, confirmation and cancellation, ID fences, balance, V3 and reload.');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(error=>{console.error(error);process.exitCode=1});
