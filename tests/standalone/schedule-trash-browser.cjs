const {assert,fs,path,evidence,launch,contextFor,readV3Download}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const clock=Date.parse('2026-12-22T08:00:00+08:00');
const sample=['first','second'].map((name,i)=>({id:'trash-'+name,name:'Calendar '+name,objType:'SCHEDULE',
    state:0,taskId:'',subtaskId:'',creationDate:clock,endDate:clock+(i+1)*3600000,interval:1500,isAllDay:false,sync:0}));

async function data(page,seed){
    return page.evaluate(async seed=>{
        const db=await new Promise((resolve,reject)=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
        });
        try{
            if(seed)await new Promise((resolve,reject)=>{
                const tx=db.transaction('Schedule','readwrite');
                for(const row of seed)tx.objectStore('Schedule').add(row);
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            });
            return await new Promise((resolve,reject)=>{
                const q=db.transaction('Schedule').objectStore('Schedule').getAll();
                q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
            });
        }finally{db.close()}
    },seed);
}
async function open(browser,origin){
    const {page}=await contextFor(browser,origin,{locale:'en'});
    await page.clock.setFixedTime(clock);
    await page.goto(origin);await page.getByTestId('app-shell').waitFor();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')||'{}').version===2);
    return page;
}
async function main(){
    fs.mkdirSync(evidence,{recursive:true});
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch('chromium');
    try{
        const page=await open(browser,origin);
        await data(page,sample);await page.reload();await page.getByTestId('app-shell').waitFor();
        const ledger=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
        async function recycle(){
            await page.getByRole('button',{name:'Schedule',exact:true}).click();
            await page.getByLabel('Schedule view',{exact:true}).selectOption('day');
            for(const row of sample){
                await page.locator('[data-event-id="'+row.id+'"] .legacy-event-title').click();
                await page.locator('.legacy-record-inspector footer').getByRole('button',{name:'Delete',exact:true}).click();
                await page.getByRole('dialog',{name:'Delete this schedule?',exact:true}).getByRole('button',{name:'Delete',exact:true}).click();
                await page.locator('[data-event-id="'+row.id+'"]').waitFor({state:'detached'});
            }
            await page.getByRole('button',{name:'Trash',exact:true}).click();
            await page.getByRole('region',{name:'Deleted schedules'}).waitFor();
        }
        await recycle();
        const initial=await data(page,null);
        assert(initial.every(row=>row.state===-1&&row.scheduleTrash.version===1));
        assert.equal(await page.getByTestId('trash-total').textContent(),'2');
        await page.screenshot({path:path.join(evidence,'schedule-trash-selection.png')});
        const section=page.getByRole('region',{name:'Deleted schedules'});
        await section.getByRole('button',{name:'Select all schedules'}).click();
        await section.getByRole('button',{name:'Restore selected schedules'}).click();
        await page.getByRole('dialog',{name:'Restore schedules'}).getByRole('button',{name:'Restore schedules'}).click();
        await section.waitFor({state:'detached'});
        assert.deepEqual(await data(page,null),sample);
        await recycle();await section.getByRole('button',{name:'Select all schedules'}).click();
        await section.getByRole('button',{name:'Permanently delete selected schedules'}).click();
        const confirmation=page.getByRole('dialog',{name:'Permanently delete schedules'});
        await page.screenshot({path:path.join(evidence,'schedule-trash-purge-confirm.png')});
        await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
        await confirmation.waitFor({state:'detached'});assert.deepEqual(await data(page,null),initial);
        await section.getByRole('button',{name:'Permanently delete selected schedules'}).click();
        await confirmation.getByRole('button',{name:'Permanently delete schedules',exact:true}).click();
        await section.waitFor({state:'detached'});
        const fences=sample.map(row=>({id:row.id,state:-1,scheduleTrash:{version:2,permanent:true}}));
        assert.deepEqual(await data(page,null),fences);
        assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')),ledger);
        await page.reload();await page.getByTestId('app-shell').waitFor();
        await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=data]').click();
        await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
        const exporter=page.getByRole('dialog',{name:'Download full V3 backup'});
        const [file]=await Promise.all([page.waitForEvent('download'),exporter.getByRole('button',{name:'Download backup'}).click()]);
        assert.deepEqual((await readV3Download(file)).indexedDB.Schedule,fences);
        const target=await open(browser,origin);
        await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=data]').click();
        const [picker]=await Promise.all([target.waitForEvent('filechooser'),target.getByRole('button',{name:'Import data',exact:true}).click()]);
        await picker.setFiles({name:'calendar.ftbackup',mimeType:'application/octet-stream',buffer:fs.readFileSync(await file.path())});
        const restore=target.getByRole('dialog',{name:'Inspect V3 backup'});
        await restore.getByRole('region',{name:'Backup summary'}).waitFor();
        const [safety]=await Promise.all([target.waitForEvent('download'),restore.getByRole('button',{name:'Replace data and restore V3'}).click()]);
        await readV3Download(safety);await target.locator('.legacy-task-delete button.primary').click();
        await restore.waitFor({state:'detached'});await target.reload();await target.getByTestId('app-shell').waitFor();
        assert.deepEqual(await data(target,null),fences);
        console.log('PASS actual calendar deletion, selected restore, permanent confirmation and cancellation, ID fences, unchanged ledger, V3 backup restore and refresh.');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
