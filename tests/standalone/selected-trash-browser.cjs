const {assert,fs,path,evidence,launch,contextFor,readV3Download,waitForestReady}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const clock=Date.parse('2026-12-24T08:00:00+08:00');

async function rows(page,seed){
    return page.evaluate(async seed=>{
        const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('PomodoroDB6',4);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        const tables=['Task','Subtask','Schedule','Pomodoro','Project','LocalMeta'];
        try{
            if(seed)await new Promise((resolve,reject)=>{
                const tx=db.transaction(tables,'readwrite');
                for(const [name,items] of Object.entries(seed))for(const row of items)tx.objectStore(name).put(row);
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            });
            const tx=db.transaction(tables,'readonly');
            return Object.fromEntries(await Promise.all(tables.map(name=>new Promise((resolve,reject)=>{
                const q=tx.objectStore(name).getAll();q.onsuccess=()=>resolve([name,q.result]);q.onerror=()=>reject(q.error);
            }))));
        }finally{db.close()}
    },seed);
}

async function accept(browser,origin,count){
    const {page,context}=await contextFor(browser,origin,{locale:'en'});
    try{
        await page.clock.setFixedTime(clock);await page.goto(origin);await page.getByTestId('app-shell').waitFor();await waitForestReady(page);
        const projectId='id-task-tasks';
        const tasks=Array.from({length:count},(_,i)=>({id:'task-'+i,name:'Group '+i,state:-1,objType:'TASK',projectId,isFinished:false,actualPomoNum:0,finishedDate:0,
            trash:{version:3,id:'group-'+i,deletedAt:clock,children:['child-'+i]}}));
        const children=tasks.map((task,i)=>({id:'child-'+i,name:'Child '+i,state:-1,objType:'SUBTASK',taskId:task.id,isFinished:false,finishedDate:0,trashGroup:task.trash.id}));
        const schedules=tasks.map((task,i)=>({id:'schedule-'+i,state:0,objType:'SCHEDULE',taskId:task.id,subtaskId:children[i].id,projectId,endDate:clock+3600000,interval:900,sync:0}));
        await rows(page,{Task:tasks,Subtask:children,Schedule:schedules});
        await page.reload();await page.getByTestId('app-shell').waitFor();await page.getByRole('button',{name:'Trash',exact:true}).click();
        const clear=page.getByRole('dialog',{name:'Empty Trash',exact:true});
        if(count===1)await page.getByRole('button',{name:'Select tasks',exact:true}).click();
        await page.getByRole('button',{name:'Empty Trash',exact:true}).click();
        if(count>50)await clear.getByText(/exceeds the limit/).waitFor();else await clear.getByText(/All items in Trash will be permanently deleted/).waitFor();
        assert.equal(await clear.getByRole('button',{name:'Permanently empty Trash'}).isEnabled(),count<=50);
        await clear.getByRole('button',{name:'Cancel'}).click();await clear.waitFor({state:'detached'});
        let original=await rows(page);
        for(let offset=0;offset<count;offset+=50){
            const batch=tasks.slice(offset,offset+50);
            let chooser,reviewButton;
            if(count===1){
                await page.getByRole('button',{name:batch[0].name,exact:true}).press('Shift+F10');
                await page.getByRole('menuitem',{name:'Check permanent deletion',exact:true}).click();
                chooser=page.getByRole('dialog',{name:'Check permanent deletion',exact:true});
                reviewButton=chooser.getByRole('button',{name:'Review linked deletion group',exact:true});
            }else if(count===49){
                await page.getByRole('button',{name:'Select tasks',exact:true}).click();
                for(const task of batch)await page.getByRole('checkbox',{name:'Select: '+task.name,exact:true}).check();
                await page.getByRole('button',{name:'Check permanent deletion of selection',exact:true}).click();
                chooser=page.getByRole('dialog',{name:'Check permanent deletion of selection',exact:true});
                reviewButton=chooser.getByRole('button',{name:'Review linked deletion groups',exact:true});
            }else{
                await page.getByRole('button',{name:'Permanently delete selected groups',exact:true}).click();
                chooser=page.getByRole('dialog',{name:'Permanently delete selected groups',exact:true});
                for(const task of batch)await chooser.getByRole('checkbox',{name:task.name,exact:true}).check();
                if(batch.length===50&&count-offset>50)assert(await chooser.getByRole('checkbox',{name:tasks[offset+50].name,exact:true}).isDisabled());
                reviewButton=chooser.getByRole('button',{name:'Review selected groups',exact:true});
            }
            const confirm=page.getByRole('dialog',{name:'Confirm permanent deletion of selected groups'});
            await reviewButton.click();
            await confirm.getByText(/Selected groups and their verified members/).waitFor();
            assert.match(await confirm.innerText(),new RegExp('Keep '+batch.length+' focus or schedule records'));
            if(!offset){
                await page.screenshot({path:path.join(evidence,'groups-'+count+'.png')});
                await confirm.getByRole('button',{name:'Cancel'}).click();await confirm.waitFor({state:'detached'});
                assert.deepEqual(await rows(page),original);
                await reviewButton.click();
            }
            if(count===1){
                await confirm.getByText(/Selected groups and their verified members/).waitFor();
                const peer=await context.newPage();
                try{
                    await peer.goto(origin);await peer.getByTestId('app-shell').waitFor();
                    tasks[0]={...tasks[0],name:'Changed by peer'};
                    await rows(peer,{Task:[tasks[0]]});
                    await confirm.getByRole('button',{name:'Permanently delete',exact:true}).click();
                    await confirm.getByText(/did not commit/).waitFor();
                    assert.deepEqual((await rows(page)).Task.find(row=>row.id===tasks[0].id),tasks[0]);
                    original=await rows(page);
                }finally{await peer.close()}
                await confirm.getByText(/Selected groups and their verified members/).waitFor();
                await page.evaluate(()=>{
                    const put=IDBObjectStore.prototype.put;
                    IDBObjectStore.prototype.put=function(row,...args){
                        if(this.name==='Task'&&row.trash?.permanent){IDBObjectStore.prototype.put=put;this.transaction.abort();throw new DOMException('Injected permanent deletion abort','AbortError')}
                        return put.call(this,row,...args);
                    };
                });
                await confirm.getByRole('button',{name:'Permanently delete',exact:true}).click();
                await confirm.getByText(/Selected groups and their verified members/).waitFor();
                assert.deepEqual(await rows(page),original);
            }
            await confirm.getByRole('button',{name:'Permanently delete',exact:true}).click();await chooser.waitFor({state:'detached'});
            const current=await rows(page);
            for(let i=0;i<count;i++){
                const erased=i<offset+batch.length;
                assert.deepEqual(current.Task.find(row=>row.id===tasks[i].id),erased?{id:tasks[i].id,state:-1,trash:{version:2,permanent:true}}:tasks[i]);
                assert.deepEqual(current.Subtask.find(row=>row.id===children[i].id),erased?{id:children[i].id,state:-1,taskId:tasks[i].id,trashGroup:{version:2,permanent:true}}:children[i]);
                assert.deepEqual(current.Schedule.find(row=>row.id===schedules[i].id),erased?{...schedules[i],taskId:'',subtaskId:''}:schedules[i]);
            }
            assert.deepEqual(current.LocalMeta.find(row=>row.id==='forest-ledger'),original.LocalMeta.find(row=>row.id==='forest-ledger'));
        }
        await page.reload();await page.getByTestId('app-shell').waitFor();await page.getByRole('button',{name:'Trash',exact:true}).click();
        assert.equal(await page.getByTestId('trash-total').textContent(),'0');
        await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
        await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
        const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download backup'}).click()]);
        const archive=await readV3Download(file),current=await rows(page);
        for(const table of ['Task','Subtask','Schedule','Pomodoro'])assert.deepEqual(archive.indexedDB[table],current[table]);
        if(count===1||count===101){
            const buffer=fs.readFileSync(await file.path());
            const target=await contextFor(browser,origin,{locale:'en'});
            try{
                const q=target.page;await q.clock.setFixedTime(clock);await q.goto(origin);await q.getByTestId('app-shell').waitFor();
                await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
                const [chooser]=await Promise.all([q.waitForEvent('filechooser'),q.getByRole('button',{name:'Import data',exact:true}).click()]);
                await chooser.setFiles({name:'selected-trash.ftbackup',mimeType:'application/octet-stream',buffer});
                const inspect=q.getByRole('dialog',{name:'Inspect V3 backup',exact:true});await inspect.getByRole('region',{name:'Backup summary'}).waitFor();
                const [safety]=await Promise.all([q.waitForEvent('download'),inspect.getByRole('button',{name:'Replace data and restore V3'}).click()]);
                await readV3Download(safety);await q.locator('dialog.legacy-task-delete button.primary').click();await inspect.waitFor({state:'hidden'});
                await q.reload();await q.getByTestId('app-shell').waitFor();
                const restored=await rows(q);for(const table of ['Task','Subtask','Schedule','Pomodoro'])assert.deepEqual(restored[table],current[table]);
                assert.deepEqual(restored.LocalMeta.find(row=>row.id==='forest-ledger'),current.LocalMeta.find(row=>row.id==='forest-ledger'));
            }finally{await target.context.close()}
        }
        console.log('PASS selected Trash: '+count+' linked groups, cancellation, explicit bounded batches, persisted fences, detached schedules and V3 download');
    }finally{await context.close()}
}

(async()=>{
    fs.mkdirSync(evidence,{recursive:true});const server=createAppServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const browser=await launch(process.env.FOCUS_SELECTED_TRASH_ENGINE||'chromium');
    try{for(const count of [1,49,50,51,100,101])await accept(browser,'http://127.0.0.1:'+server.address().port,count)}
    finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});

