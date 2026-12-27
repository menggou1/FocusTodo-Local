const {readV3Download,  assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');

const ready=page=>page.getByTestId('app-shell').waitFor();
const nav=(page,label)=>page.locator('.workspace-sidebar').getByRole('button',{name:label,exact:true});
const task=(page,name)=>page.getByTestId('task-row').filter({has:page.getByRole('button',{name,exact:true})});
const menu=(page,label)=>page.getByRole('menu').getByRole('menuitem',{name:label,exact:true});
async function select(page,label){
    await nav(page,label).click();
    await page.locator('main h1').getByText(label,{exact:true}).waitFor();
}
async function create(page,name){
    const field=page.locator('main .workspace-add-task input');
    await field.fill(name);await field.press('Enter');await task(page,name).waitFor();
    return task(page,name).getAttribute('data-task-id');
}
async function action(page,name,label){await task(page,name).click({button:'right'});await menu(page,label).click()}
const deletion=page=>page.locator('dialog.legacy-task-delete[open]');
async function confirmTrash(page,name,{detail=false}={}){
    if(detail){
        await task(page,name).getByRole('button',{name,exact:true}).click();
        await page.locator('.legacy-detail-bottom').getByRole('button',{name:'Delete',exact:true}).click();
    }else await action(page,name,'Delete Task');
    const dialog=deletion(page);
    await dialog.getByRole('button',{name:'Move to Trash',exact:true}).click();
    await dialog.waitFor({state:'detached'});
}
function read(page,table){
    return page.evaluate(table=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('PomodoroDB6',4);
        open.onsuccess=()=>{
            const db=open.result, get=db.transaction(table).objectStore(table).getAll();
            get.onsuccess=()=>{db.close();resolve(get.result)};
            get.onerror=()=>{db.close();reject(get.error)};
        };
        open.onerror=()=>reject(open.error);
    }),table);
}
async function seed(page){
    await page.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('PomodoroDB6',4);
        open.onsuccess=()=>{
            const db=open.result,tx=db.transaction(['Project','Task'],'readwrite');
            for(const [id,type,name,order] of [['original',1000,'Original list',10000],['destination',1000,'Destination',20000],['folder',2000,'Fixture folder',30000]]){
                tx.objectStore('Project').put({id,type,name,order,state:0,orderingRule:3,color:'4670F6',parentId:''});
            }
            tx.objectStore('Task').put({id:'historic',projectId:'original',name:'Historical tombstone',state:-1,isFinished:false});
            tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);
        };
    }));
}
async function drag(page,source,target,highlight){
    const from=await source.boundingBox(), to=await target.boundingBox();
    assert(from&&to);
    const x=from.x+from.width/2,y=from.y+from.height/2;
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+8,y,{steps:3});
    await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:12});
    if(highlight)assert.equal(await target.locator('..').getAttribute('data-task-drop'),'over');
    await page.mouse.up();
}
async function sidebarVisible(page,on){
    await page.locator('[data-view=settings]').click();
    await page.locator('[data-settings-tab=projects]').click();
    const input=page.locator('dialog [data-project-id=id-task-trash]').getByRole('checkbox');
    if(await input.isChecked()!==on)await input.click();
    await page.waitForFunction(on=>document.querySelector('dialog [data-project-id=id-task-trash] input').checked===on,on);
    await page.getByTestId('close-page').click();
    await page.getByTestId('close-page').waitFor({state:'detached'});
}
async function profile(page){await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click()}
async function archive(page){
    await profile(page);
    await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Download full V3 backup',exact:true});


    const [file]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:'Download backup',exact:true}).click()]);
    return fs.readFileSync(await file.path());
}
async function restoreArchive(page,buffer){
    await profile(page);
    await page.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
    const [choose]=await Promise.all([page.waitForEvent('filechooser'),dialog.getByRole('button',{name:'Choose V3 file',exact:true}).click()]);
    await choose.setFiles({name:'trash.ftbackup',mimeType:'application/octet-stream',buffer});

    await dialog.getByRole('button',{name:'Inspect file',exact:true}).click();
    const [safe]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:'Replace data and restore V3',exact:true}).click()]);
    await readV3Download(safe);
    await page.locator('.legacy-task-delete button.primary').click();
    await dialog.waitFor({state:'detached'});
    await page.reload();await ready(page);
}
async function desktop(browser,origin,url){
    const source=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
    const recipient=await contextFor(browser,origin,{locale:'en',colorScheme:'dark'});
    const page=source.page;
    try{
        await page.goto(url);await ready(page);await seed(page);await page.reload();await ready(page);
        await select(page,'Original list');
        const id=await create(page,'Task to recycle');
        await page.getByRole('button',{name:'Task to recycle',exact:true}).click();
        await page.getByLabel('Add a subtask',{exact:true}).fill('Preserved child');
        await page.getByLabel('Add a subtask',{exact:true}).press('Enter');
        await page.getByText('Preserved child',{exact:true}).waitFor();
        const beforeFolder=(await read(page,'Project')).find(row=>row.id==='folder');
        await drag(page,nav(page,'Fixture folder'),nav(page,'Trash'),false);
        assert.deepEqual((await read(page,'Project')).find(row=>row.id==='folder'),beforeFolder);
        const beforeList=(await read(page,'Project')).find(row=>row.id==='destination');
        await drag(page,nav(page,'Destination'),nav(page,'Trash'),false);
        assert.deepEqual((await read(page,'Project')).find(row=>row.id==='destination'),beforeList);
        const active=task(page,'Task to recycle');
        await drag(page,active.locator('.workspace-handle'),nav(page,'Trash'),true);
        await active.waitFor({state:'detached'});
        await select(page,'Trash');
        await page.getByTestId('trash-total').getByText('2',{exact:true}).waitFor();
        assert.equal(await page.locator('main .workspace-summary-item').count(),1);
        assert.equal(await page.locator('main .workspace-add-task').count(),0);
        assert.equal(await page.getByRole('button',{name:'Start task: Task to recycle'}).count(),0);
        await task(page,'Historical tombstone').click({button:'right'});
        assert(await menu(page,'Older deletion · original list and date unknown').isDisabled());
        await page.keyboard.press('Escape');
        await page.getByRole('menu').waitFor({state:'detached'});
        const tomb=(await read(page,'Task')).find(row=>row.id===id);
        const group=(await read(page,'Subtask')).find(row=>row.taskId===id);
        assert.equal(group.trashGroup,tomb.trash.id);
        await page.screenshot({path:path.join(evidence,'trash-en-light-1280.png')});

        const other=await source.context.newPage();
        await other.goto(url);await ready(other);await select(other,'Trash');
        await other.getByTestId('trash-total').getByText('2',{exact:true}).waitFor();
        await page.evaluate(id=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(row){
                if(this.name==='Task'&&row?.id===id&&row.state===0){
                    IDBObjectStore.prototype.put=put;throw Error('Synthetic restore write failure');
                }
                return put.call(this,row);
            };
        },id);
        await action(page,'Task to recycle','Restore task');
        await page.getByRole('alert').filter({hasText:'The change could not be saved'}).waitFor();
        assert.deepEqual((await read(page,'Task')).find(row=>row.id===id),tomb);
        assert.deepEqual((await read(page,'Subtask')).find(row=>row.taskId===id),group);
        await page.getByRole('button',{name:'Dismiss',exact:true}).click();
        await drag(page,task(page,'Task to recycle').locator('.workspace-handle'),nav(page,'Destination'),true);
        await task(page,'Task to recycle').waitFor({state:'detached'});
        await other.getByTestId('trash-total').getByText('1',{exact:true}).waitFor();
        await select(page,'Destination');
        await task(page,'Task to recycle').waitFor();
        assert.equal(await task(page,'Task to recycle').getAttribute('data-task-id'),id);
        await confirmTrash(page,'Task to recycle',{detail:true});
        await task(page,'Task to recycle').waitFor({state:'detached'});
        await sidebarVisible(page,false);
        assert.equal(await nav(page,'Trash').count(),0);
        assert.equal((await read(page,'Task')).find(row=>row.id===id).state,-1);
        await sidebarVisible(page,true);
        await page.reload();await ready(page);await select(page,'Trash');
        await page.getByTestId('trash-total').getByText('2',{exact:true}).waitFor();
        await action(page,'Task to recycle','Restore task');
        await task(page,'Task to recycle').waitFor({state:'detached'});
        await select(page,'Destination');
        assert.equal(await task(page,'Task to recycle').getAttribute('data-task-id'),id);
        await confirmTrash(page,'Task to recycle');
        await task(page,'Task to recycle').waitFor({state:'detached'});

        const blockedId=await create(page,'Scheduled fixture');
        await page.evaluate(id=>new Promise(resolve=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Schedule','readwrite');
                tx.objectStore('Schedule').put({id:'linked-slot',taskId:id,interval:60,endDate:Date.now()+300000,state:0});
                tx.oncomplete=()=>{db.close();resolve()};
            };
        }),blockedId);
        const originalSlot=(await read(page,'Schedule')).find(row=>row.id==='linked-slot');
        await drag(page,task(page,'Scheduled fixture').locator('.workspace-handle'),nav(page,'Trash'),true);
        await task(page,'Scheduled fixture').waitFor({state:'detached'});
        assert.equal((await read(page,'Task')).find(row=>row.id===blockedId).trash.version,3);
        await select(page,'Trash');
        await action(page,'Scheduled fixture','Restore task');
        await task(page,'Scheduled fixture').waitFor({state:'detached'});
        assert.equal((await read(page,'Task')).find(row=>row.id===blockedId).state,0);
        assert.deepEqual((await read(page,'Schedule')).find(row=>row.id==='linked-slot'),originalSlot);
        const buffer=await archive(page);
        const target=recipient.page;await target.goto(url);await ready(target);
        await restoreArchive(target,buffer);
        await select(target,'Trash');
        await target.getByTestId('trash-total').getByText('2',{exact:true}).waitFor();
        await target.screenshot({path:path.join(evidence,'trash-en-dark-1280.png')});
        const imported=(await read(target,'Task')).find(row=>row.id===id);
        assert(imported.trash.children.includes(group.id));
        await target.evaluate(()=>new Promise(resolve=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{const db=open.result,tx=db.transaction('Project','readwrite'),store=tx.objectStore('Project');
                const get=store.get('destination');get.onsuccess=()=>store.put({...get.result,state:-1});
                tx.oncomplete=()=>{db.close();resolve()};
            };
        }));
        await target.reload();await ready(target);await select(target,'Trash');
        await action(target,'Task to recycle','Restore task');
        const dialog=target.getByRole('dialog',{name:'Restore task'});
        assert(await dialog.getByRole('button',{name:'Restore task',exact:true}).isDisabled());
        await target.screenshot({path:path.join(evidence,'restore-destination-en-dark-1280.png')});
        await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        assert.equal((await read(target,'Task')).find(row=>row.id===id).state,-1);
        await action(target,'Task to recycle','Restore task');
        await dialog.getByRole('combobox',{name:'List',exact:true}).click();
        await target.getByRole('listbox').getByRole('option',{name:'Original list',exact:true}).click();
        await dialog.getByRole('button',{name:'Restore task',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        await select(target,'Original list');
        await task(target,'Task to recycle').waitFor();
        assert.equal((await read(target,'Subtask')).find(row=>row.id===group.id).state,0);
        await other.close();
        assert.deepEqual(source.errors,[]);assert.deepEqual(recipient.errors,[]);
        assert.deepEqual(source.external,[]);assert.deepEqual(recipient.external,[]);
        console.log('PASS production desktop: real in/out drag, legacy refusal, two tabs, rollback, visibility, V3 and restore destination');
    } catch(error){
        await page.screenshot({path:path.join(evidence,'trash-desktop-failure.png')}).catch(()=>{});
        await recipient.page.screenshot({path:path.join(evidence,'trash-recipient-failure.png')}).catch(()=>{});
        throw error;
    } finally {await source.context.close();await recipient.context.close()}
}
async function linkedTrash(browser,origin,url,selectedPurge=false){
    const source=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
    const recipient=await contextFor(browser,origin,{locale:'en',colorScheme:'dark'});
    const {page}=source;
    const now=Date.parse('2026-12-22T08:00:00Z');
    const name='Linked recurring task';
    const find=async (tab,table,id)=>(await read(tab,table)).find(row=>row.id===id);
    const shot=name=>page.screenshot({path:path.join(evidence,name+(selectedPurge?'-selected':'')+'.png')});
    try{
        await page.clock.setFixedTime(now);
        await page.goto(url);await ready(page);
        await seed(page);
        await page.evaluate(()=>new Promise((resolve,reject)=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Task','readwrite');
                tx.objectStore('Task').delete('historic');
                tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);
            };
        }));
        await page.reload();await ready(page);await select(page,'Original list');
        const id=await create(page,name);
        await task(page,name).getByRole('button',{name,exact:true}).click();
        const add=page.getByLabel('Add a subtask',{exact:true});
        await add.fill('Current child');await add.press('Enter');
        await page.getByText('Current child',{exact:true}).waitFor();
        const child=(await read(page,'Subtask')).find(row=>row.taskId===id);
        const slot={id:'kept-slot',taskId:id,subtaskId:child.id,interval:900,endDate:now+3600000,state:0,sync:0};
        const focus={id:'linked-focus',taskId:id,subtaskId:child.id,endDate:now-86400000,interval:900,pomodoroInterval:1500,state:0,sync:0};
        await page.evaluate(({id,slot,focus,now})=>new Promise((resolve,reject)=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction(['Task','Schedule','Pomodoro'],'readwrite'),store=tx.objectStore('Task');
                const get=store.get(id);
                get.onsuccess=()=>store.put({...get.result,rCycle:1,rUnit:'days',rId:'fixture-repeat',deadline:now+86400000});
                tx.objectStore('Schedule').add(slot);
                tx.objectStore('Pomodoro').add(focus);
                tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);
            };
        }),{id,slot,focus,now});
        await page.reload();await ready(page);await select(page,'Original list');
        await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).pending.some(item=>item.id==='linked-focus'));
        await action(page,name,'Delete Task');
        const dialog=deletion(page),keep=dialog.getByRole('checkbox',{name:'Keep linked focus records'});
        await keep.waitFor();assert.equal(await keep.isChecked(),false);await shot('linked-task-delete');
        await dialog.locator('footer button').first().click();await dialog.waitFor({state:'detached'});
        const deleted=await find(page,'Task',id),deletedFocus=await find(page,'Pomodoro',focus.id);
        assert.equal(deleted.trash.version,4);assert.deepEqual(deleted.trash.records,[focus.id]);
        assert.deepEqual(deletedFocus.focusTrash.entitlement,{kind:'paused',date:focus.endDate,powerValue:15});
        const successor=(await read(page,'Task')).find(row=>row.name===name&&row.id!==id);
        assert(successor);
        await select(page,'Trash');await action(page,name,'Restore task');
        const restore=page.getByRole('dialog').filter({hasText:'15 g'});
        await restore.waitFor();await shot('linked-task-restore');
        await restore.locator('button.primary').click();await restore.waitFor({state:'detached'});
        assert.equal((await find(page,'Task',id)).state,0);
        assert.deepEqual(await find(page,'Task',successor.id),successor);
        assert.deepEqual(await find(page,'Schedule',slot.id),slot);
        const removeList=async()=>{
            await nav(page,'Original list').click({button:'right'});
            await menu(page,'Delete Project').click();
            await deletion(page).locator('button.primary').click();
            await nav(page,'Original list').waitFor({state:'detached'});
            await select(page,'Trash');
        };
        await removeList();
        const section=page.getByRole('region',{name:'Deleted lists and categories'});
        await page.locator(`[data-task-id="${id}"]`).click({button:'right'});
        assert(await menu(page,'Restore with its list').isDisabled());
        await page.keyboard.press('Escape');await page.getByRole('menu').waitFor({state:'detached'});
        await section.getByRole('button',{name:'Restore',exact:true}).click();
        const listReview=page.getByRole('dialog',{name:'Restore list and related items'});
        await listReview.getByText(/Restore 2 tasks/).waitFor();await shot('linked-list-restore');
        await listReview.getByRole('button',{name:'Cancel',exact:true}).click();await listReview.waitFor({state:'detached'});
        assert.equal((await find(page,'Project','original')).state,-1);
        await section.getByRole('button',{name:'Restore',exact:true}).click();
        await listReview.locator('button.primary').click();await listReview.waitFor({state:'detached'});
        assert.equal((await find(page,'Task',id)).state,0);
        assert.deepEqual(await find(page,'Pomodoro',focus.id),focus);
        await removeList();
        const clear=page.getByRole('dialog',{name:selectedPurge?'Confirm permanent deletion of selected groups':'Empty Trash'});
        const openClear=()=>selectedPurge?section.getByRole('button',{name:'Review permanent deletion',exact:true}).click():page.getByRole('button',{name:'Empty Trash',exact:true}).click();
        const accept=clear.getByRole('button',{name:selectedPurge?'Permanently delete':'Permanently empty Trash',exact:true});
        await openClear();
        await clear.getByText(/15 g of paused sunlight/).waitFor();
        await clear.getByText(/Keep 1 focus or schedule records/).waitFor();
        await shot('linked-list-empty-review');
        await clear.getByRole('button',{name:'Cancel',exact:true}).click();await clear.waitFor({state:'detached'});
        assert.equal((await find(page,'Project','original')).projectTrash.version,1);
        await page.evaluate(()=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(row){
                if(this.name==='Project'&&row?.id==='original'&&row.projectTrash?.permanent){
                    IDBObjectStore.prototype.put=put;throw Error('Synthetic project fence failure');
                }
                return put.call(this,row);
            };
        });
        await openClear();await accept.click();
        await clear.getByRole('alert').filter({hasText:'Emptying did not commit'}).waitFor();
        assert.equal((await find(page,'Project','original')).projectTrash.version,1);
        assert.deepEqual(await find(page,'Schedule',slot.id),slot);
        assert.equal((await find(page,'Pomodoro',focus.id)).focusTrash.entitlement.powerValue,15);
        await clear.getByRole('button',{name:'Cancel',exact:true}).click();await clear.waitFor({state:'detached'});
        await openClear();await accept.click();await clear.waitFor({state:'detached'});
        const projectFence={id:'original',state:-1,projectTrash:{version:2,permanent:true}};
        const recordFence={id:focus.id,state:-1,focusTrash:{version:2,permanent:true}};
        const detachedSlot={...slot,taskId:'',subtaskId:''};
        assert.deepEqual(await find(page,'Project','original'),projectFence);
        assert.deepEqual(await find(page,'Pomodoro',focus.id),recordFence);
        assert.deepEqual(await find(page,'Schedule',slot.id),detachedSlot);
        assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).focusForfeited['id:linked-focus']),15);
        await shot('linked-list-empty-committed');
        const file=await archive(page),target=recipient.page;
        await target.clock.setFixedTime(now);await target.goto(url);await ready(target);
        await restoreArchive(target,file);
        assert.deepEqual(await find(target,'Project','original'),projectFence);
        assert.deepEqual(await find(target,'Pomodoro',focus.id),recordFence);
        assert.deepEqual(await find(target,'Schedule',slot.id),detachedSlot);
        assert.deepEqual(source.errors,[]);assert.deepEqual(recipient.errors,[]);
        assert.deepEqual(source.external,[]);assert.deepEqual(recipient.external,[]);
        console.log('PASS linked recurring task, related focus and schedule, project restore, '+(selectedPurge?'selected list':'complete-empty')+' review/cancel/confirm, reward forfeiture and V3 round trip');
    }catch(error){
        await shot('linked-trash-failure').catch(()=>{});
        await recipient.page.screenshot({path:path.join(evidence,'linked-trash-recipient-failure.png')}).catch(()=>{});
        throw error;
    }finally{await source.context.close();await recipient.context.close()}
}
async function restorePicker(browser,origin,url,locale,colorScheme,width){
    const h=await contextFor(browser,origin,{locale,colorScheme,hasTouch:width===375});
    const {page}=h,t=(en,zh)=>locale==='zh-CN'?zh:en;
    const names={restore:t('Restore task','恢复任务'),trash:t('Trash','回收站'),
        list:t('List','清单'),remove:t('Delete Project','删除清单')};
    const caseName=`restore-picker-${locale}-${colorScheme}-${width}`;
    const matchStyle=locator=>locator.evaluate(el=>{
        const css=getComputedStyle(el);
        return [css.appearance,css.borderRadius,css.borderColor,css.backgroundImage,css.backgroundColor,css.height,css.fontSize];
    });
    const removeList=async (tab,label)=>{
        await nav(tab,label).click({button:'right'});
        await menu(tab,names.remove).click();
        await deletion(tab).locator('button.primary').click();
        await nav(tab,label).waitFor({state:'detached'});
    };
    const longName=t('UnbrokenDestinationName'.repeat(6),'非常长的恢复目标清单名称'.repeat(10));
    const title=t('Restore destination fixture','恢复目标测试任务');
    try{
        await page.goto(url);await ready(page);await seed(page);
        await page.reload();await ready(page);
        await page.locator('[data-view=settings]').click();
        await page.locator('[data-settings-tab=appearance]').click();
        const shared=await matchStyle(page.getByTestId('prototype-theme'));
        assert.equal(shared[0],'none');assert.equal(shared[1],'6px');assert.notEqual(shared[3],'none');
        await page.screenshot({path:path.join(evidence,caseName+'-settings-reference.png')});
        await page.getByTestId('close-page').click();

        await select(page,'Original list');
        const id=await create(page,title);
        await action(page,title,t('Delete Task','删除任务'));
        await deletion(page).getByRole('button',{name:t('Move to Trash','移入回收站'),exact:true}).click();
        await task(page,title).waitFor({state:'detached'});
        await removeList(page,'Original list');
        await select(page,names.trash);
        await page.evaluate(name=>new Promise((resolve,reject)=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Project','readwrite'),store=tx.objectStore('Project');
                for(let i=0;i<8;i++)store.put({id:'extra-'+i,type:1000,name:i===7?name:'Option '+i,order:30000+i,state:0,orderingRule:3,color:'4670F6',parentId:''});
                tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};
            };
            open.onerror=()=>reject(open.error);
        }),longName);
        await page.reload();await ready(page);await select(page,names.trash);
        await page.setViewportSize({width,height:740});

        const row=task(page,title).getByRole('button',{name:title,exact:true});
        const openRestore=async()=>{
            await row.press('Shift+F10');
            await menu(page,names.restore).press('Enter');
        };
        await openRestore();
        const dialog=page.getByRole('dialog',{name:names.restore});
        const picker=dialog.getByRole('combobox',{name:names.list});
        const submit=dialog.getByRole('button',{name:names.restore});
        assert.deepEqual(await matchStyle(picker),shared);
        assert(await submit.isDisabled());
        assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await picker.press('ArrowDown');
        const list=dialog.getByRole('listbox');
        await list.waitFor();
        assert.equal(await dialog.getByRole('searchbox').count(),0);
        assert(await list.evaluate(el=>{
            const box=el.getBoundingClientRect(),dialog=el.closest('dialog').getBoundingClientRect();
            return el.scrollHeight>el.clientHeight && box.height>0 && box.left>=Math.max(0,dialog.left)
                && box.right<=Math.min(innerWidth,dialog.right) && box.top>=Math.max(0,dialog.top)
                && box.bottom<=Math.min(innerHeight,dialog.bottom);
        }));
        await page.keyboard.press('Escape');
        await list.waitFor({state:'detached'});
        assert(await dialog.isVisible());
        assert(await picker.evaluate(el=>document.activeElement===el));
        await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
        await page.waitForFunction(name=>document.activeElement?.textContent?.trim()===name,title);

        await openRestore();
        await picker.press('ArrowDown');await picker.press('End');
        await page.keyboard.press('ArrowUp');await page.keyboard.press('ArrowDown');
        const last=list.getByRole('option',{name:longName,exact:true});
        await last.waitFor();
        assert(await last.evaluate(el=>el.scrollWidth<=el.clientWidth));
        await page.screenshot({path:path.join(evidence,caseName+'-open.png')});
        if(width===375)await last.tap();else await page.keyboard.press('Enter');
        await list.waitFor({state:'detached'});
        assert.equal(await picker.inputValue(),'extra-7');
        assert(await picker.evaluate(el=>document.activeElement===el));
        await page.screenshot({path:path.join(evidence,caseName+'-selected.png')});
        if(width===375)await picker.tap();else await picker.click();
        assert.equal(await last.getAttribute('aria-selected'),'true');
        await dialog.locator('form > footer').click({position:{x:5,y:8}});
        await list.waitFor({state:'detached'});
        assert.equal(await picker.inputValue(),'extra-7');

        if(colorScheme==='dark'&&width===1280){
            const other=await h.context.newPage();
            await other.goto(url);await ready(other);
            await picker.click();await list.waitFor();
            await removeList(other,longName);
            await dialog.getByRole('status').getByText('That list is no longer available. Choose another list to continue.').waitFor();
            await list.waitFor({state:'detached'});
            assert(await submit.isDisabled());assert.equal(await picker.inputValue(),'');
            assert.equal((await read(page,'Task')).find(row=>row.id===id).state,-1);
            await other.close();
        }
        await picker.click();
        const destination=list.getByRole('option',{name:'Destination',exact:true});
        await destination.click();
        await submit.click();await dialog.waitFor({state:'detached'});
        await page.waitForFunction(()=>document.activeElement===document.querySelector('main h1'));
        assert.equal((await read(page,'Task')).find(row=>row.id===id).projectId,'destination');
        await page.reload();await ready(page);
        if(width===375)await page.setViewportSize({width:1280,height:740});
        await select(page,'Destination');await task(page,title).waitFor();
        if(width===1280&&colorScheme==='light'){
            await confirmTrash(page,title);
            // Synthetic empty destination inventory, including the built-in Tasks list.
            await page.evaluate(()=>new Promise((resolve,reject)=>{
                const open=indexedDB.open('PomodoroDB6',4);
                open.onsuccess=()=>{
                    const db=open.result,tx=db.transaction('Project','readwrite'),store=tx.objectStore('Project');
                    const all=store.getAll();
                    all.onsuccess=()=>{
                        for(const item of all.result)if(item.state===0&&[1000,7005].includes(item.type))store.put({...item,state:1});
                    };
                    tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};
                };
                open.onerror=()=>reject(open.error);
            }));
            await page.reload();await ready(page);await select(page,names.trash);await openRestore();
            await dialog.getByRole('status').getByText('No lists are available for restoration.').waitFor();
            assert(await picker.isDisabled());assert(await submit.isDisabled());
            await page.screenshot({path:path.join(evidence,caseName+'-empty.png')});
            await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
            await dialog.waitFor({state:'detached'});
            assert.equal((await read(page,'Task')).find(row=>row.id===id).state,-1);
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production '+caseName+': shared appearance, native keyboard, '+(width===375?'touch':'mouse')+' and explicit destination');
    }catch(error){
        await page.screenshot({path:path.join(evidence,caseName+'-failure.png')}).catch(()=>{});
        throw error;
    }finally{await h.context.close()}
}

async function ordinaryDeletion(browser,origin,url){
    const h=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
    const {page}=h, idName='Reviewed from two tabs';
    try {
        await page.goto(url);await ready(page);await select(page,'Tasks');
        const id=await create(page,idName);
        for(const label of ['Kept tag','Removed tag']){
            await page.getByRole('button',{name:'Create tag',exact:true}).click();
            const editor=page.getByRole('dialog');
            await editor.getByLabel('Name',{exact:true}).fill(label);
            await editor.getByRole('button',{name:'Save',exact:true}).click();
            await editor.waitFor({state:'detached'});
            await drag(page,task(page,idName).locator('.workspace-handle'),nav(page,label),true);
            await task(page,idName).getByText('#'+label,{exact:true}).waitFor();
        }
        const kept=(await read(page,'Project')).find(row=>row.name==='Kept tag');
        const removed=(await read(page,'Project')).find(row=>row.name==='Removed tag');
        await sidebarVisible(page,false);
        await action(page,idName,'Delete Task');
        const dialog=deletion(page), move=dialog.getByRole('button',{name:'Move to Trash',exact:true});
        await move.waitFor();
        assert.equal(await dialog.getByRole('button',{name:'Delete',exact:true}).count(),0);
        await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        assert.equal((await read(page,'Task')).find(row=>row.id===id).state,0);

        await action(page,idName,'Delete Task');
        await move.waitFor();
        const other=await h.context.newPage();
        await other.goto(url);await ready(other);await select(other,'Tasks');
        await task(other,idName).getByRole('button',{name:idName,exact:true}).click();
        await other.getByLabel('Add a subtask',{exact:true}).fill('New in other tab');
        await other.getByLabel('Add a subtask',{exact:true}).press('Enter');
        await other.getByText('New in other tab',{exact:true}).waitFor();
        const child=(await read(page,'Subtask')).find(row=>row.taskId===id);
        await move.click();
        await dialog.getByRole('alert').filter({hasText:'The task or its related data changed'}).waitFor();
        assert.equal(await move.count(),0);
        assert.equal(await dialog.getByRole('button',{name:'Delete',exact:true}).count(),0);
        assert.equal((await read(page,'Task')).find(row=>row.id===id).state,0);
        await dialog.getByRole('button',{name:'Review again',exact:true}).click();
        await move.waitFor();
        await page.screenshot({path:path.join(evidence,'delete-confirm-en-light-1280.png')});
        await page.evaluate(id=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(row){
                if(this.name==='Task'&&row?.id===id&&row.state===-1){
                    IDBObjectStore.prototype.put=put;throw Error('Synthetic confirmed deletion failure');
                }
                return put.call(this,row);
            };
        },id);
        await move.click();
        await dialog.getByRole('alert').filter({hasText:'The change could not be saved'}).waitFor();
        assert.equal((await read(page,'Task')).find(row=>row.id===id).state,0);
        assert.equal((await read(page,'Subtask')).find(row=>row.id===child.id).state,0);
        await move.click();await dialog.waitFor({state:'detached'});
        await task(other,idName).waitFor({state:'detached'});
        assert.equal(await nav(page,'Trash').count(),0);
        assert.deepEqual((await read(page,'Task')).find(row=>row.id===id).trash.children,[child.id]);
        await nav(page,'Removed tag').click({button:'right'});
        await menu(page,'Delete').click();
        await nav(page,'Removed tag').waitFor({state:'detached'});
        assert.equal((await read(page,'Project')).find(row=>row.id===removed.id).state,-1);
        assert.equal((await read(page,'Task')).find(row=>row.id===id).tags,kept.id);
        await sidebarVisible(page,true);await select(page,'Trash');
        await action(page,idName,'Restore task');
        await task(page,idName).waitFor({state:'detached'});
        assert.equal((await read(page,'Subtask')).find(row=>row.id===child.id).state,0);
        assert.equal((await read(page,'Task')).find(row=>row.id===id).tags,kept.id);
        await other.close();

        await select(page,'Tasks');
        const legacyId=await create(page,'Legacy linked task');
        await page.evaluate(id=>new Promise(resolve=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Schedule','readwrite');
                tx.objectStore('Schedule').put({id:'legacy-review-slot',taskId:id,subtaskId:'missing-child',interval:60,endDate:Date.now()+300000,state:0});
                tx.oncomplete=()=>{db.close();resolve()};
            };
        }),legacyId);
        await action(page,'Legacy linked task','Delete Task');
        await dialog.getByText(/This deletion cannot be restored from Trash/).waitFor();
        await page.screenshot({path:path.join(evidence,'delete-legacy-en-light-1280.png')});
        assert.equal(await move.count(),0);
        await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        assert.equal((await read(page,'Task')).find(row=>row.id===legacyId).state,0);
        await action(page,'Legacy linked task','Delete Task');
        await dialog.getByRole('button',{name:'Delete',exact:true}).click();
        await dialog.waitFor({state:'detached'});
        const old=(await read(page,'Task')).find(row=>row.id===legacyId);
        assert.equal(old.state,-1);
        assert(!Object.hasOwn(old,'trash'));
        assert.equal((await read(page,'Schedule')).find(row=>row.id==='legacy-review-slot').state,0);
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS regular Delete: cancellation, stale confirmation, atomic failure, hidden sidebar, and explicit legacy route');
    } catch(error) {
        await page.screenshot({path:path.join(evidence,'ordinary-delete-failure.png')}).catch(()=>{});
        throw error;
    } finally {await h.context.close()}
}

async function narrow(browser,origin,url,locale,colorScheme){
    const h=await contextFor(browser,origin,{locale,colorScheme,viewport:{width:1280,height:900}});
    const {page}=h,zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
    const name=t('Narrow fixture','窄屏任务');
    try{
        await page.goto(url);await ready(page);
        await select(page,t('Tasks','任务'));
        await create(page,name);
        await task(page,name).getByRole('button',{name,exact:true}).press('Shift+F10');
        await menu(page,t('Delete Task','删除任务')).press('Enter');
        const confirm=deletion(page).getByRole('button',{name:t('Move to Trash','移入回收站'),exact:true});
        await confirm.waitFor();
        assert.equal(await deletion(page).locator('.task-delete-legacy-warning').count(),0);
        await page.setViewportSize({width:375,height:740});
        assert(await deletion(page).evaluate(el=>el.getBoundingClientRect().width<=innerWidth&&el.scrollWidth<=el.clientWidth+1));
        await page.screenshot({path:path.join(evidence,'delete-confirm-'+locale+'-'+colorScheme+'-375.png')});
        await confirm.click();
        await task(page,name).waitFor({state:'detached'});
        await select(page,t('Trash','回收站'));
        await page.getByTestId('trash-total').getByText('1',{exact:true}).waitFor();
        const pane=page.locator('main');
        const bounds=await pane.evaluate(el=>({right:el.getBoundingClientRect().right,width:el.clientWidth,viewport:innerWidth}));
        assert(bounds.right<=bounds.viewport+1&&bounds.width>=225,JSON.stringify(bounds));
        assert(await pane.locator('.workspace-summary-title').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        assert.equal(await pane.locator('.workspace-add-task').count(),0);
        await page.screenshot({path:path.join(evidence,'trash-'+locale+'-'+colorScheme+'-375.png')});
        await task(page,name).getByRole('button',{name,exact:true}).press('Shift+F10');
        const restore=menu(page,t('Restore task','恢复任务'));
        await page.locator('.legacy-context-menu.is-open').waitFor();
        await restore.waitFor();
        await page.screenshot({path:path.join(evidence,'restore-menu-'+locale+'-'+colorScheme+'-375.png')});
        await restore.press('Enter');
        await task(page,name).waitFor({state:'detached'});
        await page.getByText(t('Trash is empty','回收站为空'),{exact:true}).waitFor();
        await select(page,t('Tasks','任务'));
        await task(page,name).waitFor();
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        await page.setViewportSize({width:1280,height:900});
        const repeated=await create(page,t('Repeating fixture','重复任务'));
        await page.evaluate(id=>new Promise(resolve=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Task','readwrite'),store=tx.objectStore('Task');
                const get=store.get(id);get.onsuccess=()=>store.put({...get.result,rCycle:1,rId:'narrow-repeat'});
                tx.oncomplete=()=>{db.close();resolve()};
            };
        }),repeated);
        await action(page,t('Repeating fixture','重复任务'),t('Delete Task','删除任务'));
        const repeat=page.locator('dialog.legacy-task-delete.repeat');
        const prompt=repeat.locator('.task-delete-repeat-detail');
        await prompt.waitFor();
        await page.setViewportSize({width:375,height:740});
        assert.equal(await repeat.locator('.task-delete-legacy-warning').count(),0);
        assert(await repeat.evaluate(el=>{
            const dialog=el.getBoundingClientRect(),prompt=el.querySelector('.task-delete-repeat-detail').getBoundingClientRect();
            return dialog.left>=0&&dialog.right<=innerWidth&&dialog.top>=0&&dialog.bottom<=innerHeight&&
                prompt.width>0&&prompt.height>0&&prompt.bottom<el.querySelector('footer').getBoundingClientRect().top&&
                el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1;
        }));
        assert.equal(await repeat.locator('footer button').count(),3);
        assert.equal(await repeat.getByRole('button',{name:t('Move to Trash','移入回收站'),exact:true}).count(),0);
        await page.screenshot({path:path.join(evidence,'repeat-confirm-'+locale+'-'+colorScheme+'-375.png')});
        await repeat.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
        await repeat.waitFor({state:'detached'});
        assert.equal((await read(page,'Task')).find(row=>row.id===repeated).state,0);
        console.log('PASS production 375 px '+locale+' '+colorScheme+': keyboard restore, repeat dialog geometry and cancellation');
    } catch(error) {
        await page.screenshot({path:path.join(evidence,'trash-'+locale+'-375-failure.png')}).catch(()=>{});
        throw error;
    } finally {await h.context.close();}
}
async function batchRestore(browser,origin,url,locale,colorScheme,width){
    const h=await contextFor(browser,origin,{locale,colorScheme});
    const {page}=h,zh=locale==='zh-CN',local=(en,cn)=>zh?cn:en;
    const label='batch-restore-'+locale+'-'+colorScheme+'-'+width;
    const trashLabel=local('Trash','回收站'),defaultList=local('Tasks','任务');
    const reviewButton=page.getByRole('button',{name:local('Review restore','预览恢复'),exact:true});
    const dialog=page.getByRole('dialog',{name:local('Restore selected tasks','恢复选中任务')});
    const submit=dialog.getByRole('button',{name:local('Restore selected tasks','恢复选中任务'),exact:true});
    const fallback=dialog.getByRole('combobox',{name:local('List','清单'),exact:true});
    const accept=dialog.getByRole('checkbox',{name:local('Restore only the tasks listed with destinations.','仅恢复已列出去向的任务。')});
    const choose=async name=>{
        await fallback.click();
        await dialog.getByRole('listbox').getByRole('option',{name,exact:true}).click();
    };
    const inspect=async name=>{
        await reviewButton.click();
        await dialog.getByText(name,{exact:true}).waitFor();
    };
    const confirm=async name=>{
        await action(page,name,local('Delete Task','删除任务'));
        await deletion(page).getByRole('button',{name:local('Move to Trash','移入回收站'),exact:true}).click();
        await deletion(page).waitFor({state:'detached'});
    };
    const removeList=async (tab,name)=>{
        await nav(tab,name).click({button:'right'});
        await menu(tab,local('Delete Project','删除清单')).click();
        await deletion(tab).locator('button.primary').click();
        await nav(tab,name).waitFor({state:'detached'});
    };
    const taskState=async ()=>Promise.all(['Task','Subtask'].map(table=>read(page,table)));
    const first=local('Batch original','批量原清单任务');
    const moved=[local('First fallback','第一条转入任务'),local('Second fallback','第二条转入任务')];
    const childName='Child to restore in batch';
    try{
        await page.goto(url);await ready(page);await seed(page);await page.reload();await ready(page);
        await select(page,defaultList);
        assert.equal(await page.getByRole('button',{name:local('Select tasks','选择任务'),exact:true}).count(),0);
        await create(page,first);await confirm(first);
        await select(page,'Original list');
        const ids=[];
        for(const name of moved){
            ids.push(await create(page,name));
            if(!zh&&name===moved[0]){
                await task(page,name).getByRole('button',{name,exact:true}).click();
                const input=page.locator('#new-subtask');
                await input.fill(childName);await input.press('Enter');
                await page.waitForFunction(()=>document.querySelector('#new-subtask')?.value==='');
                await page.locator('main h1').click();
            }
            await confirm(name);
        }
        await removeList(page,'Original list');
        await select(page,trashLabel);
        await page.setViewportSize({width,height:740});
        await page.getByRole('button',{name:local('Select tasks','选择任务'),exact:true}).click();
        for(const name of [first,...moved,'Historical tombstone']){
            const checkbox=page.getByRole('checkbox',{name:local('Select','选择')+': '+name,exact:true});
            await checkbox.press('Space');
            assert(await checkbox.isChecked());
        }
        const before=await taskState();
        await page.screenshot({path:path.join(evidence,label+'-selection.png')});
        await inspect('Historical tombstone');
        await dialog.getByText(local('Selected: 4','已选 4 项'),{exact:true}).waitFor();
        assert(await submit.isDisabled());
        assert(await dialog.getByText(local('Older deletion. No verified recovery information.','旧版删除，缺少可验证的恢复信息。')).isVisible());
        await choose('Destination');
        assert(await submit.isDisabled());
        await dialog.getByText(local('Will restore: 3 · Excluded: 1','将恢复 3 项 · 排除 1 项')).waitFor();
        for(const [name,destination] of [[first,defaultList],...moved.map(name=>[name,'Destination'])]){
            assert(await dialog.getByRole('listitem').filter({has:page.getByText(name,{exact:true})})
                .getByText(destination,{exact:true}).isVisible());
        }
        assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth));
        await page.screenshot({path:path.join(evidence,label+'-preview.png')});
        await dialog.getByRole('button',{name:local('Cancel','取消'),exact:true}).click();
        await dialog.waitFor({state:'detached'});
        await page.waitForFunction(()=>document.activeElement?.textContent?.includes(document.documentElement.lang==='zh-CN'?'预览恢复':'Review restore'));
        assert.deepEqual(await taskState(),before);
        await inspect('Historical tombstone');
        if(!zh){
            const other=await h.context.newPage();
            await other.goto(url);await ready(other);
            const stale=dialog.getByText('The selection or destinations changed. Review again before restoring.');
            const again=dialog.getByRole('button',{name:'Review again',exact:true});
            await choose('Destination');await accept.check();
            await removeList(other,'Destination');
            await submit.click();await stale.waitFor();
            assert.deepEqual(await taskState(),before);
            await again.click();await choose(defaultList);await accept.check();
            await select(other,'Trash');await action(other,first,'Restore task');
            await task(other,first).waitFor({state:'detached'});
            const afterSingle=await taskState();
            await submit.click();await stale.waitFor();
            assert.deepEqual(await taskState(),afterSingle);
            await again.click();await dialog.getByText('No longer in Trash.',{exact:true}).waitFor();
            for(const at of [1,2]){
                await choose(defaultList);await accept.check();
                await page.evaluate(({ids,at})=>{
                    const put=IDBObjectStore.prototype.put;
                    let count=0;
                    IDBObjectStore.prototype.put=function(row){
                        if(this.name==='Task'&&row.state===0&&ids.includes(row.id)&&++count===at){
                            IDBObjectStore.prototype.put=put;
                            throw new DOMException('Synthetic partial batch failure','QuotaExceededError');
                        }
                        return put.call(this,row);
                    };
                },{ids,at});
                await submit.click();
                await dialog.getByText('The batch could not be restored. Review again before retrying.').waitFor();
                assert.deepEqual(await taskState(),afterSingle);
                await again.click();
            }
            await choose(defaultList);
            await dialog.getByText('Will restore: 2 · Excluded: 2').waitFor();
            await page.screenshot({path:path.join(evidence,label+'-re-reviewed.png')});
            await other.close();
        }else await choose('Destination');
        await accept.check();await submit.click();await dialog.waitFor({state:'detached'});
        await page.waitForFunction(()=>document.activeElement===document.querySelector('main h1'));
        await page.getByText(local('Restored: 2','已恢复 3 项'),{exact:true}).waitFor();
        const expectedTrash=zh?'2':'3';
        assert.equal((await page.getByTestId('trash-total').innerText()).trim(),expectedTrash);
        await page.reload();await ready(page);await page.setViewportSize({width:1280,height:900});await select(page,trashLabel);
        await task(page,'Historical tombstone').waitFor();
        assert.equal((await page.getByTestId('trash-total').innerText()).trim(),expectedTrash);
        const projects=page.getByRole('region',{name:local('Deleted lists and categories','已删除清单及分类')});
        assert.equal(await projects.getByRole('listitem').count(),zh?1:2);
        const stored=new Map((await read(page,'Task')).map(row=>[row.id,row]));
        for(const id of ids){
            assert.equal(stored.get(id).projectId,zh?'destination':'id-task-tasks');
            assert.equal(stored.get(id).state,0);
        }
        const previous=new Map(before[0].map(row=>[row.id,row]));
        const [earlier,later]=ids.slice().sort((a,b)=>previous.get(a).order-previous.get(b).order||a.localeCompare(b));
        assert(stored.get(earlier).order<stored.get(later).order);
        const earlierHome=before[0].find(row=>row.name===first);
        assert.equal(stored.get(earlierHome.id).order,earlierHome.order);
        if(!zh){
            const recipient=await contextFor(browser,origin,{locale:'en',colorScheme:'dark'});
            try{
                await recipient.page.goto(url);await ready(recipient.page);
                await restoreArchive(recipient.page,await archive(page));
                const result=await read(recipient.page,'Task');
                for(const id of ids)assert.deepEqual(result.find(row=>row.id===id),stored.get(id));
                assert.equal(result.find(row=>row.id==='historic').state,-1);
                assert.equal((await read(recipient.page,'Subtask')).find(row=>row.name===childName).state,0);
                await select(recipient.page,'Tasks');
                for(const name of [first,...moved])await task(recipient.page,name).waitFor();
            }finally{await recipient.context.close()}
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production '+label+': explicit selection, mixed destinations, cancel, confirmed restore and reload'+
            (zh?'':', two stale tabs, two transaction failures and V3 round trip'));
    }catch(error){
        await page.screenshot({path:path.join(evidence,label+'-failure.png')}).catch(()=>{});
        throw error;
    }finally{await h.context.close()}
}

async function deletionInspection(browser,origin,url,locale,colorScheme,width){
    const h=await contextFor(browser,origin,{locale,colorScheme});
    const {page}=h,zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
    const label=t('Check permanent deletion','永久删除预检');
    const name=t('Grouped inspection task','删除组预检任务');
    const trash=t('Trash','回收站');
    const dialog=page.getByRole('dialog',{name:label});
    const openTaskMenu=async()=>{
        await task(page,name).getByRole('button',{name,exact:true}).press('Shift+F10');
        await page.locator('.legacy-context-menu.is-open').waitFor();
    };
    const open=async()=>{
        await openTaskMenu();
        await menu(page,label).press('Enter');
    };
    const count=async(title,value)=>{
        const heading=dialog.getByRole('rowheader',{name:title,exact:true});
        await heading.waitFor();
        assert.equal(await heading.locator('..').getByRole('cell').textContent(),String(value));
    };
    const data=async()=>Promise.all(['Task','Subtask','Pomodoro','Project','Schedule','TimerSession'].map(table=>read(page,table)));
    try{
        await page.goto(url);await ready(page);await seed(page);await page.reload();await ready(page);
        await select(page,t('Tasks','任务'));
        const id=await create(page,name);
        await task(page,name).getByRole('button',{name,exact:true}).click();
        const child=page.locator('#new-subtask');
        await child.fill('Synthetic group member');await child.press('Enter');
        await page.waitForFunction(()=>document.querySelector('#new-subtask')?.value==='');
        await page.locator('main h1').click();
        await action(page,name,t('Delete Task','删除任务'));
        await deletion(page).getByRole('button',{name:t('Move to Trash','移入回收站'),exact:true}).click();
        await deletion(page).waitFor({state:'detached'});
        await select(page,trash);
        await page.setViewportSize({width,height:740});
        const before=await data(), wallet=await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState'));
        const restoreFocus=()=>page.waitForFunction(name=>document.activeElement?.textContent?.trim()===name,name);
        await open();
        await count(t('Group subtasks','组内子任务'),1);
        await count(t('Linked focus records','关联专注记录'),0);
        await count(t('Linked schedules','关联日程'),0);
        assert(await dialog.getByText(t('No linked focus or unclaimed legacy task rewards will be removed. The forest balance, history and settlement markers are unchanged.','未删除关联专注记录或未领取旧任务奖励。森林余额、历史和结算标记不变。'),{exact:true}).isVisible());
        assert.deepEqual(await dialog.locator('form > footer button').allTextContents(),[t('Close','关闭'),t('Permanently delete…','永久删除…')]);
        assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth));
        await page.screenshot({path:path.join(evidence,'trash-deletion-inspection-'+colorScheme+'-'+width+'.png')});
        await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
        await restoreFocus();
        assert.deepEqual(await data(),before);
        assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodo.forestState')),wallet);
        assert.equal((await page.getByTestId('trash-total').textContent()).trim(),'2');
        const legacy=task(page,'Historical tombstone').getByRole('button',{name:'Historical tombstone',exact:true});
        await legacy.press('Shift+F10');
        assert.equal(await menu(page,label).count(),0);
        await page.keyboard.press('Escape');
        await page.getByRole('menu').waitFor({state:'detached'});
        if(!zh){
            await openTaskMenu();
            await page.evaluate(()=>{
                const getAll=IDBObjectStore.prototype.getAll;
                IDBObjectStore.prototype.getAll=function(...args){
                    const request=getAll.apply(this,args);
                    const transaction=this.transaction;
                    if(this.name==='Task'&&transaction.mode==='readonly'&&transaction.objectStoreNames.contains('TimerSession')){
                        IDBObjectStore.prototype.getAll=getAll;
                        queueMicrotask(()=>transaction.abort());
                    }
                    return request;
                };
            });
            await menu(page,label).press('Enter');
            await dialog.getByText('Could not read the deletion group. Try again.',{exact:true}).waitFor();
            assert.equal(await dialog.getByRole('table').count(),0);
            await dialog.getByRole('button',{name:'Review again',exact:true}).click();
            await count('Group subtasks',1);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            assert.deepEqual(await data(),before);
            const bytes=await archive(page);
            const recipient=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
            try{
                await recipient.page.goto(url);await ready(recipient.page);
                await restoreArchive(recipient.page,bytes);
                assert.deepEqual((await read(recipient.page,'Task')).find(row=>row.id===id),before[0].find(row=>row.id===id));
                assert.deepEqual((await read(recipient.page,'Subtask')).filter(row=>row.taskId===id),before[1].filter(row=>row.taskId===id));
                await select(recipient.page,'Trash');
                await task(recipient.page,name).waitFor();
                await action(recipient.page,name,'Check permanent deletion');
                await recipient.page.getByRole('dialog',{name:label}).getByRole('rowheader',{name:'Group subtasks',exact:true}).waitFor();
            }finally{await recipient.context.close()}
            await page.reload();await ready(page);await select(page,trash);await open();
            await count('Group subtasks',1);
            const other=await h.context.newPage();
            try{
                await other.goto(url);await ready(other);await select(other,trash);
                await action(other,name,'Restore task');
                await task(other,name).waitFor({state:'detached'});
                await dialog.getByText('This task is no longer available for inspection.',{exact:true}).waitFor();
                assert.equal(await dialog.getByRole('table').count(),0);
                await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
                await page.waitForFunction(()=>document.activeElement===document.querySelector('main h1'));
                assert.equal((await page.getByTestId('trash-total').textContent()).trim(),'1');
            }finally{await other.close()}
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production deletion inspection '+colorScheme+' '+width+': scope, read-only dismissal, focus, history visibility'+(zh?'':', read failure/retry, V3 round trip, refresh and remote restore'));
    }catch(error){
        await page.screenshot({path:path.join(evidence,'trash-deletion-inspection-'+colorScheme+'-'+width+'-failure.png')}).catch(()=>{});
        throw error;
    }finally{await h.context.close()}
}

async function headerParity(browser,origin,url,locale,colorScheme,width){
    const h=await contextFor(browser,origin,{locale,colorScheme,viewport:{width,height:800}});
    const {page}=h,zh=locale.startsWith('zh'),listName=zh?'对照清单':'Reference list',trash=zh?'回收站':'Trash';
    const bar=page.locator('main .workspace-summary'),item=bar.locator('.workspace-summary-item').first();
    const metrics=()=>item.evaluate(el=>{
        const summary=el.parentElement;
        const heading=summary.previousElementSibling;
        const value=el.querySelector('.workspace-summary-value');
        const number=value.querySelector('.workspace-summary-number');
        const label=el.querySelector('.workspace-summary-title');
        const box=node=>node.getBoundingClientRect();
        return {
            headingGap:box(summary).top-box(heading).bottom,
            barHeight:box(summary).height,
            barBackground:getComputedStyle(summary).backgroundColor,
            barMargin:getComputedStyle(summary).marginBottom,
            valueY:box(value).top-box(summary).top,
            valueHeight:box(value).height,
            labelY:box(label).top-box(summary).top,
            numberFont:getComputedStyle(number).font,
            labelFont:getComputedStyle(label).font,
            numberColor:getComputedStyle(number).color,
            labelColor:getComputedStyle(label).color,
        };
    });
    const shot=name=>page.screenshot({path:path.join(evidence,'trash-header-'+colorScheme+'-'+width+'-'+name+'.png'),animations:'disabled'});
    async function populate(count){
        await page.evaluate(({count,listName})=>new Promise((resolve,reject)=>{
            const open=indexedDB.open('PomodoroDB6',4);
            open.onerror=()=>reject(open.error);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction(['Project','Task'],'readwrite');
                tx.objectStore('Project').put({id:'header-reference-list',type:1000,state:0,order:1000,name:listName,parentId:'',color:'4670F6'});
                const tasks=tx.objectStore('Task');
                for(let i=0;i<count;i++)tasks.put({
                    id:'header-deleted-'+i,projectId:'header-reference-list',name:'Example '+i,state:-1,isFinished:false,order:i,
                    ...(i<2?{trash:{version:3,id:'header-group-'+i,deletedAt:1000+i,children:[]}}:{}),
                });
                tx.oncomplete=()=>{db.close();resolve()};
                tx.onabort=()=>{db.close();reject(tx.error)};
            };
        }),{count,listName});
        await page.reload();await ready(page);
    }
    try{
        await page.goto(url);await ready(page);await populate(0);
        await select(page,listName);
        await page.evaluate(()=>document.fonts.ready);
        const ordinary=await metrics();
        assert.equal(await bar.locator('.workspace-summary-item').count(),4);
        assert(await page.locator('main .workspace-add-task input').isVisible());
        // The ordinary workspace keeps its legacy minimum width. Reveal its first metric for the narrow reference shot.
        if(width===375)await item.evaluate(el=>el.scrollIntoView({block:'nearest',inline:'center'}));
        await shot('ordinary');
        for(const count of [0,128]){
            if(count)await populate(count);
            await select(page,trash);
            const total=page.getByTestId('trash-total');
            await total.getByText(String(count),{exact:true}).waitFor();
            assert.equal(await bar.locator('.workspace-summary-item').count(),1);
            assert.equal(await page.locator('main .workspace-add-task').count(),0);
            assert.deepEqual(await metrics(),ordinary);
            const center=await item.evaluate(el=>{
                const item=el.getBoundingClientRect(),bar=el.parentElement.getBoundingClientRect();
                return Math.abs(item.left+item.width/2-bar.left-bar.width/2);
            });
            assert(center<1,'Trash summary is horizontally centered');
            if(count)assert.deepEqual(await page.locator('.trash-task-name').allTextContents().then(names=>names.slice(0,2)),['Example 1','Example 0']);
            const label=item.locator('.workspace-summary-title');
            assert(await label.evaluate(el=>el.scrollWidth<=el.clientWidth));
            const bounds=await total.boundingBox();
            assert(bounds.x>=0&&bounds.x+bounds.width<=width);
            await shot(String(count));
        }
        if(!zh){
            await page.evaluate(()=>new Promise((resolve,reject)=>{
                const open=indexedDB.open('PomodoroDB6',4);
                open.onerror=()=>reject(open.error);
                open.onsuccess=()=>{
                    const db=open.result,tx=db.transaction(['Project','Task','Subtask','Schedule','Pomodoro'],'readwrite');
                    for(const [suffix,deletedAt] of [['older',2000],['newer',3000]]){
                        const marker={version:1,deletedAt,previousState:0};
                        const taskId='focus-parent-'+suffix;
                        const endDate=Date.UTC(2026,0,1);
                        tx.objectStore('Task').put({id:taskId,projectId:'header-reference-list',state:0,name:'Focus '+suffix});
                        tx.objectStore('Project').put({id:'list-'+suffix,state:-1,type:1000,name:'List '+suffix,projectTrash:{...marker,id:'group-'+suffix,tasks:[],edges:[]}});
                        tx.objectStore('Subtask').put({id:'subtask-'+suffix,taskId,state:-1,name:'Subtask '+suffix,subtaskTrash:marker});
                        tx.objectStore('Schedule').put({id:'schedule-'+suffix,state:-1,name:'Schedule '+suffix,scheduleTrash:marker,endDate,interval:60});
                        tx.objectStore('Pomodoro').put({id:'focus-'+suffix,taskId,state:-1,focusTrash:marker,endDate,interval:60,pomodoroInterval:60});
                    }
                    tx.oncomplete=()=>{db.close();resolve()};
                    tx.onabort=()=>{db.close();reject(tx.error)};
                };
            }));
            await page.reload();await ready(page);await select(page,trash);
            for(const [region,label] of [['Deleted lists and categories','List'],['Deleted subtasks','Subtask'],['Deleted schedules','Schedule'],['Deleted focus records','Focus']]){
                const items=page.getByRole('region',{name:region,exact:true}).getByRole('listitem');
                await items.nth(1).waitFor();
                assert.match(await items.nth(0).innerText(),new RegExp(label+' newer'));
                assert.match(await items.nth(1).innerText(),new RegExp(label+' older'));
            }
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production Trash header '+locale+' '+colorScheme+' '+width+': shared bar metrics, zero and 128 tasks, no composer');
    }finally{await h.context.close()}
}

(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const server=createAppServer({basePath:'/FocusTodo-Local/'});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/';
    try{
        const browser=await launch(process.env.FOCUS_TASK_TRASH_ENGINE||'chromium');
        try{
            if(process.env.FOCUS_TRASH_LINKED_ONLY){await linkedTrash(browser,origin,url);await linkedTrash(browser,origin,url,true);return}
            if(process.env.FOCUS_TRASH_HEADER_ONLY){
                await headerParity(browser,origin,url,'en','light',1280);
                await headerParity(browser,origin,url,'zh-CN','dark',375);
                return;
            }
            if(!process.env.FOCUS_TRASH_INSPECT_ONLY&&!process.env.FOCUS_TRASH_BATCH_ONLY){
                if(!process.env.FOCUS_TRASH_PICKER_ONLY){
                    await headerParity(browser,origin,url,'en','light',1280);
                    await headerParity(browser,origin,url,'zh-CN','dark',375);
                    await ordinaryDeletion(browser,origin,url);
                    await desktop(browser,origin,url);
                    await narrow(browser,origin,url,'en','light');
                    await narrow(browser,origin,url,'zh-CN','dark');
                }
                for(const [locale,colorScheme,width] of [['en','dark',1280],['en','light',1280],['en','light',375],['zh-CN','dark',375]]){
                    await restorePicker(browser,origin,url,locale,colorScheme,width);
                }
            }
            if(!process.env.FOCUS_TRASH_INSPECT_ONLY&&!process.env.FOCUS_TRASH_PICKER_ONLY){
                await batchRestore(browser,origin,url,'en','light',1280);
                await batchRestore(browser,origin,url,'zh-CN','dark',375);
            }
            if(!process.env.FOCUS_TRASH_BATCH_ONLY&&!process.env.FOCUS_TRASH_PICKER_ONLY){
                await deletionInspection(browser,origin,url,'en','light',1280);
                await deletionInspection(browser,origin,url,'zh-CN','dark',375);
            }
        }finally{await browser.close()}
    }finally{server.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
