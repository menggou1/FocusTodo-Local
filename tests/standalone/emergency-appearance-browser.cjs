const {assert,fs,path,root,evidence,launch,contextFor,readV3Archive}=require('./helpers.cjs');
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
const shot=(p,s)=>p.screenshot({path:path.join(evidence,label+'-appearance-rescue-'+s+'.png'),animations:'disabled'});
async function layout(p,selector='.rescue-card'){assert(await p.locator(selector).evaluate(el=>{const r=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&f.bottom<=r.bottom+1&&el.scrollWidth<=el.clientWidth+1}))}

(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium'),zh=standalone,t=(a,b)=>zh?a:b;
 const options={locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:zh?{width:375,height:720}:{width:1280,height:850}};
 const source=await contextFor(browser,origin,options),target=await contextFor(browser,origin,{...options,viewport:{width:1280,height:850}});
 const set=(page,values)=>page.evaluate(({prefix,values})=>{for(const [key,value] of Object.entries(values)){if(value===null)localStorage.removeItem(prefix+key);else localStorage.setItem(prefix+key,value)}},{prefix,values});
 const title=t('恢复应急基础外观设置','Restore emergency appearance'),exportTitle=t('应急导出基础外观设置','Emergency appearance export');
 const download=t('下载应急批次','Download emergency batch'),close=t('关闭','Close'),apply=t('确认恢复设置','Restore checked settings'),summary=t('批次摘要','Batch summary');
 const targetMode=zh?'true':'false',sourceMode=zh?'false':'true',initialTheme=zh?'dark':'light',finalTheme=zh?'light':'dark';
 try{
    const p=source.page,q=target.page;
    await audit(source.context,true);await ready(p,url);
    await set(p,{DarkMode:sourceMode,WorkInterval:'1800',ProjectRegionWidth:'300'});
    await p.evaluate(()=>sessionStorage.setItem('break-startup','yes'));await p.reload();
    await p.locator('#prototype-startup[data-state=error]').waitFor();assert.equal(await p.getByTestId('app-shell').count(),0);
    const before=await snapshot(p);source.requests.length=0;
    await p.locator('#prototype-diagnostics .startup-rescue').click();await p.getByRole('status').getByText(t('已核实兼容的资料库','Compatible library verified'),{exact:false}).waitFor();
    await layout(p);await p.getByRole('button',{name:exportTitle,exact:true}).click();await layout(p);await shot(p,'source');
    let downloads=0;p.on('download',()=>downloads++);
    await p.evaluate(()=>{const digest=SubtleCrypto.prototype.digest;SubtleCrypto.prototype.digest=function(...args){
        SubtleCrypto.prototype.digest=digest;return new Promise((resolve,reject)=>{window.releaseDigest=()=>digest.apply(this,args).then(resolve,reject)})
    }});
    await p.getByRole('button',{name:download,exact:true}).click();await p.waitForFunction(()=>typeof window.releaseDigest==='function');
    await p.getByRole('button',{name:t('取消','Cancel'),exact:true}).click();await p.evaluate(()=>window.releaseDigest());assert.equal(downloads,0);
    const [file]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:download,exact:true}).click()]);
    const bytes=fs.readFileSync(await file.path()),payload=JSON.parse(bytes.subarray(9,-32));
    assert.deepEqual(payload.values,{isDarkMode:sourceMode==='true'});assert.deepEqual(payload.missing,[]);assert.equal(payload.kind,'appearance-display');
    assert.match(file.suggestedFilename(),/^FocusTodo-emergency-appearance-display-/);assert(bytes.length<=4096);
    await p.getByRole('region',{name:summary}).waitFor();await p.getByRole('status').getByText(t('已发起下载','Download started'),{exact:false}).waitFor();
    await layout(p);await shot(p,'download');
    const audited=await p.evaluate(()=>window.audit);assert.deepEqual(audited.writes,[]);assert.deepEqual(audited.getAll,[]);assert(audited.business.every(value=>value==='Project:index'));
    assert.deepEqual(await snapshot(p),before);assert.equal(await p.getByTestId('app-shell').count(),0);
    assert(!source.requests.some(r=>/workspace-startup-|\.(?:wav|mp3)(?:$|\?)/.test(r)),JSON.stringify(source.requests));
    // Test both absent and dirty mode as actual source: no synthesized archive.
    for(const [value,cn,en] of [[null,'未存储明确','No explicit light/dark mode'],['false ','发现不合规','An invalid appearance value']]){
        await set(p,{DarkMode:value});await p.reload();await p.getByRole('button',{name:exportTitle,exact:true}).click();
        await p.getByRole('button',{name:download,exact:true}).click();await p.getByRole('alert').getByText(t(cn,en),{exact:false}).waitFor();
        assert.equal(downloads,1);assert.deepEqual((await p.evaluate(()=>window.audit)).writes,[]);
    }
    await shot(p,'dirty-source');

    await ready(q,url);await set(q,{DarkMode:targetMode,WorkInterval:'1200',ProjectRegionWidth:'280'});await q.reload();await q.getByTestId('app-shell').waitFor();
    await q.waitForFunction(theme=>document.documentElement.dataset.theme===theme,initialTheme);
    await q.getByTestId('timer-floating').hover();await q.getByRole('button',{name:t('展开计时器','Expand timer'),exact:true}).click();
    const timer=q.getByTestId('timer-expanded');await timer.getByRole('button',{name:t('开始','Start'),exact:true}).click();
    await q.locator('[data-testid=timer-expanded][data-state=work]').waitFor();await timer.getByRole('button',{name:t('暂停','Pause'),exact:true}).click();
    await q.locator('[data-testid=timer-expanded][data-state=pause]').waitFor();await timer.getByRole('button',{name:close,exact:true}).click();
    if(zh)await q.setViewportSize({width:375,height:720});
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    await q.getByTestId('settings-page').getByRole('searchbox').fill(title);
    await q.getByRole('region',{name:t('搜索结果','Search results')}).getByRole('button',{name:title,exact:true}).click();
    const open=async()=>{await q.getByTestId('data-rescue-menu').click();await q.getByRole('button',{name:title,exact:true}).click()},dialog=q.getByRole('dialog',{name:title,exact:true});
    const load=async data=>{const [chooser]=await Promise.all([q.waitForEvent('filechooser'),dialog.getByRole('button',{name:t('选择应急文件','Choose emergency file'),exact:true}).click()]);await chooser.setFiles({name:'source.ftrescue',mimeType:'application/octet-stream',buffer:data})};
    const preview=async()=>{await load(bytes);await dialog.getByRole('region',{name:summary}).waitFor()};
    const dismiss=async()=>{await dialog.locator('footer').getByRole('button',{name:close,exact:true}).click();await dialog.waitFor({state:'detached'})};
    const confirm=()=>dialog.getByRole('button',{name:apply,exact:true}).click(),original=await snapshot(q);
    await open();await preview();await layout(q,'dialog.emergency-settings-dialog');await shot(q,'preview-end');
    const cell=dialog.getByRole('rowheader',{name:t('主题模式','Theme mode')}).locator('..').getByRole('cell');assert.equal(await cell.innerText(),zh?'深色 → 浅色':'Light → Dark');
    await dialog.locator('.v3-backup-body').evaluate(el=>el.scrollTop=0);await shot(q,'preview-top');
    assert.deepEqual(await snapshot(q),original);await q.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.deepEqual(await snapshot(q),original);
    await open();
    const invalid=Buffer.from(bytes);invalid[12]^=1;await load(invalid);await dialog.getByRole('alert').getByText(t('校验和不匹配','Checksum mismatch'),{exact:false}).waitFor();
    const json=JSON.stringify(payload).replace('"isDarkMode":'+sourceMode,'"isDarkMode":true,"isDarkMode":false');
    const duplicate=Buffer.concat([Buffer.from('FTRESCUE'),Buffer.from([1]),Buffer.from(json)]);
    await load(Buffer.concat([duplicate,createHash('sha256').update(duplicate).digest()]));await dialog.getByRole('alert').getByText(t('格式不符、重复键','Wrong format, duplicate keys'),{exact:false}).waitFor();
    assert(await dialog.getByRole('button',{name:apply,exact:true}).isDisabled());assert.deepEqual(await snapshot(q),original);
    await preview();await set(q,{DarkMode:null});const stale=await snapshot(q);await confirm();await dialog.getByRole('alert').getByText(t('目标设置已变化','Destination settings changed'),{exact:false}).waitFor();
    assert.deepEqual(await snapshot(q),stale);assert(await dialog.getByRole('button',{name:apply,exact:true}).isDisabled());
    await preview();assert((await cell.innerText()).includes(t('跟随系统','follow system')));
    // Throw after the real value was written: the existing journal must undo it.
    await q.evaluate(prefix=>{const native=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        const result=native.call(this,key,value);if(key===prefix+'DarkMode'){Storage.prototype.setItem=native;throw new DOMException('Synthetic quota','QuotaExceededError')}return result;
    }},prefix);
    await confirm();await dialog.getByRole('alert').getByText(t('操作未完成','Operation did not complete'),{exact:false}).waitFor();
    assert.deepEqual(await snapshot(q),stale);await shot(q,'rollback');
    await preview();await confirm();await dialog.getByRole('status').getByText(t('已恢复预览中的基础外观设置','Previewed appearance restored'),{exact:false}).waitFor();
    await q.waitForFunction(theme=>document.documentElement.dataset.theme===theme,finalTheme);await shot(q,'restored');
    const after=await snapshot(q);assert.equal(after.storage[prefix+'DarkMode'],sourceMode);assert.deepEqual(after.tables,stale.tables);
    delete after.storage[prefix+'DarkMode'];assert.deepEqual(after.storage,stale.storage);
    await dismiss();await q.reload();await q.getByTestId('app-shell').waitFor();await q.waitForFunction(theme=>document.documentElement.dataset.theme===theme,finalTheme);
    const reloaded=await snapshot(q);assert.equal(reloaded.storage[prefix+'DarkMode'],sourceMode);assert.deepEqual(reloaded.tables.TimerSession,original.tables.TimerSession);
    await q.locator('[data-view=settings]').click();await q.locator('[data-settings-tab=account]').click();
    await q.getByTestId('data-export-menu').click();await q.getByRole('button',{name:t('下载完整 V3 备份','Download full V3 backup'),exact:true}).click();
    const fullDialog=q.getByRole('dialog',{name:t('下载完整 V3 备份','Download full V3 backup'),exact:true});
    const [full]=await Promise.all([q.waitForEvent('download'),fullDialog.getByRole('button',{name:t('下载备份','Download backup'),exact:true}).click()]);
    const archive=await readV3Archive(fs.readFileSync(await full.path()));assert.equal(archive.localStorage.DarkMode,sourceMode);
    await fullDialog.locator('footer').getByRole('button',{name:close,exact:true}).click();
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);
    console.log('PASS '+label+' real startup appearance rescue, digest cancel, explicit boolean/absent/dirty, protected preview, stale, post-write journal rollback, mode applied/reloaded, unchanged paused session, V3 mode, search and layout');
 }catch(e){await shot(source.page,'source-failure').catch(()=>{});await shot(target.page,'target-failure').catch(()=>{});throw e}
 finally{await source.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
