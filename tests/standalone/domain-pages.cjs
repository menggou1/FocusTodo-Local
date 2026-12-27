const {installV3ExportProbe}=require('./v3-export-probe.cjs');
const {forestUI}=require('./forest-ui.cjs');
/* End-to-end D04–D08 operations on generated data and ephemeral isolated origins. */
const {logicalSettings,seedSettingsFixture,seedForestFixture,waitLogicalSetting,waitForestReady,readV3Archive,assert,fs,path,root,evidence,launch,contextFor,assertNoLegacyRuntime,downloadCompatibility}=require('./helpers.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const {crc32,gzipSync}=require('node:zlib');
const results=[],versions={};
const ready=page=>page.getByTestId('app-shell').waitFor();
async function store(page,name){return page.evaluate(name=>new Promise((resolve,reject)=>{const open=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,q=db.transaction(name).objectStore(name).getAll();q.onsuccess=()=>{db.close();resolve(q.result)}}}),name)}
async function closePage(page){if(await page.getByTestId('close-page').isVisible())await page.getByTestId('close-page').click()}
async function add(page,name){await closePage(page);await page.locator('[data-view="tasks"]').click();const input=page.locator('.workspace-add-task input');await input.fill(name);await input.press('Enter');await page.getByRole('button',{name,exact:true}).waitFor()}
async function formSave(page){const dialog=page.locator('dialog.workspace-dialog[open]').last();await dialog.getByRole('button',{name:'Save',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('dialog.workspace-dialog[open]'))}
async function detailsSave(page){await page.evaluate(()=>document.activeElement?.blur());await page.waitForFunction(()=>document.querySelector('.workspace-details')?.dataset.pending==='0')}
async function forestDataScope(page){
 const names=await page.evaluate(async()=>(await indexedDB.databases()).map(({name})=>name)
  .filter(name=>name==='PomodoroDB6'||name==='FocusTodoStandalone.PomodoroDB6'));
 assert.equal(names.length,1,'Expected one initialized forest database');
 const [databaseName]=names;
 return {databaseName,ledgerKey:databaseName==='PomodoroDB6'?'FocusTodo.forestState':'FocusTodoStandalone.data.FocusTodo.forestState'};
}
function forestControls(forest){
 return forest.locator('.legacy-forest-actions > button');
}
async function forestControlBounds(forest){
 return forestControls(forest).evaluateAll(elements=>elements.map(el=>{
  const {x,y,width,height}=el.getBoundingClientRect();
  // The circular control scales on hover around its fixed layout center.
  return {name:el.title||el.getAttribute('aria-label')||el.textContent,x:x+width/2,y:y+height/2,width:el.offsetWidth,height:el.offsetHeight};
 }));
}
function assertForestControlsStable(before,after){
 assert.equal(before.length,3);
 assert.deepEqual(after.map(({name})=>name),before.map(({name})=>name));
 for(const [index,old] of before.entries()){
  const current=after[index];
  for(const key of ['x','y','width','height'])assert(Math.abs(old[key]-current[key])<=0.5,
   old.name+' moved during capacity update: '+JSON.stringify({before,after}));
 }
}
const rangeAppearance=slider=>slider.evaluate(el=>{
 const css=getComputedStyle(el);
 return {appearance:css.appearance,height:css.height,padding:css.padding,border:css.borderWidth,
  background:css.backgroundColor,shadow:css.boxShadow,touchAction:css.touchAction};
});

async function cropZoomEndpoints(page,engine,slider,preview,settingsAppearance){
 const box=await slider.boundingBox();
 assert(box&&box.width>20&&box.height>0);
 const left=Math.ceil(box.x+1),right=Math.floor(box.x+box.width-1),middle=Math.round((left+right)/2),y=Math.round(box.y+box.height/2);
 const canvas=()=>preview.evaluate(el=>el.toDataURL());
 const drag=async to=>{
  await page.mouse.move(middle,y);await page.mouse.down();
  try{await page.mouse.move(to,y,{steps:5})}finally{await page.mouse.up()}
 };
 const initial=await canvas();
 await page.mouse.click(right,y);assert.equal(await slider.inputValue(),'4','Right track edge is clickable');
 await page.mouse.click(left,y);assert.equal(await slider.inputValue(),'1','Left track edge is clickable');
 await drag(right);assert.equal(await slider.inputValue(),'4','Mouse can reach the right endpoint');
 const magnified=await canvas();assert.notEqual(magnified,initial,'Maximum zoom redraws the crop preview');
 await drag(left);assert.equal(await slider.inputValue(),'1','Mouse can reach the left endpoint');
 assert.equal(await canvas(),initial);
 await slider.press('End');assert.equal(await slider.inputValue(),'4');assert.equal(await canvas(),magnified);
 await slider.press('Home');assert.equal(await slider.inputValue(),'1');assert.equal(await canvas(),initial);
 if(engine==='chromium'){
  const cdp=await page.context().newCDPSession(page);
  try{
   await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
   await slider.evaluate(el=>{
    el.addEventListener('pointerdown',event=>{el.dataset.testPointer=event.pointerType},{once:true});
   });
   async function swipe(to){
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:middle,y}]});
    try{await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:to,y}]})}
    finally{await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})}
   }
   await swipe(right);
   assert.equal(await slider.getAttribute('data-test-pointer'),'touch');
   assert.equal(await slider.inputValue(),'4');assert.equal(await canvas(),magnified);
   await swipe(left);assert.equal(await slider.inputValue(),'1');assert.equal(await canvas(),initial);
  }finally{
   await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
   await cdp.detach();
  }
 }
 assert.deepEqual(await rangeAppearance(slider),settingsAppearance,'Crop and settings slider share appearance and input geometry');
}
async function assertTiledScroll(panel,body,requireOverflow=false,onEnd) {
 await panel.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
 const chrome=()=>panel.evaluate(el=>{
  const rect=node=>{
   const {x,y,width,height}=node.getBoundingClientRect();
   return {x,y,width,height};
  };
  return {header:rect(el.querySelector('header')),footer:el.querySelector('footer')&&rect(el.querySelector('footer'))};
 });
 const tile=panel.locator('header > .legacy-dialog-tile');
 assert.deepEqual(await tile.evaluate(async el=>{
  await el.decode();
  const {width,height}=el.getBoundingClientRect();
  return {width,height};
 }),{width:44,height:44});
 const track=body.locator('..').locator(':scope > .legacy-local-scroll-track');
 await track.waitFor({state:'attached'});
 assert.equal(await panel.locator('.legacy-local-scroll-track').count(),1);
 const metrics=await body.evaluate(el=>({
  overflow:el.scrollHeight-el.clientHeight,horizontal:el.scrollWidth-el.clientWidth,
  scrollbar:getComputedStyle(el).scrollbarWidth,
 }));
 assert(metrics.horizontal<=1);
 assert.equal(metrics.scrollbar,'none');
 if(requireOverflow)assert(metrics.overflow>1);
 if(metrics.overflow>1){
  const page=body.page(), scroll=await body.elementHandle();
  // A viewport resize can change the scroll box before its ResizeObserver has
  // updated the track. Require the app's track to match the current viewport.
  await page.waitForFunction(el=>{
   const track=el.nextElementSibling;
   return el.scrollHeight>el.clientHeight&&track?.classList.contains('legacy-local-scroll-track')&&
    !track.hidden&&track.clientHeight===el.clientHeight;
  },scroll);
  await body.evaluate(el=>{el.scrollTop=0});
  const box=await body.boundingBox();
  await page.mouse.move(box.x+box.width-5,box.y+Math.min(16,box.height/2));
  const thumb=track.locator('.legacy-scroll-thumb');
  await page.waitForFunction(el=>{
   const track=el.nextElementSibling;
   return track.dataset.visible==='true'&&Number(getComputedStyle(track).opacity)>0.99;
  },scroll);
  const rail=await track.boundingBox(), grip=await thumb.boundingBox();
  const travel=rail.height-grip.height;
  assert(grip.width>0&&grip.height>0&&travel>0,'Overflow has a visible thumb with room to move');
  const x=grip.x+grip.width/2,y=grip.y+grip.height/2;
  const before=await chrome();
  await page.mouse.move(x,y);
  await page.mouse.down();
  try{await page.mouse.move(x,y+Math.min(24,travel),{steps:4})}
  finally{await page.mouse.up()}
  await page.waitForFunction(el=>el.scrollTop>0,scroll);
  await body.press('End');
  await body.evaluate(el=>new Promise((resolve,reject)=>{
   const start=performance.now();
   function poll(){
    if(el.scrollTop+el.clientHeight>=el.scrollHeight-1)resolve();
    else if(performance.now()-start>2500)reject(Error('Keyboard End did not reach the scroll body end'));
    else requestAnimationFrame(poll);
   }
   poll();
  }));
  assert(await body.evaluate(el=>el.lastElementChild.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1),
   'Last content is visible inside the scroll body');
  assert.deepEqual(await chrome(),before);
  await onEnd?.();
  await body.evaluate(el=>{el.scrollTop=0});
 }
}

async function assertCropChrome(page,dialog,zh,engine,suffix) {
 const size=page.viewportSize();
 if(zh)await page.setViewportSize({width:375,height:340});
 const header=dialog.locator('header');
 const close=header.getByRole('button',{name:zh?'关闭':'Close',exact:true});
 await close.waitFor();
 await assertTiledScroll(dialog,dialog.locator('[data-local-scroll]'),zh);
 const bounds=await dialog.boundingBox(),footer=await dialog.locator('footer').boundingBox();
 assert(bounds.y>=0&&bounds.y+bounds.height<=page.viewportSize().height+1);
 assert(footer.y+footer.height<=bounds.y+bounds.height+1&&footer.y>=bounds.y);
 if(zh)await page.screenshot({path:path.join(evidence,engine+'-crop-'+suffix+'-short-375.png')});
 if(zh)await page.setViewportSize(size);
}

function assertAvatarPng(rendered,original,side){
 const png=Buffer.from(rendered.split(',')[1],'base64');
 assert.equal(png.readUInt32BE(16),side);assert.equal(png.readUInt32BE(20),side);
 let retained;
 for(let offset=8;offset+12<=png.length;){
  const size=png.readUInt32BE(offset),type=png.toString('ascii',offset+4,offset+8);
  if(type==='foCA')retained=png.subarray(offset+8,offset+8+size);
  offset+=size+12;
 }
 assert.deepEqual(retained,Buffer.concat([Buffer.from([1,0]),original]));
}
function snapshot(page){return page.evaluate(async()=>{
 const dbs={};
 for(const info of await indexedDB.databases()){
  const db=await new Promise(resolve=>{const r=indexedDB.open(info.name);r.onsuccess=()=>resolve(r.result)});
  const stores=[...db.objectStoreNames],tx=db.transaction(stores,'readonly');
  dbs[info.name]=await Promise.all(stores.map(name=>new Promise(resolve=>{const r=tx.objectStore(name).getAll();r.onsuccess=()=>resolve([name,r.result])})));
  db.close();
 }
 return {dbs,settings:{...localStorage}};
})}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});const server=createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/';
 const engines=process.env.FOCUS_STANDALONE_ENGINES?.split(',').filter(Boolean)||['chromium','firefox','webkit'];
 async function run(browser,engine,name,fn,options={}){if(process.env.FOCUS_TEST_FILTER&&!new RegExp(process.env.FOCUS_TEST_FILTER,'i').test(name))return;const {fixedTime,...contextOptions}=options;const h=await contextFor(browser,origin,{locale:'en',...contextOptions});try{if(fixedTime)await h.page.clock.setFixedTime(new Date(fixedTime));if(name.startsWith('forest daily check-in'))await h.context.addInitScript(()=>{if(!localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState'))localStorage.setItem('FocusTodoStandalone.data.Sunlight','35994')});if(name.startsWith('forest daily'))await h.page.clock.setFixedTime(new Date('2026-11-08T12:00:00+08:00'));await h.page.goto(url);await ready(h.page);await fn(h);assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);await assertNoLegacyRuntime(h.page,h.requests);results.push({engine,name,passed:true});console.log('PASS '+engine+': '+name)}catch(error){results.push({engine,name,passed:false,error:error.stack});console.error('FAIL '+engine+': '+name+'\n'+error.stack);await h.page.screenshot({path:path.join(evidence,'domain-failure-'+engine+'-'+results.length+'.png')}).catch(()=>{})}finally{await h.context.close()}}
 try{for(const engine of engines){const browser=await launch(engine);versions[engine]=browser.version();try{
  await run(browser,engine,'calendar creates task/schedules atomically, edits, duplicates, resizes and switches day/week/month',async({page})=>{
   await page.clock.setFixedTime(new Date('2026-11-12T08:00:00+08:00'));
   await page.getByRole('button',{name:'Schedule',exact:true}).click();await page.locator('.legacy-calendar-date>summary').click();await page.locator('.legacy-calendar-date-popover .legacy-date-days').getByRole('button',{name:'2026-11-12',exact:true}).click();
   const slot=page.getByRole('button',{name:'New schedule 2026-11-12 09:00',exact:true});await slot.dblclick({position:{x:60,y:1}});
   const modal=page.locator('dialog.legacy-record-quick[open]');await modal.getByLabel('Name',{exact:true}).fill('Calendar sample');await modal.locator('.legacy-record-pomodoro>summary').click();await modal.getByRole('listbox',{name:'Estimated pomodoros',exact:true}).getByRole('option',{name:'2',exact:true}).click();await modal.locator('.legacy-pomodoro-picker').getByRole('button',{name:'Confirm',exact:true}).click();await modal.locator('form>footer').getByRole('button',{name:'Confirm',exact:true}).click();await modal.waitFor({state:'hidden'});
   assert.equal((await store(page,'Task')).filter(r=>r.name==='Calendar sample').length,1);assert.equal((await store(page,'Schedule')).length,2);
   await page.locator('.domain-time-event.schedule').first().click({button:'right'});await page.getByRole('menuitem',{name:'Duplicate',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.domain-time-event.schedule').length===3);await page.locator('.domain-time-event.schedule').last().click();let inspector=page.locator('.legacy-record-inspector');assert.equal((await store(page,'Schedule')).length,3);
   await inspector.locator('.legacy-record-field>summary').nth(1).click();const startPicker=page.locator('.workspace-picker-surface:not(.is-closing) .legacy-date-picker.reminder');await startPicker.getByLabel('Hours',{exact:true}).selectOption('13');await startPicker.getByLabel('Minutes',{exact:true}).selectOption('0');await startPicker.getByRole('button',{name:'Confirm',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.legacy-record-inspector form')?.dataset.pending==='0');assert((await store(page,'Schedule')).some(row=>new Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(new Date(row.endDate-row.interval*1000))==='13'),'Copied schedule edits its real start time');await inspector.locator('footer').getByRole('button',{name:'Close',exact:true}).click();
   const handle=page.getByRole('button',{name:'Resize schedule',exact:true}).first();await handle.scrollIntoViewIfNeeded();await handle.focus();await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>!document.querySelector('.domain-time-event button[disabled]'));assert((await store(page,'Schedule')).some(r=>r.interval===1800));
   await handle.scrollIntoViewIfNeeded();const point=await handle.boundingBox(),before=(await store(page,'Schedule')).filter(r=>r.state!==-1).reduce((n,r)=>n+r.interval,0);await page.mouse.move(point.x+point.width/2,point.y+point.height/2);await page.mouse.down();await page.mouse.move(point.x+point.width/2,point.y+point.height/2+124/6);await page.mouse.up();await page.waitForFunction(()=>!document.querySelector('.domain-time-event button[disabled]'));assert.equal((await store(page,'Schedule')).filter(r=>r.state!==-1).reduce((n,r)=>n+r.interval,0),before+600,'Pointer resize commits ten minutes using the actual 124px hour scale');
   await page.getByLabel('Schedule view',{exact:true}).selectOption('week');assert.equal(await page.locator('.domain-calendar-day').count(),7);await page.getByLabel('Schedule view',{exact:true}).selectOption('month');assert.equal(await page.locator('.domain-calendar-day').count(),42);
   await page.getByLabel('Schedule view',{exact:true}).selectOption('day');await page.locator('.domain-time-event.schedule').first().locator('.legacy-event-title').click();inspector=page.locator('.legacy-record-inspector');await inspector.locator('footer').getByRole('button',{name:'Delete',exact:true}).click();await page.getByRole('dialog',{name:'Delete this schedule?',exact:true}).getByRole('button',{name:'Delete',exact:true}).click();await inspector.waitFor({state:'hidden'});assert.equal(await page.locator('dialog.workspace-dialog[open]').count(),0);assert.equal((await store(page,'Schedule')).filter(r=>r.state!==-1).length,2);
  });
  await run(browser,engine,'calendar picker keeps the selected local day west of UTC',async({page})=>{
   await page.clock.setFixedTime(new Date('2026-11-15T12:00:00-05:00'));
   await page.getByRole('button',{name:'Schedule',exact:true}).click();
   await page.locator('.legacy-calendar-date>summary').click();
   await page.locator('.legacy-calendar-date-popover').getByRole('button',{name:'2026-11-01',exact:true}).click();
   assert.equal(await page.locator('.domain-calendar-grid.day > .domain-calendar-day').getAttribute('data-date'),'2026-11-01');
   await page.getByRole('button',{name:'New schedule 2026-11-01 09:00',exact:true}).dblclick({position:{x:60,y:1}});
   const quick=page.locator('dialog.legacy-record-quick[open]');
   await quick.getByLabel('Name',{exact:true}).fill('Local date schedule');
   await quick.locator('form>footer').getByRole('button',{name:'Confirm',exact:true}).click();
   await quick.waitFor({state:'hidden'});
   const [saved]=await store(page,'Schedule');
   assert.equal(saved.endDate-saved.interval*1000,Date.parse('2026-11-01T09:00:00-05:00'));
  },{timezoneId:'America/New_York'});
  await run(browser,engine,'changing duration keeps the second occurrence of a repeated local hour',async({page})=>{
   const start=Date.parse('2026-11-01T01:20:00-05:00'), interval=1500;
   await page.clock.setFixedTime(new Date('2026-11-01T12:00:00-05:00'));
   await page.evaluate(({start,interval})=>new Promise((resolve,reject)=>{
    const opening=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);
    opening.onerror=()=>reject(opening.error);
    opening.onsuccess=()=>{
     const db=opening.result,tx=db.transaction(['Schedule','Pomodoro'],'readwrite');
     tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
     const timed={state:0,creationDate:start,endDate:start+interval*1000,interval,taskId:'',subtaskId:'',sync:0};
     tx.objectStore('Schedule').add({...timed,id:'fold-schedule',objType:'SCHEDULE',isAllDay:false});
     tx.objectStore('Pomodoro').add({...timed,id:'fold-record',objType:'POMODORO',pomodoroInterval:interval});
    };
   }),{start,interval});
   await page.reload();await ready(page);
   await page.getByRole('button',{name:'Schedule',exact:true}).click();
   await page.locator('[data-event-id="fold-schedule"] .legacy-event-title').click();
   const inspector=page.locator('.legacy-record-inspector');
   await inspector.locator('.legacy-record-field>summary').nth(2).click();
   await page.getByRole('option',{name:'30 Minutes',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('.legacy-record-inspector form')?.dataset.pending==='0');
   const [schedule]=await store(page,'Schedule');
   assert.equal(schedule.interval,1800);
   assert.equal(schedule.endDate-schedule.interval*1000,start,'editing a schedule preserves its exact start');
   await inspector.locator('.legacy-record-field>summary').nth(1).click();
   await page.locator('.workspace-picker-surface:not(.is-closing) .legacy-date-picker.reminder').getByRole('button',{name:'Confirm',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('.legacy-record-inspector form')?.dataset.pending==='0');
   assert.deepEqual(await store(page,'Schedule'),[schedule],'confirming the same local time preserves the second occurrence');
   await page.getByRole('button',{name:'Completed',exact:true}).click();
   await page.locator('[data-record-id="fold-record"] .legacy-history-record-title').click();
   const modal=page.locator('dialog.legacy-record-modal[open]');
   await modal.locator('.legacy-record-field>summary').nth(2).click();
   await modal.getByRole('option',{name:'30 Minutes',exact:true}).click();
   await modal.locator('form>footer').getByRole('button',{name:'OK',exact:true}).click();
   await modal.waitFor({state:'hidden'});
   const [record]=await store(page,'Pomodoro');
   assert.equal(record.interval,1800);
   assert.equal(record.endDate-record.interval*1000,start,'editing a focus record preserves its exact start');
  },{timezoneId:'America/New_York'});
  await run(browser,engine,'fall-back timeline separates repeated-hour cards and dragging follows the wall clock',async({page})=>{
   const firstStart=Date.parse('2026-11-01T01:20:00-04:00'),secondStart=Date.parse('2026-11-01T01:20:00-05:00');
   const regularStart=Date.parse('2026-11-01T02:10:00-05:00'),interval=1500;
   await page.evaluate(async({firstStart,secondStart,regularStart,interval})=>{
    const db=await new Promise((resolve,reject)=>{
     const request=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);
     request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    try{await new Promise((resolve,reject)=>{
     const tx=db.transaction('Schedule','readwrite');
     tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
     for(const [id,start] of [['fold-first',firstStart],['fold-second',secondStart],['fold-regular',regularStart]]){
      tx.objectStore('Schedule').add({id,state:0,creationDate:start,endDate:start+interval*1000,interval,taskId:'',subtaskId:'',sync:0,objType:'SCHEDULE',isAllDay:false});
     }
    })}finally{db.close()}
   },{firstStart,secondStart,regularStart,interval});
   await page.reload();await ready(page);
   await page.getByRole('button',{name:'Schedule',exact:true}).click();
   const first=page.locator('[data-event-id="fold-first"]'),second=page.locator('[data-event-id="fold-second"]'),regular=page.locator('[data-event-id="fold-regular"]');
   await second.locator('.legacy-event-title').scrollIntoViewIfNeeded();
   const [early,late,after]=await Promise.all([first.boundingBox(),second.boundingBox(),regular.boundingBox()]);
   assert(Math.abs(late.y-early.y)<1,'both 01:20 records align to the same wall time');
   assert(Math.abs(after.y-late.y-50*124/60)<1,'02:10 aligns to its wall-clock slot');
   assert.match(await first.getAttribute('title'),/GMT-4/);
   assert.match(await second.getAttribute('title'),/GMT-5/);
   await page.screenshot({path:path.join(evidence,engine+'-calendar-fold-two-cards.png')});
   const x=late.x+late.width/2,y=late.y+12;
   await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+124,{steps:8});await page.mouse.up();
   await page.waitForFunction(()=>!document.querySelector('[data-calendar-edit]'));
   const [saved]= (await store(page,'Schedule')).filter(row=>row.id==='fold-second');
   assert.equal(saved.endDate-saved.interval*1000,Date.parse('2026-11-01T02:20:00-05:00'),'moving one visual hour advances from 01:20 to 02:20');
   assert.equal(saved.interval,interval);
   assert(early.x+early.width<=late.x||late.x+late.width<=early.x,'both repeated-hour cards must be independently reachable');
   await page.screenshot({path:path.join(evidence,engine+'-calendar-fall-back.png')});
  },{timezoneId:'America/New_York',fixedTime:'2026-11-01T12:00:00-05:00'});
  await run(browser,engine,'calendar schedule starts timer, returns to calendar and writes a reportable record',async({page})=>{
   await page.clock.install({time:new Date('2026-11-12T08:00:00+08:00')});await page.getByRole('button',{name:'Schedule',exact:true}).click();
   const slot=page.getByRole('button',{name:'New schedule 2026-11-12 09:00',exact:true});await slot.dblclick({position:{x:60,y:1}});
   const quick=page.locator('dialog.legacy-record-quick[open]');await quick.getByLabel('Name',{exact:true}).fill('Calendar timer sample');await quick.locator('form>footer').getByRole('button',{name:'Confirm',exact:true}).click();await quick.waitFor({state:'hidden'});
   const event=page.locator('.domain-time-event.schedule').filter({hasText:'Calendar timer sample'}).first();await event.locator('.legacy-event-start').click();
   const timer=page.getByTestId('timer-expanded');await page.locator('[data-testid=timer-expanded][data-state=work]').waitFor();await page.clock.fastForward(60000);
   await timer.getByRole('button',{name:'Pause',exact:true}).click();await page.locator('[data-testid=timer-expanded][data-state=pause]').waitFor();await timer.getByRole('button',{name:'Stop',exact:true}).click();
   await page.getByRole('dialog',{name:'Stop This Pomodoro?',exact:true}).getByRole('button',{name:'Stop',exact:true}).click();await page.getByRole('dialog',{name:'Stop This Pomodoro?',exact:true}).waitFor({state:'hidden'});
   await page.locator('.legacy-timer-close').click();await page.getByTestId('calendar-page').waitFor();
   const recorded=await store(page,'Pomodoro');assert(recorded.some(row=>row.interval>=60),'timer stop writes a reportable record');
   await page.locator('[data-view="reports"]').click();await page.getByLabel('Report date',{exact:true}).fill('2026-11-12');assert(Number(await page.getByTestId('report-total').innerText())>0,'calendar timer record appears in reports');
  });
  for(const [name,options,test] of [...require('./calendar-motion.cjs').cases,...require('./calendar-fixes.cjs').cases,...require('./calendar-rework.cjs').cases,...require('./calendar-final-acceptance.cjs').cases]) {
   await run(browser,engine,name,context=>test(context,{engine,rows:store}),options);
  }
  await run(browser,engine,'history manual record/edit/delete and cross-midnight report aggregation with goal persistence',async({page})=>{
   await page.clock.install({time:new Date('2026-11-08T12:00:00+08:00')});await page.getByRole('button',{name:'Completed',exact:true}).click();await page.getByRole('button',{name:'Add focus record',exact:true}).click();const modal=page.locator('dialog.legacy-record-modal[open]');await modal.locator('.legacy-record-field>summary').nth(1).click();const startPicker=modal.locator('.legacy-date-picker.reminder');await startPicker.locator('.legacy-date-days').getByRole('button',{name:'2026-11-07',exact:true}).click();await startPicker.getByLabel('Hours',{exact:true}).selectOption('23');await startPicker.getByLabel('Minutes',{exact:true}).selectOption('50');await startPicker.getByRole('button',{name:'Confirm',exact:true}).click();await modal.locator('.legacy-record-field>summary').nth(2).click();await modal.getByRole('option',{name:'30 Minutes',exact:true}).click();await modal.locator('form>footer').getByRole('button',{name:'OK',exact:true}).click();await modal.waitFor({state:'hidden'});
   assert.equal((await store(page,'Pomodoro'))[0].interval,1800);await page.locator('[data-view="reports"]').click();await page.getByLabel('Report date',{exact:true}).fill('2026-11-08');assert.equal(await page.getByTestId('report-total').innerText(),'20');
   const periods=page.getByRole('group',{name:'Report period options',exact:true});for(const value of ['Weekly','Monthly','Yearly']){await periods.getByRole('button',{name:value,exact:true}).click();assert.equal(await page.getByTestId('report-total').innerText(),'30')}
   await page.getByRole('button',{name:'Goal: 3H',exact:true}).click();const goal=page.locator('.legacy-goal-popover');await goal.getByRole('listbox').focus();await page.keyboard.press('ArrowUp');await goal.getByRole('button',{name:'OK',exact:true}).click();await page.getByRole('button',{name:'Goal: 2H',exact:true}).waitFor();await page.getByTestId('close-page').click();
   await page.getByRole('button',{name:'Completed',exact:true}).click();await page.getByTestId('history-page').locator('.domain-history-row').locator('.legacy-history-record-title').first().click();const editing=page.locator('dialog.legacy-record-modal[open]');await editing.locator('.legacy-record-field>summary').nth(2).click();await editing.getByRole('option',{name:'40 Minutes',exact:true}).click();await editing.locator('form>footer').getByRole('button',{name:'OK',exact:true}).click();await editing.waitFor({state:'hidden'});assert.equal((await store(page,'Pomodoro'))[0].interval,2400);
   await page.reload();await ready(page);await page.locator('[data-view="reports"]').click();await page.getByRole('button',{name:'Goal: 2H',exact:true}).waitFor();
  });
  await run(browser,engine,'narrow reports keep the header fixed and make right-hand controls reachable',async({page})=>{
   await page.locator('[data-view=reports]').click();
   const overlay=page.locator('.legacy-report-overlay'),body=overlay.locator('.domain-overlay-body');
   const yearly=page.getByRole('group',{name:'Report period options',exact:true}).getByRole('button',{name:'Yearly',exact:true});
   await yearly.waitFor();
   const before=await overlay.locator('header').first().boundingBox();
   assert(await body.evaluate(el=>el.clientWidth<=innerWidth&&el.scrollWidth>el.clientWidth));
   await yearly.click();
   assert.equal(await yearly.getAttribute('aria-pressed'),'true');
   assert(await body.evaluate(el=>el.scrollLeft>0));
   assert.deepEqual(await overlay.locator('header').first().boundingBox(),before);
   await page.screenshot({path:path.join(evidence,engine+'-narrow-report-period.png')});
   await page.getByRole('button',{name:'Goal: 3H',exact:true}).click();
   const goal=page.locator('.legacy-goal-popover');
   assert(await goal.evaluate(element=>{
    const bounds=element.getBoundingClientRect();
    return bounds.top>=0&&bounds.bottom<=innerHeight&&bounds.left>=0&&bounds.right<=innerWidth;
   }));
   await goal.getByRole('button',{name:'Cancel',exact:true}).click();
   await page.getByTestId('close-page').click();
   await overlay.waitFor({state:'detached'});
  },{viewport:{width:900,height:760}});
  for(const [scheme,width,locale] of [['light',375,'en'],['dark',375,'zh-CN'],['light',1280,'en']]){
   await run(browser,engine,'forest scenes navigation '+scheme+' '+width,async({page,requests})=>{
    const zh=locale==='zh-CN',key='FocusTodoStandalone.data.ForestScene',ledgerKey='FocusTodoStandalone.data.FocusTodo.forestState';
    const label=(cn,en)=>zh?cn:en,forest=page.getByTestId('forest-page');
    const scene=forest.locator('.domain-forest-scene'),ui=forestUI(page,zh),select=ui.scene;
    const open=()=>page.locator('[data-view=forest]').click();
    const stageKey='FocusTodoStandalone.data.ForestStage';
    const stage=ui.stagePreference;
    const waitPaint=url=>page.waitForFunction(fragment=>getComputedStyle(document.querySelector('.domain-forest-scene')).backgroundImage.includes(fragment),url);
    await page.waitForFunction(key=>!!JSON.parse(localStorage.getItem(key))?.calendar,ledgerKey);
    await page.evaluate(async()=>{await new Promise((resolve,reject)=>{
     const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>{
      const db=q.result,tx=db.transaction('Pomodoro','readwrite');
      tx.objectStore('Pomodoro').put({id:'fixture-forest-scene',interval:120,pomodoroInterval:120,endDate:Date.now()-86400001,state:0});
      tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);
     };
    })});
    await page.reload();await ready(page);await open();
    await forest.locator('[data-mature=true]').waitFor();
    await forest.getByText(label('真实签到','Checked in'),{exact:true}).waitFor();
    assert.equal(requests.filter(url=>/forest-scene-.*\.webp/.test(url)).length,0);
    await ui.open();
    assert.equal(await ui.sceneCard('meadow').getAttribute('aria-pressed'),'true');
    assert.equal(await ui.sceneCard('meadow').textContent(),label('晴空原野','Sunny meadow'));
    assert.equal(await ui.stage.inputValue(),'auto');
    assert.equal(await ui.stage.locator('option:checked').textContent(),label('随等级变化','Follow level'));
    await ui.close();
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),stageKey),null);
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null);
    const original=await scene.evaluate(el=>getComputedStyle(el).backgroundImage);
    const ledger=await page.evaluate(key=>localStorage.getItem(key),ledgerKey);
    const ids=['creek-dusk','wind-carved-yardang','rainforest-valley','misty-cliffs','snowy-foothills'];
    const treeSource=await forest.locator('.domain-tree').getAttribute('src');
    for(const id of ids){
     await select.selectOption(id);
     if(id!==ids[0]){
      assert.equal(await stage.inputValue(),'4');
      await waitPaint('forest-scene-'+id+'-4-');
     }
     for(const value of scheme==='light'&&width===375?['1','2','3','4']:['1','4']){
      await stage.selectOption(value);
      await waitPaint('forest-scene-'+id+'-'+value+'-');
      assert.equal(await scene.getAttribute('data-stage'),value);
     assert(await scene.evaluate(el=>{
      const bounds=el.getBoundingClientRect(),tree=el.querySelector('.domain-tree').getBoundingClientRect();
      const sun=el.querySelector('.legacy-forest-sun').getBoundingClientRect();
      const dialog=el.closest('dialog'),body=dialog.querySelector('.domain-overlay-body');
      return tree.bottom<bounds.bottom&&tree.bottom>=bounds.top+bounds.height*.8&&
       Math.abs((tree.left+tree.right)/2-(bounds.left+bounds.right)/2)<=1&&
       [tree,sun].every(box=>box.left>=bounds.left-1&&box.right<=bounds.right+1&&box.top>=bounds.top&&box.bottom<=bounds.bottom)&&
       dialog.getBoundingClientRect().width<=innerWidth&&body.scrollWidth<=body.clientWidth+1;
     }));
      assert.equal(await forest.locator('.domain-tree').getAttribute('src'),treeSource);
      if(width===375||id==='misty-cliffs'){
       await scene.scrollIntoViewIfNeeded();
       await page.screenshot({path:path.join(evidence,engine+'-forest-'+scheme+'-'+width+'-'+id+'-'+value+'.png')});
      }
     }
    }
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),ledgerKey),ledger);
    await closePage(page);await forest.waitFor({state:'detached'});await open();assert.equal(await select.inputValue(),'snowy-foothills');
    assert.equal(await stage.inputValue(),'4');await waitPaint('forest-scene-snowy-foothills-4-');
    await page.reload();await ready(page);await open();assert.equal(await select.inputValue(),'snowy-foothills');
    assert.equal(await stage.inputValue(),'4');await waitPaint('forest-scene-snowy-foothills-4-');
    await select.selectOption('meadow');
    await page.waitForFunction(key=>localStorage.getItem(key)===null,key);
    await waitPaint('forest-scene-meadow-4-');
    for(const value of ['1','2','3','4']){
     await stage.selectOption(value);await waitPaint('forest-scene-meadow-'+value+'-');
     assert(requests.some(url=>url.includes('forest-scene-meadow-'+value+'-')&&new URL(url).pathname.endsWith('.jpg')));
     assert.equal(await forest.locator('.domain-tree').getAttribute('src'),treeSource);
     if(value==='4') await page.screenshot({path:path.join(evidence,engine+'-forest-'+scheme+'-'+width+'-meadow-4.png')});
    }
    await stage.selectOption('auto');await waitPaint('forest-scene-meadow-1-');
    assert.equal(await scene.evaluate(el=>getComputedStyle(el).backgroundImage),original);

    for(const [button,drawer] of [[label('商店','Shop'),'shop'],[label('阳光日志','Sunlight log'),'log']]){
     await ui.drawer(button);
     const panel=forest.locator('.legacy-forest-drawer[data-drawer="'+drawer+'"]');
     await panel.locator('header').getByText(button,{exact:true}).waitFor();
     const close=panel.getByRole('button',{name:label('关闭','Close'),exact:true});
     await close.scrollIntoViewIfNeeded();
     if(width===375)await page.screenshot({path:path.join(evidence,engine+'-forest-'+scheme+'-'+drawer+'.png')});
     await close.click();await panel.waitFor({state:'detached'});
    }
    const sun=forest.locator('[data-mature=true]');
    await sun.click();
    await forest.locator('.forest-gain').getByText('+2 g',{exact:true}).waitFor();
    await sun.waitFor({state:'detached'});
    await closePage(page);await forest.waitFor({state:'detached'});
    await page.evaluate(({key,stageKey})=>{
     localStorage.setItem(key,'unknown-scene');localStorage.setItem(stageKey,'unknown-stage');
    },{key,stageKey});
    await page.reload();await ready(page);await open();
    assert.equal(await select.inputValue(),'meadow');
    assert.equal(await stage.inputValue(),'auto');
    assert.match(await scene.evaluate(el=>getComputedStyle(el).backgroundImage),/forest-scene-meadow-1-/);
   },{locale,colorScheme:scheme,viewport:{width,height:width===375?720:900}});
  }
  for(const [scheme,width,locale] of [['light',375,'en'],['dark',375,'zh-CN'],['light',1280,'en']]){
   await run(browser,engine,'forest settings select '+scheme+' '+width,async({page})=>{
    const zh=locale==='zh-CN',forest=page.getByTestId('forest-page');
    const ui=forestUI(page,zh),stage=ui.stage;
    const list=page.getByRole('listbox');
    if(width===1280){
     // Keep the menu open while the capacity panel changes from loading to ready.
     await page.evaluate(()=>new Promise(resolve=>{
      void navigator.locks.request('FocusTodoStandalone.PomodoroDB6:write',()=>new Promise(release=>{
       window.releaseForestCapacity=release;resolve();
      }));
     }));
    }
    await page.locator('[data-view=forest]').click();
    if(width===1280)await forest.getByText('Loading pending sunlight…',{exact:true}).waitFor();
    await ui.open();await stage.click();
    await list.waitFor();
    assert.equal(await list.getByRole('option').count(),5);
    const checked=list.getByRole('option',{selected:true});
    assert.equal(await checked.innerText(),zh?'随等级变化':'Follow level');
    assert(await checked.evaluate(el=>getComputedStyle(el).backgroundImage.includes('new-task-project-selected')));
    assert.equal(await page.locator('.legacy-settings-search').count(),0);
    async function assertPlacement(){
     await page.locator('.legacy-settings-menu[style*="max-height"]').waitFor();
     const bounds=await list.evaluate(async el=>{
      // Let the fitted menu and its observed scrollbar finish layout.
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const menu=el.getBoundingClientRect(),dialog=el.closest('dialog').getBoundingClientRect();
      const anchor=el.closest('dialog').querySelector('.forest-scene-choice select').getBoundingClientRect();
      const surface=el.parentElement.getBoundingClientRect();
      return {inside:menu.top>=Math.max(0,dialog.top)&&menu.bottom<=Math.min(innerHeight,dialog.bottom)&&
       menu.left>=Math.max(0,dialog.left)&&menu.right<=Math.min(innerWidth,dialog.right),
       up:menu.bottom<=anchor.top,down:menu.top>=anchor.bottom,
       renderedWidth:menu.width,surfaceWidth:surface.width,
       layoutWidth:el.offsetWidth,configuredWidth:parseFloat(getComputedStyle(el.parentElement).width)};
     });
     const details=JSON.stringify(bounds);
     assert(bounds.inside,details);
     if(width===375)assert(bounds.down,'the upper trigger opens the menu below it: '+details);
     else{
      assert(bounds.up||bounds.down,details);
      assert(bounds.layoutWidth>=200&&bounds.configuredWidth>=200,details);
      assert(Math.abs(bounds.renderedWidth-bounds.surfaceWidth)<=1,details);
     }
    }
    await assertPlacement();
    if(width===1280){
     const initial=await forestControlBounds(forest);
     await page.evaluate(()=>window.releaseForestCapacity());
     await forest.getByText('Pending focus sunlight · 0 / 1440 g',{exact:true}).waitFor();
     assertForestControlsStable(initial,await forestControlBounds(forest));
     await assertPlacement();
    }
    await page.screenshot({path:path.join(evidence,engine+'-forest-select-'+scheme+'-'+width+'.png')});
    if(width===1280){
     await page.setViewportSize({width:1200,height:820});
     await list.waitFor({state:'detached'});
     await ui.settings.evaluate(el=>{el.style.zoom='0.9'});
     await stage.click();
     await assertPlacement();
    }
    await ui.sceneCard('snowy-foothills').click();
    await list.waitFor({state:'detached'});
    await page.waitForFunction(()=>document.querySelector('.domain-forest-scene')?.dataset.scene==='snowy-foothills');

    // Scene selection can repaint before the saved preference releases the controls.
    await stage.and(page.locator('select:not([aria-disabled=true]):enabled')).waitFor();
    await stage.focus();
    await page.keyboard.press('ArrowDown');
    const automatic=list.getByRole('option',{name:zh?'随等级变化':'Follow level',selected:true});
    await automatic.waitFor();
    assert(await automatic.evaluate(el=>getComputedStyle(el).backgroundImage.includes('new-task-project-selected')));
    assert.equal(await page.locator('.legacy-settings-search').count(),0);
    await page.screenshot({path:path.join(evidence,engine+'-forest-select-stage-'+scheme+'-'+width+'.png')});
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await list.waitFor({state:'detached'});
    await page.waitForFunction(()=>document.querySelector('.domain-forest-scene')?.dataset.stage==='2');
    assert(await stage.evaluate(el=>el===document.activeElement));

    await stage.and(page.locator('select:not([aria-disabled=true])')).waitFor();
    await page.keyboard.press('Enter');
    await list.waitFor();
    await page.keyboard.press('Escape');
    await list.waitFor({state:'detached'});
    assert(await forest.isVisible());
    assert(await stage.evaluate(el=>el===document.activeElement));
    await stage.click();await list.waitFor();
    await ui.settings.getByRole('heading',{name:zh?'森林设置':'Forest settings',exact:true}).click();
    await list.waitFor({state:'detached'});
    assert.equal(await stage.inputValue(),'2');
    await page.reload();await ready(page);
    await page.locator('[data-view=forest]').click();
    await ui.open();
    assert.equal(await ui.sceneCard('snowy-foothills').getAttribute('aria-pressed'),'true');
    assert.equal(await stage.inputValue(),'2');
   },{locale,colorScheme:scheme,viewport:{width,height:width===375?720:900}});
  }
  if(engine==='chromium')await run(browser,engine,'forest settings select scrolls in a short touch viewport',async({page,context})=>{
   await page.locator('[data-view=forest]').click();
   const ui=forestUI(page);
   await ui.settingsButton.tap();
   const trigger=ui.stage;
   await trigger.evaluate(el=>el.scrollIntoView({block:'center'}));
   await trigger.tap();
   const list=page.getByRole('listbox');
   await list.waitFor();
   assert(await list.evaluate(el=>el.scrollHeight>el.clientHeight));
   const scrolled=()=>page.waitForFunction(()=>document.querySelector('.legacy-settings-menu').scrollTop>0);
   const scrollOffset=()=>list.evaluate(el=>el.scrollTop);
   const settledOffset=()=>list.evaluate(el=>new Promise((resolve,reject)=>{
    let offset=el.scrollTop,lastChange=performance.now(),frames=0,next;
    const timeout=setTimeout(()=>{
     cancelAnimationFrame(next);
     reject(new Error(`Forest menu scroll did not settle (offset ${el.scrollTop} of ${el.scrollHeight-el.clientHeight})`));
    },2500);
    const sample=time=>{
     if(el.scrollTop!==offset){offset=el.scrollTop;lastChange=time;frames=0}
     else if(++frames>=4&&time-lastChange>=180){clearTimeout(timeout);resolve(offset);return}
     next=requestAnimationFrame(sample);
    };
    next=requestAnimationFrame(sample);
   }));
   await list.hover();
   const beforeWheel=await scrollOffset();
   await page.mouse.wheel(0,80);
   await scrolled();
   assert(await settledOffset()>beforeWheel,'the wheel moves the forest menu');
   // Reopen at the selected first option for an independent touch gesture.
   await trigger.tap();await list.waitFor({state:'detached'});
   await trigger.tap();await list.waitFor();
   const client=await context.newCDPSession(page);
   const last=list.getByRole('option',{name:'Stage 4',exact:true});
   const pointInMenu=()=>last.evaluate(el=>{
    const item=el.getBoundingClientRect(),menu=el.parentElement.getBoundingClientRect();
    if(item.top<menu.top-1||item.bottom>menu.bottom+1)return null;
    const x=Math.round(item.left+item.width/2),y=Math.round(item.top+item.height/2);
    return el.contains(document.elementFromPoint(x,y))?{x,y}:null;
   });
   assert.equal(await pointInMenu(),null,'the last option starts outside the touch target area');
   const swipeOffsets=[];
   const limit=await list.evaluate(el=>el.scrollHeight-el.clientHeight);
   let target=null,missedSwipe=false;
   for(let attempt=0;attempt<3&&!target;attempt++){
    const before=await scrollOffset();
    const box=await list.boundingBox(),x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height-12);
    await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let i=1;i<=6;i++)await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-i*12}]});
    // End a drag at rest. At the scroll cap there can be no offset change even
    // while a release with velocity would start a fling and eat the next tap.
    const held=await settledOffset();
    await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    // Wait for compositor movement to stop even if this gesture emits no scrollend.
    const after=await settledOffset();
    swipeOffsets.push({before,held,after});
    target=await pointInMenu();
    if(after>=limit-1||after<=before&&missedSwipe)break;
    // Allow one missed gesture only while there is still room to scroll.
    if(after<=before)missedSwipe=true;
   }
   const positions=JSON.stringify({limit,swipeOffsets});
   assert(swipeOffsets.some(({before,after})=>after>before),`real touch swipes move the list: ${positions}`);
   assert(target,`touch swipes bring the final option fully into view: ${positions}`);
   // Record the real tap. A missing click and an ignored click are different failures.
   await last.evaluate(el=>{window.__forestTapTrace=new Promise(resolve=>{
    const seen=[];
    const types=['pointerdown','pointerup','pointercancel','touchend','touchcancel','click'];
    const finish=()=>{
     clearTimeout(timeout);
     for(const type of types)document.removeEventListener(type,record,true);
     resolve(seen);
    };
    const record=event=>{
     seen.push({type:event.type,onOption:el.contains(event.target),trusted:event.isTrusted,touches:event.touches?.length});
     if(event.type==='click')finish();
    };
    const timeout=setTimeout(finish,1500);
    for(const type of types)document.addEventListener(type,record,true);
   })});
   await page.touchscreen.tap(target.x,target.y);
   const events=await page.evaluate(()=>window.__forestTapTrace);
   assert(events.some(event=>event.type==='click'&&event.onOption&&event.trusted),JSON.stringify({target,limit,swipeOffsets,events}));
   await list.waitFor({state:'detached'});
   await page.waitForFunction(()=>document.querySelector('.domain-forest-scene')?.dataset.stage==='4');
   await trigger.tap();
   const selected=list.getByRole('option',{name:'Stage 4',selected:true});
   await selected.waitFor();
   await scrolled();
   assert(await selected.evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().bottom+1));
  },{hasTouch:true,viewport:{width:375,height:260}});
  for(const [colorScheme,width,locale] of [['light',1280,'en'],['dark',375,'zh-CN']]){
   await run(browser,engine,'forest controls survive a capacity update mid-click '+colorScheme+' '+width,async({page})=>{
    const zh=locale==='zh-CN',forest=page.getByTestId('forest-page');
    const shopName=zh?'商店':'Shop',ui=forestUI(page,zh),shop=ui.moreButton;
    const capacity=forest.getByRole('region',{name:zh?'待领专注阳光':'Pending focus sunlight'});
    const {databaseName}=await forestDataScope(page);
    if(zh)await page.evaluate(async databaseName=>{
     const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open(databaseName);
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
     });
     await new Promise((resolve,reject)=>{
      const tx=db.transaction('Pomodoro','readwrite');
      for(let i=0;i<3;i++)tx.objectStore('Pomodoro').put({id:'full-'+i,interval:28800,endDate:Date.now()-3600000,state:0});
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
     });db.close();
    },databaseName);
    await page.evaluate(databaseName=>new Promise(resolve=>{
     void navigator.locks.request(databaseName+':write',()=>new Promise(release=>{
      window.releaseForestCapacity=release;resolve();
     }));
    }),databaseName);
    try{
     await page.locator('[data-view=forest]').click();
     await capacity.getByText(zh?'正在读取待领阳光…':'Loading pending sunlight…',{exact:true}).waitFor();
     await shop.scrollIntoViewIfNeeded();
     const initial=await forestControlBounds(forest);
     const box=await shop.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
     await shop.evaluate(el=>{
      window.forestShopEvents=[];
      for(const type of ['pointerdown','pointerup','click'])
       el.closest('dialog').addEventListener(type,event=>window.forestShopEvents.push([type,event.target===el]),true);
     });
     await page.mouse.move(x,y);await page.mouse.down();
     await page.evaluate(()=>{window.focusBeforeCapacity=document.activeElement});
     await page.evaluate(()=>window.releaseForestCapacity());
     await capacity.getByText(zh?'待领专注阳光 · 1440 / 1440 g':'Pending focus sunlight · 0 / 1440 g',{exact:true}).waitFor();
     if(zh)await capacity.locator('time').waitFor();
     const settled=await forestControlBounds(forest);
     assert(await page.evaluate(()=>document.activeElement===window.focusBeforeCapacity));
     assert.equal(await forest.locator('.legacy-forest-drawer').count(),0);
     await page.mouse.up();
     const events=await page.evaluate(()=>window.forestShopEvents);
     assertForestControlsStable(initial,settled);
     assert.deepEqual(events,[['pointerdown',true],['pointerup',true],['click',true]]);
     await ui.more.getByRole('button',{name:shopName,exact:true}).click();
     const drawer=forest.locator('aside[data-drawer=shop]');
     await forest.locator('aside[data-drawer=shop][data-visible=true]').waitFor();
     assert.equal(await forest.locator('aside.legacy-forest-drawer').count(),1);
     assert.equal(await page.getByRole('listbox').count(),0);
     const close=drawer.locator('.legacy-forest-drawer-close');
     await close.click();await drawer.waitFor({state:'detached'});
     const body=forest.locator('..');
     assert(await body.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
     await page.screenshot({path:path.join(evidence,engine+'-forest-controls-'+colorScheme+'-'+width+'.png')});
     if(zh){
      const maturity=capacity.locator('time');
      await maturity.scrollIntoViewIfNeeded();
      assert(await maturity.evaluate(el=>{
       const line=el.getBoundingClientRect(),panel=el.closest('.domain-overlay-body').getBoundingClientRect();
       return line.top>=panel.top&&line.bottom<=panel.bottom;
      }));
      await page.screenshot({path:path.join(evidence,engine+'-forest-controls-capacity-'+width+'.png')});
     }
    }finally{await page.evaluate(()=>window.releaseForestCapacity?.())}
   },{locale,colorScheme,viewport:{width,height:width===375?720:900}});
  }
  for(const [colorScheme,width,locale] of [['light',1280,'en'],['dark',375,'zh-CN']]){
   await run(browser,engine,'forest guidance uses current rules and original artwork '+colorScheme+' '+width,async({page})=>{
    const {forestRules:rules}=await import('../../standalone/domain/forest.mjs');
    const {achievementCatalog}=await import('../../standalone/domain/achievements.mjs');
    const zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en,forest=page.getByTestId('forest-page');
    const drawer=forest.locator('aside.legacy-forest-drawer');
    const {ledgerKey}=await forestDataScope(page);
    const readLedger=()=>page.evaluate(key=>localStorage.getItem(key),ledgerKey);
    const show=async(name,kind,title)=>{
     await forestUI(page,zh).drawer(name);
     await forest.locator(`aside[data-drawer="${kind}"][data-visible=true]`).waitFor();
     await drawer.locator('header').getByText(title,{exact:true}).waitFor();
     await drawer.scrollIntoViewIfNeeded();
     await drawer.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
     await shot('layer-'+kind);
     const body=drawer.locator('[data-forest-scroll]');
     const point=await body.evaluate((el,desktop)=>{
      const heading=el.closest('.legacy-forest').querySelector('.forest-check-in-heading');
      const home=heading.closest('aside');
      const panel=el.getBoundingClientRect(), sticky=heading.getBoundingClientRect();
      const x=Math.floor((panel.left+panel.right)/2);
      const top=desktop?Math.max(panel.top,sticky.top):panel.top;
      const bottom=Math.min(innerHeight,panel.bottom,desktop?sticky.bottom:panel.bottom);
      const y=Math.floor((top+bottom)/2);
      const hitsBody=()=>el.contains(document.elementFromPoint(x,y));
      const inert=home.inert, interactive=hitsBody();
      // Inert excludes the calendar from hit testing even when it paints above the drawer.
      home.inert=false;
      let foreground;
      try{foreground=hitsBody()}finally{home.inert=inert}
      el.addEventListener('click',()=>{el.dataset.testBodyClick='true'},{once:true});
      return {x,y,overlap:bottom>top+2&&(!desktop||(x>sticky.left&&x<sticky.right)),inert,interactive,foreground};
     },width===1280);
     assert(point.overlap&&point.inert&&point.interactive&&point.foreground,kind+' drawer covered: '+JSON.stringify(point));
     await page.keyboard.press('Tab');
     assert(await drawer.evaluate(el=>el.contains(document.activeElement)),kind+' keyboard focus left the drawer');
     await page.mouse.click(point.x,point.y);
     assert.equal(await body.getAttribute('data-test-body-click'),'true',kind+' drawer did not receive the pointer click');
    };
    const close=async()=>{
     await drawer.getByRole('button',{name:t('Close','关闭'),exact:true}).click();
     await drawer.waitFor({state:'detached'});
    };
    const chrome=()=>drawer.evaluate(panel=>{
     const bounds=panel.getBoundingClientRect();
     const header=panel.querySelector('header').getBoundingClientRect();
     const close=panel.querySelector('.legacy-forest-drawer-close').getBoundingClientRect();
     const title=panel.querySelector('header h2').getBoundingClientRect();
     const body=panel.querySelector('[data-forest-scroll]').getBoundingClientRect();
     return {
      headerX:header.left-bounds.left,headerY:header.top-bounds.top,
      titleX:title.left-header.left,titleY:title.top-header.top,titleHeight:title.height,
      bodyY:body.top-header.bottom,
      closeRight:bounds.right-close.right,closeY:close.top-bounds.top,
      closeWidth:close.width,closeHeight:close.height,
     };
    });
    const shot=suffix=>page.screenshot({path:path.join(evidence,`${engine}-forest-guide-${colorScheme}-${width}-${suffix}.png`)});
    await page.locator('[data-view=forest]').click();
    await forest.locator('.forest-capacity strong').waitFor();
    if(width===375){
     await page.getByTestId('close-page').click();
     await forest.waitFor({state:'detached'});
     const raw=await page.evaluate(key=>{
      const state=JSON.parse(localStorage.getItem(key));
      const rows=Array.from({length:16},(_,n)=>({kind:'collect',amount:1,time:Date.now()-60000*(n+1)}));
      state.log.unshift(...rows);
      state.fields.Sunlight=String(Number(state.fields.Sunlight)+rows.length);
      state.lifetime+=rows.length;
      return JSON.stringify(state);
     },ledgerKey);
     await seedForestFixture(page,'FocusTodoStandalone.data.',raw);
     await page.reload();await ready(page);
     await page.locator('[data-view=forest]').click();
     await forest.locator('.forest-capacity strong').waitFor();
    }
    const before=await readLedger();assert(before);
    await show(t('Forest guide','专注森林攻略'),'help',t('Guidance','专注森林攻略'));
    const guide=drawer.getByRole('region',{name:t('Guidance','专注森林攻略')});
    const header=await chrome();
    assert.deepEqual(await guide.getByRole('heading').allTextContents(),t(
     ['Basic rules and growth','How to generate sunlight','How to collect sunlight'],
     ['基本规则与成长','如何生成阳光','如何收集阳光']));
    assert.deepEqual(await guide.locator('dt').allTextContents(),rules.levels.map((_,i)=>'LV.'+i));
    assert.deepEqual(await guide.locator('dd').allTextContents(),rules.levels.map(value=>value+' g'));
    const copy=await guide.innerText();
    for(const phrase of [
     t('Lifetime earned counts all sunlight credited','累计获得记录历次入账的总量'),
     t('does not automatically award a medal','不会自动获得奖章'),
     t('for '+rules.levels.at(-1)+' g','花 '+rules.levels.at(-1)+' g'),
     t('your remaining balance determines your level','等级按扣款后的余额重算'),
     t('One minute of focus earns 1 g','每专注 1 分钟产生 1 g'),
     t(rules.singleLimit+' g per session','单次最多 '+rules.singleLimit+' g'),
     t('up to '+rules.pendingLimit+' g','合计最多 '+rules.pendingLimit+' g'),
     t(rules.loginBase+' g plus 1 g per day in your streak','金额为 '+rules.loginBase+' g 加当前连签天数'),
     t('up to '+rules.loginBonusCap+' g extra','额外最多 '+rules.loginBonusCap+' g'),
     t('Day 1 earns '+(rules.loginBase+1)+' g','第 1 天得 '+(rules.loginBase+1)+' g'),
     t('From day '+rules.loginBonusCap+' onward, you earn '+(rules.loginBase+rules.loginBonusCap)+' g','第 '+rules.loginBonusCap+' 天起每天得 '+(rules.loginBase+rules.loginBonusCap)+' g'),
     t('Buy a makeup card in the shop for '+rules.makeupPrice+' g','在商店花 '+rules.makeupPrice+' g 购买一张补签卡'),
     t('without paying yesterday’s reward','不补发昨天的阳光'),
     t('or counting toward real check-in achievements','不计入真实连续签到成就'),
     ...achievementCatalog.filter(item=>item.metric==='login').map(({target,reward})=>t(reward+' g at '+target+' days',target+' 天得 '+reward+' g')),
     t('in addition to the daily check-in reward','可与当日签到奖励叠加'),
     t('does not grant a separate sunlight reward','没有单独的阳光奖励'),
     t('matures 24 hours after the session ends','专注结束 24 小时后成熟'),
     t('collect sunlight manually','手动领取'),
     t('Mature sunlight does not expire','成熟阳光不会过期'),
    ])assert(copy.toLowerCase().includes(phrase.toLowerCase()),phrase);
    assert.doesNotMatch(copy,/329900|249900|\b80 days|\b80 天|N × 6|48 hours|48 小时|within the following 24 hours|完成任务产生 5/);
    const artwork=guide.locator('.legacy-forest-guide-row img');
    const files=['forest-sun-unavailable','forest-sun-available'];
    assert.equal(await artwork.count(),files.length);
    for(const [index,file] of files.entries()){
     const pic=artwork.nth(index);
     const src=await pic.evaluate(async img=>{await img.decode();return img.currentSrc});
     assert(src.includes('/'+file+'-'),src);
     const bytes=await page.request.get(src);
     assert(bytes.ok());
     assert.deepEqual(await bytes.body(),fs.readFileSync(path.join(root,'public','img',file+'.png')));
    }
    assert(await guide.evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollWidth<=el.clientWidth+1));
    await shot('rules');
    await assertTiledScroll(drawer,guide,true,async()=>{
     assert.equal(await guide.getByRole('heading',{name:t('How to collect sunlight','如何收集阳光')}).count(),1);
     await shot('collection');
    });
    await close();
    await show(t('Achievements','成就'),'achievements',t('Achievements','成就'));
    assert.deepEqual(await chrome(),header);
    await drawer.locator('.domain-achievement').first().waitFor();
    await assertTiledScroll(drawer,drawer.locator('[data-forest-scroll=achievements]'),true);
    await shot('achievements');
    await drawer.locator('[data-forest-scroll=achievements]').press('Escape');
    await drawer.waitFor({state:'detached'});
    await show(t('Shop','商店'),'shop',t('Shop','商店'));
    assert.deepEqual(await chrome(),header);
    await drawer.getByRole('button',{name:t('Buy medal','购买奖章')+' · '+rules.levels.at(-1)+' g',exact:true}).waitFor();
    await drawer.getByRole('button',{name:t('Buy makeup card','购买补签卡')+' · '+rules.makeupPrice+' g',exact:true}).waitFor();
    await assertTiledScroll(drawer,drawer.locator('[data-forest-scroll=shop]'));
    await shot('shop');await close();
    await show(t('Sunlight log','阳光日志'),'log',t('Sunlight log','阳光日志'));
    assert.deepEqual(await chrome(),header);
    await drawer.getByRole('button',{name:t('Income','收入'),exact:true}).click();
    await drawer.getByText(t('Check-in reward','签到奖励'),{exact:true}).waitFor();
    await assertTiledScroll(drawer,drawer.locator('[data-forest-scroll=log]'),width===375);
    await shot('log');await close();
    const more=forestUI(page,zh).moreButton;
    await page.waitForFunction(el=>document.activeElement===el,await more.elementHandle());
    await forest.locator('.forest-check-in-grid button').click();
    const makeup=page.getByRole('dialog',{name:t('Confirm makeup','确认补签'),exact:true});
    await makeup.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
    await makeup.waitFor({state:'detached'});
    assert.equal(await readLedger(),before);
   },{locale,colorScheme,reducedMotion:'no-preference',viewport:{width,height:width===375?720:900}});
  }
  await run(browser,engine,'forest stage automatic crossings, fixed mode and stale image loads',async({page})=>{
   const ledgerKey='FocusTodoStandalone.data.FocusTodo.forestState';
   const forest=page.getByTestId('forest-page'),ui=forestUI(page),pick=ui.stagePreference;
   const open=()=>page.locator('[data-view=forest]').click();
   const current=()=>forest.locator('.legacy-forest-level-top strong');
   const waitPaint=fragment=>page.waitForFunction(value=>getComputedStyle(document.querySelector('.domain-forest-scene')).backgroundImage.includes(value),fragment);
   // The header can initialize the ledger before the asynchronous daily check-in.
   // Complete the day's startup writes before seeding a balance 1 g below a level.
   await page.clock.setFixedTime(new Date());
   await open();
   await page.waitForFunction(key=>{
    const ledger=JSON.parse(localStorage.getItem(key)),now=new Date();
    const today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
    return ledger?.calendar?.[today]==='real'&&!!ledger.achievements;
   },ledgerKey);
   await closePage(page);await forest.waitFor({state:'detached'});
   async function seed(balance,id){
    const raw=await page.evaluate(async({ledgerKey,balance,id})=>{
     const ledger=JSON.parse(localStorage.getItem(ledgerKey));
     ledger.fields.Sunlight=String(balance);ledger.lifetime=Math.max(ledger.lifetime,balance);
     if(!id)return JSON.stringify(ledger);
     await new Promise((resolve,reject)=>{
      const request=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);
      request.onsuccess=()=>{
       const db=request.result,tx=db.transaction('Pomodoro','readwrite');
       tx.objectStore('Pomodoro').put({id,interval:120,pomodoroInterval:120,endDate:Date.now()-86400001,state:0});
       tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);
      };
     });
     return JSON.stringify(ledger);
    },{ledgerKey,balance,id});
    await seedForestFixture(page,'FocusTodoStandalone.data.',raw);
    await page.reload();await ready(page);await open();
   }
   await seed(1599,'stage-automatic-focus');
   await current().getByText('LV.2',{exact:true}).waitFor();
   assert.equal(await pick.inputValue(),'auto');
   await ui.scene.selectOption('creek-dusk');
   await waitPaint('forest-scene-creek-dusk-1-');
   await forest.getByRole('button',{name:'Collect all (2 g)',exact:true}).click();
   await current().getByText('LV.3',{exact:true}).waitFor();await waitPaint('forest-scene-creek-dusk-2-');
   let release;
   const held=new Promise(resolve=>{release=resolve});
   await page.route('**/forest-scene-creek-dusk-4-*.webp',async route=>{await held;await route.continue()});
   try{
    const requested=page.waitForRequest(req=>req.url().includes('forest-scene-creek-dusk-4-'));
    await pick.selectOption('4');await requested;
    await waitPaint('forest-scene-creek-dusk-2-');
    await pick.selectOption('3');await waitPaint('forest-scene-creek-dusk-3-');
    const received=page.waitForResponse(res=>res.url().includes('forest-scene-creek-dusk-4-')&&res.ok());
    release();await (await received).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const image=await forest.locator('.domain-forest-scene').evaluate(el=>getComputedStyle(el).backgroundImage);
    assert.match(image,/forest-scene-creek-dusk-3-/);
   }finally{release();await page.unroute('**/forest-scene-creek-dusk-4-*.webp')}

   async function spend(){
    await forest.getByText('Pending focus sunlight · 0 / 1440 g',{exact:true}).waitFor();
    await forestUI(page).drawer('Shop');
    const drawer=forest.locator('.legacy-forest-drawer[data-drawer=shop]');
    await drawer.getByText('Available sunlight · 36000 g',{exact:true}).waitFor();
    await drawer.getByRole('button',{name:/Buy medal/}).click();
    await drawer.getByText('Available sunlight · 0 g',{exact:true}).waitFor();
    await current().getByText('LV.0',{exact:true}).waitFor();
    await drawer.locator('.legacy-forest-drawer-close').click();
    await drawer.waitFor({state:'detached'});
   }
   await seed(35998,'stage-fixed-focus');
   assert.equal(await pick.inputValue(),'3');await waitPaint('forest-scene-creek-dusk-3-');
   await current().getByText('LV.10',{exact:true}).waitFor();
   await forest.getByRole('button',{name:'Collect all (2 g)',exact:true}).click();
   await current().getByText('LV.11',{exact:true}).waitFor();await waitPaint('forest-scene-creek-dusk-3-');
   await spend();await waitPaint('forest-scene-creek-dusk-3-');
   await pick.selectOption('auto');await waitPaint('forest-scene-creek-dusk-1-');
   await seed(36000);
   await waitPaint('forest-scene-creek-dusk-4-');
   await spend();await waitPaint('forest-scene-creek-dusk-1-');
  });
  for(const [colorScheme,width,locale] of [['light',1280,'en'],['dark',375,'zh-CN']]){
   await run(browser,engine,'forest makeup inventory and date confirmation '+colorScheme+' '+width,async({page,context})=>{
    const zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
    const clock=new Date('2026-11-10T23:59:00+08:00');
    await page.clock.setFixedTime(clock);
    const {ledgerKey}=await forestDataScope(page);
    const read=(tab=page)=>tab.evaluate(key=>JSON.parse(localStorage.getItem(key)),ledgerKey);
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.version===2,ledgerKey);
    // Leave the running app so its asynchronous startup check-in cannot overwrite the fixture.
    const fixture=origin+'/forest-makeup-fixture.html';
    await page.route(fixture,route=>route.fulfill({contentType:'text/html',body:'<title>Makeup fixture</title>'}));
    await page.goto(fixture);
    const raw=await page.evaluate(key=>{
     const state=JSON.parse(localStorage.getItem(key));
     state.fields.Sunlight='100';state.lifetime=100;state.badges=2;state.calendar={'2026-11-08':'real'};
     state.log=[];delete state.makeupCards;
     return JSON.stringify(state);
    },ledgerKey);
    await seedForestFixture(page,'FocusTodoStandalone.data.',raw);
    const readyForest=async tab=>{
     await ready(tab);await tab.locator('[data-view=forest]').click();
     const forest=tab.getByTestId('forest-page');
     await forest.locator('.forest-capacity strong').waitFor();
     return forest;
    };
    await page.goto(url);
    const forest=await readyForest(page),before=await read();
    const bag=forest.getByRole('region',{name:t('Backpack','背包')});
    const cardCount=(n)=>bag.getByText(t('Makeup cards','补签卡')+' '+n,{exact:true});
    const date=(tab,day)=>tab.locator(`.forest-check-in-grid [data-date="${day}"]`);
    const modal=tab=>tab.getByRole('dialog',{name:t('Confirm makeup','确认补签'),exact:true});
    const submit=dialog=>dialog.getByRole('button',{name:t('Use makeup card','使用补签卡'),exact:true});
    const cancel=async dialog=>{
     await dialog.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
     await dialog.waitFor({state:'detached'});
    };
    const shop=forest.locator('aside[data-drawer=shop]');
    const shot=(name)=>page.screenshot({path:path.join(evidence,`${engine}-forest-makeup-${colorScheme}-${width}-${name}.png`)});
    const yesterday='2026-11-09';
    await cardCount(0).waitFor();
    await bag.getByText(t('Medals','奖章')+' 2',{exact:true}).waitFor();
    assert.equal(before.fields.Sunlight,'104');
    assert.equal(before.makeupCards,undefined);
    for(const [day,status,label] of [['2026-11-08','real',t('Checked in','真实签到')],[yesterday,'missing',t('Missed','缺签')],['2026-11-11','future',t('Future date','未来日期')]]){
     const cell=date(page,day);
     assert.equal(await cell.getAttribute('data-status'),status);
     assert.match(await cell.ariaSnapshot(),new RegExp(label));
    }
    assert.equal(await forest.locator('.forest-check-in-grid button').count(),1);
    assert(await forest.locator('.forest-check-in-grid').evaluate(grid=>getComputedStyle(grid).gridTemplateColumns.split(' ').length===7));
    await date(page,yesterday).getByRole('button').click();
    const dialog=modal(page);
    const instruction=dialog.getByText(t('Use one makeup card to fill yesterday’s missed check-in.','使用一张补签卡接续昨天的签到。'),{exact:true});
    const message=t('You have no makeup cards.','没有补签卡。');
    const hint=dialog.getByRole('status');
    await hint.getByText(message,{exact:true}).waitFor();
    assert.equal(await instruction.count(),0,'An empty backpack must not show the consumption instructions');
    assert.equal(await submit(dialog).count(),0,'An empty backpack must not offer a consumption action');
    const actions=dialog.locator('footer');
    assert.equal(await actions.getByRole('button').count(),1);
    await actions.getByRole('button',{name:t('Cancel','取消'),exact:true}).waitFor();
    assert.equal(await dialog.locator('.legacy-dialog-tile').count(),1);
    assert((await dialog.ariaSnapshot()).includes(message));
    const presentation=await hint.evaluate(el=>{
     const form=el.closest('form'),dialog=el.closest('dialog'),style=getComputedStyle(el);
     const bounds=el.getBoundingClientRect(),modal=dialog.getBoundingClientRect();
     const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number).map(n=>{
      const channel=n/255;
      return channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4;
     }).reduce((sum,channel,index)=>sum+channel*[0.2126,0.7152,0.0722][index],0);
     const light=luminance(style.color),dark=luminance(style.backgroundColor);
     return {
      below:bounds.top>=form.querySelector('footer').getBoundingClientRect().bottom,
      visible:bounds.top>=Math.max(0,modal.top)&&bounds.bottom<=Math.min(innerHeight,modal.bottom),
      inFlow:style.position==='static',contrast:(Math.max(light,dark)+0.05)/(Math.min(light,dark)+0.05),
      inFocusScope:dialog.contains(document.activeElement),
     };
    });
    assert(presentation.below&&presentation.visible&&presentation.inFlow&&presentation.inFocusScope&&presentation.contrast>=4.5,
     JSON.stringify(presentation));
    await shot('no-card');await cancel(dialog);
    assert.deepEqual(await read(),before);
    await forestUI(page,zh).drawer(t('Shop','商店'));
    const buy=shop.getByRole('button',{name:t('Buy makeup card','购买补签卡')+' · 30 g',exact:true});
    await buy.click();
    await shop.getByText(t('Available sunlight','可用阳光')+' · 74 g',{exact:true}).waitFor();
    await buy.click();
    await shop.getByText(t('Available sunlight','可用阳光')+' · 44 g',{exact:true}).waitFor();
    await shot('shop');await shop.getByRole('button',{name:t('Close','关闭'),exact:true}).click();await shop.waitFor({state:'detached'});
    await cardCount(2).waitFor();
    const purchased=await read();
    assert.deepEqual(purchased.calendar,before.calendar);
    assert.deepEqual(purchased.pending,before.pending);
    assert.deepEqual(purchased.log.slice(-2).map(({kind,amount})=>[kind,amount]),[['makeup',-30],['makeup',-30]]);
    assert.equal(purchased.lifetime,before.lifetime);
    await date(page,yesterday).getByRole('button').click();
    await instruction.waitFor();
    await submit(dialog).waitFor();assert(await submit(dialog).isEnabled());
    await shot('confirm');await cancel(dialog);
    assert.deepEqual(await read(),purchased);
    const other=await context.newPage();
    try{
     await other.clock.setFixedTime(clock);await other.goto(url);await readyForest(other);
     await date(other,yesterday).getByRole('button').click();
     const otherDialog=modal(other);
     await page.bringToFront();
     await date(page,yesterday).getByRole('button').click();
     await submit(dialog).click();await dialog.waitFor({state:'detached'});
     await other.bringToFront();
     await otherDialog.getByRole('status').getByText(t('Makeup cards available','剩余补签卡')+' · 1',{exact:true}).waitFor();
     await submit(otherDialog).click();
     await otherDialog.getByRole('status').getByText(t('That date can no longer be made up.','该日期已无法补签。'),{exact:true}).waitFor();
     await cancel(otherDialog);
    }finally{await other.close()}
    await cardCount(1).waitFor();
    const used=await read();
    assert.deepEqual(used,{...purchased,makeupCards:1,calendar:{...purchased.calendar,[yesterday]:'makeup'}});
    assert.equal(await date(page,yesterday).getAttribute('data-status'),'makeup');
    assert.match(await date(page,yesterday).ariaSnapshot(),new RegExp(t('Makeup','补签')));
    await date(page,yesterday).scrollIntoViewIfNeeded();await shot('calendar');
    await page.clock.setFixedTime(new Date('2026-11-13T23:59:00+08:00'));
    await page.reload();await readyForest(page);
    await date(page,'2026-11-12').getByRole('button').click();
    await page.clock.setFixedTime(new Date('2026-11-14T00:01:00+08:00'));
    await submit(dialog).click();
    await dialog.getByRole('status').getByText(t('That date can no longer be made up.','该日期已无法补签。'),{exact:true}).waitFor();
    await cancel(dialog);
    const midnight=await read();
    assert.equal(midnight.makeupCards,1);
    assert.equal(midnight.calendar['2026-11-12'],undefined);
    assert.deepEqual(midnight.log.filter(row=>row.kind==='makeup'),used.log.filter(row=>row.kind==='makeup'));
   },{locale,colorScheme,viewport:{width,height:width===375?720:900}});
  }
  await run(browser,engine,'forest daily check-in, maturity, level transition, purchases and log survive refresh',async({page})=>{
   // This fixture lives only in the temporary browser context created by run().
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState'))?.version===2);
   await page.evaluate(async()=>{
    await new Promise((resolve,reject)=>{const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>{
     const db=q.result,tx=db.transaction('Pomodoro','readwrite');tx.objectStore('Pomodoro').put({id:'forest-ui',interval:2400,endDate:Date.now()-86400000,state:0});
     tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);
    }});
   });
   await page.reload();await ready(page);await page.locator('[data-view="forest"]').click();
   const button=name=>page.getByRole('button',{name});
   async function close(){const drawer=page.locator('.legacy-forest-drawer');await drawer.locator('.legacy-forest-drawer-close').click();await drawer.waitFor({state:'detached'})}
   await page.evaluate(()=>{
    window.forestProgress=[];const exp=document.querySelector('.legacy-forest-exp span');
    new MutationObserver(()=>window.forestProgress.push(exp.textContent)).observe(exp,{subtree:true,characterData:true,childList:true});
   });
   await button(/Collect all \(40 g\)/).click();await page.getByText('+40 g',{exact:true}).waitFor();await page.locator('.legacy-forest-level-top strong').getByText('LV.11',{exact:true}).waitFor();
   await page.waitForFunction(()=>window.forestProgress.some(text=>/^360(0[1-9]|[12][0-9])g$/.test(text)));
   await forestUI(page).drawer('Shop');await button(/Buy medal/).click();await page.getByText('Available sunlight · 38 g').waitFor();await button(/Buy makeup card/).click();await page.getByText('Available sunlight · 8 g').waitFor();assert(await button(/Buy makeup card/).isDisabled());await close();
   await page.getByRole('button',{name:/Makeup available/}).click();
   const makeup=page.getByRole('dialog',{name:'Confirm makeup'});
   await makeup.getByRole('button',{name:'Use makeup card',exact:true}).click();
   await makeup.waitFor({state:'detached'});
   await forestUI(page).drawer('Sunlight log');await page.getByText('-36000 g',{exact:true}).waitFor();await page.getByText('Available 8 g · Lifetime earned 36038 g').waitFor();await close();
   await page.reload();await ready(page);await page.locator('[data-view="forest"]').click();await page.locator('.forest-check-in-grid [data-status=real] time').first().waitFor();
   await page.locator('.forest-check-in-grid [data-status=makeup] time').first().waitFor();assert.equal(await page.locator('.legacy-forest-level-top strong').textContent(),'LV.0');
   assert(await button(/Collect all \(0 g\)/).isDisabled());
  },{reducedMotion:'no-preference'});
  await run(browser,engine,'forest daily reduced motion, failed batch retry and closing during collection',async({page})=>{
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState'))?.calendar);
   await page.evaluate(async()=>{
    await new Promise((resolve,reject)=>{const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>{
     const db=q.result,tx=db.transaction('Pomodoro','readwrite');
     for(const id of ['first','second'])tx.objectStore('Pomodoro').put({id,interval:180,endDate:Date.now()-86400000,state:0});
     tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error);
    }});
   });
   await page.reload();await ready(page);await page.locator('[data-view="forest"]').click();
   const collect=page.getByRole('button',{name:/Collect all \(6 g\)/});
   await collect.waitFor();
   await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(row){
     if(this.name==='LocalMeta'&&row.id==='forest-ledger'&&JSON.parse(row.raw).log.at(-1)?.kind==='collect'){
      IDBObjectStore.prototype.put=put;window.forestFault=true;throw Error('Injected quota failure');
     }
     return put.apply(this,arguments);
    };
   });
   await collect.click();await page.waitForFunction(()=>window.forestFault&&!document.querySelector('.legacy-forest-sun.collecting'));
   assert.equal(await page.locator('.legacy-forest-sun').count(),2);
   await collect.evaluate(button=>{button.click();button.click();document.querySelector('[data-testid=close-page]').click()});
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState')).log.some(entry=>entry.kind==='collect'));
   await page.reload();await ready(page);await page.locator('[data-view="forest"]').click();
   assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState')).log.filter(entry=>entry.kind==='collect').map(entry=>entry.amount)),[6]);
  },{reducedMotion:'reduce'});
  await run(browser,engine,'forest daily equal-gain animations restart and simultaneous tabs share one claim',async({page,context})=>{
   const ledgerKey='FocusTodoStandalone.data.FocusTodo.forestState';
   await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.version===2,ledgerKey);
   await page.evaluate(async()=>{
    const db=await new Promise(resolve=>{const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>resolve(q.result)});
    await new Promise((resolve,reject)=>{const tx=db.transaction('Pomodoro','readwrite');
     for(const id of ['one','two','shared'])tx.objectStore('Pomodoro').put({id,interval:180,endDate:Date.now()-86400000,state:0});
     tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
   });
   await page.reload();await ready(page);await page.locator('[data-view=forest]').click();
   const sun=(p,id)=>p.locator('[data-reward^="0:'+id+':"]');
   const badge=p=>p.locator('[data-view=forest] .legacy-forest-header-count');
   await badge(page).filter({hasText:/^9$/}).waitFor();
   await sun(page,'one').click();
   const first=await page.locator('.forest-gain').elementHandle();
   await sun(page,'one').waitFor({state:'detached'});
   assert(await first.evaluate(el=>el.isConnected));
   await sun(page,'two').evaluate(el=>el.click());
   await page.waitForFunction(old=>{const current=document.querySelector('.forest-gain');return current&&current!==old&&current.textContent==='+3 g'},first);
   const second=page.locator('.forest-gain');
   assert(await second.evaluate(el=>el.getAnimations().some(a=>a.animationName==='forest-gain'&&a.currentTime<a.effect.getTiming().duration)));
   await second.waitFor({state:'detached'});
   const peer=await context.newPage();
   try{
    await peer.clock.setFixedTime(new Date('2026-11-08T12:00:00+08:00'));await peer.goto(url);await ready(peer);await peer.locator('[data-view=forest]').click();
    await Promise.all([sun(page,'shared').waitFor(),sun(peer,'shared').waitFor()]);
    await Promise.all([page,peer].map(p=>badge(p).filter({hasText:/^3$/}).waitFor()));
    const readLedger=p=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),ledgerKey),before=await readLedger(page);
    await Promise.all([page,peer].map(p=>sun(p,'shared').evaluate(el=>el.click())));
    await Promise.all([page,peer].map(p=>sun(p,'shared').waitFor({state:'detached'})));
    await Promise.all([page,peer].map(p=>badge(p).waitFor({state:'detached'})));
    const after=await readLedger(page);assert.deepEqual(await readLedger(peer),after);
    assert.equal(Number(after.fields.Sunlight)-Number(before.fields.Sunlight),3);assert.equal(after.lifetime-before.lifetime,3);
    assert.deepEqual(after.log.filter(r=>r.kind==='collect').map(r=>r.amount),[3,3,3]);
   }finally{await peer.close()}
  },{reducedMotion:'no-preference'});
  await run(browser,engine,'E28 forest badge and immature sunlight appearance',async({page,context})=>{
   const forest=page.getByTestId('forest-page'),entry=page.locator('[data-view=forest]');
   const badge=p=>p.locator('[data-view=forest] .legacy-forest-header-count');
   const expectBadge=async(p,grams)=>{
    if(grams)await badge(p).filter({hasText:new RegExp('^'+grams+'$')}).waitFor();
    else await badge(p).waitFor({state:'detached'});
   };
   const readLedger=p=>p.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState')));
   const capture=async(name)=>page.screenshot({path:path.join(evidence,engine+'-E28-'+name+'.png')});
   await expectBadge(page,0);await entry.click();await forest.getByText('Pending focus sunlight · 0 / 1440 g').waitFor();
   await capture('empty');await closePage(page);
   const fixture=origin+'/e28-fixture.html';await page.route(fixture,r=>r.fulfill({contentType:'text/html',body:'<title>E28 fixture</title>'}));
   await page.goto(fixture);
   const time=await page.evaluate(()=>Date.now()),day=86400000;
   await page.evaluate(async({time,day})=>{
    const db=await new Promise(resolve=>{const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>resolve(q.result)});
    await new Promise((resolve,reject)=>{const tx=db.transaction('Pomodoro','readwrite');
     for(const [id,delay,interval] of [['first',60000,120],['second',60000,180],['later',3600000,240]])tx.objectStore('Pomodoro').put({id,endDate:time-day+delay,interval,pomodoroInterval:interval,state:0});
     tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
   },{time,day});
   await page.clock.install({time:new Date(time)});await page.goto(url);await ready(page);
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState'))?.pending?.length===3);
   const failBackground=route=>route.fulfill({status:404,body:''});
   await page.route('**/forest-scene-meadow-*.jpg',failBackground);
   await page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
     const scene=document.querySelector('.domain-forest-scene');
     if(scene){window.firstForestSuns=scene.querySelectorAll('.legacy-forest-sun').length;observer.disconnect()}
    });
    observer.observe(document.body,{childList:true,subtree:true});
   });
   const failedBackground=page.waitForResponse(response=>response.url().includes('forest-scene-meadow-')&&response.status()===404);
   await entry.click();await failedBackground;
   await forest.getByText('Ready 0 g · Maturing 9 g').waitFor();await expectBadge(page,0);
   assert.equal(await page.evaluate(()=>window.firstForestSuns),3);
   await page.unroute('**/forest-scene-meadow-*.jpg',failBackground);
   const immature=forest.locator('[data-mature=false]');assert.equal(await immature.count(),3);
   const appearance=await immature.first().evaluate(el=>({opacity:getComputedStyle(el).opacity,number:getComputedStyle(el.querySelector('strong')).color,background:getComputedStyle(el.querySelector('small')).backgroundColor,icon:el.querySelector('small img').src}));
   assert.equal(appearance.opacity,'0.35');assert.equal(appearance.number,'rgb(255, 255, 255)');assert.equal(appearance.background,'rgba(0, 0, 0, 0)');assert.equal(appearance.icon,'data:image/png;base64,'+fs.readFileSync(path.join(root,'public/img/sun-timer.png')).toString('base64'));
   const beforeMaturity=await readLedger(page);
   await immature.first().click();await forest.getByRole('status').waitFor();assert.deepEqual(await readLedger(page),beforeMaturity);await capture('immature');await closePage(page);
   await page.clock.fastForward(60000);await expectBadge(page,5);await capture('mature-header');
   await entry.click();await forest.getByText('Ready 5 g · Maturing 4 g').waitFor();await capture('mixed');
   const mature=await forest.locator('[data-mature=true]').first().evaluate(el=>({
    opacity:getComputedStyle(el).opacity,number:getComputedStyle(el.querySelector('strong')).color,
    background:getComputedStyle(el.querySelector('small')).backgroundColor,icon:el.querySelector('small img').src,
   }));
   assert.equal(mature.opacity,'1');assert.equal(mature.number,'rgb(255, 255, 255)');
   assert.equal(mature.background,'rgba(0, 0, 0, 0)');assert.equal(mature.icon,'data:image/png;base64,'+fs.readFileSync(path.join(root,'public/img/sun-hand.png')).toString('base64'));
   await forestUI(page).drawer('Shop');
   await forest.locator('.legacy-forest-drawer[data-drawer=shop][data-visible=true]').waitFor();
   await forestUI(page).drawer('Sunlight log');
   await forest.locator('.legacy-forest-drawer[data-drawer=log][data-visible=true]').waitFor();
   await closePage(page);await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
   await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
   const exporter=page.getByRole('dialog',{name:'Download full V3 backup'});
   const [download]=await Promise.all([page.waitForEvent('download'),exporter.getByRole('button',{name:'Download backup'}).click()]);
   const archive=fs.readFileSync(await download.path());
   const payload=await readV3Archive(archive),savedLedger=JSON.parse(payload.localStorage['FocusTodo.forestState']);
   assert.equal(savedLedger.pending.length,3);
   await exporter.getByRole('button',{name:'Close',exact:true}).click();await closePage(page);await entry.click();
   const restored=await contextFor(browser,origin,{locale:'en'});
   try{
    const p=restored.page;await p.clock.setFixedTime(new Date(time+61000));await p.goto(url);await ready(p);await expectBadge(p,0);
    await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click();
    await p.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
    const dialog=p.getByRole('dialog',{name:'Inspect V3 backup'});
    await dialog.getByLabel('V3 file',{exact:true}).setInputFiles({name:'e28.ftbackup',mimeType:'application/octet-stream',buffer:archive});
    await dialog.getByRole('button',{name:'Inspect file'}).click();
    await dialog.getByRole('row',{name:'Pending forest rewards 3',exact:true}).waitFor();
    await Promise.all([p.waitForEvent('download'),dialog.getByRole('button',{name:'Replace data and restore V3',exact:true}).click()]);
    await p.locator('.legacy-task-delete button.primary').click();await dialog.waitFor({state:'detached'});await p.reload();await ready(p);
    await expectBadge(p,5);await p.locator('[data-view=forest]').click();
    await p.getByText('Ready 5 g · Maturing 4 g',{exact:true}).waitFor();
    assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState')).pending),savedLedger.pending);
    await p.screenshot({path:path.join(evidence,engine+'-E28-restored.png')});
    await p.getByRole('button',{name:'Collect all (5 g)',exact:true}).click();await expectBadge(p,0);
    await p.getByText('Ready 0 g · Maturing 4 g',{exact:true}).waitFor();
    assert.deepEqual((await readLedger(p)).log.filter(row=>row.kind==='collect').map(row=>row.amount),[5]);
    assert.deepEqual(restored.errors,[]);assert.deepEqual(restored.external,[]);
   }finally{await restored.context.close()}
   const peer=await context.newPage();try{
    await peer.goto(url);await ready(peer);await expectBadge(peer,5);
    await forest.locator('[data-reward^="0:first:"]').click();await expectBadge(page,3);await expectBadge(peer,3);
    await forest.locator('[data-reward^="0:first:"]').waitFor({state:'detached'});
    await forest.getByRole('button',{name:'Collect all (3 g)',exact:true}).click();await expectBadge(page,0);await expectBadge(peer,0);
    await forest.getByText('Ready 0 g · Maturing 4 g').waitFor();await capture('after-collection');
    await page.reload();await ready(page);await expectBadge(page,0);await entry.click();await forest.getByText('Ready 0 g · Maturing 4 g').waitFor();
    await closePage(page);await page.clock.setSystemTime(new Date(time+3600001));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expectBadge(page,4);await entry.click();await forest.getByText('Ready 4 g · Maturing 0 g').waitFor();await capture('mature-only');
    await forest.getByRole('button',{name:'Collect all (4 g)',exact:true}).click();await expectBadge(page,0);
    await forest.getByText('Pending focus sunlight · 0 / 1440 g').waitFor();
    const finalLedger=await readLedger(page);assert.deepEqual(finalLedger.pending,[]);
    assert.deepEqual(finalLedger.log.filter(row=>row.kind==='collect').map(row=>row.amount),[2,3,4]);
   }finally{await peer.close()}
  },{reducedMotion:'reduce'});
  await run(browser,engine,'forest focus capacity, exact maturity and ledger filters through the sidebar',async({page})=>{
   const forest=page.getByTestId('forest-page');
   const capacity=forest.getByRole('region',{name:'Pending focus sunlight'}),button=name=>page.getByRole('button',{name,exact:true});
   const openForest=()=>page.locator('[data-view=forest]').click();
   const summary=async(occupied,ready,maturing)=>{
    await capacity.getByText('Pending focus sunlight · '+occupied+' / 1440 g',{exact:true}).waitFor();
    await capacity.getByText('Ready '+ready+' g · Maturing '+maturing+' g',{exact:true}).waitFor();
   };
   await openForest();await summary(0,0,0);
   await forestUI(page).drawer('Sunlight log');await button('Expenses').click();await page.getByText('No expenses yet').waitFor();
   // Leave the running app before seeding an old ledger and its backing records.
   const fixture=origin+'/forest-capacity-fixture.html';
   await page.route(fixture,r=>r.fulfill({contentType:'text/html',body:'<title>Forest fixture</title>'}));
   await page.goto(fixture);
   const day=86400000,time=await page.evaluate(()=>Date.now());
   await seedForestFixture(page,'FocusTodoStandalone.data.',JSON.stringify({version:1,awarded:0,fields:{Sunlight:'100'}}));
   await page.evaluate(async({time,day})=>{
    const db=await new Promise(resolve=>{const q=indexedDB.open('FocusTodoStandalone.PomodoroDB6',4);q.onsuccess=()=>resolve(q.result)});
    await new Promise((resolve,reject)=>{const tx=db.transaction(['Pomodoro','Task'],'readwrite');
     for(const [id,delay] of [['first',8000],['second',3600000],['third',7200000],['clipped',7300000]])
      tx.objectStore('Pomodoro').put({id,endDate:time-day+delay,interval:28800,state:0});
     tx.objectStore('Task').put({id:'legacy-task',state:0,isFinished:true,finishedDate:time-day});
     tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
   },{time,day});
   await page.goto(url);await ready(page);await openForest();await summary(1440,0,1440);
   const fullLayout=await forestControlBounds(forest);
   assert.equal(await capacity.locator('time').getAttribute('datetime'),new Date(time+8000).toISOString());
   await button('Collect all (5 g)').click();await button('Collect all (0 g)').waitFor();await summary(1440,0,1440);
   await summary(1440,480,960);
   assertForestControlsStable(fullLayout,await forestControlBounds(forest));
   await button('Collect all (480 g)').click();await summary(960,0,960);
   assertForestControlsStable(fullLayout,await forestControlBounds(forest));
   assert.equal(await capacity.locator('time').getAttribute('datetime'),new Date(time+3600000).toISOString());
   await page.reload();await ready(page);await openForest();await summary(960,0,960);
   await forestUI(page).drawer('Shop');await page.getByRole('button',{name:/Buy makeup card/}).click();
   await page.locator('.legacy-forest-drawer-close').evaluate(el=>el.click());await page.locator('.legacy-forest-drawer').waitFor({state:'detached'});
   await forestUI(page).drawer('Sunlight log');
   await button('Expenses').click();const log=page.locator('[data-drawer=log].expanded');
   await log.getByText('-30 g',{exact:true}).waitFor();assert.equal(await log.getByText('+480 g',{exact:true}).count(),0);
   await button('Income').click();await log.getByText('+5 g',{exact:true}).waitFor();await log.getByText('+480 g',{exact:true}).waitFor();assert.equal(await log.getByText('-30 g',{exact:true}).count(),0);
   await button('All').click();await log.getByText('-30 g',{exact:true}).waitFor();await log.getByText('+480 g',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState')).focus['id:clipped']),0);
  });
  await run(browser,engine,'forest focus capacity shows a read failure and recovers on the next refresh',async({page})=>{
   await page.clock.install({time:new Date('2026-11-08T12:00:00+08:00')});
   const forest=page.getByTestId('forest-page'),{ledgerKey}=await forestDataScope(page);
   const capacity=forest.getByRole('region',{name:'Pending focus sunlight'});
   const open=()=>page.locator('[data-view=forest]').click();
   const readyCapacity=()=>capacity.getByText('Pending focus sunlight · 0 / 1440 g',{exact:true}).waitFor();
   await open();await readyCapacity();
   const initial=await forestControlBounds(forest),ledger=await page.evaluate(key=>localStorage.getItem(key),ledgerKey);
   assert(ledger,'Expected a persisted forest ledger');
   await closePage(page);await forest.waitFor({state:'detached'});
   await page.evaluate(()=>{
    const getAll=IDBObjectStore.prototype.getAll;
    window.restoreForestReads=()=>{IDBObjectStore.prototype.getAll=getAll};
    IDBObjectStore.prototype.getAll=function(...args){
     if(this.name==='Pomodoro')throw Error('Synthetic forest read failure');
     return getAll.apply(this,args);
    };
   });
   await open();
   await capacity.getByRole('alert').getByText('Could not read pending sunlight. The app will retry automatically.',{exact:true}).waitFor();
   assert(!(await capacity.innerText()).includes('/ 1440 g'));
   assert(await forest.getByRole('button',{name:'Collect all',exact:true}).isDisabled());
   assertForestControlsStable(initial,await forestControlBounds(forest));
   await page.evaluate(()=>window.restoreForestReads());
   await page.clock.fastForward(30000);
   await readyCapacity();
   assert.equal(await capacity.getByRole('alert').count(),0);
   assertForestControlsStable(initial,await forestControlBounds(forest));
   assert.equal(await page.evaluate(key=>localStorage.getItem(key),ledgerKey),ledger);
  });
  await run(browser,engine,'settings search spans tabs, preserves composition and clears on close',async({page})=>{
   const open=()=>page.locator('[data-view=settings]').click();
   await open();
   const search=page.getByRole('searchbox',{name:'Search settings'}),results=page.getByRole('region',{name:'Search results'});
   await search.fill('DATA');
   const localData=results.getByRole('button',{name:'Local data'});
   await localData.waitFor();
   assert.equal(await localData.locator('mark').textContent(),'data');
   await search.fill('COMPATIBILITY');
   const compatibility=results.getByRole('button',{name:'Export legacy compatibility backup (V2, lossy)'});
   await compatibility.locator('mark').getByText('compatibility',{exact:true}).waitFor();
   await compatibility.click();
   await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Export legacy compatibility backup (V2, lossy)',exact:true}).waitFor();assert.equal(await search.inputValue(),'');
   await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'Choose export format'}).waitFor({state:'detached'});
   await search.fill('<img onerror=alert(1)>');await results.getByText('No matching settings').waitFor();
   assert.equal(await results.locator('img').count(),0);
   // Firefox fill() commits its own composition. Model one ongoing IME session explicitly.
   const updateComposition=value=>search.evaluate((input,data)=>{
    input.dispatchEvent(new CompositionEvent('compositionupdate',{bubbles:true,data}));
    // Bypass React's value tracker as a native edit would.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,data);
    input.dispatchEvent(new InputEvent('input',{bubbles:true,data,inputType:'insertCompositionText',isComposing:true}));
   },value);
   await search.focus();
   await search.evaluate(input=>input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
   for(const value of ['tong','通知']){
    await updateComposition(value);
    assert.equal(await search.inputValue(),value);
    await results.getByText('No matching settings').waitFor();
   }
   await search.evaluate(input=>input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:input.value})));
   await results.locator('mark').getByText('通知',{exact:true}).waitFor();
   await search.fill('');assert.equal(await results.count(),0);
   await search.fill('volume');await page.locator('[data-settings-tab=appearance]').click();
   assert.equal(await search.inputValue(),'');await page.getByTestId('prototype-theme').waitFor();
   await search.fill('wallpaper');await results.getByRole('button').first().waitFor();
   await closePage(page);await open();assert.equal(await search.inputValue(),'');assert.equal(await results.count(),0);
  });
  await run(browser,engine,'settings search reaches each category in the Chinese interface',async({page})=>{
   await page.locator('[data-view=settings]').click();
   const search=page.getByRole('searchbox',{name:'搜索设置'}),results=page.getByRole('region',{name:'搜索结果'});
   for(const [tab,query] of [['account','账号资料'],['account','导入数据'],['general','Language'],['pomodoro','volume'],['projects','清单排序'],['appearance','Bing'],['about','第三方声明']]){
    await search.fill(query);await results.locator('mark').first().waitFor();
    await results.getByRole('button').first().click();
    assert.equal(await page.getByTestId('settings-page').getAttribute('data-tab'),tab);assert.equal(await search.inputValue(),'');
   }
  },{locale:'zh-CN'});
  for(const [locale,colorScheme,width] of [['en','light',1280],['zh-CN','dark',375]])await run(browser,engine,'unified data management '+locale,async({page})=>{
   const zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
   await waitForestReady(page,'FocusTodoStandalone.data.');
   let phase='open settings';
   page.once('crash',()=>{
    const memory=Object.fromEntries(['memory.events','memory.peak','memory.max'].flatMap(file=>{
     try{return [[file,fs.readFileSync('/sys/fs/cgroup/'+file,'utf8').trim()]]}catch{return []}
    }));
    console.error('Data management renderer crash',JSON.stringify({engine,locale,phase,memory}));
   });
   const settings=page.getByTestId('settings-page');
   const openData=async()=>{await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click()};
   const importButton=settings.getByRole('button',{name:t('Import data','导入数据'),exact:true});
   await add(page,'Unified backup fixture');await openData();
   assert.equal(await settings.locator('[data-settings-tab=data]').count(),0);
   await settings.locator('input[required]').waitFor();
   assert.equal(await importButton.count(),1);
   await page.screenshot({path:path.join(evidence,engine+'-data-management-'+locale+'.png')});
   assert(await settings.locator('.legacy-settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await settings.getByTestId('data-rescue-menu').click();
   const rescueTitle=t('Emergency data rescue','应急数据救援');
   // Firefox's role-name lookup on this nested native dialog crashes the
   // Playwright renderer. Check the labelled heading and click the real footer.
   const rescue=page.locator('dialog[open].workspace-dialog').filter({has:page.locator('header h2').getByText(rescueTitle,{exact:true})});
   phase='open emergency menu';
   await rescue.waitFor();
   assert.equal(await rescue.evaluate(dialog=>document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent),rescueTitle);
   await rescue.evaluate(async dialog=>{
    await document.fonts.ready;
    await Promise.all(dialog.getAnimations().map(animation=>animation.finished));
   });
   assert.deepEqual(await rescue.locator('.data-management-choices button').allTextContents(),[
    t('Emergency list export','应急导出清单'),t('Restore emergency list','恢复应急清单'),
    t('Emergency focus history export','应急导出专注历史'),t('Restore emergency focus history','恢复应急专注历史'),
    t('Restore emergency timer defaults','恢复应急基础计时设置'),t('Restore emergency timer behavior','恢复应急计时行为设置'),
    t('Restore emergency sound settings','恢复应急声音设置'),
    t('Restore emergency avatar','恢复应急头像'),t('Restore emergency wallpaper','恢复应急壁纸'),
    t('Restore emergency appearance','恢复应急基础外观设置'),
   ]);
   phase='capture emergency menu';
   await page.screenshot({path:path.join(evidence,engine+'-data-rescue-'+locale+'.png')});
   phase='cancel emergency menu';
   const cancel=rescue.locator('footer button').getByText(t('Cancel','取消'),{exact:true});
   await cancel.click();await rescue.waitFor({state:'detached'});
   phase='backup export and import';
   await settings.getByTestId('data-export-menu').click();
   await page.screenshot({path:path.join(evidence,engine+'-data-export-menu-'+locale+'.png')});
   await page.keyboard.press('Escape');await page.getByRole('dialog',{name:t('Choose export format','选择导出格式')}).waitFor({state:'detached'});
   const legacy=JSON.parse(await downloadCompatibility(page));
   const taskIds=legacy.indexedDB.Task.map(row=>row.id).sort();
   const v1=structuredClone(legacy);v1.meta.exportVersion=1;v1.meta.dbVersion=2;delete v1.meta.scope;delete v1.indexedDB.TimerSession;
   const v3Title=t('Download full V3 backup','下载完整 V3 备份');
   async function exportV3(compress){
    await settings.getByTestId('data-export-menu').click();await page.getByRole('button',{name:v3Title,exact:true}).click();
    const dialog=page.getByRole('dialog',{name:v3Title,exact:true});
    await dialog.getByRole('checkbox',{name:t('Compress records (smaller file)','压缩记录（文件更小）')}).setChecked(compress);
    const [download]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:t('Download backup','下载备份'),exact:true}).click()]);
    const bytes=fs.readFileSync(await download.path());assert.equal(bytes.subarray(0,8).toString(),'FTBACKUP');
    assert.deepEqual((await readV3Archive(bytes)).indexedDB.Task.map(row=>row.id).sort(),taskIds);
    await dialog.getByRole('button',{name:t('Close','关闭'),exact:true}).click();await dialog.waitFor({state:'detached'});
    return bytes;
   }
   const compressed=await exportV3(true),raw=await exportV3(false);
   page.on('filechooser',()=>{});
   const choose=async bytes=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),importButton.click()]);
    await chooser.setFiles({name:'neutral-extension.data',mimeType:'application/octet-stream',buffer:bytes});
   };
   const v3Dialog=page.getByRole('dialog',{name:t('Inspect V3 backup','检查 V3 备份'),exact:true});
   const oldDialog=page.locator('.legacy-backup-restore');
   const before=await snapshot(page);
   const [cancelled]=await Promise.all([page.waitForEvent('filechooser'),importButton.click()]);
   await cancelled.element().evaluate(el=>el.dispatchEvent(new Event('cancel',{bubbles:true})));
   assert.deepEqual(await snapshot(page),before);
   await choose(Buffer.from('{'));await oldDialog.locator('.legacy-backup-error').filter({hasText:/./}).waitFor();
   assert.deepEqual(await snapshot(page),before);await page.keyboard.press('Escape');await oldDialog.waitFor({state:'detached'});
   await choose(raw.subarray(0,18));await v3Dialog.getByRole('alert').waitFor();
   assert.deepEqual(await snapshot(page),before);await page.keyboard.press('Escape');await v3Dialog.waitFor({state:'detached'});
   for(const [format,bytes] of [['v1',Buffer.from(JSON.stringify(v1))],['v2-gzip',gzipSync(JSON.stringify(legacy))],['v3-compressed',compressed],['v3-raw',raw]]){
    await add(page,'Only before restoring '+format);await openData();
    const current=await snapshot(page),v3=format.startsWith('v3'),dialog=v3?v3Dialog:oldDialog;
    await choose(bytes);
    if(v3)await dialog.getByRole('region',{name:t('Backup summary','备份摘要')}).waitFor();
    else await dialog.locator('.legacy-backup-analysis').waitFor();
    assert.deepEqual(await snapshot(page),current);
    await page.screenshot({path:path.join(evidence,engine+'-unified-import-'+format+'-'+locale+'.png')});
    const replace=v3?dialog.getByRole('button',{name:t('Replace data and restore V3','替换数据并恢复 V3'),exact:true}):dialog.locator('footer button.primary');
    const [cancelledSafety]=await Promise.all([page.waitForEvent('download'),replace.click()]);
    assert.equal(fs.readFileSync(await cancelledSafety.path()).subarray(0,8).toString(),'FTBACKUP');
    await page.locator('.legacy-task-delete button:not(.primary)').click();
    await page.locator('.legacy-task-delete').waitFor({state:'detached'});
    await page.waitForFunction(()=>!document.querySelector('dialog[open].legacy-backup-dialog footer button.primary')?.disabled);
    assert.deepEqual(await snapshot(page),current);
    const [safety]=await Promise.all([page.waitForEvent('download'),replace.click()]);
    assert.equal(fs.readFileSync(await safety.path()).subarray(0,8).toString(),'FTBACKUP');
    await page.locator('.legacy-task-delete button.primary').click();await dialog.waitFor({state:'detached'});
    assert.deepEqual((await store(page,'Task')).map(row=>row.id).sort(),taskIds);
    await page.reload();await ready(page);await waitForestReady(page,'FocusTodoStandalone.data.');
    assert.deepEqual((await store(page,'Task')).map(row=>row.id).sort(),taskIds);
   }
  },{locale,colorScheme,viewport:{width,height:850},fixedTime:'2026-12-22T10:00:00+08:00'});
  for(const mode of ['light','dark'])await run(browser,engine,'readonly data check '+mode,async({page})=>{
   if(mode==='dark')await add(page,'Synthetic inspection task');
   await page.locator('[data-view=settings]').click();
   await page.getByRole('button',{name:'Appearance',exact:true}).click();
   await page.getByTestId('prototype-theme').selectOption(mode);
   await page.waitForFunction(mode=>document.documentElement.dataset.theme===mode,mode);
   await waitLogicalSetting(page,'FocusTodoStandalone.data.DarkMode',String(mode==='dark'));
   await waitForestReady(page,'FocusTodoStandalone.data.');
   const search=page.getByRole('searchbox',{name:'Search settings'});
   await search.fill('Data check');await page.getByRole('region',{name:'Search results'}).getByRole('button',{name:'Data check'}).click();
   await page.setViewportSize({width:375,height:720});
   const open=page.getByRole('button',{name:'Data check',exact:true}),dialog=page.getByRole('dialog',{name:'Data check'});

   let downloads=0;page.on('download',()=>downloads++);
   const before=await snapshot(page);await open.click();
   await dialog.getByRole('table').waitFor();assert.equal(await dialog.getByRole('row',{name:/^Tasks /}).getByRole('cell').textContent(),mode==='dark'?'1':'0');
   await dialog.getByText('IndexedDB · Database version 4').waitFor();await dialog.getByText(/Available capacity, resource integrity and older client activity require separate verification/).waitFor();
   assert(await dialog.evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1}));
   const columns=await dialog.getByRole('table').evaluate(table=>Array.from(table.rows,row=>{
    const [label,count]=row.cells,range=document.createRange();
    range.selectNodeContents(label);const lines=range.getClientRects().length;
    range.selectNodeContents(count);
    return {label:label.textContent,lines,countWidth:count.clientWidth,digitWidth:range.getBoundingClientRect().width};
   }));
   const widestCount=Math.max(...columns.map(row=>row.digitWidth));
   assert(columns.every(row=>row.countWidth<=widestCount+12),JSON.stringify(columns));
   assert.equal(columns.find(row=>row.label==='Focus records').lines,1);
   assert(columns[0].lines<=2,'The longest label should fit within two lines');
   fs.writeFileSync(path.join(evidence,'data-check-layout-'+mode+'.json'),JSON.stringify(columns,null,2));
   await page.screenshot({path:path.join(evidence,'data-check-'+mode+'.png')});
   await dialog.locator('footer button').click();await dialog.waitFor({state:'detached'});assert.deepEqual(await snapshot(page),before);assert.equal(downloads,0);
   await page.evaluate(()=>{const count=IDBObjectStore.prototype.count;IDBObjectStore.prototype.count=function(...args){IDBObjectStore.prototype.count=count;throw Error('Synthetic read failure')}});
   await open.click();await dialog.getByRole('alert').getByText(/Could not read local records/).waitFor();assert.equal(await dialog.getByRole('table').count(),0);
   await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});await open.click();await dialog.getByRole('table').waitFor();
   await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.deepEqual(await snapshot(page),before);
   await page.getByRole('button',{name:'Delete data',exact:true}).click();
   const reset=page.locator('.legacy-backup-reset');await reset.waitFor();assert(await reset.locator('footer .primary').isDisabled());
   await reset.getByRole('button',{name:'Cancel',exact:true}).click();await reset.waitFor({state:'detached'});assert.deepEqual(await snapshot(page),before);
  },{fixedTime:'2026-12-22T10:00:00+08:00'});
  for(const [locale,mode] of [['en','light'],['zh-CN','dark']])await run(browser,engine,'avatar crop '+locale+' '+mode,async({page})=>{
   const zh=locale==='zh-CN';
   const key='FocusTodoStandalone.data.Portrait';
   const stored=async()=>(await logicalSettings(page))[key]??null;
   const previous=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
    const context=canvas.getContext('2d');context.fillStyle='#974bb3';context.fillRect(0,0,64,64);
    return canvas.toDataURL();
   });
   await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:previous});
   await page.reload();await ready(page);
   const source=await page.evaluate(zh=>{
    const canvas=document.createElement('canvas');canvas.width=zh?120:360;canvas.height=zh?360:120;
    const context=canvas.getContext('2d');
    for(const [index,color] of ['#e00000','#00aa00','#0000e0'].entries()){
     context.fillStyle=color;context.fillRect(zh?0:index*120,zh?index*120:0,120,120);
    }
    context.fillStyle='#ffcc00';context.fillRect(zh?6:126,zh?126:6,16,16);
    return canvas.toDataURL();
   },zh);
   const original=Buffer.from(source.split(',')[1],'base64');
   await page.locator('[data-view=settings]').click();
   await page.locator('[data-settings-tab=appearance]').click();
   await page.getByTestId('prototype-theme').selectOption(mode);
   await page.waitForFunction(mode=>document.documentElement.dataset.theme===mode,mode);
   await page.locator('[data-settings-tab=pomodoro]').click();
   const settingsAppearance=await rangeAppearance(page.locator('.legacy-sound-row input[type=range]').first());
   await page.locator('[data-settings-tab=account]').click();
   if(zh)await page.setViewportSize({width:375,height:720});
   const dialog=page.getByRole('dialog',{name:zh?'裁剪头像':'Crop avatar',exact:true});
   const preview=dialog.locator('canvas'), confirm=dialog.locator('footer .primary');
   const select=async (buffer,name='sample.png',mimeType='image/png')=>{
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),
     page.getByRole('button',{name:zh?'上传头像':'Upload',exact:true}).click()]);
    await picker.setFiles({name,mimeType,buffer});
   };
   page.on('filechooser',()=>{});
   const pick=()=>select(original);
   const sample=()=>preview.evaluate(canvas=>Array.from(canvas.getContext('2d').getImageData(96,96,1,1).data));
   const before=await snapshot(page);
   await pick();
   await preview.waitFor();
   await assertCropChrome(page,dialog,zh,engine,'avatar');
   await cropZoomEndpoints(page,engine,dialog.getByRole('slider',{name:zh?'缩放':'Zoom'}),preview,settingsAppearance);
   assert.deepEqual(await sample(),[0,170,0,255]);
   assert.equal(await page.locator('.domain-avatar').getAttribute('src'),previous);
   const box=await preview.boundingBox();
   const center={x:box.x+box.width/2,y:box.y+box.height/2};
   await page.mouse.move(center.x,center.y);await page.mouse.down();
   await page.mouse.move(center.x+(zh?0:110),center.y+(zh?110:0),{steps:5});
   await page.mouse.up();
   await page.waitForFunction(()=>document.querySelector('.avatar-crop-preview').getContext('2d').getImageData(96,96,1,1).data[0]===224);
   await dialog.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
   await dialog.waitFor({state:'detached'});assert.deepEqual(await snapshot(page),before);

   if(!zh){
    const jpeg=await page.evaluate(()=>{
     const canvas=document.createElement('canvas');canvas.width=80;canvas.height=40;
     return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    for(const [buffer,name,type] of [
     [Buffer.from(jpeg,'base64'),'sample.jpg','image/jpeg'],
     [Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'),'sample.gif','image/gif'],
    ]){
     await select(buffer,name,type);await preview.waitFor();
     await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    }
    await select(Buffer.alloc(2*1024*1024+1));
    await dialog.getByRole('alert').getByText(/no larger than 2 MiB/).waitFor();
    await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    assert.deepEqual(await snapshot(page),before);
   }
   await select(original.subarray(0,24));
   await dialog.getByRole('alert').getByText(zh?/无法打开图片/:/Could not open the image/).waitFor();
   assert(await confirm.isDisabled());
   await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(await stored(),previous);

   await pick();await preview.waitFor();
   const slider=dialog.getByRole('slider',{name:zh?'缩放':'Zoom'});
   await slider.press('ArrowRight');assert.equal(await slider.inputValue(),'1.05');
   await preview.focus();
   for(let n=0;n<8;n++)await page.keyboard.press(zh?'ArrowDown':'ArrowRight');
   await page.waitForFunction(()=>document.querySelector('.avatar-crop-preview').getContext('2d').getImageData(96,96,1,1).data[0]===224);
   assert(await dialog.evaluate(el=>{
    const b=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();
    return b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1&&f.bottom<=b.bottom&&el.scrollWidth<=el.clientWidth+1;
   }));
   await page.screenshot({path:path.join(evidence,engine+'-avatar-crop-'+locale+'-'+mode+'.png')});
   assert.equal(await stored(),previous);
   if(!zh){
    await page.evaluate(()=>{
     const add=IDBObjectStore.prototype.add;
     IDBObjectStore.prototype.add=function(...args){
      if(this.name==='ImageResource'){IDBObjectStore.prototype.add=add;throw new DOMException('Synthetic quota failure','QuotaExceededError')}
      return add.apply(this,args);
     };
    });
    await confirm.click();await dialog.getByText(/Could not save the avatar/).waitFor();
    assert.equal(await stored(),previous);
   }
   await confirm.click();await dialog.waitFor({state:'detached'});
   const rendered=await stored();
   assert.notEqual(rendered,previous);
   assertAvatarPng(rendered,original,64);
   const savedPixel=await page.evaluate(async rendered=>{
    const image=new Image();image.src=rendered;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    return Array.from(context.getImageData(32,32,1,1).data);
   },rendered);
   assert.deepEqual(savedPixel,[224,0,0,255]);
   await page.reload();await ready(page);assert.equal(await stored(),rendered);
   await page.waitForFunction(rendered=>[...document.querySelectorAll('.workspace-avatar')].some(el=>el.src===rendered&&el.naturalWidth===64),rendered);

   if(!zh){
    await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
    const archive=await downloadCompatibility(page);
    assert.equal(JSON.parse(archive).localStorage.Portrait,rendered);
    await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:previous});
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Import data',exact:true}).click()]);
    await chooser.setFiles({name:'portrait-backup.json',mimeType:'application/json',buffer:archive});
    const restore=page.locator('.legacy-backup-restore');
    await restore.getByRole('button',{name:'Replace data and import',exact:true}).click();
    await page.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'detached'});
    assert.equal(await stored(),rendered);
   }
  },{locale});
  await run(browser,engine,'avatar crop preserves small source pixels through legacy backups',async({page})=>{
   const key='FocusTodoStandalone.data.Portrait';
   const stored=async()=>(await logicalSettings(page))[key]??null;
   const source=async (width,height)=>page.evaluate(({width,height})=>{
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d');
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
     context.fillStyle='rgb('+(20+x*4)+','+(40+y*4)+',120)';context.fillRect(x,y,1,1);
    }
    return canvas.toDataURL();
   },{width,height});
   const legacy=await source(8,8);
   await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:legacy});
   const decode=rendered=>page.evaluate(async rendered=>{
    const image=new Image();image.src=rendered;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    return {width:canvas.width,height:canvas.height,first:[...context.getImageData(0,0,1,1).data],
     last:[...context.getImageData(canvas.width-1,canvas.height-1,1,1).data]};
   },rendered);
   const visible=(rendered,side)=>page.waitForFunction(({rendered,side})=>
    [...document.querySelectorAll('.workspace-avatar')].some(el=>el.src===rendered&&el.naturalWidth===side&&el.naturalHeight===side),{rendered,side});
   const open=async()=>{await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click()};
   const choose=async (button,payload)=>{
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),button.click()]);
    await picker.setFiles(payload);
   };
   const crop=page.getByRole('dialog',{name:'Crop avatar',exact:true});
   const canvas=crop.locator('canvas');
   page.on('filechooser',()=>{});
   await page.reload();await ready(page);await visible(legacy,8);

   let rendered,original;
   for(const [width,height,side,zoom] of [[40,40,40,false],[40,30,30,false],[40,30,7,true],[5,1,1,true]]){
    const input=await source(width,height);
    original=Buffer.from(input.split(',')[1],'base64');
    const payload={name:'small.png',mimeType:'image/png',buffer:original};
    await open();
    const upload=page.getByRole('button',{name:'Upload',exact:true});
    const previous=await stored();
    await choose(upload,payload);await canvas.waitFor();
    if(width===40&&height===40){
     await crop.getByRole('button',{name:'Cancel',exact:true}).click();await crop.waitFor({state:'detached'});
     assert.equal(await stored(),previous);await visible(previous,8);
     await choose(upload,payload);await canvas.waitFor();
    }
    const slider=crop.getByRole('slider',{name:'Zoom'});
    const bounds=await slider.boundingBox();
    await page.mouse.click(zoom?Math.floor(bounds.x+bounds.width-1):Math.ceil(bounds.x+1),bounds.y+bounds.height/2);
    assert.equal(await slider.inputValue(),zoom?'4':'1');
    if(height===1){
     const bounds=await canvas.boundingBox(),x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
     await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+40);await page.mouse.up();
    }
    assert.equal(await stored(),previous);
    await crop.locator('footer .primary').click();await crop.waitFor({state:'detached'});
    rendered=await stored();assertAvatarPng(rendered,original,side);
    const decoded=await decode(rendered);
    assert.equal(decoded.width,side);assert.equal(decoded.height,side);
    if(!zoom){
     const firstX=(width-side)/2,firstY=(height-side)/2;
     assert.deepEqual(decoded.first,[20+4*firstX,40+4*firstY,120,255]);
     assert.deepEqual(decoded.last,[20+4*(firstX+side-1),40+4*(firstY+side-1),120,255]);
    }else if(height===1)assert.deepEqual(decoded.first,[28,40,120,255]);
    await page.reload();await ready(page);await visible(rendered,side);
   }

   await open();
   const exported=JSON.parse(await downloadCompatibility(page));
   assert.equal(exported.localStorage.Portrait,rendered);
   for(const version of [1,2]){
    const backup=structuredClone(exported);
    if(version===1){
     backup.meta.exportVersion=1;backup.meta.dbVersion=2;
     delete backup.meta.scope;delete backup.indexedDB.TimerSession;
    }
    await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:legacy});
    await choose(page.getByRole('button',{name:'Import data',exact:true}),{
     name:'avatar-v'+version+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))
    });
    const restore=page.locator('.legacy-backup-restore');
    await restore.getByRole('button',{name:'Replace data and import',exact:true}).click();
    await page.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'detached'});
    assert.equal(await stored(),rendered);assertAvatarPng(await stored(),original,1);
    await visible(rendered,1);
   }
  });
  for(const [locale,mode] of [['en','light'],['zh-CN','dark']])await run(browser,engine,'wallpaper crop '+locale+' '+mode,async({page})=>{
   const zh=locale==='zh-CN', prefix='FocusTodoStandalone.data.';
   const fixture=(width,height)=>page.evaluate(({width,height})=>{
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d');
    for(const [i,color] of ['#e00000','#00aa00','#0000e0'].entries()){
     context.fillStyle=color;
     if(width>height)context.fillRect(i*width/3,0,width/3,height);
     else context.fillRect(0,i*height/3,width,height/3);
    }
    if(Math.min(width,height)>=180){
     context.fillStyle='#ffcc00';
     context.fillRect(width>height?200:16,width>height?16:224,16,16);
    }
    return canvas.toDataURL();
   },{width,height});
   const previous=await fixture(24,16);
   const previousRow={dataUrl:previous,thumbnail:previous,originalName:'Previous wallpaper',type:'custom'};
   await seedSettingsFixture(page,prefix,{'lexible-custom-themes':JSON.stringify({custom_previous:previousRow}),'lexible-active-custom-theme':'custom_previous',Theme:'custom_previous',Portrait:previous});
   const state=async()=>{
    const stored=await logicalSettings(page);
    return {library:JSON.parse(stored[prefix+'lexible-custom-themes']||'{}'),active:stored[prefix+'lexible-active-custom-theme']??null,theme:stored[prefix+'Theme']??null,avatar:stored[prefix+'Portrait']??null};
   };
   await page.reload();await ready(page);
   const open=async()=>{await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=appearance]').click()};
   await open();
   await page.getByTestId('prototype-theme').selectOption(mode);
   // The effective theme can already be light while the explicit choice is still saving.
   await page.waitForFunction(({mode,prefix})=>document.documentElement.dataset.theme===mode&&
    localStorage.getItem(prefix+'DarkMode')===String(mode==='dark'),{mode,prefix});
   await page.locator('[data-settings-tab=pomodoro]').click();
   const settingsAppearance=await rangeAppearance(page.locator('.legacy-sound-row input[type=range]').first());
   await page.locator('[data-settings-tab=appearance]').click();
   await page.setViewportSize({width:375,height:720});
   const dialog=page.getByRole('dialog',{name:zh?'裁剪背景':'Crop background',exact:true});
   const preview=dialog.locator('canvas'),confirm=dialog.locator('footer .primary');
   const cancel=async()=>{
    await dialog.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
    await dialog.waitFor({state:'detached'});
   };
   const select=async (buffer,name='landscape.png')=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.locator('.legacy-upload').click()]);
    await chooser.setFiles({name,mimeType:'image/png',buffer});
   };
   const original=Buffer.from((await fixture(zh?180:540,zh?540:180)).split(',')[1],'base64');
   page.on('filechooser',()=>{});
   const before=await snapshot(page);
   await select(original);await preview.waitFor();
   const pixel=()=>preview.evaluate(canvas=>[...canvas.getContext('2d').getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data]);
   assert.deepEqual(await pixel(),[0,170,0,255]);
   await assertCropChrome(page,dialog,zh,engine,'background');
   await cropZoomEndpoints(page,engine,dialog.getByRole('slider',{name:zh?'缩放':'Zoom'}),preview,settingsAppearance);
   const bounds=await preview.boundingBox();
   const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
   await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+(zh?0:130),y+(zh?170:0),{steps:5});await page.mouse.up();
   assert.deepEqual(await pixel(),[224,0,0,255]);
   await cancel();assert.deepEqual(await snapshot(page),before);
   await select(Buffer.from('broken'));
   await dialog.getByRole('alert').waitFor();assert(await confirm.isDisabled());await cancel();
   assert.deepEqual(await snapshot(page),before);

   // A valid private PNG chunk brings the untouched source close to the existing library budget.
   const padded=(png,length)=>{
    const chunk=Buffer.alloc(length-png.length);
    chunk.writeUInt32BE(chunk.length-12);chunk.write('teST',4,'ascii');
    chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
    return Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
   };
   const retained=zh?original:padded(original,Math.floor(2*1024*1024*3/4)-36*1024);
   await select(retained);await preview.waitFor();
   const zoom=dialog.getByRole('slider',{name:zh?'缩放':'Zoom'});
   await zoom.press('ArrowRight');assert.equal(await zoom.inputValue(),'1.05');
   await preview.focus();
   for(let n=0;n<9;n++)await page.keyboard.press(zh?'ArrowDown':'ArrowRight');
   assert.deepEqual(await pixel(),[224,0,0,255]);
   assert(await dialog.evaluate(el=>{
    const b=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect();
    return b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1&&footer.bottom<=b.bottom&&el.scrollWidth<=el.clientWidth+1;
   }));
   await page.screenshot({path:path.join(evidence,engine+'-wallpaper-crop-'+locale+'-'+mode+'.png')});
   if(!zh){
    await page.evaluate(()=>{
     const add=IDBObjectStore.prototype.add;
     IDBObjectStore.prototype.add=function(...args){
      if(this.name==='ImageResource'){IDBObjectStore.prototype.add=add;throw new DOMException('Synthetic quota failure','QuotaExceededError')}
      return add.apply(this,args);
     };
    });
    await confirm.click();await dialog.getByText(/Could not save the background/).waitFor();
    assert.deepEqual(await snapshot(page),before);
   }
   await confirm.click();await dialog.waitFor({state:'detached'});
   const saved=await state(),row=saved.library[saved.active];
   assert.notEqual(saved.active,'custom_previous');assert.equal(saved.active,saved.theme);
   assert.deepEqual(saved.library.custom_previous,previousRow);assert.equal(saved.avatar,previous);
   assert.deepEqual(Buffer.from(row.originalDataUrl.split(',')[1],'base64'),retained);
   const dimensions=data=>page.evaluate(async src=>{
    const image=new Image();image.src=src;await image.decode();
    return [image.naturalWidth,image.naturalHeight];
   },data);
   assert.deepEqual(await dimensions(row.dataUrl),zh?[171,123]:[238,171]);
   const savedCenter=await page.evaluate(async src=>{
    const image=new Image();image.src=src;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    return [...context.getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data];
   },row.dataUrl);
   assert(savedCenter[0]>200&&savedCenter[1]<20&&savedCenter[2]<20,JSON.stringify(savedCenter));
   await page.reload();await ready(page);assert.deepEqual(await state(),saved);
   await page.getByTestId('timer-floating').hover();
   await page.locator('.legacy-timer-float-expand').click();
   const timer=page.locator('.domain-full-timer');
   await timer.waitFor();
   const background=await timer.evaluate(el=>({image:el.style.backgroundImage,size:getComputedStyle(el).backgroundSize}));
   assert(background.image.includes(row.dataUrl));assert.equal(background.size,'cover');
   await timer.locator('.legacy-timer-close').click();await timer.waitFor({state:'detached'});
   await open();await page.getByRole('button',{name:'Previous wallpaper',exact:true}).click();
   await waitLogicalSetting(page,prefix+'Theme','custom_previous');
   if(!zh){
    const remaining=await snapshot(page);
    await select(retained,'over-budget.png');await preview.waitFor();
    await confirm.click();await dialog.getByText(/Could not save the background/).waitFor();await cancel();
    assert.deepEqual(await snapshot(page),remaining);
   }else{
    const small=Buffer.from((await fixture(12,5)).split(',')[1],'base64');
    await select(small,'small.png');await preview.waitFor();await confirm.click();await dialog.waitFor({state:'detached'});
    const current=await state(),newRow=current.library[current.active];
    assert.deepEqual(await dimensions(newRow.dataUrl),[6,5]);assert.deepEqual(await dimensions(newRow.thumbnail),[6,5]);
    assert.deepEqual(Buffer.from(newRow.originalDataUrl.split(',')[1],'base64'),small);
    await select(small,'small-max.png');await preview.waitFor();
    const bounds=await zoom.boundingBox();
    await page.mouse.click(Math.floor(bounds.x+bounds.width-1),bounds.y+bounds.height/2);
    assert.equal(await zoom.inputValue(),'4');
    await confirm.click();await dialog.waitFor({state:'detached'});
    const max=await state(),maxRow=max.library[max.active];
    assert.deepEqual(await dimensions(maxRow.dataUrl),[1,1]);
    assert.deepEqual(await dimensions(maxRow.thumbnail),[1,1]);
    assert.deepEqual(Buffer.from(maxRow.originalDataUrl.split(',')[1],'base64'),small);
   }
   if(!zh){
    await page.locator('[data-settings-tab=account]').click();
    const buffer=await downloadCompatibility(page),backup=JSON.parse(buffer);
    const expected=Object.fromEntries(Object.entries(saved.library).map(([id,row])=>{
     const {originalDataUrl,crop,...portable}=row;
     return [id,{...portable,type:'custom'}];
    }));
    assert.deepEqual(JSON.parse(backup.localStorage['lexible-custom-themes']),expected);
    await seedSettingsFixture(page,prefix,{'lexible-custom-themes':JSON.stringify({custom_previous:previousRow})});
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Import data',exact:true}).click()]);
    await chooser.setFiles({name:'wallpaper-backup.json',mimeType:'application/json',buffer});
    const restore=page.locator('.legacy-backup-restore');
    await restore.getByRole('button',{name:'Replace data and import',exact:true}).click();
    await page.locator('.legacy-task-delete .primary').click();await restore.waitFor({state:'detached'});
    assert.deepEqual((await state()).library,expected);
    assert.equal((await state()).avatar,previous);
   }
  },{locale});
  await run(browser,engine,'migration storage check measures scoped images and handles missing estimates',async({page})=>{
   await add(page,'Keep this preflight task');
   await page.locator('[data-view=settings]').click();
   const title='Migration storage check · Local image integrity', dialog=page.getByRole('dialog',{name:title});
   const open=page.getByRole('button',{name:title,exact:true});
   const measured=dialog.getByRole('table',{name:/^(Local image data|Browser storage estimate for this origin)$/});
   const row=(label,value)=>measured.getByRole('row',{name:new RegExp('^'+label+' ')}).getByRole('cell',{name:value,exact:true}).waitFor();
   const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
   const imageBytes=Buffer.byteLength(image);
   await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:image,'lexible-custom-themes':JSON.stringify({custom_preflight:{dataUrl:image,thumbnail:image},__bing_daily__:{dataUrl:image}}),UnrelatedImage:image});
   const search=page.getByRole('searchbox',{name:'Search settings'});
   const appearance=page.getByRole('button',{name:'Appearance',exact:true});
   const estimates=await page.evaluateHandle(()=>{
    const prototype=Object.getPrototypeOf(navigator.storage);
    const original=Object.getOwnPropertyDescriptor(prototype,'estimate');
    return mode=>{
     // WebKit can recreate the navigator.storage wrapper after collection.
     if(mode==='native'){
      if(original)Object.defineProperty(prototype,'estimate',original);
      else delete prototype.estimate;
      return;
     }
     Object.defineProperty(prototype,'estimate',{configurable:true,value:
      mode==='unavailable'?undefined:async()=>{
       if(mode==='failed')throw new Error('Synthetic failure');
       if(mode==='partial')return {usage:700};
       if(mode==='exceeded')return {usage:900,quota:800};
       return {usage:700,quota:800};
      }
     });
    };
   });
   let downloads=0;page.on('download',()=>downloads++);
   const verify=async (mode,checks)=>{
    await estimates.evaluate((estimate,mode)=>estimate(mode),mode);
    const before=await snapshot(page);
    await open.click();
    await checks();
    await dialog.getByText(/Disk free space is unknown/).waitFor();
    await dialog.getByText(/Save a backup from the old version and close old tabs/).waitFor();
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(await snapshot(page),before);
   };
   for(const theme of ['light','dark']){
    await page.setViewportSize({width:1280,height:900});
    await appearance.click();
    await page.getByTestId('prototype-theme').selectOption(theme);
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await search.fill(title);
    await page.getByRole('region',{name:'Search results'}).getByRole('button',{name:title,exact:true}).click();
    await page.setViewportSize({width:375,height:720});
    await verify('low',async()=>{
     await row('Avatar',imageBytes+' B');
     await row('Wallpapers and thumbnails',3*imageBytes+' B');
     await row('Usage','700 B');await row('Quota','800 B');await row('Estimated remaining','100 B');
     await dialog.getByRole('alert').getByText(/remaining quota is below the measured image data size/).waitFor();
     assert(await dialog.evaluate(el=>{
      const box=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect();
      const content=el.querySelector('.migration-storage-scroll');
      return box.left>=0&&box.right<=innerWidth+1&&box.top>=0&&box.bottom<=innerHeight+1&&
       footer.bottom<=box.bottom&&content.scrollWidth<=content.clientWidth+1;
     }));
     await page.screenshot({path:path.join(evidence,engine+'-storage-preflight-'+theme+'.png')});
    });
   }
   await verify('native',async()=>{
    await dialog.getByText('Reading browser storage estimate…',{exact:true}).waitFor({state:'hidden'});
    const usage=dialog.getByRole('row',{name:/^Usage /}).getByRole('cell');
    const quota=dialog.getByRole('row',{name:/^Quota /}).getByRole('cell');
    assert.match(await usage.textContent(),/^\d.* (?:B|kB|MB|GB)$/);
    assert.match(await quota.textContent(),/^\d.* (?:B|kB|MB|GB)$/);
   });
   await verify('unavailable',async()=>{
    await row('Avatar',imageBytes+' B');await row('Estimated remaining','Unknown');
    await dialog.getByRole('status').getByText(/Storage estimates are unavailable/).waitFor();
   });
   await verify('failed',async()=>{
    await row('Usage','Unknown');await dialog.getByRole('status').getByText(/Could not read the browser storage estimate/).waitFor();
   });
   await seedSettingsFixture(page,'FocusTodoStandalone.data.',{Portrait:null,'lexible-custom-themes':'{'});
   await verify('partial',async()=>{
    await row('Avatar','0 B');await row('Wallpapers and thumbnails','Unknown');
    await row('Usage','700 B');await row('Quota','Unknown');await row('Estimated remaining','Unknown');
    await dialog.getByRole('status').getByText(/incomplete storage estimate/).waitFor();
    assert.equal(await dialog.getByRole('alert').count(),0);
   });
   await verify('exceeded',async()=>{
    await row('Estimated remaining','0 B');
    await dialog.getByRole('alert').getByText(/no remaining quota/).waitFor();
   });
   assert.equal(downloads,0);
  });
  await run(browser,engine,'full V3 backup downloads and checks in an isolated profile',async({page})=>{
   const prefix='FocusTodoStandalone.data.';
   const fixture=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=4;c.height=3;
    const ctx=c.getContext('2d');ctx.fillStyle='red';ctx.fillRect(0,0,4,3);
    return {original:c.toDataURL(),crop:c.toDataURL('image/jpeg'),thumb:c.toDataURL('image/webp')};
   });
   await seedSettingsFixture(page,prefix,{Portrait:fixture.original,Theme:'custom_test','lexible-active-custom-theme':'custom_test','lexible-custom-themes':JSON.stringify({custom_test:{dataUrl:fixture.crop,thumbnail:fixture.thumb,originalDataUrl:fixture.original}})});
   await page.reload();await ready(page);await add(page,'Synthetic v3 task');
   await page.waitForFunction(key=>!!localStorage.getItem(key),prefix+'FocusTodo.forestState');
   const openAccount=async p=>{await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click()};
   await openAccount(page);
   await page.setViewportSize({width:375,height:720});
   const before=await snapshot(page);
   const exportTitle='Download full V3 backup';
   await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:exportTitle,exact:true}).click();
   const exporter=page.getByRole('dialog',{name:exportTitle,exact:true});
   assert.equal(await exporter.locator('input[type=password]').count(),0);
   const download=async()=>{

    const [result]=await Promise.all([page.waitForEvent('download'),exporter.getByRole('button',{name:'Download backup'}).click()]);
    assert.match(result.suggestedFilename(),/\.ftbackup$/);
    return fs.readFileSync(await result.path());
   };
   await page.screenshot({path:path.join(evidence,engine+'-v3-export-light-375.png')});
   const compression=exporter.getByRole('checkbox',{name:'Compress records (smaller file)'});
   assert(await compression.isChecked());
   assert.equal(await compression.evaluate(el=>getComputedStyle(el).appearance),'none');
   await compression.uncheck();
   const archive=await download();
   assert.equal(archive.subarray(0,8).toString(),'FTBACKUP');
   assert.equal(archive[8],3);assert.equal(archive[9],3);
   await exporter.getByRole('button',{name:'Close',exact:true}).click();await exporter.waitFor({state:'detached'});
   assert.deepEqual(await snapshot(page),before);

   // Hold a real finished file at the worker response boundary during close.
   await installV3ExportProbe(page);
   await page.evaluate(()=>{window.v3ExportProbe.hold=true});
   await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:exportTitle,exact:true}).click();
   let closedDownloads=0;
   page.on('download',()=>closedDownloads++);

   await exporter.getByRole('button',{name:'Download backup'}).click();
   await page.waitForFunction(()=>window.v3ExportProbe.held.length===1);
   await page.keyboard.press('Escape');
   await page.evaluate(()=>window.v3ExportProbe.held.shift()());
   await exporter.waitFor({state:'detached'});
   assert.equal(closedDownloads,0);
   assert.deepEqual(await snapshot(page),before);

   const payload=await readV3Archive(archive);
   assert.equal(payload.indexedDB.Task.length,1);assert.equal(payload.indexedDB.Task[0].name,'Synthetic v3 task');
   assert.equal(payload.localStorage.Portrait,fixture.original);
   assert.equal(payload.localStorage['FocusTodo.forestState'],before.settings[prefix+'FocusTodo.forestState']);
   assert.deepEqual(JSON.parse(payload.localStorage['lexible-custom-themes']).custom_test,
    {dataUrl:fixture.crop,thumbnail:fixture.thumb,originalDataUrl:fixture.original});
   assert(!('cookie.JSESSIONID' in payload.localStorage));

   const fresh=await contextFor(browser,origin,{locale:'en',colorScheme:'dark',viewport:{width:375,height:720}});
   try{
    const p=fresh.page;
    await p.goto(url);await ready(p);await openAccount(p);
    const near=await snapshot(p);
    const title='Inspect V3 backup';
    await p.getByRole('button',{name:title,exact:true}).click();
    const dialog=p.getByRole('dialog',{name:title,exact:true});
    const summary=dialog.getByRole('region',{name:'Backup summary'});
    const file=dialog.getByLabel('V3 file',{exact:true});
    p.on('filechooser',()=>{});
    const pick=async source=>{
     const [chooser]=await Promise.all([p.waitForEvent('filechooser'),dialog.getByRole('button',{name:'Choose V3 file'}).click()]);
     await chooser.setFiles(Buffer.isBuffer(source)?{name:'synthetic.ftbackup',mimeType:'application/octet-stream',buffer:source}:source);
    };
    const check=()=>dialog.getByRole('button',{name:'Inspect file'}).click();
    const prototype=Buffer.from(archive);prototype[9]=1;
    await pick(prototype);await check();
    await dialog.getByRole('alert').getByText(/unsupported V3 format/).waitFor();assert.equal(await summary.count(),0);
    const modified=Buffer.from(archive);modified[modified.length-1]^=1;
    await pick(modified);await check();
    await dialog.getByRole('alert').getByText(/Checksum mismatch/).waitFor();assert.equal(await summary.count(),0);
    await pick(archive.subarray(0,35));await check();
    await dialog.getByRole('alert').getByText(/truncated/).waitFor();assert.equal(await summary.count(),0);
    const oversized=path.join(evidence,engine+'-v3-over-limit.ftbackup');
    try{
     fs.closeSync(fs.openSync(oversized,'w'));fs.truncateSync(oversized,32*1024*1024+1);
     await pick(oversized);
     await dialog.getByRole('alert').getByText(/32 MiB/).waitFor();
     assert(await dialog.getByRole('button',{name:'Inspect file'}).isDisabled());
    }finally{if(fs.existsSync(oversized))fs.unlinkSync(oversized)}
    await pick(archive);await check();
    await summary.getByRole('row',{name:'Tasks 1'}).waitFor();
    await summary.getByRole('row',{name:'Image entries 4'}).waitFor();
    await dialog.getByRole('button',{name:'Replace data and restore V3',exact:true}).waitFor();
    assert.deepEqual(await snapshot(p),near,'Checking makes no writes');
    assert(!(await summary.innerText()).includes('Synthetic v3 task'));
    await file.evaluate(el=>el.dispatchEvent(new Event('cancel',{bubbles:true})));
    await summary.waitFor();
    assert(await dialog.evaluate(el=>{
     const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1;
    }));
    await p.screenshot({path:path.join(evidence,engine+'-v3-inspect-dark-375.png')});
    await dialog.getByRole('button',{name:'Close',exact:true}).click();await dialog.waitFor({state:'detached'});
    assert.deepEqual(await snapshot(p),near);
    // Restore the actual uncompressed download after the read-only checks.
    await p.getByRole('button',{name:title,exact:true}).click();
    await pick(archive);await check();
    await summary.getByRole('row',{name:'Tasks 1'}).waitFor();
    const [safety]=await Promise.all([p.waitForEvent('download'),dialog.getByRole('button',{name:'Replace data and restore V3',exact:true}).click()]);
    assert.equal(fs.readFileSync(await safety.path())[9],3);
    await p.locator('.legacy-task-delete button.primary').click();
    await dialog.waitFor({state:'detached'});await p.reload();await ready(p);
    assert.equal((await store(p,'Task'))[0].name,'Synthetic v3 task');
    const stored=await logicalSettings(p),restored={portrait:stored[prefix+'Portrait'],themes:JSON.parse(stored[prefix+'lexible-custom-themes'])};
    assert.equal(restored.portrait,fixture.original);
    assert.deepEqual(restored.themes.custom_test,{dataUrl:fixture.crop,thumbnail:fixture.thumb,originalDataUrl:fixture.original});
    assert.deepEqual(fresh.external,[]);assert.deepEqual(fresh.errors,[]);
   }finally{await fresh.context.close()}
  });
  await run(browser,engine,'V3 export gzip unavailable falls back explicitly',async({page,context})=>{
   await context.addInitScript(()=>{window.Worker=undefined;window.CompressionStream=undefined});
   await page.reload();await ready(page);
   await page.waitForFunction(()=>!!localStorage.getItem('FocusTodoStandalone.data.FocusTodo.forestState'));
   await page.locator('[data-view=settings]').click();await page.locator('[data-settings-tab=account]').click();
   const before=await snapshot(page);
   const title='Download full V3 backup';
   await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:title,exact:true}).click();
   const dialog=page.getByRole('dialog',{name:title,exact:true});
   assert(await dialog.getByRole('checkbox',{name:'Compress records (smaller file)'}).isChecked());
   const [file]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:'Download backup'}).click()]);
   const bytes=fs.readFileSync(await file.path());
   assert.equal(bytes[9],3);
   for(let offset=10;offset<bytes.length-32;offset+=44+bytes.readUInt32BE(offset+4))assert.equal(bytes[offset+1],0);
   await dialog.getByText('Gzip is unavailable in this browser. The backup contains uncompressed records.').waitFor();
   await dialog.getByRole('button',{name:'Close',exact:true}).click();await dialog.waitFor({state:'detached'});
   await page.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
   const inspect=page.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
   await inspect.getByLabel('V3 file',{exact:true}).setInputFiles({name:'fallback.ftbackup',mimeType:'application/octet-stream',buffer:bytes});
   await inspect.getByRole('button',{name:'Inspect file'}).click();
   await inspect.getByRole('region',{name:'Backup summary'}).waitFor();
   await inspect.getByRole('button',{name:'Close',exact:true}).click();await inspect.waitFor({state:'detached'});
   assert.deepEqual(await snapshot(page),before);
  });
  for(const [locale,colorScheme,width] of [['en','light',1280],['zh-CN','dark',375]]){
   await run(browser,engine,'V3 explicit backup save confirmation '+locale,async({page,context})=>{
    const zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
    const label=t('Download full V3 backup','下载完整 V3 备份');
    const openAccount=async p=>{
     await p.locator('[data-view=settings]').click();
     await p.locator('[data-settings-tab=account]').click();
    };
    const status=p=>p.locator('.legacy-backup-save-status');
    const none=t('No confirmation yet','还没有确认记录');
    const savedRecord=async()=>{
     const {dbs}=await snapshot(page);
     const rows=Object.values(dbs).flat().find(([name])=>name==='LocalMeta')[1];
     return rows.find(row=>row.id==='confirmed-backup-save');
    };
    await add(page,'Synthetic backup confirmation task');
    await openAccount(page);
    await status(page).getByText(none,{exact:false}).waitFor();
    const dialog=page.getByRole('dialog',{name:label,exact:true});
    const generate=dialog.getByRole('button',{name:t('Download backup','下载备份'),exact:true});
    const confirm=dialog.getByRole('button',{name:t('I saved it','我已保存'),exact:true});
    const open=async()=>{await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:label,exact:true}).click()};
    const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'})};
    const download=async()=>{
     const [result]=await Promise.all([page.waitForEvent('download'),generate.click()]);
     return fs.readFileSync(await result.path());
    };
    await installV3ExportProbe(page);
    await open();
    assert.equal(await confirm.count(),0);
    await page.evaluate(()=>{window.v3ExportProbe.hold=true});
    await generate.click();
    await page.waitForFunction(()=>window.v3ExportProbe.held.length===1);
    await dialog.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
    await page.evaluate(()=>{window.v3ExportProbe.hold=false;window.v3ExportProbe.held.shift()()});
    assert.equal(await confirm.count(),0);
    await page.evaluate(()=>{
     const click=HTMLAnchorElement.prototype.click;
     HTMLAnchorElement.prototype.click=function(){
      if(this.download.endsWith('.ftbackup')){
       HTMLAnchorElement.prototype.click=click;throw Error('Synthetic download failure');
      }
      return click.call(this);
     };
    });
    await generate.click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await confirm.count(),0);
    await download();await confirm.waitFor();await close();
    await status(page).getByText(none,{exact:false}).waitFor();

    const peer=await context.newPage();
    try{
     await peer.goto(url);await ready(peer);await openAccount(peer);
     await status(peer).getByText(none,{exact:false}).waitFor();
     await open();await download();await confirm.waitFor();
     await status(peer).getByText(none,{exact:false}).waitFor();
     const confirmBounds=await confirm.boundingBox();
     assert(confirmBounds&&confirmBounds.x>=0&&confirmBounds.x+confirmBounds.width<=width&&confirmBounds.y>=0&&confirmBounds.y+confirmBounds.height<=page.viewportSize().height,
      'Save confirmation is reachable within the viewport');
     await page.screenshot({path:path.join(evidence,engine+'-v3-save-confirmation-'+locale+'.png')});
     await page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(value,...args){
       const request=put.call(this,value,...args);
       if(this.name==='LocalMeta'&&value.id==='confirmed-backup-save'){
        IDBObjectStore.prototype.put=put;request.addEventListener('success',()=>this.transaction.abort(),{once:true});
       }
       return request;
      };
     });
     await confirm.click();
     await dialog.getByRole('alert').getByText(t('Could not record this save confirmation. Try again.','无法记录这次保存确认，请重试。')).waitFor();
     await status(peer).getByText(none,{exact:false}).waitFor();
     assert.equal(await savedRecord(),undefined);
     await confirm.press('Enter');
     await dialog.getByRole('status').getByText(t('Your save confirmation was recorded.','已记录你的保存确认。')).waitFor();
     const peerTime=status(peer).locator('time');
     await peerTime.waitFor();
     const first=await peerTime.getAttribute('datetime');
     assert.match(first,/^\d{4}-\d{2}-\d{2}T/);
     assert.match(await status(peer).innerText(),/V3/);
     const archive=await download();await close();
     const archiveData=await readV3Archive(archive);
     assert(!JSON.stringify(archiveData).includes('confirmed-backup-save'));
     assert.equal(await status(page).locator('time').getAttribute('datetime'),first);
     await page.reload();await ready(page);await openAccount(page);
     assert.equal(await status(page).locator('time').getAttribute('datetime'),first);
     const latest=new Date(Date.parse(first)+60000);
     await page.clock.setFixedTime(latest);
     await open();await download();await confirm.click();
     await dialog.getByRole('status').getByText(t('Your save confirmation was recorded.','已记录你的保存确认。')).waitFor();
     await status(peer).locator('time[datetime="'+latest.toISOString()+'"]').waitFor();
     await close();
     assert.equal((await savedRecord()).confirmedAt,+latest);
     await status(page).scrollIntoViewIfNeeded();
     assert(await status(page).evaluate(el=>{
      const bounds=el.getBoundingClientRect(),content=el.closest('.legacy-settings-content');
      const clip=content.getBoundingClientRect();
      const search=content.parentElement.querySelector('input[type=search]').getBoundingClientRect();
      return bounds.width>=140&&bounds.left>=clip.left&&bounds.right<=clip.right&&bounds.top>=clip.top&&bounds.bottom<=clip.bottom&&(search.right<=clip.left||search.bottom<=clip.top);
     }));
     await page.screenshot({path:path.join(evidence,engine+'-v3-save-status-'+locale+'.png')});

     // A legacy archive can carry an arbitrary setting or extra table, but not a local receipt.
     const legacy=JSON.parse(await downloadCompatibility(page));
     legacy.localStorage['confirmed-backup-save']=JSON.stringify({confirmedAt:0,version:3});
     legacy.indexedDB.LocalMeta=[{id:'confirmed-backup-save',confirmedAt:0,version:3}];
     await page.getByLabel(t('Import data','导入数据'),{exact:true}).setInputFiles({
      name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(legacy)),
     });
     const importDialog=page.locator('.legacy-backup-restore');
     await importDialog.locator('footer button.primary').click();
     await page.locator('.legacy-task-delete button.primary').click();
     await importDialog.waitFor({state:'detached'});
     assert.equal(await status(page).locator('time').getAttribute('datetime'),latest.toISOString());
    }finally{await peer.close()}
   },{locale,colorScheme,viewport:{width,height:width===375?720:900}});
  }
  await run(browser,engine,'historical backup check validates V1 and V2 without restoring',async({page})=>{
   // Keep interception enabled for this page instead of toggling Firefox's
   // file chooser subscription between successive button activations.
   page.on('filechooser',()=>{});
   await add(page,'Keep the current task');
   await page.locator('[data-view=settings]').click();
   const minutes=page.getByLabel('Pomodoro length (minutes)',{exact:true});
   await minutes.selectOption('30');
   await page.waitForFunction(()=>localStorage.getItem('FocusTodoStandalone.data.WorkInterval')==='1800');
   await page.getByRole('button',{name:'Appearance',exact:true}).click();
   await page.getByTestId('prototype-theme').selectOption('light');
   await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
   await waitLogicalSetting(page,'FocusTodoStandalone.data.DarkMode','false');
   await waitForestReady(page,'FocusTodoStandalone.data.');
   const title='Check historical backup', search=page.getByRole('searchbox',{name:'Search settings'});
   await search.fill(title);
   await page.getByRole('region',{name:'Search results'}).getByRole('button',{name:title,exact:true}).click();
   await page.setViewportSize({width:375,height:720});
   const open=page.getByRole('button',{name:title,exact:true}), dialog=page.getByRole('dialog',{name:title});
   const choose=dialog.getByRole('button',{name:'Choose backup file'});
   const close=dialog.getByRole('button',{name:'Close',exact:true});
   const input=dialog.getByLabel(title,{exact:true});
   const pick=async files=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),choose.press('Enter')]);
    const openedInput=chooser.element();
    assert(await openedInput.evaluate(el=>el.matches('.historical-backup-check input[type=file]')));
    await chooser.setFiles(files);
   };
   const summary=dialog.getByRole('region',{name:'Backup summary'});
   const row=(label,value)=>summary.getByRole('row',{name:new RegExp('^'+label+' ')}).getByRole('cell',{name:value,exact:true}).waitFor();
   const image=async theme=>{
    assert(await dialog.evaluate(el=>{
     const b=el.getBoundingClientRect(),actions=el.querySelector('footer').getBoundingClientRect();
     return b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth+1&&
      actions.bottom<=b.bottom&&el.querySelector('.historical-backup-scroll').scrollLeft===0;
    }));
    await page.screenshot({path:path.join(evidence,engine+'-historical-backup-'+theme+'.png')});
   };
   const exportDate='2026-11-04T07:08:09.000Z';
   const backup={meta:{app:'FocusTodo',exportVersion:1,dbVersion:2,exportDate},
    indexedDB:{Project:[],Task:[{id:'old-task',name:'Hidden file contents',state:-1}],Subtask:[],Pomodoro:[],Schedule:[],Group:[],GroupUser:[],Message:[]},
    localStorage:{WorkInterval:'600'}};
   const v1={name:'history.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))};
   const v2={name:'history.json.gz',mimeType:'application/gzip',buffer:gzipSync(JSON.stringify({
    ...backup,meta:{...backup.meta,exportVersion:2,dbVersion:3,exportDate:'2026-02-31T00:00:00.000Z'},
    indexedDB:{...backup.indexedDB,Task:[],TimerSession:[]}
   }))};
   let downloads=0;page.on('download',()=>downloads++);
   const beforeLight=await snapshot(page);
   await open.click();
   await pick(v1);
   await summary.getByText('V1 · JSON',{exact:true}).waitFor();
   assert.equal(await summary.locator('time').getAttribute('datetime'),exportDate);
   await row('Tasks','1');await row('Timer sessions','Unknown');
   await summary.getByText(/Legacy format.*cannot be verified/).waitFor();
   assert(!(await dialog.innerText()).includes('Hidden file contents'));
   assert.equal(await dialog.getByRole('button',{name:/restore|import|replace/i}).count(),0);
   await image('light');
   // Exercise the DOM cancellation contract without opening an OS picker.
   assert.equal(await input.inputValue(),'');
   const beforeCancel=await summary.innerText();
   await input.evaluate(element=>element.dispatchEvent(new Event('cancel',{bubbles:true})));
   assert.equal(await summary.innerText(),beforeCancel);
   await pick({name:'broken.json',mimeType:'application/json',buffer:Buffer.from('{')});
   await dialog.getByRole('alert').getByText(/Could not read or validate/).waitFor();
   assert.equal(await summary.count(),0);
   const oversized=path.join(evidence,engine+'-over-limit.json');
   try{
    fs.closeSync(fs.openSync(oversized,'w'));
    fs.truncateSync(oversized,128000001);
    await page.evaluate(()=>{
     const read=File.prototype.arrayBuffer;
     window.oversizeReads=0;
     File.prototype.arrayBuffer=function(){
      if(this.size>128000000){window.oversizeReads++;throw Error('Oversized file must not be read')}
      return read.call(this);
     };
    });
    await pick(oversized);
    await dialog.getByRole('alert').getByText(/exceeds the 128 MB size limit/).waitFor();
    assert.equal(await page.evaluate(()=>window.oversizeReads),0);
   }finally{if(fs.existsSync(oversized))fs.unlinkSync(oversized)}
   await close.click();await dialog.waitFor({state:'detached'});
   assert.deepEqual(await snapshot(page),beforeLight);

   await page.setViewportSize({width:1280,height:900});
   await page.getByRole('button',{name:'Appearance',exact:true}).click();
   await page.getByTestId('prototype-theme').selectOption('dark');
   await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
   await waitLogicalSetting(page,'FocusTodoStandalone.data.DarkMode','true');
   await page.locator('[data-settings-tab=account]').click();
   await page.setViewportSize({width:375,height:720});
   const beforeDark=await snapshot(page);
   await open.click();
   assert.equal(await summary.count(),0);
   await pick(v2);
   await summary.getByText('V2 · Gzip',{exact:true}).waitFor();
   await summary.getByText(/Export time recorded in the backup: Unknown/).waitFor();
   await row('Timer sessions','0');await row('Tasks','0');
   await image('dark');
   await close.click();await dialog.waitFor({state:'detached'});
   assert.deepEqual(await snapshot(page),beforeDark);
   assert.equal(downloads,0);
  },{fixedTime:'2026-12-22T10:00:00+08:00'});
  await run(browser,engine,'all settings/profile/theme/export/import/cancel paths operate and backup confirmation protects current data',async({page})=>{
   await add(page,'Backup original');await page.locator('[data-view="settings"]').click();const minutes=page.getByLabel('Pomodoro length (minutes)',{exact:true});await minutes.selectOption('30');await page.waitForFunction(()=>localStorage.getItem('FocusTodoStandalone.data.WorkInterval')==='1800');
   await page.getByRole('button',{name:'Appearance',exact:true}).click();await page.getByRole('button',{name:'Ocean',exact:true}).click();await waitLogicalSetting(page,'FocusTodoStandalone.data.Theme','Ocean');
   await page.getByRole('button',{name:'Profile',exact:true}).click();await page.getByTestId('settings-page').getByLabel('Name',{exact:true}).fill('Review user');await page.getByTestId('settings-page').getByLabel('Name',{exact:true}).press('Tab');await page.waitForFunction(()=>localStorage.getItem('FocusTodoStandalone.data.cookie.NAME')===btoa('Review user'));
   const buffer=await downloadCompatibility(page),backup=JSON.parse(buffer);
   assert.equal(backup.indexedDB.Task.length,1);assert.equal(backup.localStorage.WorkInterval,'1800');assert.equal(backup.localStorage.Theme,'Ocean');
   await add(page,'Keep on cancel');await page.locator('[data-view="settings"]').click();await page.locator('[data-settings-tab=account]').click();const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import data',exact:true}).click();await(await choosing).setFiles({name:'generated.json',mimeType:'application/json',buffer});const modal=page.locator('.legacy-backup-restore');await modal.locator('.legacy-backup-analysis').waitFor();assert.equal((await store(page,'Task')).length,2,'Inspection itself must not replace data');await modal.getByRole('button',{name:'Replace data and import',exact:true}).click();await page.locator('.legacy-task-delete button:not(.primary)').click();await modal.getByRole('button',{name:'Replace data and import',exact:true}).waitFor({state:'visible'});assert.equal(await page.getByTestId('settings-page').isVisible(),true);assert.equal(await modal.isVisible(),true);assert.equal((await store(page,'Task')).length,2);
   await modal.getByRole('button',{name:'Replace data and import',exact:true}).click();await page.locator('.legacy-task-delete button.primary').click();await modal.waitFor({state:'hidden'});assert.equal((await store(page,'Task')).length,1);assert.equal((await store(page,'Task'))[0].name,'Backup original');assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodoStandalone.data.WorkInterval')),'1800');assert.equal((await logicalSettings(page))['FocusTodoStandalone.data.Theme'],'Ocean');
  });
  await run(browser,engine,'reminder read keys and latest-only update read behavior',async({page})=>{
   const due=new Date('2026-11-01T10:00:00+08:00');
   await page.clock.install({time:new Date('2026-11-01T09:58:00+08:00')});
   // Start the reminder service with the simulated timer functions already installed.
   await page.reload();await ready(page);
   await add(page,'Reminder sample');
   await page.getByRole('button',{name:'Reminder sample',exact:true}).click();
   const field=page.locator('.workspace-details details').filter({has:page.locator('summary').getByText('Reminder',{exact:true})});
   await field.locator('summary').click();
   const picker=page.locator('.workspace-picker-surface:not(.is-closing) .legacy-date-picker.reminder');
   await picker.getByRole('button',{name:'2026-11-01',exact:true}).click();
   await picker.getByLabel('Hours',{exact:true}).fill('10');
   await picker.getByLabel('Minutes',{exact:true}).fill('0');
   await picker.getByRole('button',{name:'Confirm',exact:true}).click();
   await detailsSave(page);
   await page.locator('.legacy-detail-bottom button').first().click();
   const task=(await store(page,'Task')).find(row=>row.name==='Reminder sample');
   assert.equal(task?.reminderDate,due.valueOf());
   await page.locator('[data-view=notifications]').click();
   const popup=page.locator('.legacy-notification-popover'),reminder=popup.getByRole('button',{name:'Reminder sample',exact:true});
   await popup.waitFor();
   assert.equal(await reminder.count(),0,'Pending reminder must not be displayed early');
   const remaining=due.valueOf()-await page.evaluate(()=>Date.now());
   assert(remaining>0);
   await page.clock.fastForward(remaining+1);
   await reminder.waitFor();
   await popup.screenshot({path:path.join(evidence,'d-'+engine+'-reminder-due.png')});
   await popup.getByRole('button',{name:'Mark read',exact:true}).click();
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.taskRemindersRead')||'[]').length===1);
   assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('FocusTodoStandalone.data.FocusTodo.taskRemindersRead'))),[JSON.stringify([task.id,due.valueOf()])]);
   await popup.locator('[data-version]').last().click();const dialog=page.locator('.legacy-release-dialog');await dialog.waitFor();assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodoStandalone.data.FocusTodo.releaseRead')),null);await dialog.getByRole('button',{name:'OK',exact:true}).click();await page.locator('[data-view=notifications]').click();const newest=await popup.locator('[data-version]').first().getAttribute('data-version'),running=(await page.title()).replace('FocusTodo ','');await popup.locator('[data-version]').first().click();await dialog.waitFor();if(newest===running)await page.waitForFunction(version=>localStorage.getItem('FocusTodoStandalone.data.FocusTodo.releaseRead')===version,running);else assert.equal(await page.evaluate(()=>localStorage.getItem('FocusTodoStandalone.data.FocusTodo.releaseRead')),null,'Development candidates preserve the published history read state');
  });
  await run(browser,engine,'review demo imports through the product UI and secondary pages return to the original task',async({page})=>{
   await add(page,'Review return selection');await page.getByRole('button',{name:'Review return selection',exact:true}).click();await page.getByRole('button',{name:'Local profile',exact:true}).click();await page.locator('.workspace-profile-menu').getByRole('menuitem').first().click();await page.locator('.legacy-settings[data-tab=account] .legacy-account-row input[required]').waitFor();await page.keyboard.press('Escape');await page.getByLabel('Name',{exact:true}).waitFor();assert.equal(await page.getByLabel('Name',{exact:true}).inputValue(),'Review return selection');
   await page.locator('[data-view="settings"]').click();await page.locator('[data-settings-tab=account]').click();const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Import data',exact:true}).click();await(await choosing).setFiles(path.join(root,'docs/acceptance/2.0.0-dr/demo.json'));const modal=page.locator('.legacy-backup-restore');await modal.locator('.legacy-backup-analysis').waitFor();await modal.getByRole('button',{name:'Replace data and import',exact:true}).click();await page.locator('.legacy-task-delete button.primary').click();await modal.waitFor({state:'hidden'});
   const focusRecords = await store(page,'Pomodoro');
   assert.equal((await store(page,'Task')).length,8);
   assert.equal(focusRecords.length,28);
   assert.equal((await store(page,'Schedule')).length,3);
   await closePage(page);
   // Anchor both monthly summaries and the independent 15-day chart to the imported records.
   const latestDemoRecord = Math.max(...focusRecords.map(record => record.endDate));
   await page.clock.setFixedTime(new Date(latestDemoRecord));
   await page.locator('[data-view="reports"]').click();await page.getByRole('group',{name:/Report period options|报表周期 options/}).getByRole('button',{name:/Monthly|月/}).click();await page.getByRole('group',{name:/Distribution period options|分布周期 options/}).getByRole('button',{name:/Monthly|月/}).click();await page.waitForFunction(()=>document.querySelector('.legacy-bar-canvas')?.dataset.series);const focusSeries=JSON.parse(await page.getByTestId('reports-page').locator('.legacy-bar-canvas').first().getAttribute('data-series'));assert(focusSeries.some(value=>value>0),'Demo focus graph must contain actual positive aggregated records');assert(await page.getByTestId('reports-page').locator('.domain-distribution').count()>0,'Demo project legend must contain actual aggregated data');assert(Number(await page.getByTestId('report-total').innerText())>0,'Demo selected-period total must be positive');await page.screenshot({path:path.join(evidence,'d-'+engine+'-demo-reports.png')});await closePage(page);
   await page.locator('[data-view="forest"]').click();await page.getByTestId('forest-page').waitFor();await page.screenshot({path:path.join(evidence,'d-'+engine+'-demo-forest.png')});
  });
  for(const locale of ['zh-CN','en'])for(const dark of [false,true])await run(browser,engine,`${locale} ${dark?'dark':'light'} all pages render on desktop and narrow screens`,async({page})=>{
   await page.locator('[data-view="settings"]').click();await page.getByRole('button',{name:locale==='en'?'Appearance':'外观',exact:true}).click();await page.getByTestId('prototype-theme').selectOption(dark?'dark':'light');await page.waitForFunction(dark=>document.documentElement.dataset.theme===(dark?'dark':'light'),dark);
   await closePage(page);for(const width of [1280,375]){await page.setViewportSize({width,height:900});for(const view of ['settings','reports','forest','calendar','completed','timer']){await page.setViewportSize({width:1280,height:900});
    if(view==='calendar'||view==='completed'){await page.getByRole('button',{name:locale==='en'?(view==='calendar'?'Schedule':'Completed'):(view==='calendar'?'日程':'已完成'),exact:true}).click()}else if(view==='timer'){await page.getByTestId('timer-floating').hover();await page.getByRole('button',{name:locale==='en'?'Expand timer':'展开计时器',exact:true}).click()}else await page.locator('[data-view="'+view+'"]').click();
    const target=view==='completed'?'history-page':view==='timer'?'timer-expanded':view==='calendar'?'calendar-page':view+'-page';await page.getByTestId(target).waitFor();await page.setViewportSize({width,height:900});const compact=view==='completed'&&width<=540;
    assert.equal(await page.locator('.workspace-layout').evaluate(e=>e.getBoundingClientRect().width),compact?width:Math.max(1000,width),compact?'Completed fits the narrow viewport':'Original desktop canvas');
    if(compact){assert(await page.locator('.workspace-mobile-toggle').isVisible());assert(!(await page.locator('.workspace-sidebar').isVisible()));}
    await page.screenshot({path:path.join(evidence,`d-${engine}-${locale}-${dark?'dark':'light'}-${width}-${view}.png`)});
    await page.setViewportSize({width:1280,height:900});await closePage(page);
    if(view==='completed')await page.getByRole('button',{name:locale==='en'?'Today':'今天',exact:true}).click();
    if(view==='timer')await page.getByTestId('timer-expanded').getByRole('button',{name:locale==='en'?'Close':'关闭',exact:true}).click();
   }}
  },{locale});
 }finally{await browser.close()}}}finally{await new Promise(r=>server.close(r));fs.writeFileSync(path.join(evidence,'standalone-domain-results.json'),JSON.stringify({method:'Standalone isolation build, synthetic fixtures, real UI/IDB/downloads and loopback HTTP. External network blocked. WebKit is not Safari; system media/manual download confirmation is not certified.',engines,versions,results},null,2)+'\n')}
 if(results.some(r=>!r.passed))throw Error('D domain pages acceptance failed');
})().catch(error=>{console.error(error);process.exitCode=1});
