/* Test-only paired runtime. Never attaches to an installed browser profile. */
const {seedSettingsFixture,seedForestFixture,assert,fs,path,root,launch,contextFor}=require('./helpers.cjs');
const {createServer}=require('../helpers/legacy-runtime.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const {execFileSync}=require('node:child_process');
const baseline=require('../helpers/legacy-runtime.cjs').commit;
async function paired({engine='chromium',locale='zh-CN',dark=false,width=1280,height=900,deviceScaleFactor=1,reducedMotion='reduce',recordVideo,volumeTipFixture=false}={}){
 // The separate immutable archive supplies the historical UI.

 const shared=process.env.FOCUS_RESTORE_SHARED==='1';
 const builtSite=process.env.FOCUS_RESTORE_SITE;
 if(builtSite)assert.equal(JSON.parse(fs.readFileSync(path.join(builtSite,'prototype-build.json'),'utf8')).kind,'isolated-prototype');
 const servers=shared?[]:[createServer(),createStandaloneServer({root:builtSite})];
 for(const server of servers){
  // Windows can assign 6666 through listen(0); Chromium rejects that port.
  do{
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   if(server.address().port>=11000)break;
   await new Promise(resolve=>server.close(resolve));
  }while(true);
 }
 const browser=await launch(engine),handles=[];
 try{for(let i=0;i<2;i++){
  const origin=shared?'http://127.0.0.1:'+(i?Number(process.env.FOCUS_RESTORE_NEW_PORT||5511):5513):'http://127.0.0.1:'+servers[i].address().port;
  const h=await contextFor(browser,origin,{locale,viewport:{width,height},deviceScaleFactor,colorScheme:dark?'dark':'light',reducedMotion,volumeTipFixture,...(recordVideo?{recordVideo}:{})});
  handles.push(h);await h.page.clock.setFixedTime(new Date('2026-11-08T12:00:00+08:00'));
  await h.context.addInitScript(({prefix,locale,dark})=>{localStorage.setItem(prefix+'FocusTodo.language',locale);localStorage.setItem(prefix+'DarkMode',String(dark))},{prefix:i?'FocusTodoStandalone.data.':'',locale,dark});
  await h.page.goto(origin);if(i)await h.page.getByTestId('app-shell').waitFor();else{await h.page.waitForFunction(()=>window.FocusLocalReady&&!document.documentElement.classList.contains('focus-starting'));await h.page.evaluate(()=>FocusLocalReady)}
  await h.page.evaluate(()=>document.fonts.ready);
 }
 return {old:handles[0].page,new:handles[1].page,handles,browser,baseline,async close(){await browser.close();await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))))}};
 }catch(error){await browser.close();await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));throw error}
}
async function copyFixture(pair){
 const backup=await pair.old.evaluate(()=>FocusLocalData.snapshot());
 const {forestFromSettings}=await import('../../standalone/services/forest.mjs');
 await seedSettingsFixture(pair.new,'FocusTodoStandalone.data.',Object.fromEntries(Object.entries(backup.localStorage||{}).map(([key,value])=>[key,String(value)])));
 await pair.new.evaluate(async backup=>{await new Promise((resolve,reject)=>{const request=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,names=Object.keys(backup.indexedDB).filter(name=>db.objectStoreNames.contains(name)),tx=db.transaction(names,'readwrite');for(const name of names){const store=tx.objectStore(name);store.clear();for(const row of backup.indexedDB[name])store.put(row)}tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)}})},backup);
 await seedForestFixture(pair.new,'FocusTodoStandalone.data.',forestFromSettings(backup.localStorage||{}));
 await pair.new.reload();await pair.new.getByTestId('app-shell').waitFor();await pair.new.evaluate(()=>document.fonts.ready);return backup;
}
async function metrics(page,selectors){return page.evaluate(async selectors=>{
 // A newly mounted dialog can request a previously unused font weight. The
 // startup font promise and a fixed animation wait do not cover that request.
 // Reading the boxes first flushes layout, including font demand for new text.
 for(const selector of Object.values(selectors))document.querySelector(selector)?.getBoundingClientRect();
 await document.fonts.ready;
 return Object.fromEntries(Object.entries(selectors).map(([name,selector])=>{const el=document.querySelector(selector);if(!el)return[name,null];const r=el.getBoundingClientRect(),s=getComputedStyle(el);if(!r.width||!r.height)return[name,null];return[name,{x:r.x,y:r.y,width:r.width,height:r.height,font:s.font,fontSize:s.fontSize,fontWeight:s.fontWeight,lineHeight:s.lineHeight,color:s.color,background:s.backgroundColor,borderRadius:s.borderRadius,padding:s.padding,display:s.display}]}));
},selectors)}
module.exports={paired,copyFixture,metrics,assert,fs,path,root};
