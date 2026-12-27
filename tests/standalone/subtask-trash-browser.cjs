const {assert,fs,path,evidence,launch,contextFor,readV3Download,waitForestReady}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const clock=Date.parse('2026-12-22T08:00:00+08:00');

async function data(page,seed){
    return page.evaluate(async seed=>{
        const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('PomodoroDB6',4);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        const tables=['Task','Subtask','Pomodoro','Schedule'];
        try{
            if(seed)await new Promise((resolve,reject)=>{
                const tx=db.transaction(tables,'readwrite');
                for(const [name,rows] of Object.entries(seed))for(const row of rows)tx.objectStore(name).add(row);
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            });
            const tx=db.transaction(tables,'readonly');
            return Object.fromEntries(await Promise.all(tables.map(name=>new Promise((resolve,reject)=>{
                const q=tx.objectStore(name).getAll();q.onsuccess=()=>resolve([name,q.result]);q.onerror=()=>reject(q.error);
            }))));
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

async function scheduledTask(browser,origin){
    const page=await open(browser,origin);
    const task={id:'scheduled-task',objType:'TASK',name:'Planned parent',state:0,isFinished:false,hasSubtask:true,projectId:'id-task-tasks',
        deadline:clock+3600000,creationDate:clock,order:0,sync:0};
    const child={id:'scheduled-child',objType:'SUBTASK',name:'Planned child',state:0,isFinished:false,taskId:task.id,order:10000,
        creationDate:clock,sync:0};
    const schedule={id:'planned-child-schedule',objType:'SCHEDULE',state:0,taskId:task.id,subtaskId:child.id,projectId:task.projectId,
        endDate:clock+3600000,interval:900,isAllDay:false,sync:0};
    await data(page,{Task:[task],Subtask:[child],Schedule:[schedule]});
    await page.reload();await page.getByTestId('app-shell').waitFor();
    const ledger=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
    await page.getByRole('button',{name:'Tasks',exact:true}).click();
    const title=page.getByRole('button',{name:task.name,exact:true});
    await title.click();await page.locator('.legacy-detail-bottom').getByRole('button',{name:'Delete',exact:true}).click();
    const dialog=page.locator('dialog.legacy-task-delete[open]');
    await dialog.getByRole('button',{name:'Move to Trash',exact:true}).click();await dialog.waitFor({state:'detached'});
    const removed=await data(page),tomb=removed.Task.find(row=>row.id===task.id);
    assert.equal(tomb.trash.version,3);assert.deepEqual(tomb.trash.children,[child.id]);
    assert.deepEqual(removed.Subtask,[{...child,state:-1,trashGroup:tomb.trash.id}]);
    assert.deepEqual(removed.Schedule,[schedule]);
    await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
    await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
    const exportDialog=page.getByRole('dialog',{name:'Download full V3 backup'});
    const [file]=await Promise.all([page.waitForEvent('download'),exportDialog.getByRole('button',{name:'Download backup'}).click()]);
    const archive=await readV3Download(file);
    assert.deepEqual(archive.indexedDB.Task.find(row=>row.id===task.id),tomb);
    assert.deepEqual(archive.indexedDB.Subtask,removed.Subtask);assert.deepEqual(archive.indexedDB.Schedule,[schedule]);
    await exportDialog.getByRole('button',{name:'Close',exact:true}).click();await exportDialog.waitFor({state:'detached'});
    await page.getByTestId('close-page').click();
    await page.getByRole('button',{name:'Trash',exact:true}).click();
    const trashRow=page.getByTestId('task-row').filter({has:title});
    await trashRow.click({button:'right'});
    const menu=page.getByRole('menu');await menu.getByRole('menuitem',{name:'Restore task',exact:true}).waitFor();
    await page.screenshot({path:path.join(evidence,'scheduled-task-trash-restore.png')});
    await menu.getByRole('menuitem',{name:'Restore task',exact:true}).click();await trashRow.waitFor({state:'detached'});
    const restored=await data(page);
    assert.deepEqual(restored.Task.find(row=>row.id===task.id),task);
    assert.deepEqual(restored.Subtask,[child]);assert.deepEqual(restored.Schedule,[schedule]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')),ledger);
}

async function emptyTrash(browser,origin){
    const page=await open(browser,origin);
    const task={id:'empty-original-task',name:'Empty group',state:-1,objType:'TASK',projectId:'id-task-tasks',isFinished:false,
        actualPomoNum:0,finishedDate:0,trash:{version:1,id:'empty-delete-group',deletedAt:clock,children:['empty-group-child']}};
    const groupChild={id:'empty-group-child',name:'Group child',taskId:task.id,objType:'SUBTASK',state:-1,
        isFinished:false,finishedDate:0,trashGroup:task.trash.id};
    const parent={id:'kept-parent',name:'Keep parent',state:0,projectId:'id-task-tasks',isFinished:false};
    const independent={id:'independent-child',name:'Independent child',taskId:parent.id,objType:'SUBTASK',state:-1,isFinished:false,finishedDate:0,
        subtaskTrash:{version:1,deletedAt:clock,previousState:0}};
    const schedule={id:'empty-schedule',objType:'SCHEDULE',state:-1,endDate:clock+3600000,interval:900,
        scheduleTrash:{version:1,deletedAt:clock,previousState:0}};
    const record={id:'empty-focus',objType:'POMODORO',state:-1,endDate:clock-3600000,interval:900,pomodoroInterval:1500,
        emergencyHistory:true,focusTrash:{version:1,deletedAt:clock,previousState:0}};
    const legacy={id:'unverified-empty-record',name:'Older record',state:-1,projectId:'id-task-tasks'};
    await data(page,{Task:[task,parent,legacy],Subtask:[groupChild,independent],Schedule:[schedule],Pomodoro:[record]});
    await page.reload();await page.getByTestId('app-shell').waitFor();
    const ledger=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
    await page.getByRole('button',{name:'Trash',exact:true}).click();
    const button=page.getByRole('button',{name:'Empty Trash',exact:true}),dialog=page.getByRole('dialog',{name:'Empty Trash'});
    const confirm=dialog.getByRole('button',{name:'Permanently empty Trash',exact:true});
    const blocked=await data(page);
    await button.click();await dialog.getByText(/Older records lack verified trash markers/).waitFor();
    assert.match(await dialog.innerText(),/All items will stay in Trash/);
    assert(await confirm.isDisabled());await page.screenshot({path:path.join(evidence,'empty-trash-blocked.png')});
    await dialog.getByRole('button',{name:'Cancel'}).click();await dialog.waitFor({state:'detached'});
    assert.deepEqual(await data(page),blocked);
    await page.evaluate(id=>new Promise((resolve,reject)=>{
        const q=indexedDB.open('PomodoroDB6',4);q.onerror=()=>reject(q.error);q.onsuccess=()=>{
            const db=q.result,tx=db.transaction('Task','readwrite');tx.objectStore('Task').delete(id);
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),legacy.id);
    await page.reload();await page.getByTestId('app-shell').waitFor();await page.getByRole('button',{name:'Trash',exact:true}).click();
    const before=await data(page);
    await button.click();await dialog.getByText(/All items in Trash will be permanently deleted/).waitFor();
    await page.screenshot({path:path.join(evidence,'empty-trash-confirm.png')});
    await dialog.getByRole('button',{name:'Cancel'}).click();await dialog.waitFor({state:'detached'});
    assert.deepEqual(await data(page),before);
    await button.click();await confirm.click();await dialog.waitFor({state:'detached'});
    await page.getByText('5 items permanently deleted.',{exact:true}).waitFor();
    const expected={Task:[{id:task.id,state:-1,trash:{version:2,permanent:true}},parent],
        Subtask:[{id:groupChild.id,state:-1,taskId:task.id,trashGroup:{version:2,permanent:true}},
            {id:independent.id,state:-1,taskId:parent.id,subtaskTrash:{version:2,permanent:true}}],
        Schedule:[{id:schedule.id,state:-1,scheduleTrash:{version:2,permanent:true}}],
        Pomodoro:[{id:record.id,state:-1,focusTrash:{version:2,permanent:true}}]};
    assert.deepEqual(await data(page),expected);
    assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')),ledger);
    await page.reload();await page.getByTestId('app-shell').waitFor();await page.getByRole('button',{name:'Trash',exact:true}).click();
    assert.equal(await page.getByTestId('trash-total').textContent(),'0');
    await button.click();await dialog.getByText('Trash is empty.',{exact:false}).waitFor();assert(await confirm.isDisabled());
    await dialog.getByRole('button',{name:'Cancel'}).click();await dialog.waitFor({state:'detached'});
    await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
    await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
    const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download backup'}).click()]);
    const archive=await readV3Download(file);
    for(const [table,rows] of Object.entries(expected))assert.deepEqual(archive.indexedDB[table],rows);
}

async function main(){
    fs.mkdirSync(evidence,{recursive:true});const server=createAppServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch(process.env.FOCUS_SUBTASK_TRASH_ENGINE||'chromium');
    try{
        const page=await open(browser,origin);
        const parent={id:'subtask-parent',objType:'TASK',name:'Trash parent',state:0,hasSubtask:true,isExpanded:true,
            projectId:'id-task-tasks',deadline:clock+3600000,creationDate:clock,order:0,isFinished:false,sync:0};
        const [linked,ordinary]=['a-linked','b-ordinary'].map((id,i)=>({id,objType:'SUBTASK',name:i?'Ordinary child':'Linked child',state:0,taskId:parent.id,
            creationDate:clock,isFinished:false,finishedDate:0,order:(i+1)*10000,estimatedPomoNum:0,sync:0}));
        const focus={id:'focus-with-child',objType:'POMODORO',state:0,taskId:parent.id,subtaskId:linked.id,endDate:clock-3600000,
            interval:900,pomodoroInterval:1500,emergencyHistory:true,sync:0};
        const schedule={id:'schedule-with-child',objType:'SCHEDULE',state:0,taskId:parent.id,subtaskId:linked.id,
            endDate:clock+3600000,interval:900,isAllDay:false,sync:0};
        await data(page,{Task:[parent],Subtask:[linked,ordinary],Pomodoro:[focus],Schedule:[schedule]});
        await page.reload();await page.getByTestId('app-shell').waitFor();
        const ledger=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
        const section=page.getByRole('region',{name:'Deleted subtasks'});
        async function recycle(items){
            await page.getByRole('button',{name:'Tasks',exact:true}).click();
            await page.getByRole('button',{name:parent.name,exact:true}).click();
            for(const child of items){
                await page.getByLabel('Delete subtask: '+child.name,{exact:true}).click();
                const dialog=page.locator('dialog.legacy-task-delete[open]');
                await dialog.getByText('The subtask will move to Trash, where you can restore it to its original task. Existing focus records and schedules will stay linked.').waitFor();
                await dialog.locator('button.primary').click();await dialog.waitFor({state:'detached'});
                await page.getByLabel('Delete subtask: '+child.name,{exact:true}).waitFor({state:'detached'});
            }
            await page.getByRole('button',{name:'Trash',exact:true}).click();await section.waitFor();
        }
        await recycle([linked,ordinary]);
        const before=await data(page);
        assert.deepEqual(before.Subtask,[linked,ordinary].map(row=>({...row,state:-1,subtaskTrash:{version:1,deletedAt:clock,previousState:0}})));
        assert.deepEqual(before.Pomodoro,[focus]);assert.deepEqual(before.Schedule,[schedule]);
        assert.equal(before.Task.find(row=>row.id===parent.id).hasSubtask,false);
        assert.equal(await page.getByTestId('trash-total').textContent(),'2');
        await section.getByRole('button',{name:'Select all subtasks'}).click();
        assert(await section.getByRole('button',{name:'Permanently delete selected subtasks'}).isDisabled());
        await page.screenshot({path:path.join(evidence,'subtask-trash-selection.png')});
        await section.getByRole('button',{name:'Restore selected subtasks'}).click();
        await page.getByRole('dialog',{name:'Restore subtasks'}).getByRole('button',{name:'Restore subtasks'}).click();
        await section.waitFor({state:'detached'});
        const recovered=await data(page);assert.deepEqual(recovered.Subtask,[linked,ordinary]);
        assert.equal(recovered.Task.find(row=>row.id===parent.id).hasSubtask,true);
        await recycle([ordinary]);await section.getByRole('checkbox',{name:ordinary.name}).check();
        await section.getByRole('button',{name:'Permanently delete selected subtasks'}).click();
        const confirm=page.getByRole('dialog',{name:'Permanently delete subtasks'});
        await page.screenshot({path:path.join(evidence,'subtask-trash-purge-confirm.png')});
        await confirm.getByRole('button',{name:'Cancel'}).click();await confirm.waitFor({state:'detached'});
        assert.deepEqual((await data(page)).Subtask,[linked,before.Subtask[1]]);
        await section.getByRole('button',{name:'Permanently delete selected subtasks'}).click();
        await confirm.getByRole('button',{name:'Permanently delete subtasks'}).click();await section.waitFor({state:'detached'});
        const fence={id:ordinary.id,taskId:parent.id,state:-1,subtaskTrash:{version:2,permanent:true}};
        const current=await data(page);
        assert.deepEqual(current.Subtask,[linked,fence]);assert.deepEqual(current.Pomodoro,[focus]);assert.deepEqual(current.Schedule,[schedule]);
        assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')),ledger);
        await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
        await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup'}).click();
        const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download backup'}).click()]);
        const archive=await readV3Download(file);
        for(const [table,rows] of Object.entries(current))assert.deepEqual(archive.indexedDB[table],rows);
        const target=await open(browser,origin);await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=account]').click();
        const [picker]=await Promise.all([target.waitForEvent('filechooser'),target.getByRole('button',{name:'Import data',exact:true}).click()]);
        await picker.setFiles({name:'subtask-trash.ftbackup',mimeType:'application/octet-stream',buffer:fs.readFileSync(await file.path())});
        const restore=target.getByRole('dialog',{name:'Inspect V3 backup'});await restore.getByRole('region',{name:'Backup summary'}).waitFor();
        const [safety]=await Promise.all([target.waitForEvent('download'),restore.getByRole('button',{name:'Replace data and restore V3'}).click()]);
        await readV3Download(safety);await target.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'detached'});
        await target.reload();await target.getByTestId('app-shell').waitFor();assert.deepEqual(await data(target),current);
        await scheduledTask(browser,origin);
        await emptyTrash(browser,origin);
        console.log('PASS actual subtask delete, scheduled task recycling, mixed Trash emptying, original links, blocked legacy records, cancel/confirm, ID fences, untouched rewards, V3 and reload.');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
