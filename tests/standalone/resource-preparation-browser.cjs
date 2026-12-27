/* Actual two-build storage-health entry. Isolated synthetic source, stage,
 * deterministic resource manifest, and restore into independent profile. */
const {logicalSettings,seedSettingsFixture,assert,fs,path,root,evidence,launch,contextFor,readV3Download}=require('./helpers.cjs');
const {createHash}=require('node:crypto');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),label=standalone?'standalone':'formal',zh=standalone;
const dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6',prefix=standalone?'FocusTodoStandalone.data.':'',stageName=dbName+'-image-stage';
const t=(en,cn)=>zh?cn:en,clock=new Date('2026-12-14T05:00:00Z');
const shot=(p,name)=>p.screenshot({path:path.join(evidence,label+'-resource-'+name+'.png'),animations:'disabled'});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const bytes=url=>Buffer.from(url.split(',')[1],'base64');
async function ready(p,url){
    await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();
    await p.waitForFunction(k=>!!localStorage.getItem(k),prefix+'FocusTodo.forestState');
}
async function original(p){
    const result=await p.evaluate(async dbName=>{
        const db=await new Promise((resolve,reject)=>{const q=indexedDB.open(dbName,4);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        const names=[...db.objectStoreNames],tx=db.transaction(names,'readonly');
        const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{const q=tx.objectStore(name).getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})));db.close();
        return {settings:Object.fromEntries(Object.entries(localStorage).sort(([a],[b])=>a.localeCompare(b))),tables:Object.fromEntries(names.map((name,i)=>[name,rows[i]]))};
    },dbName);
    return {...result,settings:await logicalSettings(p)};
}
async function stage(p){
    return p.evaluate(async name=>{
        if(!(await indexedDB.databases()).some(db=>db.name===name))return null;
        const db=await new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});
        const copy=await new Promise((resolve,reject)=>{const q=db.transaction('snapshots').objectStore('snapshots').get('verified');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)});db.close();
        if(!copy)return {empty:true};
        const candidate=copy.candidateSnapshot;
        return {...copy,resources:await Promise.all(copy.resources.map(async row=>({digest:row.digest,blobBytes:Array.from(new Uint8Array(await row.blob.arrayBuffer()))}))),
            ...(candidate?{candidateSnapshot:{...candidate,resources:await Promise.all(candidate.resources.map(async ({blob,...row})=>({...row,mimeType:blob.type,blobBytes:Array.from(new Uint8Array(await blob.arrayBuffer()))})))}}:{})};
    },stageName);
}
async function stageKeys(p){
    return p.evaluate(name=>new Promise((resolve,reject)=>{
        const q=indexedDB.open(name,1);q.onerror=()=>reject(q.error);q.onsuccess=()=>{
            const db=q.result,tx=db.transaction('snapshots','readonly'),keys=tx.objectStore('snapshots').getAllKeys();
            tx.oncomplete=()=>{db.close();resolve(keys.result)};tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),stageName);
}
async function setting(p,values){
    await seedSettingsFixture(p,prefix,values);
}
async function version(p,value){
    await p.evaluate(({dbName,value})=>new Promise((resolve,reject)=>{const q=indexedDB.open(dbName,4);q.onsuccess=()=>{
        const db=q.result,tx=db.transaction('LocalMeta','readwrite');tx.objectStore('LocalMeta').put(value);
        tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
    };q.onerror=()=>reject(q.error)}),{dbName,value});
}
const profile=async p=>{if(!await p.locator('[data-settings-tab=account]').isVisible())await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click()};
async function layout(p){assert(await p.locator('.migration-storage-check').evaluate(el=>{const body=el.querySelector('.migration-storage-scroll'),r=el.getBoundingClientRect(),f=el.querySelector('footer').getBoundingClientRect();return r.width<=innerWidth&&r.bottom<=innerHeight+1&&body.scrollWidth<=body.clientWidth+1&&f.bottom<=r.bottom+1}))}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch('chromium');
 const h=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:zh?{width:375,height:720}:{width:1280,height:850}});
 const target=await contextFor(browser,origin,{locale:'en',colorScheme:'light'});
 try{
    const p=h.page,q=target.page;await ready(p,url);
    const images=await p.evaluate(()=>{
        const canvas=document.createElement('canvas');canvas.width=4;canvas.height=3;const ctx=canvas.getContext('2d');
        return ['red','blue','lime'].map(color=>{ctx.fillStyle=color;ctx.fillRect(0,0,4,3);return canvas.toDataURL()});
    });
    const {retainAvatarSource}=await import('../../standalone/services/avatar-source.mjs');
    const avatar=retainAvatarSource(images[0],bytes(images[1]));
    const themes={custom_blue:{name:'Synthetic blue',dataUrl:images[1],originalDataUrl:images[0],thumbnail:images[1]},custom_red:{name:'Synthetic red',dataUrl:images[0]}};
    const initial={Portrait:avatar,Theme:'custom_blue','lexible-active-custom-theme':'custom_blue','lexible-custom-themes':JSON.stringify(themes)};
    await setting(p,initial);await p.reload();await p.getByTestId('app-shell').waitFor();
    await p.waitForFunction(({avatar,wall})=>document.querySelector('.workspace-avatar')?.getAttribute('src')===avatar&&document.querySelector('[data-testid=timer-floating]')?.style.backgroundImage.includes(wall),{avatar,wall:images[1]});
    await profile(p);await p.locator('[data-settings-tab=appearance]').click();
    await p.getByRole('button',{name:'Synthetic blue',exact:true}).locator('img').first().waitFor();
    assert.equal(await p.getByRole('button',{name:'Synthetic blue',exact:true}).locator('img').first().getAttribute('src'),images[1]);
    await p.locator('[data-settings-tab=account]').click();
    const title=t('Migration storage check · Local image integrity','迁移前空间预检 · 本地图片完整性'),dialog=p.getByRole('dialog',{name:title});
    const prep=dialog.getByRole('region',{name:t('Resource import preparation','资源导入准备')});
    const staging=dialog.getByRole('region',{name:t('Image staging trial','图片暂存试运行')});
    const check=()=>prep.getByRole('button',{name:t('Check resource import preparation','检查资源导入准备'),exact:true}).click();
    const confirm=prep.getByRole('button',{name:t('Confirm preparation manifest','确认保存准备清单'),exact:true});
    const status=(en,cn)=>prep.getByRole('status').getByText(t(en,cn),{exact:false});
    const alert=(en,cn)=>prep.getByRole('alert').getByText(t(en,cn),{exact:false});
    const readyStatus=()=>status(/Source and staging match byte for byte/,/来源与暂存逐字节一致/).waitFor();
    const saved=()=>status(/matches the saved preparation manifest/,/与已保存准备清单一致/).waitFor();
    const estimate=remaining=>p.evaluate(n=>Object.defineProperty(Object.getPrototypeOf(navigator.storage),'estimate',{configurable:true,value:async()=>({usage:10000,quota:10000+n})}),remaining);
    const open=()=>p.getByRole('button',{name:title,exact:true}).click();
    const close=async()=>{await dialog.getByRole('button',{name:t('Close','关闭'),exact:true}).last().click();await dialog.waitFor({state:'detached'})};
    const space=dialog.getByRole('region',{name:t('Isolated copy space details','隔离副本空间明细'),exact:true});
    const spaceRow=(en,cn)=>space.getByRole('rowheader',{name:t(en,cn),exact:true}).locator('..').getByRole('cell');
    const recheck=()=>dialog.getByRole('button',{name:t('Check images again','重新检查图片'),exact:true}).click();
    await open();await spaceRow('Staged Blobs','已暂存的 Blob').getByText(/0 B/).waitFor();
    await check();await status(/staged copy is missing/,/暂存副本不存在/).waitFor();assert.equal(await stage(p),null);
    // An unknown library row blocks preparation without creating a second database.
    await setting(p,{'lexible-custom-themes':JSON.stringify({...themes,unknown_entry:{dataUrl:images[2]}})});
    await check();await alert(/Unknown|unknown library entries/,/未知库条目/).waitFor();assert.equal(await confirm.count(),0);assert.equal(await stage(p),null);
    await setting(p,initial);
    await staging.getByRole('button',{name:t('Prepare staging copy','准备暂存副本'),exact:true}).click();
    await staging.getByRole('button',{name:t('Confirm and verify copy','确认暂存并核验'),exact:true}).click();
    await staging.getByRole('status').getByText(t(/verified byte for byte/,/逐字节核验/)).waitFor();
    const staged=await stage(p),before=await original(p);
    assert.equal(staged.refs.length,6);assert.equal(staged.resources.length,3);assert.equal(staged.importPlan,undefined);
    await check();await readyStatus();await layout(p);
    await prep.locator('summary').click();await prep.locator('summary').scrollIntoViewIfNeeded();await layout(p);await shot(p,'preview');
    assert.deepEqual(await stage(p),staged);
    await prep.getByRole('button',{name:t('Cancel preparation','取消准备'),exact:true}).click();
    await status(/Preparation stopped/,/已停止准备操作/).waitFor();assert.deepEqual(await stage(p),staged);
    await estimate(1);await check();await readyStatus();await confirm.click();await alert(/quota is too low/,/配额不足/).waitFor();
    assert.deepEqual(await stage(p),staged);assert.deepEqual(await original(p),before);
    await estimate(5e6);
    // Version guard must reject a lower (readable but not exact) published marker.
    const marker=before.tables.LocalMeta.find(row=>row.id==='storage-version');assert(marker);
    await version(p,{...marker,appVersion:'2.2.1'});
    await check();await alert(/current version or storage protocol/,/当前版本或存储协议/).waitFor();
    assert.deepEqual(await stage(p),staged);await version(p,marker);
    // The same protection must be rechecked on confirmation, not only preview.
    await check();await readyStatus();await version(p,{...marker,appVersion:'2.2.1'});
    await confirm.click();await alert(/current version or storage protocol/,/当前版本或存储协议/).waitFor();
    assert.deepEqual(await stage(p),staged);await version(p,marker);
    // A real other-tab write lock blocks preparation; cancel before release.
    const other=await h.context.newPage();await ready(other,url);
    const lock=await other.evaluateHandle(name=>{
        const state={held:false,release:()=>{}};
        void navigator.locks.request(name+':write',()=>{state.held=true;return new Promise(resolve=>{state.release=resolve})});
        return state;
    },dbName);
    await other.waitForFunction(state=>state.held,lock);
    await check();await status(/Checking version/,/正在核对版本/).waitFor();
    await prep.getByRole('button',{name:t('Cancel preparation','取消准备'),exact:true}).click();
    await status(/Preparation stopped/,/已停止准备操作/).waitFor();
    await lock.evaluate(state=>state.release());assert.deepEqual(await stage(p),staged);
    // Cross-tab image source drift invalidates the on-screen confirmation.
    await check();await readyStatus();await setting(other,{Portrait:images[2]});
    await status(/Sources or staging changed/,/来源或暂存已变化/).waitFor();assert.equal(await confirm.count(),0);
    assert.deepEqual(await stage(p),staged);await setting(other,{Portrait:avatar});await other.close();
    await check();await readyStatus();
    let stable=await original(p);
    async function acceptFixtureRoundTrip(){
        const next=await original(p);
        const prior=stable.tables.ImageSettings[0],current=next.tables.ImageSettings[0];
        assert.equal(current.revision,prior.revision+2);
        const expected={...stable,tables:{...stable.tables,ImageSettings:[{...prior,revision:current.revision}]}};
        assert.deepEqual(next,expected);
        stable=next;
    }
    // Quota failures during the actual write and a corrupt readback roll back.
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){
        if(this.name==='snapshots'&&value?.importPlan){IDBObjectStore.prototype.put=put;throw new DOMException('Synthetic quota','QuotaExceededError')}return put.call(this,value,key)
    }});
    await confirm.click();await alert(/quota is too low/,/配额不足/).waitFor();assert.deepEqual(await stage(p),staged);assert.deepEqual(await original(p),stable);
    await check();await readyStatus();
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){
        if(this.name==='snapshots'&&value?.importPlan){IDBObjectStore.prototype.put=put;value={...value,importPlan:{...value.importPlan,sourceDigest:'bad'}}}return put.call(this,value,key)
    }});
    await confirm.click();await alert(/manifest could not be verified/,/清单核验失败/).waitFor();assert.deepEqual(await stage(p),staged);
    // Hold the actual post-put read-back, then cancel the uncommitted replacement.
    await check();await readyStatus();
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put,read=Blob.prototype.arrayBuffer;
        IDBObjectStore.prototype.put=function(value,key){
            if(this.name==='snapshots'&&value?.importPlan){
                IDBObjectStore.prototype.put=put;
                Blob.prototype.arrayBuffer=function(){Blob.prototype.arrayBuffer=read;window.heldManifestReadback=true;return new Promise(resolve=>{window.releaseManifestReadback=()=>read.call(this).then(resolve)})};
            }
            return put.call(this,value,key)
        };
    });
    await confirm.click();await p.waitForFunction(()=>window.heldManifestReadback===true);
    await prep.getByRole('button',{name:t('Cancel preparation','取消准备'),exact:true}).click();
    await status(/Preparation stopped/,/已停止准备操作/).waitFor();
    await p.evaluate(()=>window.releaseManifestReadback());assert.deepEqual(await stage(p),staged);assert.deepEqual(await original(p),stable);
    await check();await readyStatus();await confirm.click();await saved();
    const copy=await stage(p),plan=copy.importPlan;
    assert.equal(plan.clientVersion,'3.0.0');assert.equal(plan.schemaVersion,4);assert.match(plan.sourceDigest,/^[a-f0-9]{64}$/);
    assert.deepEqual({...copy,importPlan:undefined},{...staged,importPlan:undefined});
    assert.equal(plan.resources.length,3);assert.equal(plan.references.length,6);
    assert(plan.resources.every(r=>r.id==='sha256:'+r.digest&&copy.resources.some(row=>row.digest===r.digest&&hash(Buffer.from(row.blobBytes))===r.digest&&row.blobBytes.length===r.bytes)));
    const ref=(kind,themeId)=>plan.references.find(row=>row.kind===kind&&row.themeId===themeId);
    assert.equal(ref('avatar',null).resourceId,'sha256:'+hash(bytes(avatar)));
    assert.equal(ref('avatarOriginal',null).resourceId,'sha256:'+hash(bytes(images[1])));
    assert.equal(ref('wallpaper','custom_blue').resourceId,ref('thumbnail','custom_blue').resourceId);
    assert.equal(ref('wallpaper','custom_blue').ownerOriginalRef,'wallpaperOriginal/custom_blue');
    assert.equal(ref('avatar',null).ownerOriginalRef,'avatarOriginal/');
    assert.equal(ref('wallpaper','custom_red').ownerOriginalRef,null);
    await status(/matches the saved preparation manifest/,/与已保存准备清单一致/).scrollIntoViewIfNeeded();await layout(p);await shot(p,'prepared');
    assert.deepEqual(await original(p),stable);
    // Reopening does not trust a stored label: it rechecks current bytes/version.
    await close();await open();await check();await saved();await confirm.click();await saved();assert.deepEqual(await stage(p),copy);
    // A real resource/ref row rehearsal uses the existing isolated stage,
    // verifies row readback, deliberately aborts and leaves no scratch keys.
    const rehearsal=prep.getByRole('button',{name:t('Run resource import rehearsal','执行资源导入演练'),exact:true});
    const rehearsed=()=>status(/rehearsal rollback confirmed/,/已确认整笔演练回滚/).waitFor();
    const keys=await stageKeys(p),catalog=await p.evaluate(()=>indexedDB.databases());
    await rehearsal.scrollIntoViewIfNeeded();await layout(p);await shot(p,'rehearsal-entry');
    await p.evaluate(()=>{
        const add=IDBObjectStore.prototype.add;window.rehearsalWrites=[];
        IDBObjectStore.prototype.add=function(value,key){
            if(String(key).startsWith('resource-import-rehearsal/v1/'))window.rehearsalWrites.push({key,id:value.id,resourceId:value.resourceId,mime:value.blob?.type});
            return add.call(this,value,key)
        };
        window.restoreRehearsalAdd=()=>{IDBObjectStore.prototype.add=add};
    });
    await rehearsal.click();await rehearsed();
    const writes=await p.evaluate(()=>{window.restoreRehearsalAdd();return window.rehearsalWrites});
    assert.equal(writes.filter(row=>row.key.includes('/resource/')).length,3);
    assert.equal(writes.filter(row=>row.key.includes('/reference/')).length,6);
    assert(writes.filter(row=>row.resourceId).every(row=>plan.resources.some(resource=>resource.id===row.resourceId)));
    assert.deepEqual(await stageKeys(p),keys);assert.deepEqual(await stage(p),copy);assert.deepEqual(await original(p),stable);
    const resultRegion=prep.getByRole('region',{name:t('Rehearsal result','演练结果'),exact:true});
    await resultRegion.scrollIntoViewIfNeeded();await layout(p);
    assert(await resultRegion.evaluate(el=>{const r=el.getBoundingClientRect(),body=el.closest('.migration-storage-scroll').getBoundingClientRect();return r.top>=body.top-1&&r.bottom<=body.bottom+1}));
    assert((await resultRegion.innerText()).includes(t('Resources: 3 · References: 6','资源: 3 · 引用: 6')));await shot(p,'rehearsed');
    await rehearsal.click();await rehearsed();assert.deepEqual(await stageKeys(p),keys);assert.deepEqual(await p.evaluate(()=>indexedDB.databases()),catalog);
    // Quota and corrupt candidate data must not leave a success result or rows.
    await check();await saved();await estimate(1);await rehearsal.click();await alert(/quota is too low/,/配额不足/).waitFor();
    assert.deepEqual(await stageKeys(p),keys);await estimate(5e6);
    await check();await saved();
    await p.evaluate(()=>{const add=IDBObjectStore.prototype.add;let count=0;IDBObjectStore.prototype.add=function(value,key){
        if(String(key).startsWith('resource-import-rehearsal/v1/')&&++count===2){IDBObjectStore.prototype.add=add;throw new DOMException('Synthetic candidate quota','QuotaExceededError')}
        return add.call(this,value,key)
    }});
    await rehearsal.click();await alert(/quota is too low/,/配额不足/).waitFor();assert.deepEqual(await stageKeys(p),keys);
    await check();await saved();
    await p.evaluate(()=>{const add=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(value,key){
        if(String(key).startsWith('resource-import-rehearsal/v1/resource/')){IDBObjectStore.prototype.add=add;value={...value,blob:new Blob([new Uint8Array(value.bytes)],{type:value.mime})}}
        return add.call(this,value,key)
    }});
    await rehearsal.click();await alert(/Blob readback could not be verified/,/Blob 读回核验失败/).waitFor();assert.deepEqual(await stageKeys(p),keys);
    await alert(/Blob readback could not be verified/,/Blob 读回核验失败/).scrollIntoViewIfNeeded();await shot(p,'rehearsal-corrupt');
    // A source mutation after the candidate writes invalidates the entire attempt.
    await check();await saved();
    await p.evaluate(({prefix,themes})=>{const add=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(value,key){
        if(String(key).startsWith('resource-import-rehearsal/v1/reference/')){IDBObjectStore.prototype.add=add;localStorage.setItem(prefix+'lexible-custom-themes',themes)}
        return add.call(this,value,key)
    }},{prefix,themes:JSON.stringify({...themes,custom_blue:{...themes.custom_blue,name:'Changed during rehearsal'}})});
    await rehearsal.click();await alert(/Image sources changed/,/图片来源已变化/).waitFor();assert.deepEqual(await stageKeys(p),keys);
    await p.evaluate(prefix=>localStorage.removeItem(prefix+'lexible-custom-themes'),prefix);
    await setting(p,initial);await check();await saved();
    // Hold readback after real candidate writes; cancellation must abort them.
    await p.evaluate(()=>{const add=IDBObjectStore.prototype.add,read=Blob.prototype.arrayBuffer;IDBObjectStore.prototype.add=function(value,key){
        if(String(key).startsWith('resource-import-rehearsal/v1/resource/')){
            IDBObjectStore.prototype.add=add;Blob.prototype.arrayBuffer=function(){Blob.prototype.arrayBuffer=read;window.rehearsalHeld=true;return new Promise(resolve=>{window.releaseRehearsalRead=()=>read.call(this).then(resolve)})};
        }
        return add.call(this,value,key)
    }});
    await rehearsal.click();await p.waitForFunction(()=>window.rehearsalHeld===true);
    await prep.getByRole('button',{name:t('Cancel rehearsal','取消演练'),exact:true}).click();
    await status(/Rehearsal stopped/,/已停止演练/).waitFor();await p.evaluate(()=>window.releaseRehearsalRead());
    assert.deepEqual(await stageKeys(p),keys);assert.deepEqual(await stage(p),copy);assert.deepEqual(await original(p),stable);
    await check();await saved();await rehearsal.click();await rehearsed();assert.deepEqual(await stageKeys(p),keys);
    await close();await open();await check();await saved();
    assert.equal(await status(/rehearsal rollback confirmed/,/已确认整笔演练回滚/).count(),0,'No completion marker persists across reopening');
    // Same Blob content but different source metadata must not appear prepared.
    await setting(p,{'lexible-custom-themes':JSON.stringify({...themes,custom_blue:{...themes.custom_blue,name:'Renamed source'}})});
    await check();await readyStatus();assert.deepEqual(await stage(p),copy);
    await setting(p,initial);await check();await saved();
    await acceptFixtureRoundTrip();
    // A separately confirmed retained candidate lives inside the same staged
    // record, never in authoritative settings or a second database.
    const retain=prep.getByRole('button',{name:t('Confirm isolated candidate','确认保存隔离候选'),exact:true});
    const verified=()=>status(/candidate is saved and reverified/,/隔离候选已保存，并与当前来源/).waitFor();
    const noCandidate=()=>status(/No isolated candidate saved/,/未保存隔离候选/).waitFor();
    const revoke=prep.getByRole('button',{name:t('Revoke isolated candidate','撤销隔离候选'),exact:true});
    const approveRevoke=prep.getByRole('button',{name:t('Confirm candidate revocation','确认撤销候选'),exact:true});
    await noCandidate();await retain.scrollIntoViewIfNeeded();await layout(p);await shot(p,'candidate-entry');
    await estimate(1);await retain.click();await alert(/quota is too low/,/配额不足/).waitFor();assert.deepEqual(await stage(p),copy);await estimate(5e6);
    await check();await saved();
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){
        if(value?.candidateSnapshot){IDBObjectStore.prototype.put=put;throw new DOMException('Synthetic candidate quota','QuotaExceededError')}
        return put.call(this,value,key);
    }});
    await retain.click();await alert(/quota is too low/,/配额不足/).waitFor();assert.deepEqual(await stage(p),copy);
    await check();await saved();
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){
        if(value?.candidateSnapshot){IDBObjectStore.prototype.put=put;value={...value,candidateSnapshot:{...value.candidateSnapshot,resources:value.candidateSnapshot.resources.map((row,i)=>i?row:{...row,blob:new Blob([new Uint8Array(row.bytes)],{type:row.mime})})}}}
        return put.call(this,value,key);
    }});
    await retain.click();await alert(/could not be verified/,/核验失败/).waitFor();assert.deepEqual(await stage(p),copy);
    await check();await saved();
    await p.evaluate(()=>{const put=IDBObjectStore.prototype.put,read=Blob.prototype.arrayBuffer;IDBObjectStore.prototype.put=function(value,key){
        if(value?.candidateSnapshot){IDBObjectStore.prototype.put=put;Blob.prototype.arrayBuffer=function(){Blob.prototype.arrayBuffer=read;window.candidateHeld=true;return new Promise(resolve=>{window.releaseCandidateRead=()=>read.call(this).then(resolve)})}}
        return put.call(this,value,key);
    }});
    await retain.click();await p.waitForFunction(()=>window.candidateHeld===true);
    await prep.getByRole('button',{name:t('Cancel preparation','取消准备'),exact:true}).click();
    await status(/Preparation stopped/,/已停止准备操作/).waitFor();await p.evaluate(()=>window.releaseCandidateRead());assert.deepEqual(await stage(p),copy);
    await check();await saved();
    // Source changes after the actual put, before verification completes.
    await p.evaluate(({prefix,themes})=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){
        if(value?.candidateSnapshot){IDBObjectStore.prototype.put=put;localStorage.setItem(prefix+'lexible-custom-themes',themes)}
        return put.call(this,value,key);
    }},{prefix,themes:JSON.stringify({...themes,custom_blue:{...themes.custom_blue,name:'Changed during candidate'}})});
    await retain.click();await alert(/Image sources changed/,/图片来源已变化/).waitFor();assert.deepEqual(await stage(p),copy);
    await p.evaluate(prefix=>localStorage.removeItem(prefix+'lexible-custom-themes'),prefix);
    await setting(p,initial);await check();await saved();await retain.click();await verified();
    const retained=await stage(p),candidate=retained.candidateSnapshot;assert.deepEqual(candidate.plan,plan);
    assert.equal(candidate.resources.length,3);assert.equal(candidate.plan.references.length,6);
    assert(candidate.resources.every(row=>row.mimeType===row.mime&&hash(Buffer.from(row.blobBytes))===row.digest));
    const {candidateSnapshot:discard,...stagingOnly}=retained;assert.deepEqual(stagingOnly,copy);
    assert.deepEqual(await stageKeys(p),keys);assert.deepEqual(await original(p),stable);
    await status(/candidate is saved and reverified/,/隔离候选已保存，并与当前来源/).scrollIntoViewIfNeeded();
    await layout(p);await shot(p,'candidate-saved');
    // Diagnostic uses a fresh readonly stage snapshot and refreshes the quota
    // estimate on explicit recheck; it does not count unknown data as zero.
    await estimate(100);await recheck();
    await spaceRow('Staged Blobs','已暂存的 Blob').getByText(/432 B/).waitFor();
    await spaceRow('Retained candidate Blobs','保留候选的 Blob').getByText(/432 B/).waitFor();
    await spaceRow('Combined recognized bytes','两类已识别字节合计').getByText(/864 B/).waitFor();
    await space.getByRole('alert').getByText(t(/Estimated remaining quota is below/,/估算剩余配额小于/)).waitFor();
    await spaceRow('Combined recognized bytes','两类已识别字节合计').scrollIntoViewIfNeeded();await layout(p);await shot(p,'space-low');
    assert.deepEqual(await stage(p),retained);assert.deepEqual(await original(p),stable);
    // All three buttons only navigate to already-existing safe flows.
    const candidateLink=space.getByRole('button',{name:t('Go to candidate check and revocation','前往候选核对与撤销'),exact:true});
    await candidateLink.scrollIntoViewIfNeeded();await layout(p);await shot(p,'space-actions');
    await candidateLink.click();
    assert(await p.locator('#resource-import-title').evaluate(el=>el===document.activeElement));
    await space.getByRole('button',{name:t('Open staging clear confirmation','打开清除暂存确认'),exact:true}).click();
    const clearConfirm=p.getByRole('dialog',{name:t('Clear staged images','清除暂存图片'),exact:true});
    await clearConfirm.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();await clearConfirm.waitFor({state:'detached'});
    assert.deepEqual(await stage(p),retained);await open();
    await space.getByRole('button',{name:t('Open full V3 backup','打开完整 V3 备份'),exact:true}).click();
    const backupConfirm=p.getByRole('dialog',{name:t('Download full V3 backup','下载完整 V3 备份'),exact:true});
    await backupConfirm.getByRole('button',{name:t('Close','关闭'),exact:true}).click();await backupConfirm.waitFor({state:'detached'});
    assert.deepEqual(await stage(p),retained);
    await estimate(5e6);await p.reload();await p.getByTestId('app-shell').waitFor();await profile(p);await open();await check();await verified();
    assert.deepEqual(await stage(p),retained);
    const peer=await h.context.newPage();await ready(peer,url);
    await setting(peer,{'lexible-custom-themes':JSON.stringify({...themes,custom_blue:{...themes.custom_blue,name:'Peer source changed'}})});
    await status(/Sources or staging changed/,/来源或暂存已变化/).waitFor();await check();await alert(/candidate is stale or damaged/,/隔离候选过时或损坏/).waitFor();
    assert.equal(await retain.count(),0);await revoke.click();await prep.getByRole('button',{name:t('Cancel revocation','取消撤销'),exact:true}).click();
    assert.deepEqual(await stage(p),retained);
    await revoke.click();await approveRevoke.click();await status(/candidate was revoked or was absent/,/隔离候选已撤销或原本不存在/).waitFor();
    assert.deepEqual(await stage(p),copy);
    await setting(peer,initial);await peer.close();await check();await saved();await noCandidate();
    await acceptFixtureRoundTrip();
    await retain.click();await verified();
    // Unknown key is counted but never read or removed by diagnostic.
    await p.evaluate(name=>new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onsuccess=()=>{
        const db=q.result,tx=db.transaction('snapshots','readwrite');tx.objectStore('snapshots').put({sentinel:'synthetic unknown'},'unknown-fixture');
        tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
    }}),stageName);
    await recheck();await spaceRow('Unrecognized storage keys','未知存储键数').getByText('1',{exact:true}).waitFor();
    await space.getByRole('alert').getByText(t(/Unrecognized staging keys exist/,/发现未识别的暂存键/)).waitFor();
    await spaceRow('Unrecognized storage keys','未知存储键数').scrollIntoViewIfNeeded();await shot(p,'space-unknown');
    assert((await stageKeys(p)).includes('unknown-fixture'));
    // Deliberately malformed candidate metadata in the disposable fixture
    // must not give a false zero or total. Restore the same fixture afterward.
    async function damagedCandidate(restore){
        await p.evaluate(({name,restore})=>new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onsuccess=()=>{
            const db=q.result,tx=db.transaction('snapshots','readwrite'),store=tx.objectStore('snapshots'),get=store.get('verified');
            get.onsuccess=()=>{if(restore){store.put(window.savedCandidateForSpace,'verified');delete window.savedCandidateForSpace}
                else{const copy=get.result;window.savedCandidateForSpace=copy;store.put({...copy,candidateSnapshot:{...copy.candidateSnapshot,resources:[{digest:'invalid',blob:'not a Blob'}]}},'verified')}};
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        }}),{name:stageName,restore});
    }
    await damagedCandidate(false);await recheck();await spaceRow('Retained candidate Blobs','保留候选的 Blob').getByText(t('Unverified','无法核实'),{exact:true}).waitFor();
    await spaceRow('Combined recognized bytes','两类已识别字节合计').getByText(t('Unknown','未知'),{exact:true}).waitFor();
    await spaceRow('Combined recognized bytes','两类已识别字节合计').scrollIntoViewIfNeeded();await shot(p,'space-unverified');
    await damagedCandidate(true);await recheck();await spaceRow('Combined recognized bytes','两类已识别字节合计').getByText(/864 B/).waitFor();
    await close();
    // Actual V3 download and restore still use the original source, not the manifest.
    const titleV3=t('Download full V3 backup','下载完整 V3 备份');
    await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:titleV3,exact:true}).click();
    const v3=p.getByRole('dialog',{name:titleV3});
    const [download]=await Promise.all([p.waitForEvent('download'),v3.getByRole('button',{name:t('Download backup','下载备份'),exact:true}).click()]);
    const payload=await readV3Download(download);
    assert.equal(payload.localStorage.Portrait,avatar);assert.equal(payload.localStorage['lexible-custom-themes'],initial['lexible-custom-themes']);
    assert(!JSON.stringify(payload).includes('importPlan'));assert(!JSON.stringify(payload).includes('candidateSnapshot'));assert(!Object.hasOwn(payload.indexedDB,'snapshots'));
    await v3.getByRole('button',{name:t('Close','关闭'),exact:true}).click();await v3.waitFor({state:'detached'});
    await ready(q,url);await profile(q);await q.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
    const restore=q.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
    await restore.locator('input[type=file]').setInputFiles({name:'synthetic.ftbackup',mimeType:'application/octet-stream',buffer:fs.readFileSync(await download.path())});
    await restore.getByRole('button',{name:'Inspect file',exact:true}).click();await restore.getByRole('region',{name:'Backup summary'}).waitFor();
    const safe=q.waitForEvent('download');await restore.getByRole('button',{name:'Replace data and restore V3'}).click();await safe;
    await q.locator('.legacy-task-delete button.primary').click();await restore.waitFor({state:'hidden'});await q.reload();await q.getByTestId('app-shell').waitFor();
    const recovered=await original(q);assert.equal(recovered.settings[prefix+'Portrait'],avatar);assert.equal(recovered.settings[prefix+'lexible-custom-themes'],initial['lexible-custom-themes']);assert.equal(await stage(q),null);
    await q.waitForFunction(({avatar,wall})=>document.querySelector('.workspace-avatar')?.getAttribute('src')===avatar&&document.querySelector('[data-testid=timer-floating]')?.style.backgroundImage.includes(wall),{avatar,wall:images[1]});
    await shot(q,'restored');
    // Existing clear operation also removes the manifest; original images and DB remain untouched.
    const clearName=t('Clear staged images','清除暂存图片');await p.getByRole('button',{name:clearName,exact:true}).click();
    const clear=p.getByRole('dialog',{name:clearName});await clear.getByRole('button',{name:t('Confirm clearing staged images','确认清除暂存'),exact:true}).click();
    await clear.getByRole('status').getByText(t(/Staged images cleared/,/已清除暂存图片/)).waitFor();
    assert.deepEqual(await stage(p),{empty:true});assert((await stageKeys(p)).includes('unknown-fixture'));assert.deepEqual(await original(p),stable);
    assert.deepEqual(h.errors,[]);assert.deepEqual(target.errors,[]);assert.deepEqual(h.external,[]);assert.deepEqual(target.external,[]);
    console.log('PASS '+label+' exact version, bounded per-reference report, no new DB, explicit manifest, source bytes/IDs/links, cancel/quota/corrupt-write rollback, cross-tab staleness, reuse, V3 actual restore and original display, clear, layout, actual row rehearsal / repeats / rollback / quota / corrupt readback / source drift / cancellation; retained candidate / fault rollback / refresh / cross-tab stale / revoke / V3 exclusion / stage and candidate logical size / quota refresh / unknown keys / safe navigation');
 }catch(e){await shot(h.page,'failure').catch(()=>{});await shot(target.page,'target-failure').catch(()=>{});throw e}
 finally{await h.context.close();await target.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
