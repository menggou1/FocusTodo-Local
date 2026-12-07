/* Production UI and separate synthetic browser profiles. */
const {readV3Download, assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const stageDB='PomodoroDB6-image-stage';

async function persistentSource(page) {
    return page.evaluate(async ()=>{
        const req=indexedDB.open('PomodoroDB6');
        const db=await new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
        const names=Array.from(db.objectStoreNames), tx=db.transaction(names,'readonly');
        const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{
            const read=tx.objectStore(name).getAll();
            read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);
        })));
        db.close();
        return {settings:Object.fromEntries(Object.entries(localStorage).sort(([a],[b])=>a.localeCompare(b))),rows:Object.fromEntries(names.map((name,i)=>[name,rows[i]]))};
    });
}

async function readStage(page, exists) {
    const result=await page.evaluate(async dbName=>{
        if(!(await indexedDB.databases()).some(db=>db.name===dbName))return null;
        const open=indexedDB.open(dbName);
        const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
        const req=db.transaction('snapshots').objectStore('snapshots').get('verified');
        const row=await new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
        db.close();
        if(!row)return {empty:true};
        return {version:row.version, activeTheme:row.activeTheme, refs:row.refs,
            resources:await Promise.all(row.resources.map(async ({digest,blob})=>({
                digest, isBlob:blob instanceof Blob,
                verified:digest===Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join(''),
                size:blob.size,
            })))};
    },stageDB);
    if(exists)assert(result&&result.resources.every(row=>row.isBlob&&row.verified));
    return result;
}

(async()=>{
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    const {createHash}=require('node:crypto');
    const {retainAvatarSource}=await import('../../standalone/services/avatar-source.mjs');
    fs.mkdirSync(evidence,{recursive:true});
    try {
        for(const [locale,mode] of [['en','light'],['zh-CN','dark']]){
            const t=(en,zh)=>locale==='zh-CN'?zh:en;
            const options={locale,colorScheme:mode,viewport:{width:375,height:720}};
            const {page,context,errors,external}=await contextFor(browser,origin,options);
            let current=page;
            const ready=async()=>{
                await current.goto(origin+'/index.html');
                await current.getByTestId('app-shell').waitFor();
            };
            await ready();
            const images=await current.evaluate(()=>{
                const canvas=document.createElement('canvas');canvas.width=4;canvas.height=3;
                const ctx=canvas.getContext('2d');
                return ['red','blue','lime'].map(color=>{ctx.fillStyle=color;ctx.fillRect(0,0,4,3);return canvas.toDataURL()});
            });
            const bytes=url=>Buffer.from(url.split(',')[1],'base64');
            const digest=url=>createHash('sha256').update(bytes(url)).digest('hex');
            const avatar=retainAvatarSource(images[0],bytes(images[1]));
            const setting={
                Portrait:avatar,Theme:'custom_blue','lexible-active-custom-theme':'custom_blue',
                'lexible-custom-themes':JSON.stringify({
                    custom_blue:{dataUrl:images[1],originalDataUrl:images[0],thumbnail:images[1]},
                    custom_older:{dataUrl:images[0]},
                    custom_bad:{dataUrl:'data:image/png;base64,broken!'},
                    __bing_daily__:{dataUrl:images[2],type:'bing'},
                    unknown_row:{dataUrl:images[2]},
                }),UnknownImage:images[2],
            };
            const seed= (portrait = avatar)=>current.evaluate(obj=>{
                for(const [key,value] of Object.entries(obj))localStorage.setItem(key,value);
            },{...setting,Portrait:portrait});
            const estimate=remaining=>current.evaluate(n=>{
                Object.defineProperty(Object.getPrototypeOf(navigator.storage),'estimate',{configurable:true,
                    value:n===null?undefined:async()=>({usage:10000,quota:10000+n})});
            },remaining);
            const title=t('Migration storage check · Local image integrity','迁移前空间预检 · 本地图片完整性');
            const open=async()=>{
                const account=current.locator('[data-settings-tab=account]');
                if(!await account.isVisible())await current.locator('[data-view=settings]').click();
                await account.click();
                await current.getByRole('button',{name:title,exact:true}).click();
            };
            const dialog=()=>current.getByRole('dialog',{name:title,exact:true});
            const trial=()=>dialog().getByRole('region',{name:t('Image staging trial','图片暂存试运行')});
            const button=(en,zh)=>trial().getByRole('button',{name:t(en,zh),exact:true});
            const close=async()=>{await current.keyboard.press('Escape');await dialog().waitFor({state:'detached'})};
            const confirm=()=>button('Confirm and verify copy','确认暂存并核验');
            const prepare=async()=>{await button('Prepare staging copy','准备暂存副本').click();await confirm().waitFor()};
            const summary=(en,zh,value)=>trial().getByRole('rowheader',{name:t(en,zh),exact:true}).locator('..').getByRole('cell',{name:String(value),exact:true}).waitFor();
            const clearingName=t('Clear staged images','清除暂存图片');
            const clearing=p=>p.getByRole('dialog',{name:clearingName,exact:true});
            const clearButton=p=>clearing(p).getByRole('button',{name:t('Confirm clearing staged images','确认清除暂存'),exact:true});
            const openClear=async(p)=>{
                const account=p.locator('[data-settings-tab=account]');
                if(!await account.isVisible())await p.locator('[data-view=settings]').click();
                await account.click();
                await p.getByRole('button',{name:clearingName,exact:true}).click();
            };
            const closeClear=async p=>{await p.keyboard.press('Escape');await clearing(p).waitFor({state:'detached'})};
            const checkOriginal=async before=>{
                const after=await persistentSource(current);
                const differences=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>JSON.stringify(a[key])!==JSON.stringify(b[key]));
                assert.deepEqual(differences(before.settings,after.settings),[],'Source setting keys changed');
                assert.deepEqual(differences(before.rows,after.rows),[],'Source IndexedDB stores changed');
            };

            await openClear(current);
            await clearButton(current).click();
            await clearing(current).getByRole('status').getByText(t(/no staged images/,/没有暂存图片/)).waitFor();
            assert.equal(await readStage(current,false),null);
            await closeClear(current);

            await open();
            await button('Prepare staging copy','准备暂存副本').click();
            await trial().getByRole('status').getByText(t(/No eligible local images/,/未发现可暂存/)).waitFor();
            assert.equal(await readStage(current,false),null);
            await close();

            await seed();
            const before=await persistentSource(current);
            // The estimate apart from this synthetic guard has no effect on old data.
            await estimate(65535);await open();await prepare();
            await summary('Eligible references','可暂存引用',6);
            await summary('Distinct image contents','不同图片内容',3);
            await summary('Image entries left out','未暂存的图片项',1);
            await summary('Library entries outside the trial','未纳入的库条目',2);
            await confirm().scrollIntoViewIfNeeded();
            await current.screenshot({path:path.join(evidence,'stage-confirm-'+mode+'-375.png')});
            await button('Cancel staging','取消暂存').click();
            assert.equal(await readStage(current,false),null);
            await prepare();await confirm().click();
            await trial().getByRole('alert').getByText(t(/quota is too low/,/配额不足/)).waitFor();
            assert.equal(await readStage(current,false),null);await checkOriginal(before);
            await estimate(5e6);
            await prepare();await confirm().click();
            await trial().getByRole('status').getByText(t(/verified byte for byte/,/逐字节核验/)).waitFor();
            await summary('Verified references','已核验引用',6);
            await trial().getByRole('status').scrollIntoViewIfNeeded();
            assert(await dialog().evaluate(el=>{
                const content=el.querySelector('.migration-storage-scroll');
                return el.clientWidth<=innerWidth&&content.scrollWidth<=content.clientWidth+1;
            }));
            await current.screenshot({path:path.join(evidence,'stage-result-'+mode+'-375.png')});
            const first=await readStage(current,true);
            assert.equal(first.version,1);assert.equal(first.activeTheme,'custom_blue');
            assert.equal(first.refs.length,6);assert.equal(first.resources.length,3);
            const reference=(role,id)=>first.refs.find(ref=>ref.kind===role&&ref.themeId===id);
            for(const [role,id,url] of [['avatar',null,avatar],['avatarOriginal',null,images[1]],
                ['wallpaper','custom_blue',images[1]],['thumbnail','custom_blue',images[1]],
                ['wallpaperOriginal','custom_blue',images[0]],['wallpaper','custom_older',images[0]]])
                assert.equal(reference(role,id).digest,digest(url));
            await checkOriginal(before);

            await prepare();
            await current.evaluate(portrait=>localStorage.setItem('Portrait',portrait),images[2]);
            const changed=await persistentSource(current);
            await confirm().click();
            await trial().getByRole('alert').getByText(t(/Image settings changed/,/图片设置已变化/)).waitFor();
            assert.deepEqual(await readStage(current,true),first);await checkOriginal(changed);
            await prepare();
            await current.evaluate(()=>{
                const put=IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put=function(value,key){
                    if(this.name==='snapshots'){
                        IDBObjectStore.prototype.put=put;
                        value={...value,resources:value.resources.map((row,i)=>i?row:{...row,blob:new Blob([new Uint8Array(row.blob.size)])})};
                    }
                    return put.call(this,value,key);
                };
            });
            await confirm().click();
            await trial().getByRole('alert').getByText(t(/Read-back bytes did not match/,/读回的字节/)).waitFor();
            assert.deepEqual(await readStage(current,true),first);await checkOriginal(changed);

            await prepare();
            await current.evaluate(()=>{
                const put=IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put=function(value,key){
                    if(this.name==='snapshots'){
                        IDBObjectStore.prototype.put=put;
                        throw new DOMException('Synthetic quota rejection','QuotaExceededError');
                    }
                    return put.call(this,value,key);
                };
            });
            await confirm().click();
            await trial().getByRole('alert').getByText(t(/quota is too low/,/配额不足/)).waitFor();
            assert.deepEqual(await readStage(current,true),first);await checkOriginal(changed);

            await prepare();
            await current.evaluate(()=>{
                const original=Blob.prototype.arrayBuffer;
                Blob.prototype.arrayBuffer=function(){
                    Blob.prototype.arrayBuffer=original;
                    window.stageReadBackStarted=true;
                    return new Promise(()=>{});
                };
            });
            await confirm().click();
            await current.waitForFunction(()=>window.stageReadBackStarted===true);
            await current.close();

            // A new tab in the same profile sees only the previous verified commit.
            current=await context.newPage();
            await current.setViewportSize({width:1280,height:850});
            await ready();
            assert.deepEqual(await readStage(current,true),first);
            await checkOriginal(changed);
            await estimate(null);
            await open();await prepare();await confirm().click();
            await trial().getByRole('status').getByText(t(/verified byte for byte/,/逐字节核验/)).waitFor();
            const updated=await readStage(current,true);
            assert.notDeepEqual(updated.refs,first.refs);
            assert.equal(updated.refs.find(ref=>ref.kind==='avatar').digest,digest(images[2]));
            await prepare();await confirm().click();
            await trial().getByRole('status').getByText(t(/was verified again/,/重新核验通过/)).waitFor();
            assert.deepEqual(await readStage(current,true),updated);await checkOriginal(changed);
            await trial().getByRole('status').scrollIntoViewIfNeeded();
            await current.screenshot({path:path.join(evidence,'stage-reused-'+mode+'-1280.png')});
            await close();
            await openClear(current);await closeClear(current);
            assert.deepEqual(await readStage(current,true),updated);
            const second=await context.newPage();
            await second.goto(origin+'/index.html');
            await second.getByTestId('app-shell').waitFor();
            await openClear(current);
            const lock=await second.evaluateHandle(()=>{
                const state={held:false,release:()=>{}};
                void navigator.locks.request('PomodoroDB6:write',()=>{
                    state.held=true;
                    return new Promise(resolve=>{state.release=resolve});
                });
                return state;
            });
            await second.waitForFunction(state=>state.held,lock);
            await clearButton(current).click();
            await clearing(current).getByRole('status').getByText(t(/Clearing the staged copy/,/正在清除暂存/)).waitFor();
            await closeClear(current);
            await lock.evaluate(state=>state.release());
            assert.deepEqual(await readStage(second,true),updated);

            await openClear(current);
            await current.evaluate(()=>{
                const remove=IDBObjectStore.prototype.delete;
                IDBObjectStore.prototype.delete=function(key){
                    const request=remove.call(this,key);
                    if(this.name==='snapshots'){
                        IDBObjectStore.prototype.delete=remove;
                        this.transaction.abort();
                    }
                    return request;
                };
            });
            await clearButton(current).click();
            await clearing(current).getByRole('alert').getByText(t(/Could not confirm/,/无法确认/)).waitFor();
            assert.deepEqual(await readStage(current,true),updated);
            await closeClear(current);

            await open();await prepare();
            await openClear(second);
            await clearButton(second).click();
            await clearing(second).getByRole('status').getByText(t(/Staged images cleared/,/已清除暂存图片/)).waitFor();
            await second.screenshot({path:path.join(evidence,'stage-cleared-'+mode+'-375.png')});
            assert.deepEqual(await readStage(second,false),{empty:true});
            await confirm().click();
            await trial().getByRole('alert').getByText(t(/copy was cleared/,/已清除暂存/)).waitFor();
            await close();
            await closeClear(second);
            await second.reload();await second.getByTestId('app-shell').waitFor();
            assert.deepEqual(await readStage(second,false),{empty:true});
            await openClear(second);await clearButton(second).click();
            await clearing(second).getByRole('status').getByText(t(/no staged images/,/没有暂存图片/)).waitFor();
            await closeClear(second);await second.close();
            await checkOriginal(changed);

            if(mode==='light'){
                await open();await prepare();await confirm().click();
                await trial().getByRole('status').getByText(/verified byte for byte/).waitFor();
                await close();
                await current.getByRole('button',{name:'Delete data',exact:true}).click();
                const reset=current.getByRole('dialog',{name:'Reset app data',exact:true});
                await reset.getByText(/This reset leaves the separate image staging copy/).waitFor();
                await reset.getByRole('button',{name:clearingName,exact:true}).click();
                await clearing(current).waitFor();
                await closeClear(current);
                assert.deepEqual(await readStage(current,true),updated);
                await current.getByRole('button',{name:'Delete data',exact:true}).click();
                await reset.getByText(/This reset leaves the separate image staging copy/).waitFor();
                await current.screenshot({path:path.join(evidence,'stage-reset-scope.png')});
                let attemptedDownloads=0;
                const countDownload=()=>attemptedDownloads++;
                current.on('download',countDownload);
                await reset.locator('button.primary').click();
                await reset.getByRole('alert').filter({hasText:'Deletion did not complete'}).waitFor();
                assert.equal(attemptedDownloads,0);
                await checkOriginal(changed);
                await reset.getByRole('button',{name:'Cancel',exact:true}).click();
                await reset.waitFor({state:'detached'});
                current.off('download',countDownload);
                // Remove the synthetic corruption from this fixture for the successful reset case.
                await current.evaluate(()=>{
                    const key='lexible-custom-themes', themes=JSON.parse(localStorage.getItem(key));
                    delete themes.custom_bad;
                    localStorage.setItem(key,JSON.stringify(themes));
                });
                await current.getByRole('button',{name:'Delete data',exact:true}).click();
                const [download]=await Promise.all([
                    current.waitForEvent('download'),reset.locator('button.primary').click(),
                ]);
                const safe=await readV3Download(download);
                assert(safe.localStorage.Portrait===images[2],'Reset backup omitted the original app avatar');
                assert(!Object.hasOwn(safe.indexedDB,'snapshots'),'Reset backup unexpectedly contains the stage store');
                await current.locator('.legacy-task-delete button.primary').click();
                await reset.waitFor({state:'detached'});
                const after=await persistentSource(current);
                assert(after.settings.Portrait==null||after.settings.Portrait==='img/header-portrait.png','App reset did not remove its custom avatar');
                assert.equal(after.settings['lexible-custom-themes'],undefined);
                assert.equal(after.settings.UnknownImage,images[2]);
                assert.deepEqual(await readStage(current,true),updated);
                await openClear(current);await clearButton(current).click();
                await clearing(current).getByRole('status').getByText(/Staged images cleared/).waitFor();
                assert.deepEqual(await readStage(current,false),{empty:true});
            }
            assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
            await context.close();
            console.log('PASS production image stage '+locale+' '+mode+': explicit confirmation, SHA-256/byte readback, with deduplicated references, source/quota failure, rollback, interruption, restart and reuse, separate clear and stale cross-tab confirmation');
        }
    } finally {
        await browser.close();
        await new Promise(resolve=>server.close(resolve));
    }
})().catch(error=>{console.error(error.stack);process.exitCode=1});
