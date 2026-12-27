/* Same-origin upgrade using a synthetic 1.9.x database. Never connects to port 5500. */
const http=require('node:http');
const {createServer}=require('../helpers/legacy-runtime.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {readV3Archive,assert,fs,path,root,evidence,launch,contextFor,assertNoLegacyRuntime}=require('./helpers.cjs');
const {exerciseStorageVersion}=require('./storage-version-browser.cjs');
const release=require('../../release.json');
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const buildInfo=JSON.parse(fs.readFileSync(path.join(root,'dist/app/site/build-info.json'),'utf8'));
 assert.equal(buildInfo.schemaVersion,4);
 assert.equal(buildInfo.backupSchemaVersion,3);
 const old=createServer(),app=createAppServer({basePath:'/FocusTodo-Local/'});
 let upgraded=false;
 const server=http.createServer((req,res)=>(upgraded?app:old).emit('request',req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,browser=await launch('chromium');
 try{
  const h=await contextFor(browser,origin,{locale:'en'}),p=h.page;
  await h.context.addInitScript(()=>{if(!localStorage.getItem('FocusTodo.language'))localStorage.setItem('FocusTodo.language','en')});
  await p.clock.setFixedTime(new Date('2026-11-16T12:00:00+08:00'));await p.goto(origin);
  await p.waitForFunction(()=>window.FocusLocalReady&&!document.documentElement.classList.contains('focus-starting'));
  await p.locator('[class*=TaskNewItem] input').first().fill('Production upgrade sample');await p.locator('[class*=TaskNewItem] input').first().press('Enter');
  await p.locator('[class*=TaskItem-name-]').filter({hasText:'Production upgrade sample'}).waitFor();
  const before=await p.evaluate(async()=>{
   localStorage.setItem('FocusTodo.forestState',JSON.stringify({version:1,awarded:0,fields:{Sunlight:'700000',LaunchReward:JSON.stringify([{date:Date.now()-86400000,count:1}]),TaskReward:'[]',PomodoroReward:'[]',DailyTaskReward:'[]'}}));
   localStorage.setItem('WorkInterval','1800');localStorage.setItem('FocusTodo.releaseRead','7.1.1-local.1.9.3');return FocusLocalData.snapshot()});
  upgraded=true;h.requests.length=0;await p.goto(origin+'/FocusTodo-Local/');await p.getByTestId('app-shell').waitFor();
  await assertNoLegacyRuntime(p,h.requests);
  const rows=()=>p.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('PomodoroDB6',4);r.onsuccess=()=>{const db=r.result,q=db.transaction('Task').objectStore('Task').getAll();q.onsuccess=()=>{db.close();resolve(q.result)}};r.onerror=()=>reject(r.error)}));
  assert.deepEqual((await rows()).map(x=>[x.id,x.name]),before.indexedDB.Task.map(x=>[x.id,x.name]));
  assert.equal(await p.evaluate(()=>localStorage.getItem('WorkInterval')),'1800');
  assert.equal(await p.evaluate(()=>localStorage.getItem('FocusTodo.releaseRead')),'7.1.1-local.1.9.3');
  assert.equal(await p.evaluate(()=>Object.keys(localStorage).some(key=>key.startsWith('FocusTodoStandalone.'))),false);
  assert.equal(await p.evaluate(async()=>(await indexedDB.databases()).some(db=>db.name.startsWith('FocusTodoStandalone.'))),false);
  await p.locator('.workspace-add-task input').fill('New React task');await p.locator('.workspace-add-task input').press('Enter');await p.getByText('New React task',{exact:true}).waitFor();assert.equal((await rows()).length,before.indexedDB.Task.length+1);
  await p.locator('[data-view=settings]').click();await p.getByRole('button',{name:'About',exact:true}).click();
  assert((await p.getByTestId('settings-page').innerText()).includes(release.localVersion));assert((await p.getByTestId('settings-page').innerText()).includes(release.date));
  await p.locator('[data-settings-tab=account]').click();
  const legacyKeysBeforeV3=await p.evaluate(()=>({...localStorage}));
  assert(Object.hasOwn(legacyKeysBeforeV3,'AvatarTimestamp'));
  await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
  const v3=p.getByRole('dialog',{name:'Download full V3 backup',exact:true});



  const [v3Download]=await Promise.all([p.waitForEvent('download'),v3.getByRole('button',{name:'Download backup'}).click()]);
  assert.equal(fs.readFileSync(await v3Download.path()).subarray(0,8).toString(),'FTBACKUP');
  await v3.getByRole('button',{name:'Close',exact:true}).click();
  await v3.waitFor({state:'detached'});
  assert.deepEqual(await p.evaluate(()=>({...localStorage})),legacyKeysBeforeV3);
  const bytes=fs.readFileSync(await v3Download.path());
  assert(!JSON.stringify(await readV3Archive(bytes)).includes('storage-version'));
  const readLedger=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')));
  const ledger=await readLedger();
  assert.equal(ledger.version,2);assert.equal(ledger.badges,2);assert(ledger.pending.length>=2);assert(ledger.lifetime>=700000);
  const exportedIds=(await rows()).map(row=>row.id).sort();
  assert(exportedIds.includes(before.indexedDB.Task[0].id));
  await p.getByTestId('close-page').click();await p.locator('[data-view=forest]').click();
  await p.getByRole('button',{name:/Collect all \(36 g\)/}).click();
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodo.forestState')).log.some(row=>row.kind==='collect'));
  assert.equal((await readLedger()).lifetime,ledger.lifetime+36);
  await p.getByTestId('close-page').click();await p.locator('.workspace-add-task input').fill('Post-export only');await p.locator('.workspace-add-task input').press('Enter');await p.getByText('Post-export only',{exact:true}).waitFor();
  await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click();
  await p.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
  const restoring=p.getByRole('dialog',{name:'Inspect V3 backup'});
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),restoring.getByRole('button',{name:'Choose V3 file'}).click()]);
  await chooser.setFiles({name:'synthetic-upgrade.ftbackup',mimeType:'application/octet-stream',buffer:bytes});

  await restoring.getByRole('button',{name:'Inspect file',exact:true}).click();
  const safety=p.waitForEvent('download');
  await restoring.getByRole('button',{name:'Replace data and restore V3',exact:true}).click();await safety;
  await p.locator('.legacy-task-delete button.primary').click();await restoring.waitFor({state:'hidden'});
  assert.deepEqual((await rows()).map(row=>row.id).sort(),exportedIds,'Production restores legacy and React IDs');
  assert.equal(await p.evaluate(()=>localStorage.getItem('WorkInterval')),'1800');
  await p.reload();await p.getByTestId('app-shell').waitFor();await p.locator('[data-view=forest]').click();
  await p.getByTestId('forest-page').waitFor();assert.deepEqual(await readLedger(),ledger);
  await p.screenshot({path:path.join(evidence,'production-upgrade-backup.png')});
  for(const forbidden of ['js/main.js','patch.js','scripts/start.cjs','standalone/app/main.tsx','__prototype/session.json'])assert.equal((await p.request.get(origin+'/FocusTodo-Local/'+forbidden)).status(),forbidden.startsWith('scripts/')?403:404,forbidden);
  assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
  fs.writeFileSync(path.join(evidence,'production-upgrade.json'),JSON.stringify({passed:true,version:release.localVersion,date:release.date,checks:['same-origin 1.9.4 IDs and settings','complete migrated forest ledger after export, collection, restore and refresh','no namespace copy/reset','new React writes','about metadata','full V3 download from a synthetic 1.9.4 upgrade','real V3 restore with a pre-operation safety backup','relative project base','runtime allowlist','no legacy scripts/globals']},null,2));
  console.log('PASS production React upgrade, project-base resources, metadata, downloaded backup and confirmed restore');
  await exerciseStorageVersion(browser,origin,origin+'/FocusTodo-Local/','PomodoroDB6','production');
 }catch(error){for(const context of browser.contexts())for(const page of context.pages()){await page.screenshot({path:path.join(evidence,'production-failure.png')}).catch(()=>{});console.error((await page.locator('body').innerText()).slice(-3000))}throw error}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
