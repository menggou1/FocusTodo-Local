/* Same-origin protocol-1 -> protocol-2 cutover using a verified development
   build and a synthetic profile. Neither server uses the stable origin. */
const http=require('node:http');
const {assert,fs,path,evidence,launch,contextFor,waitForestReady,readV3Download}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const baseline=process.env.FOCUS_FOREST_BASELINE_ROOT;
assert(baseline,'Set FOCUS_FOREST_BASELINE_ROOT to the verified protocol-1 build');
assert.equal(JSON.parse(fs.readFileSync(path.join(baseline,'build-info.json'))).serviceProtocol,1);
const clock=Date.parse('2026-12-24T08:00:00+08:00');
const key='FocusTodo.forestState';
async function snapshot(page){
    return page.evaluate(async()=>{
        const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('PomodoroDB6');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
        try{
            const tx=db.transaction(['LocalMeta','Task','Pomodoro'],'readonly');
            const read=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
            const [meta,tasks,records]=await Promise.all(['LocalMeta','Task','Pomodoro'].map(name=>read(tx.objectStore(name).getAll())));
            return {meta,tasks,records,settings:{...localStorage}};
        }finally{db.close()}
    });
}
(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const old=createAppServer({root:baseline}),current=createAppServer();
    let upgraded=false;
    const server=http.createServer((req,res)=>(upgraded?current:old).emit('request',req,res));
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch(process.env.FOCUS_FOREST_AUTHORITY_ENGINE||'chromium');
    try{
        const {page,context,external}=await contextFor(browser,origin,{locale:'en'});
        await page.clock.setFixedTime(clock);await page.goto(origin);await page.getByTestId('app-shell').waitFor();await waitForestReady(page);
        await page.evaluate(({key,clock})=>{
            const state=JSON.parse(localStorage.getItem(key));
            state.fields.Sunlight='1234';state.lifetime=2234;state.badges=3;
            state.focus={'id:authority-focus':30,'id:old-deleted':15};
            state.pending=[{itemType:0,id:'authority-focus',date:clock-86400000,powerValue:30},
                {itemType:0,id:'old-deleted',date:clock-86400000,powerValue:15}];
            localStorage.setItem(key,JSON.stringify(state));localStorage.setItem('Sunlight','invalid-shadow');
        },{key,clock});
        await page.evaluate(async clock=>{
            const db=await new Promise(resolve=>{const request=indexedDB.open('PomodoroDB6');request.onsuccess=()=>resolve(request.result)});
            await new Promise((resolve,reject)=>{
                const tx=db.transaction('Pomodoro','readwrite');
                tx.objectStore('Pomodoro').add({id:'authority-focus',state:0,taskId:'',subtaskId:'',interval:1800,pomodoroInterval:1500,endDate:clock-86400000});
                tx.objectStore('Pomodoro').add({id:'old-deleted',state:-1,taskId:'',subtaskId:'',interval:900,pomodoroInterval:1500,endDate:clock-86400000,
                    focusTrash:{version:1,deletedAt:clock,previousState:0}});
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            });db.close();
        },clock);
        await page.reload();await page.getByTestId('app-shell').waitFor();await waitForestReady(page);
        const before=await snapshot(page),source=before.settings[key];
        assert.equal(before.meta.find(row=>row.id==='client-protocol').protocol,1);
        assert.equal(JSON.parse(source).fields.Sunlight,'1234');
        const draft=page.locator('main .workspace-add-task input');await draft.fill('Stale protocol-one draft');
        upgraded=true;
        const peer=await context.newPage();await peer.clock.setFixedTime(clock);
        await peer.goto(origin);await peer.getByTestId('app-shell').waitFor();await waitForestReady(peer);
        const migrated=await snapshot(peer);
        assert.equal(migrated.meta.find(row=>row.id==='client-protocol').protocol,2);
        assert.equal(migrated.meta.find(row=>row.id==='forest-ledger-source').settings[key],source);
        const sourceState=JSON.parse(source),newState=JSON.parse(migrated.meta.find(row=>row.id==='forest-ledger').raw);
        assert.deepEqual(newState,{...sourceState,pending:sourceState.pending.filter(item=>item.id!=='old-deleted')});
        assert.deepEqual(migrated.records,before.records.map(row=>row.id==='old-deleted'?{...row,focusTrash:{version:3,deletedAt:clock,previousState:0,
            entitlement:{kind:'paused',date:row.endDate,powerValue:15}}}:row));
        if(await draft.isVisible())await page.keyboard.press('Enter');
        await page.locator('#prototype-startup[data-state=error]').waitFor();
        await page.screenshot({path:path.join(evidence,'blocked-old-client.png')});
        assert.deepEqual((await snapshot(peer)).tasks,before.tasks);
        // Model a legacy writer that touches only localStorage. Reload must
        // continue reading the database authority and not trust the mirror.
        await peer.evaluate(key=>localStorage.setItem(key,JSON.stringify({version:1,awarded:0,fields:{Sunlight:'999999'}})),key);
        await peer.reload();await peer.getByTestId('app-shell').waitFor();await waitForestReady(peer);
        await peer.locator('[data-view=forest]').click();
        const collect=peer.getByRole('button',{name:'Collect all (30 g)',exact:true});
        await collect.waitFor();await peer.screenshot({path:path.join(evidence,'authority-before-claim.png')});
        await collect.click();
        await peer.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).focusPaid?.['id:authority-focus']===30,key);
        const settled=await snapshot(peer),ledger=JSON.parse(settled.meta.find(row=>row.id==='forest-ledger').raw);
        assert.equal(ledger.fields.Sunlight,'1264');assert.equal(ledger.lifetime,2264);assert.equal(ledger.badges,3);
        assert.equal(ledger.pending.length,0);assert.equal(ledger.focusPaid['id:authority-focus'],30);
        await peer.screenshot({path:path.join(evidence,'authority-after-claim.png')});
        await peer.getByTestId('close-page').click();
        await peer.locator('[data-view=settings]').click();await peer.locator('[data-settings-tab=account]').click();
        await peer.getByTestId('data-export-menu').click();await peer.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
        const [file]=await Promise.all([peer.waitForEvent('download'),peer.getByRole('button',{name:'Download backup',exact:true}).click()]);
        const archive=await readV3Download(file);
        assert.equal(archive.localStorage[key],settled.meta.find(row=>row.id==='forest-ledger').raw);
        assert.equal(archive.localStorage.Sunlight,'1264');
        assert.deepEqual(external,[]);
        console.log('PASS same-origin forest protocol cutover, source preservation, blocked old writer, ignored mirror, exact claim and V3 bytes');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
