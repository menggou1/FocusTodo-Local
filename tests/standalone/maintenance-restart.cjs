const {listenMaintenance}=require('./maintenance-helpers.cjs');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const released=path.resolve('dist/acceptance/2.99.0/released/2.2.1/FocusTodo-2.2.1');
const old=()=>require(path.join(released,'scripts/app-server.cjs')).createAppServer();
const candidate=()=>require('../../scripts/app-server.cjs').createAppServer();
(async()=>{
    const profile=fs.mkdtempSync(path.join(os.tmpdir(),'focus-299-restart-'));
    let app=old(),context;
    const server=http.createServer((req,res)=>app.emit('request',req,res));
    const origin=await listenMaintenance(server);
    const executablePath=process.env.FOCUS_TEST_BROWSER||(!process.env.FOCUS_TEST_BUNDLED_BROWSER&&[
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(fs.existsSync));
    async function open(){
        context=await chromium.launchPersistentContext(profile,{headless:true,locale:'en',args:['--mute-audio'],...(executablePath?{executablePath}:{})});
        await context.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,route=>route.abort());
        const page=context.pages()[0]||await context.newPage();
        await page.goto(origin);await page.getByTestId('app-shell').waitFor();
        return page;
    }
    async function add(page,name){
        await page.locator('.workspace-add-task input').fill(name);await page.locator('.workspace-add-task input').press('Enter');
        await page.getByText(name,{exact:true}).waitFor();
    }
    const read=page=>page.evaluate(()=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('PomodoroDB6');request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{const db=request.result,tx=db.transaction(['Task','LocalMeta']),tasks=tx.objectStore('Task').getAll(),protocol=tx.objectStore('LocalMeta').get('client-protocol');
            tx.oncomplete=()=>{resolve({version:db.version,stores:[...db.objectStoreNames],tasks:tasks.result,protocol:protocol.result});db.close()}};
    }));
    try {
        let page=await open();await add(page,'Persistent 2.2.1');const before=await read(page);
        await context.close();context=null;app=candidate();
        page=await open();assert.deepEqual((await read(page)).tasks,before.tasks);await add(page,'Persistent maintenance');
        const after=await read(page);assert.equal(after.version,3);assert.deepEqual(after.stores,before.stores);
        await context.close();context=null;app=old();
        page=await open();assert.deepEqual((await read(page)).tasks,after.tasks);await add(page,'Persistent rollback');
        await page.reload();await page.getByTestId('app-shell').waitFor();
        const final=await read(page);assert.equal(final.version,3);assert.equal(final.tasks.length,after.tasks.length+1);
        console.log('PASS released 2.2.1 -> maintenance -> released 2.2.1 with full browser process restarts and one physical test profile');
    }finally{
        if(context)await context.close();await new Promise(resolve=>server.close(resolve));
        // Keep the isolated artifact for diagnostics on failure; no user profile is touched.
        console.log('Isolated browser profile:',profile);
    }
})().catch(error=>{console.error(error);process.exitCode=1});
