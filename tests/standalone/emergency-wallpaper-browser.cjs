const {assert,fs,path,evidence,launch,contextFor,seedSettingsFixture,logicalSettings,readV3Download,waitForestReady}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');

async function main(){
    fs.mkdirSync(evidence,{recursive:true});
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch(process.env.FOCUS_WALLPAPER_RESCUE_ENGINE||'chromium');
    let source,target;
    try{
        const open=async()=>{
            const {page}=await contextFor(browser,origin,{locale:'en'});
            await page.goto(origin);await page.getByTestId('app-shell').waitFor();await waitForestReady(page);
            return page;
        };
        source=await open();target=await open();
        const [dataUrl,originalDataUrl,thumbnail,brokenImage]=await source.evaluate(()=>['red','green','blue','orange'].map(color=>{
            const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;
            const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,16,16);
            return canvas.toDataURL();
        }));
        const row={type:'custom',name:'Readable wallpaper',originalName:'test.png',createdAt:100,dataUrl,originalDataUrl,thumbnail,
            crop:{x:0,y:0,width:16,height:16}};
        await seedSettingsFixture(source,'',{'lexible-custom-themes':JSON.stringify({
            custom_broken:{...row,name:'Partly damaged wallpaper',dataUrl:brokenImage},custom_readable:row,
        })});
        await source.evaluate(()=>new Promise((resolve,reject)=>{
            const request=indexedDB.open('PomodoroDB6',4);
            request.onsuccess=()=>{
                const db=request.result,tx=db.transaction(['ImageReference','ImageResource'],'readwrite');
                const ref=tx.objectStore('ImageReference').get(JSON.stringify(['custom_broken','dataUrl']));
                ref.onsuccess=()=>{
                    const store=tx.objectStore('ImageResource'),get=store.get(ref.result.resourceId);
                    get.onsuccess=()=>{const value=get.result;value.bytes[0]^=1;store.put(value)};
                };
                tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);
            };
        }));
        await source.context().addInitScript(()=>{
            if(new URLSearchParams(location.search).get('rescue')!=='1')return;
            const transaction=IDBDatabase.prototype.transaction,getAll=IDBObjectStore.prototype.getAll;
            window.wallpaperRescueWrites=[];
            IDBDatabase.prototype.transaction=function(stores,mode,...args){
                if(mode!=='readonly')window.wallpaperRescueWrites.push(mode);
                return transaction.call(this,stores,mode,...args);
            };
            IDBObjectStore.prototype.getAll=function(...args){
                window.wallpaperRescueWrites.push('getAll:'+this.name);
                return getAll.apply(this,args);
            };
        });
        await source.reload();await source.locator('#prototype-startup[data-state=error]').waitFor();
        await source.locator('#prototype-diagnostics .startup-rescue').click();
        await source.getByRole('button',{name:'Emergency wallpaper export',exact:true}).click();
        const select=source.getByLabel('Wallpaper',{exact:true}),variant=source.getByLabel('Save',{exact:true});
        const download=source.getByRole('button',{name:'Download',exact:true});
        await select.selectOption('custom_broken');
        await download.click();await source.getByRole('alert').getByText(/could not be verified/).waitFor();
        async function save(field){
            await variant.selectOption(field);
            const [file]=await Promise.all([source.waitForEvent('download'),download.click()]);
            return fs.readFileSync(await file.path());
        }
        assert.deepEqual(await save('originalDataUrl'),Buffer.from(originalDataUrl.split(',')[1],'base64'));
        assert.deepEqual(await save('thumbnail'),Buffer.from(thumbnail.split(',')[1],'base64'));
        await select.selectOption('custom_readable');
        const file=await save('');
        assert.deepEqual(JSON.parse(file.subarray(9,-32)).row,row);
        assert.deepEqual(await source.evaluate(()=>window.wallpaperRescueWrites),[]);
        await source.screenshot({path:path.join(evidence,'wallpaper-rescue-export.png')});

        await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=account]').click();
        const entry=target.getByRole('button',{name:'Restore emergency wallpaper',exact:true});
        async function openRestore(){await target.getByTestId('data-rescue-menu').click();await entry.click()}
        await openRestore();
        const dialog=target.getByRole('dialog',{name:'Restore emergency wallpaper'});
        const preview=dialog.getByRole('region',{name:'Batch summary'});
        const load=async bytes=>{
            const [chooser]=await Promise.all([target.waitForEvent('filechooser'),dialog.getByRole('button',{name:'Choose emergency file'}).click()]);
            await chooser.setFiles({name:'wallpaper.ftrescue',mimeType:'application/octet-stream',buffer:bytes});
        };
        const before=await logicalSettings(target),corrupt=Buffer.from(file);
        corrupt[14]^=1;
        await load(corrupt);await dialog.getByRole('alert').getByText('The file checksum does not match.').waitFor();
        await load(file);await preview.getByText('Readable wallpaper').waitFor();
        await target.screenshot({path:path.join(evidence,'wallpaper-rescue-preview.png')});
        await dialog.getByRole('button',{name:'Close',exact:true}).last().click();await dialog.waitFor({state:'detached'});
        assert.deepEqual(await logicalSettings(target),before);
        await openRestore();await load(file);await preview.waitFor();
        await target.evaluate(()=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(...args){
                if(this.name==='ImageSettings'){IDBObjectStore.prototype.put=put;throw new DOMException('Synthetic quota','QuotaExceededError')}
                return put.apply(this,args);
            };
        });
        const apply=dialog.getByRole('button',{name:'Add wallpaper copy'});
        await apply.click();await dialog.getByRole('alert').getByText(/could not be verified or saved/).waitFor();
        assert.deepEqual(await logicalSettings(target),before);
        await load(file);await preview.waitFor();
        await apply.click();await dialog.getByText(/wallpaper copy was added/).waitFor();
        const after=await logicalSettings(target),themeLibrary=JSON.parse(after['lexible-custom-themes']);
        assert.deepEqual(Object.values(themeLibrary),[row]);assert(!Object.hasOwn(themeLibrary,'custom_readable'));
        const {['lexible-custom-themes']:added,...other}=after;
        assert.deepEqual(other,before);
        await target.reload();await target.getByTestId('app-shell').waitFor();
        assert.equal((await logicalSettings(target))['lexible-custom-themes'],added);
        await target.locator('[data-view=settings]').click();await target.locator('[data-settings-tab=account]').click();
        await target.getByTestId('data-export-menu').click();await target.getByRole('button',{name:'Download full V3 backup'}).click();
        const [backup]=await Promise.all([target.waitForEvent('download'),target.getByRole('button',{name:'Download backup'}).click()]);
        assert.equal((await readV3Download(backup)).localStorage['lexible-custom-themes'],added);
        console.log('PASS wallpaper rescue: read-only damaged library, exact independent original and thumbnail, checksum, cancel, rollback, copy, reload and V3.');
    }catch(error){
        await source?.screenshot({path:path.join(evidence,'source-failure.png')}).catch(()=>{});
        await target?.screenshot({path:path.join(evidence,'target-failure.png')}).catch(()=>{});
        throw error;
    }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(error=>{console.error(error);process.exitCode=1});
