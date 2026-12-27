const {gunzipSync}=require('node:zlib');
const {assert,fs,path,evidence,launch,contextFor,readV3Download}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');

const now=Date.parse('2026-12-22T08:00:00Z');
const count=1453;
const recordFields=['id','taskId','subtaskId','projectId','endDate','interval','pomodoroInterval'];
const history=Array.from({length:count},(_,i)=>({
    id:'historical-'+String(i).padStart(4,'0'),taskId:'history-task',subtaskId:'history-child',
    projectId:'id-task-tasks',endDate:now-(i+1)*600000,interval:60+i%5*60,pomodoroInterval:1500,state:0,
}));

async function serve(create) {
    const server=create();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return {server,origin:'http://127.0.0.1:'+server.address().port};
}

async function open(browser,origin) {
    const {page}=await contextFor(browser,origin,{locale:'en'});
    await page.clock.setFixedTime(now);
    await page.goto(origin);
    await page.getByTestId('app-shell').waitFor();
    return page;
}

async function database(page, seed) {
    return page.evaluate(async seed=>{
        const db=await new Promise((resolve,reject)=>{
            const req=indexedDB.open('PomodoroDB6');
            req.onsuccess=()=>resolve(req.result);
            req.onerror=()=>reject(req.error);
        });
        try {
            const tx=db.transaction(['Task','Subtask','Pomodoro','TimerSession'],seed?'readwrite':'readonly');
            if (seed) {
                tx.objectStore('Task').put({id:'history-task',name:'Synthetic focus task',projectId:'id-task-tasks',state:0});
                tx.objectStore('Subtask').put({id:'history-child',name:'Synthetic child',taskId:'history-task',state:0});
                for (const row of seed.history) tx.objectStore('Pomodoro').put(row);
                tx.objectStore('TimerSession').put(seed.session);
                await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
                localStorage.setItem('Sunlight','invalid-shadow');
                localStorage.setItem('FocusTodo.forestState',JSON.stringify({version:1,fields:{
                    Sunlight:'123',LaunchReward:'[]',DailyTaskReward:'[]',PomodoroReward:'[]',TaskReward:'[]',
                },awarded:0,day:''}));
            } else {
                const result=await Promise.all(['Pomodoro','TimerSession','Task','Subtask'].map(table=>new Promise((resolve,reject)=>{
                    const req=tx.objectStore(table).getAll();
                    req.onsuccess=()=>resolve(req.result);
                    req.onerror=()=>reject(req.error);
                })));
                return {result,forest:JSON.parse(localStorage.getItem('FocusTodo.forestState'))};
            }
        } finally { db.close(); }
    },seed);
}

async function main() {
    const archive=process.env.FOCUS_COMPAT_220_ROOT;
    assert(archive,'Set FOCUS_COMPAT_220_ROOT to the checksum-verified extracted 2.2.0 package');
    const oldRoot=path.resolve(archive);
    const oldBuild=JSON.parse(fs.readFileSync(path.join(oldRoot,'build-info.json')));
    assert.equal(oldBuild.localVersion,'2.2.0');
    assert.equal(oldBuild.backupExportVersion,2);
    const old=await serve(require(path.join(oldRoot,'scripts/app-server.cjs')).createAppServer);
    const current=await serve(createAppServer);
    const browser=await launch(process.env.FOCUS_COMPAT_ENGINE||'chromium');
    fs.mkdirSync(evidence,{recursive:true});
    try {
        const oldPage=await open(browser,old.origin);
        const {createTimerCore}=await import('../../standalone/domain/timer-core.mjs');
        const session=createTimerCore().create({sessionId:'historical-timer',taskId:'history-task',subtaskId:'history-child'},now);
        await database(oldPage,{history,session});
        await oldPage.locator('[data-view=settings]').click();
        await oldPage.locator('[data-settings-tab=account]').click();
        await oldPage.getByRole('button',{name:'Export data',exact:true}).click();
        const oldDialog=oldPage.locator('.legacy-backup-export');
        await oldDialog.locator('.legacy-backup-scope input').uncheck();
        await oldDialog.locator('[value=gzip]').check();
        const [download]=await Promise.all([oldPage.waitForEvent('download'),oldDialog.locator('button.primary').click()]);
        const filename=download.suggestedFilename();
        assert.match(filename,/without-wallpapers-.*\.json\.gz$/);
        const bytes=fs.readFileSync(await download.path());
        const exported=JSON.parse(gunzipSync(bytes));
        assert.equal(exported.meta.exportVersion,2);
        assert.equal(exported.localStorage.Sunlight,'invalid-shadow');
        const exportedBalance=JSON.parse(exported.localStorage['FocusTodo.forestState']).fields.Sunlight;
        const exportedAchievements=JSON.parse(exported.localStorage['FocusTodo.forestState']).achievements??{};
        assert.equal(exported.indexedDB.Pomodoro.length,count);
        assert.deepEqual(exported.indexedDB.TimerSession,[session]);
        await oldPage.close();

        const page=await open(browser,current.origin);
        await page.evaluate(()=>{
            const native=IDBDatabase.prototype.transaction;
            window.compatTransactions=[];
            window.compatWrites={queued:0,completed:0};
            const add=IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add=function(row,...rest){
                const request=add.call(this,row,...rest);
                if(this.name==='Pomodoro'){
                    window.compatWrites.queued++;
                    request.addEventListener('success',()=>window.compatWrites.completed++,{once:true});
                }
                return request;
            };
            IDBDatabase.prototype.transaction=function(stores,mode,...options){
                const tx=native.call(this,stores,mode,...options);
                if(window.compatTransactions.length>=100)window.compatTransactions.shift();
                const entry={stores,mode,outcome:'pending',start:performance.now()};
                window.compatTransactions.push(entry);
                for(const event of ['complete','abort'])tx.addEventListener(event,()=>{
                    entry.outcome=event;entry.elapsedMs=Math.round(performance.now()-entry.start);
                },{once:true});
                return tx;
            };
        });
        await page.locator('[data-view=settings]').click();
        await page.locator('[data-settings-tab=account]').click();
        const restoreTimes=[];
        async function restore() {
            const [chooser]=await Promise.all([
                page.waitForEvent('filechooser'),page.getByRole('button',{name:'Import data',exact:true}).click(),
            ]);
            await chooser.setFiles({name:filename,mimeType:'application/gzip',buffer:bytes});
            const dialog=page.locator('.legacy-backup-restore');
            await dialog.getByRole('row',{name:/Focus records 1453 records/}).waitFor();
            await dialog.getByText(/1453 historical focus records will count in reports/).waitFor();
            await page.screenshot({path:path.join(evidence,'legacy-220-preview.png')});
            const [safety]=await Promise.all([
                page.waitForEvent('download'),dialog.getByRole('button',{name:'Replace data and import',exact:true}).click(),
            ]);
            await readV3Download(safety);
            const confirmation=page.locator('.legacy-task-delete');
            const started=performance.now();
            await confirmation.locator('button.primary').click();
            await confirmation.waitFor({state:'detached'});
            try {
                // The backend can take multiple seconds per batch in WebKit.
                // Require advancing write progress under the normal wait budget.
                for(const count of [100,500,1000,1453])await page.waitForFunction(count=>{
                    const modal=document.querySelector('.legacy-backup-restore');
                    if(!modal)return true;
                    const text=modal.querySelector('[role=status]')?.textContent??'';
                    return Number(/Writing records (\d+)\//.exec(text)?.[1])>=count;
                },count);
                await dialog.waitFor({state:'detached'});
            } catch (error) {
                await page.screenshot({path:path.join(evidence,'legacy-220-restore-failure.png')});
                fs.writeFileSync(path.join(evidence,'legacy-220-transactions.json'),JSON.stringify(await page.evaluate(()=>({
                    transactions:window.compatTransactions,
                    error:document.querySelector('.workspace-error')?.textContent,
                    busy:document.querySelector('.legacy-backup-restore button.primary')?.disabled,
                    writes:window.compatWrites,
                    visibility:document.visibilityState,
                })),null,2));
                throw new Error('Legacy restore did not finish: '+await dialog.innerText(),{cause:error});
            }
            restoreTimes.push(Math.round(performance.now()-started));
            const {result:[rows,sessions,tasks,children],forest}=await database(page,null);
            const narrow=items=>items.map(row=>recordFields.map(key=>row[key]));
            assert.deepEqual(narrow(rows),narrow(history));
            assert(rows.every(row=>row.emergencyHistory===true));
            assert.deepEqual(sessions,[session]);
            assert.equal(tasks.find(row=>row.id===session.taskId).projectId,'id-task-tasks');
            assert.equal(children.find(row=>row.id===session.subtaskId).taskId,session.taskId);
            assert.equal(rows.reduce((sum,row)=>sum+row.interval,0),261360);
            assert.equal(forest.fields.Sunlight,exportedBalance,JSON.stringify(forest.log));
            assert.equal(Object.keys(forest.focus??{}).length,0);
            assert(!forest.pending?.some(row=>row.itemType===0));
            assert.deepEqual(forest.achievements??{},exportedAchievements);
            assert.deepEqual(forest.log??[],[]);
        }
        await restore();
        await restore();
        await page.keyboard.press('Escape');
        await page.getByTestId('settings-page').waitFor({state:'detached'});
        await page.locator('[data-view=reports]').click();
        await page.getByRole('img',{name:'Focus duration chart'}).waitFor();
        await page.getByRole('group',{name:'Report period options'}).getByRole('button',{name:'Yearly',exact:true}).click();
        assert.equal(await page.getByTestId('report-total').textContent(),'4356');
        await page.screenshot({path:path.join(evidence,'legacy-220-report.png')});
        console.log('Published 2.2.0 Gzip → current browser: 1453 focus records, 261360 s, 1 idle session, stable ledger after repeated import. Restore ms: '+restoreTimes.join(', '));
    } finally {
        await browser.close();
        await Promise.all([old.server,current.server].map(server=>new Promise(resolve=>server.close(resolve))));
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
