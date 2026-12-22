const {assert,fs,path,evidence,launch,contextFor,seedSettingsFixture,logicalSettings,readV3Download}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const dbName='PomodoroDB6';
async function open(browser,origin){
    const {page}=await contextFor(browser,origin,{locale:'en'});
    await page.goto(origin);
    await page.getByTestId('app-shell').waitFor();
    await page.waitForFunction(()=>!!localStorage.getItem('FocusTodo.forestState'));
    return page;
}
async function avatar(page){
    const [display,original,wallpaper]=await page.evaluate(()=>['red','green','blue'].map(color=>{
        const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;
        const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,16,16);
        return canvas.toDataURL();
    }));
    const {retainAvatarSource}=await import('../../standalone/services/avatar-source.mjs');
    return {portrait:retainAvatarSource(display,Buffer.from(original.split(',')[1],'base64')),wallpaper};
}
async function corruptWallpaper(page){
    await page.evaluate(dbName=>new Promise((resolve,reject)=>{
        const open=indexedDB.open(dbName,4);
        open.onsuccess=()=>{
            const db=open.result,tx=db.transaction(['ImageReference','ImageResource'],'readwrite');
            const reference=tx.objectStore('ImageReference').get(JSON.stringify(['custom_rescue','dataUrl']));
            reference.onsuccess=()=>{
                const store=tx.objectStore('ImageResource'),request=store.get(reference.result.resourceId);
                request.onsuccess=()=>{const row=request.result;row.bytes[0]^=1;store.put(row)};
            };
            tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)};
        };
        open.onerror=()=>reject(open.error);
    }),dbName);
}
async function main(){
    fs.mkdirSync(evidence,{recursive:true});
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch('chromium');
    try{
        const source=await open(browser,origin),images=await avatar(source);
        await seedSettingsFixture(source,'',{Portrait:images.portrait,'lexible-custom-themes':JSON.stringify({
            custom_rescue:{type:'custom',name:'Unreadable wallpaper',dataUrl:images.wallpaper,thumbnail:images.wallpaper},
        })});
        await corruptWallpaper(source);
        await source.context().addInitScript(()=>{
            if(new URLSearchParams(location.search).get('rescue')!=='1')return;
            const transaction=IDBDatabase.prototype.transaction,getAll=IDBObjectStore.prototype.getAll;
            window.avatarRescueWrites=[];
            IDBDatabase.prototype.transaction=function(stores,mode,...args){
                if(mode!=='readonly')window.avatarRescueWrites.push(mode);
                return transaction.call(this,stores,mode,...args);
            };
            IDBObjectStore.prototype.getAll=function(...args){
                window.avatarRescueWrites.push('getAll:'+this.name);
                return getAll.apply(this,args);
            };
        });
        await source.reload();
        await source.locator('#prototype-startup[data-state=error]').waitFor();
        await source.locator('#prototype-diagnostics .startup-rescue').click();
        await source.getByRole('button',{name:'Emergency avatar export'}).click();
        const [download]=await Promise.all([source.waitForEvent('download'),source.getByRole('button',{name:'Download emergency batch'}).click()]);
        const bytes=fs.readFileSync(await download.path()),payload=JSON.parse(bytes.subarray(9,-32));
        assert.equal(payload.kind,'profile-avatar');
        assert.equal(payload.values.portrait,images.portrait);
        assert.deepEqual(payload.missing,[]);
        assert.deepEqual(await source.evaluate(()=>window.avatarRescueWrites),[]);
        await source.getByRole('status').getByText(/Download started/).waitFor();
        await source.screenshot({path:path.join(evidence,'avatar-rescue-export.png')});

        const target=await open(browser,origin);
        await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=data]').click();
        await target.getByTestId('data-rescue-menu').click();
        await target.getByRole('button',{name:'Restore emergency avatar',exact:true}).click();
        const dialog=target.getByRole('dialog',{name:'Restore emergency avatar'});
        const load=contents=>dialog.locator('input[type=file]').setInputFiles({name:'avatar.ftrescue',mimeType:'application/octet-stream',buffer:contents});
        const prior=await logicalSettings(target);
        const corrupt=Buffer.from(bytes);corrupt[10]^=1;
        await load(corrupt);await dialog.getByRole('alert').getByText(/Checksum mismatch/).waitFor();
        assert.deepEqual(await logicalSettings(target),prior);
        await load(bytes);await dialog.getByRole('region',{name:'Batch summary'}).waitFor();
        await target.screenshot({path:path.join(evidence,'avatar-rescue-preview.png')});
        assert.deepEqual(await logicalSettings(target),prior);
        await target.evaluate(()=>{
            const add=IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add=function(...args){
                if(this.name==='ImageResource'){IDBObjectStore.prototype.add=add;throw new DOMException('Synthetic quota','QuotaExceededError')}
                return add.apply(this,args);
            };
        });
        await dialog.getByRole('button',{name:'Restore checked settings'}).click();
        await dialog.getByRole('alert').getByText(/Operation did not complete/).waitFor();
        assert.deepEqual(await logicalSettings(target),prior);
        await load(bytes);await dialog.getByRole('region',{name:'Batch summary'}).waitFor();
        await dialog.getByRole('button',{name:'Restore checked settings'}).click();
        await dialog.getByRole('status').getByText('Previewed avatar restored.').waitFor();
        assert.deepEqual(await logicalSettings(target),{...prior,Portrait:images.portrait});
        await dialog.getByRole('button',{name:'Close',exact:true}).click();
        await target.reload();await target.getByTestId('app-shell').waitFor();
        assert.equal((await logicalSettings(target)).Portrait,images.portrait);
        await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=data]').click();
        await target.getByTestId('data-export-menu').click();await target.getByRole('button',{name:'Download full V3 backup'}).click();
        const v3=target.getByRole('dialog',{name:'Download full V3 backup'});
        const [full]=await Promise.all([target.waitForEvent('download'),v3.getByRole('button',{name:'Download backup'}).click()]);
        assert.equal((await readV3Download(full)).localStorage.Portrait,images.portrait);
        console.log('PASS avatar rescue with damaged unrelated wallpaper, embedded original, checksum rejection, quota rollback, restored physical resources, reload and V3 export.');
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(error=>{console.error(error);process.exitCode=1});
