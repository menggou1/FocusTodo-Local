const {assert,fs,path,root,evidence,launch,contextFor}=require('./helpers.cjs');
const {createHash}=require('node:crypto');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),name=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6',label=standalone?'standalone':'formal';
const clock=new Date('2026-12-14T00:00:00Z'),prefix=standalone?'FocusTodoStandalone.data.':'';
async function snapshot(p){
    return p.evaluate(name=>new Promise((resolve,reject)=>{
        const r=indexedDB.open(name,4);r.onerror=()=>reject(r.error);r.onsuccess=()=>{
            const db=r.result,names=[...db.objectStoreNames],tx=db.transaction(names,'readonly'),tables={};
            for(const table of names){const q=(window.originalGetAll||IDBObjectStore.prototype.getAll).call(tx.objectStore(table));q.onsuccess=()=>tables[table]=q.result}
            tx.oncomplete=()=>{db.close();resolve({tables,storage:{...localStorage}})};tx.onabort=()=>reject(tx.error);
        };
    }),name);
}
async function ready(p,url){await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.endsWith('FocusTodo.forestState')))}
async function audit(context,fault=false){
    await context.addInitScript(fault=>{
        window.originalGetAll=IDBObjectStore.prototype.getAll;
        const rescue=new URLSearchParams(location.search).get('rescue')==='1';
        if(!rescue&&!fault)return;
        if(!rescue&&sessionStorage.getItem('break-startup')!=='yes')return;
        window.audit={getAll:[],writes:[],opens:[],business:[]};
        IDBObjectStore.prototype.getAll=function(...args){
            window.audit.getAll.push(this.name);if(rescue||this.name!=='LocalMeta')throw Error('Synthetic getAll failure');return window.originalGetAll.apply(this,args)
        };
        if(!rescue)return;
        const transaction=IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction=function(stores,mode,...rest){if(mode!=='readonly')window.audit.writes.push('transaction:'+mode);return transaction.call(this,stores,mode,...rest)};
        const open=IDBFactory.prototype.open;
        IDBFactory.prototype.open=function(...args){window.audit.opens.push(args);return open.apply(this,args)};
        for(const method of ['setItem','removeItem','clear']){
            const original=Storage.prototype[method];Storage.prototype[method]=function(...args){window.audit.writes.push(method);return original.apply(this,args)}
        }
        for(const method of ['get','getKey','openCursor','count']){
            const original=IDBObjectStore.prototype[method];IDBObjectStore.prototype[method]=function(...args){if(!['LocalMeta','ownership'].includes(this.name))window.audit.business.push(this.name+':'+method);return original.apply(this,args)}
        }
        const original=IDBIndex.prototype.openCursor;IDBIndex.prototype.openCursor=function(...args){window.audit.business.push(this.objectStore.name+':index');return original.apply(this,args)};
    },fault);
}
const shot=(p,s)=>p.screenshot({path:path.join(evidence,label+'-settings-rescue-'+s+'.png'),animations:'disabled'});
async function layout(p,selector='.rescue-card'){assert(await p.locator(selector).evaluate(el=>{const r=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&f.bottom<=r.bottom+1&&el.scrollWidth<=el.clientWidth+1}))}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium'),zh=standalone,t=(a,b)=>zh?a:b;
 const options={locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light'};
 const source=await contextFor(browser,origin,{...options,viewport:zh?{width:375,height:720}:{width:1280,height:850}});
 const target=await contextFor(browser,origin,{...options,viewport:{width:1280,height:850}});
 const set=(page,values)=>page.evaluate(({prefix,values})=>{for(const [key,value] of Object.entries(values)){if(value===null)localStorage.removeItem(prefix+key);else localStorage.setItem(prefix+key,value)}},{prefix,values});
 const title=t('恢复应急基础计时设置','Restore emergency timer defaults'),exportTitle=t('应急导出基础计时设置','Emergency timer defaults export');
 const download=t('下载应急批次','Download emergency batch'),close=t('关闭','Close'),apply=t('确认恢复设置','Restore checked settings'),summary=t('批次摘要','Batch summary');
 try{
    const p=source.page,q=target.page;
    await audit(source.context,true);await ready(p,url);
    await set(p,{WorkInterval:'1800',ShortBreakInterval:'420',LongBreakInterval:null,LongBreakPomodoros:'5'});
    await p.evaluate(()=>sessionStorage.setItem('break-startup','yes'));await p.reload();
    await p.locator('#prototype-startup[data-state=error]').waitFor();assert.equal(await p.getByTestId('app-shell').count(),0);
    const before=await snapshot(p);source.requests.length=0;
    await p.locator('#prototype-diagnostics .startup-rescue').click();
    await p.getByRole('status').getByText(t('已核实兼容的资料库','Compatible library verified'),{exact:false}).waitFor();
    await layout(p);await p.getByRole('button',{name:exportTitle,exact:true}).click();
    await layout(p);await shot(p,'source');
    // Hold the actual checksum and cancel; no late download.
    let downloads=0;p.on('download',()=>downloads++);
    await p.evaluate(()=>{const digest=SubtleCrypto.prototype.digest;SubtleCrypto.prototype.digest=function(...args){
        SubtleCrypto.prototype.digest=digest;return new Promise((resolve,reject)=>{window.releaseDigest=()=>digest.apply(this,args).then(resolve,reject)})
    }});
    await p.getByRole('button',{name:download,exact:true}).click();await p.waitForFunction(()=>typeof window.releaseDigest==='function');
    await p.getByRole('button',{name:t('取消','Cancel'),exact:true}).click();await p.evaluate(()=>window.releaseDigest());assert.equal(downloads,0);
    const [file]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:download,exact:true}).click()]);
    const bytes=fs.readFileSync(await file.path()),payload=JSON.parse(bytes.subarray(9,-32));
    assert.deepEqual(payload.values,{workInterval:1800,shortBreakInterval:420,longBreakPomodoros:5});assert.deepEqual(payload.missing,['longBreakInterval']);assert.equal(payload.kind,'timer-defaults');
    assert(bytes.length<=4096);await p.getByRole('region',{name:summary}).waitFor();await p.getByRole('status').getByText(t('已发起下载','Download started'),{exact:false}).waitFor();
    await layout(p);await shot(p,'download');
    const auditResult=await p.evaluate(()=>window.audit);
    assert.deepEqual(auditResult.writes,[]);assert.deepEqual(auditResult.getAll,[]);
    assert(auditResult.business.every(value=>value==='Project:index'));
    assert.deepEqual(await snapshot(p),before);assert.equal(await p.getByTestId('app-shell').count(),0);
    assert(!source.requests.some(r=>/workspace-startup-|\.(?:wav|mp3)(?:$|\?)/.test(r)),JSON.stringify(source.requests));
    // Dirty source rejected, not silently converted or omitted.
    await set(p,{WorkInterval:'1e3'});await p.reload();
    await p.getByRole('button',{name:exportTitle,exact:true}).click();
    await p.getByRole('button',{name:download,exact:true}).click();await p.getByRole('alert').getByText(t('发现不合规','An invalid timer default'),{exact:false}).waitFor();
    assert.equal(downloads,1);assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);await shot(p,'dirty-source');

    await ready(q,url);await set(q,{WorkInterval:'1200',ShortBreakInterval:'300',LongBreakInterval:'660',LongBreakPomodoros:'4'});
    await q.reload();await q.getByTestId('app-shell').waitFor();
    // Use actual app timer; pause with its original configuration before import.
    await q.getByTestId('timer-floating').hover();await q.getByRole('button',{name:t('展开计时器','Expand timer'),exact:true}).click();
    const timer=q.getByTestId('timer-expanded');await timer.getByRole('button',{name:t('开始','Start'),exact:true}).click();
    await q.locator('[data-testid=timer-expanded][data-state=work]').waitFor();
    await timer.getByRole('button',{name:t('暂停','Pause'),exact:true}).click();await q.locator('[data-testid=timer-expanded][data-state=pause]').waitFor();
    await timer.getByRole('button',{name:close,exact:true}).click();
    if(zh)await q.setViewportSize({width:375,height:720});
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    const open=async()=>{await q.getByTestId('data-rescue-menu').click();await q.getByRole('button',{name:title,exact:true}).click()};
    const dialog=q.getByRole('dialog',{name:title,exact:true}),load=async data=>dialog.locator('input[type=file]').setInputFiles({name:'source.ftrescue',mimeType:'application/octet-stream',buffer:data});
    const preview=async()=>{await load(bytes);await dialog.getByRole('region',{name:summary}).waitFor()};
    const dismiss=async()=>{await dialog.locator('footer').getByRole('button',{name:close,exact:true}).click();await dialog.waitFor({state:'detached'})};
    const confirm=()=>dialog.getByRole('button',{name:apply,exact:true}).click();
    const original=await snapshot(q);assert.equal(original.tables.TimerSession.find(row=>row.id==='active').config.interval,1200);
    await open();await preview();await layout(q,'dialog.emergency-settings-dialog');await shot(q,'preview');
    assert(await dialog.getByRole('rowheader',{name:t('长休息时长','Long break duration')}).locator('..').getByRole('cell').getByText(t('缺失 · 不恢复','Missing · untouched')).isVisible());
    assert.deepEqual(await snapshot(q),original);await dismiss();assert.deepEqual(await snapshot(q),original);
    await open();
    const invalid=Buffer.from(bytes);invalid[12]^=1;
    await load(invalid);await dialog.getByRole('alert').getByText(t('校验和不匹配','Checksum mismatch'),{exact:false}).waitFor();
    const duplicate=Buffer.concat([Buffer.from('FTRESCUE'),Buffer.from([1]),Buffer.from(JSON.stringify(payload).replace('"workInterval":1800','"workInterval":1800,"workInterval":1800'))]);
    await load(Buffer.concat([duplicate,createHash('sha256').update(duplicate).digest()]));
    await dialog.getByRole('alert').getByText(t('格式不符、重复键','Wrong format, duplicate keys'),{exact:false}).waitFor();
    assert(await dialog.getByRole('button',{name:apply,exact:true}).isDisabled());assert.deepEqual(await snapshot(q),original);await shot(q,'dirty-file');
    await preview();await set(q,{WorkInterval:'1320'});const stale=await snapshot(q);await confirm();
    await dialog.getByRole('alert').getByText(t('目标设置已变化','Destination settings changed'),{exact:false}).waitFor();assert.deepEqual(await snapshot(q),stale);
    await preview();
    await q.evaluate(prefix=>{const native=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        if(key===prefix+'ShortBreakInterval'){Storage.prototype.setItem=native;throw new DOMException('Synthetic quota','QuotaExceededError')}
        return native.call(this,key,value)
    }},prefix);
    await confirm();await dialog.getByRole('alert').getByText(t('操作未完成','Operation did not complete'),{exact:false}).waitFor();
    assert.deepEqual(await snapshot(q),stale);await shot(q,'rollback');
    await preview();await confirm();await dialog.getByRole('status').getByText(t('已恢复预览中的基础计时设置','Previewed timer defaults restored'),{exact:false}).waitFor();
    await shot(q,'restored');const after=await snapshot(q);
    assert.equal(after.storage[prefix+'WorkInterval'],'1800');assert.equal(after.storage[prefix+'ShortBreakInterval'],'420');assert.equal(after.storage[prefix+'LongBreakPomodoros'],'5');assert.equal(after.storage[prefix+'LongBreakInterval'],'660');
    assert.deepEqual(after.tables,stale.tables);for(const key of ['WorkInterval','ShortBreakInterval','LongBreakPomodoros']){delete after.storage[prefix+key];delete stale.storage[prefix+key]}assert.deepEqual(after.storage,stale.storage);
    await dismiss();await q.reload();await q.getByTestId('app-shell').waitFor();
    const reloaded=await snapshot(q);assert.equal(reloaded.storage[prefix+'WorkInterval'],'1800');assert.deepEqual(reloaded.tables.TimerSession,original.tables.TimerSession);

    const behaviorExport=t('应急导出计时行为设置','Emergency timer behavior export');
    const behaviorTitle=t('恢复应急计时行为设置','Restore emergency timer behavior');
    await set(p,{AutoWork:'true',AutoBreak:null,BanBreak:'true',Countdown:'false'});
    await p.reload();
    const behaviorSource=await snapshot(p);
    await p.getByRole('button',{name:behaviorExport,exact:true}).click();
    const [behaviorFile]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:download,exact:true}).click()]);
    const behaviorBytes=fs.readFileSync(await behaviorFile.path());
    const behaviorPayload=JSON.parse(behaviorBytes.subarray(9,-32));
    assert.equal(behaviorPayload.kind,'timer-behavior');
    assert.deepEqual(behaviorPayload.values,{autoWorkEnabled:true,banBreakEnabled:true,isCountdown:false});
    assert.deepEqual(behaviorPayload.missing,['autoBreakEnabled']);
    assert.deepEqual(await snapshot(p),behaviorSource);
    assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);
    assert.equal(await p.getByTestId('app-shell').count(),0);
    await shot(p,'behavior-download');

    await set(q,{AutoWork:'false',AutoBreak:'true',BanBreak:'false',Countdown:'true'});
    const behaviorBefore=await snapshot(q);
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    await q.getByTestId('data-rescue-menu').click();await q.getByRole('button',{name:behaviorTitle,exact:true}).click();
    const behavior=q.getByRole('dialog',{name:behaviorTitle,exact:true});
    const chooseBehavior=data=>behavior.locator('input[type=file]').setInputFiles({name:'behavior.ftrescue',mimeType:'application/octet-stream',buffer:data});
    await chooseBehavior(bytes);
    await behavior.getByRole('alert').getByText(t('格式不符、重复键','Wrong format, duplicate keys'),{exact:false}).waitFor();
    assert(await behavior.getByRole('button',{name:apply,exact:true}).isDisabled());
    const showBehavior=async()=>{await chooseBehavior(behaviorBytes);await behavior.getByRole('region',{name:summary}).waitFor()};
    await showBehavior();
    await behavior.getByRole('row',{name:t(/自动开始专注.*关闭.*开启/,/Auto-start focus.*Off.*On/)}).waitFor();
    await behavior.getByRole('row',{name:t(/自动开始休息.*缺失/,/Auto-start breaks.*Missing/)}).waitFor();
    await shot(q,'behavior-preview');
    assert.deepEqual(await snapshot(q),behaviorBefore);
    await q.evaluate(prefix=>{const native=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        if(key===prefix+'BanBreak'){Storage.prototype.setItem=native;throw new DOMException('Synthetic quota','QuotaExceededError')}
        return native.call(this,key,value)
    }},prefix);
    await behavior.getByRole('button',{name:apply,exact:true}).click();
    await behavior.getByRole('alert').getByText(t('操作未完成','Operation did not complete'),{exact:false}).waitFor();
    assert.deepEqual(await snapshot(q),behaviorBefore);
    await showBehavior();await behavior.getByRole('button',{name:apply,exact:true}).click();
    await behavior.getByRole('status').getByText(t('已恢复预览中的计时行为设置','Previewed timer behavior restored'),{exact:false}).waitFor();
    const behaviorAfter=await snapshot(q);
    assert.deepEqual(behaviorAfter,{...behaviorBefore,storage:{...behaviorBefore.storage,
        [prefix+'AutoWork']:'true',[prefix+'BanBreak']:'true',[prefix+'Countdown']:'false'}});
    await behavior.locator('footer').getByRole('button',{name:close,exact:true}).click();
    await q.reload();await q.getByTestId('app-shell').waitFor();
    assert.deepEqual(await snapshot(q),behaviorAfter);
    const soundExport=t('应急导出声音设置','Emergency sound settings export');
    const soundTitle=t('恢复应急声音设置','Restore emergency sound settings');
    const soundValues={TskCmpSnd:'false',WorkAlarm:'alm_Bell1',BreakAlarm:'alm_None',RtnVol:'42.5',WNVol:'20'};
    await set(p,{...soundValues,BgMusic:null});await p.reload();
    const soundSource=await snapshot(p);
    await p.getByRole('button',{name:soundExport,exact:true}).click();
    const [soundFile]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:download,exact:true}).click()]);
    const soundBytes=fs.readFileSync(await soundFile.path());
    const soundPayload=JSON.parse(soundBytes.subarray(9,-32));
    assert.equal(soundPayload.kind,'sound-settings');
    assert.deepEqual(soundPayload.values,{completeSoundEnabled:false,workAlarm:'alm_Bell1',breakAlarm:'alm_None',ringtoneVolume:42.5,whiteNoiseVolume:20});
    assert.deepEqual(soundPayload.missing,['bgMusic']);
    assert.deepEqual(await snapshot(p),soundSource);
    assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);
    await shot(p,'sound-download');
    await set(q,{BgMusic:'bgm_Rain'});
    const soundBefore=await snapshot(q);
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    await q.getByTestId('data-rescue-menu').click();await q.getByRole('button',{name:soundTitle,exact:true}).click();
    const sound=q.getByRole('dialog',{name:soundTitle,exact:true});
    const showSound=async()=>{
        await sound.locator('input[type=file]').setInputFiles({name:'sound.ftrescue',mimeType:'application/octet-stream',buffer:soundBytes});
        await sound.getByRole('region',{name:summary}).waitFor();
    };
    await showSound();await shot(q,'sound-preview');
    assert.deepEqual(await snapshot(q),soundBefore);
    await q.evaluate(prefix=>{const native=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        if(key===prefix+'WorkAlarm'){Storage.prototype.setItem=native;throw new DOMException('Synthetic quota','QuotaExceededError')}
        return native.call(this,key,value)
    }},prefix);
    await sound.getByRole('button',{name:apply,exact:true}).click();
    await sound.getByRole('alert').getByText(t('操作未完成','Operation did not complete'),{exact:false}).waitFor();
    assert.deepEqual(await snapshot(q),soundBefore);
    await showSound();await sound.getByRole('button',{name:apply,exact:true}).click();
    await sound.getByRole('status').getByText(t('已恢复预览中的声音设置','Previewed sound settings restored'),{exact:false}).waitFor();
    await shot(q,'sound-restored');
    const soundAfter=await snapshot(q);
    assert.deepEqual(soundAfter,{...soundBefore,storage:{...soundBefore.storage,
        ...Object.fromEntries(Object.entries(soundValues).map(([key,value])=>[prefix+key,value]))}});
    await sound.locator('footer').getByRole('button',{name:close,exact:true}).click();
    await q.reload();await q.getByTestId('app-shell').waitFor();
    assert.deepEqual(await snapshot(q),soundAfter);
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);
    console.log('PASS '+label+' real startup fallback timer defaults, behavior and sound rescue, separate scopes, digest cancel, strict dirty data/file, preview/cancel, stale confirmation, journal rollback, paused session unchanged, reload and layout');
 }catch(e){await shot(source.page,'source-failure').catch(()=>{});await shot(target.page,'target-failure').catch(()=>{});throw e}
 finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
