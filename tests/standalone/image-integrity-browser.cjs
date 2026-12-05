/* Production entry, synthetic browser profiles, no external image traffic. */
const {assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');

async function snapshot(page) {
    return page.evaluate(async ()=>{
        const db=await new Promise((resolve,reject)=>{
            const request=indexedDB.open('PomodoroDB6',3);
            request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
        });
        const keys=Array.from(db.objectStoreNames);
        const tx=db.transaction(keys,'readonly');
        const rows=await Promise.all(keys.map(key=>new Promise((resolve,reject)=>{
            const req=tx.objectStore(key).getAll();
            req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
        })));
        db.close();
        return {settings:{...localStorage},rows};
    });
}

(async()=>{
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    const {retainAvatarSource}=await import('../../standalone/services/avatar-source.mjs');
    fs.mkdirSync(evidence,{recursive:true});
    try {
        for(const [locale,mode] of [['en','light'],['zh-CN','dark']]){
            const zh=locale==='zh-CN';
            const t=(en,ch)=>zh?ch:en;
            const {page,context,external,errors}=await contextFor(browser,origin,{locale,colorScheme:mode,viewport:{width:375,height:720}});
            await page.goto(origin+'/index.html');await page.getByTestId('app-shell').waitFor();
            const title=t('Migration storage check · Local image integrity','迁移前空间预检 · 本地图片完整性');
            const search=t('Search settings','搜索设置');
            const section=t('Local image integrity','本地图片完整性');
            const dialog=page.getByRole('dialog',{name:title});
            const table=dialog.getByRole('table',{name:section,exact:true});
            const open=page.getByRole('button',{name:title,exact:true});
            const go=async()=>{
                await page.locator('[data-view=settings]').click();
                await page.getByRole('searchbox',{name:search}).fill(section);
                await page.getByRole('region',{name:t('Search results','搜索结果')}).getByRole('button',{name:title,exact:true}).click();
            };
            const image=await page.evaluate(()=>{
                const canvas=document.createElement('canvas');canvas.width=3;canvas.height=2;
                const ctx=canvas.getContext('2d');
                ctx.fillStyle='red';ctx.fillRect(0,0,3,2);
                const png=canvas.toDataURL();
                const jpeg=canvas.toDataURL('image/jpeg');
                ctx.fillStyle='blue';ctx.fillRect(0,0,3,2);
                return {png,jpeg,other:canvas.toDataURL(),webp:canvas.toDataURL('image/webp')};
            });
            const portrait=retainAvatarSource(image.png,Buffer.from(image.other.split(',')[1],'base64'));
            const truncated='data:image/png;base64,'+Buffer.from(image.png.split(',')[1],'base64').subarray(0,33).toString('base64');
            const seed=(settings)=>page.evaluate(settings=>{
                const keys=['Portrait','Theme','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.themeJournal','UnknownImage'];
                for(const k of keys)localStorage.removeItem(k);
                for(const [k,v] of Object.entries(settings))localStorage.setItem(k,v);
            },settings);
            const original={Portrait:image.png,Theme:'Sea','lexible-custom-themes':JSON.stringify({custom_older:{dataUrl:image.jpeg}})};
            await go();
            const counts=async (label,expected)=>{
                const heading=table.getByRole('rowheader',{name:label,exact:true});
                await heading.waitFor();
                assert.deepEqual(await heading.locator('..').getByRole('cell').allTextContents(),expected.map(String));
            };
            let downloads=0;page.on('download',()=>downloads++);
            await open.click();
            await table.waitFor();
            await counts(t('Avatar','头像'),[0,0,0]);
            await dialog.getByText(t('Built-in or default theme','内置或默认主题'),{exact:true}).waitFor();
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            await seed(original);
            const before=await snapshot(page);
            await open.click();await table.waitFor();
            await counts(t('Avatar','头像'),[1,0,0]);
            await counts(t('Avatar original','头像原图'),[0,0,0]);
            await counts(t('Wallpaper display','壁纸显示图'),[1,0,0]);
            await counts(t('Wallpaper thumbnail','壁纸缩略图'),[0,0,0]);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            assert(await open.evaluate(el=>el===document.activeElement));
            assert(JSON.stringify(await snapshot(page))===JSON.stringify(before),'Legacy image check changed persisted data');

            const setEstimate=remaining=>page.evaluate(available=>{
                Object.defineProperty(Object.getPrototypeOf(navigator.storage),'estimate',{configurable:true,
                    value:available===null?undefined:async()=>({usage:5000,quota:5000+available})});
            },remaining);
            const measuredBytes=image.png.length+image.jpeg.length;
            for(const delta of [-1,1]){
                await setEstimate(measuredBytes+delta);
                await open.click();await table.waitFor();
                const warning=dialog.getByText(t(/remaining quota is below the measured image data size/,/估算剩余空间小于已测得的图片数据量/));
                if(delta<0)await warning.waitFor();else assert.equal(await warning.count(),0);
                await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            }
            await setEstimate(null);
            await seed({Portrait:portrait,Theme:'custom_missing',
                'lexible-active-custom-theme':'custom_missing',
                'lexible-custom-themes':JSON.stringify({
                    custom_old:{dataUrl:image.webp,originalDataUrl:image.other},
                    custom_shared:{dataUrl:image.other.replace('data:image/','data:IMAGE/'),thumbnail:image.png},
                    custom_damaged:{dataUrl:'data:image/png;base64,bad!',thumbnail:truncated},
                    custom_unclassified:{dataUrl:'https://example.invalid/never-read.png'},
                    unknown:{dataUrl:image.other}
                }),UnknownImage:image.png});
            const mixed=await snapshot(page);
            await open.click();await table.waitFor();
            await counts(t('Avatar original','头像原图'),[1,0,0]);
            await counts(t('Wallpaper display','壁纸显示图'),[2,1,1]);
            await counts(t('Wallpaper original','壁纸原图'),[1,0,0]);
            await counts(t('Wallpaper thumbnail','壁纸缩略图'),[1,1,0]);
            await dialog.getByText(t('Active theme image is missing','当前主题缺少本地图片'),{exact:true}).waitFor();
            await dialog.getByText(t(/Same-byte groups among readable images: 1 · entries: 3/,/内容完全相同的组数：1，涉及图片数：3/)).waitFor();
            await dialog.getByText(t(/Storage estimates are unavailable/,/未提供存储估算/)).waitFor();
            assert(await dialog.evaluate(el=>{
                const area=el.querySelector('.migration-storage-scroll');
                return el.getBoundingClientRect().width<=innerWidth&&area.scrollWidth<=area.clientWidth+1;
            }));
            await table.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'image-integrity-'+mode+'-375.png')});
            await dialog.getByText(t(/Same-byte groups among readable images/,/内容完全相同的组数/)).scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'image-integrity-'+mode+'-375-findings.png')});
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            assert(JSON.stringify(await snapshot(page))===JSON.stringify(mixed),'Mixed image check changed persisted data');

            await seed({...original,'lexible-custom-themes':'{'});
            await open.click();await table.waitFor();
            await dialog.getByText(t(/local wallpaper library is malformed/,/壁纸库结构损坏/)).waitFor();
            await counts(t('Wallpaper display','壁纸显示图'),['—','—','—']);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            await seed({...original,'FocusTodo.themeJournal':'interrupted'});
            await open.click();
            await dialog.getByText(t(/Could not read a consistent image inventory/,/无法读取一致的图片设置/)).waitFor();
            assert.equal(await table.count(),0);
            assert.equal((await snapshot(page)).settings['FocusTodo.themeJournal'],'interrupted');
            await seed(original);
            const retry=dialog.getByRole('button',{name:t('Check images again','重新检查图片')});
            await retry.press('Enter');await table.waitFor();
            await counts(t('Wallpaper display','壁纸显示图'),[1,0,0]);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});

            const controls=await page.evaluateHandle(()=>{
                const decode=Image.prototype.decode, revoke=URL.revokeObjectURL;
                const state={started:false,released:false};
                let source;
                Image.prototype.decode=function(){
                    if(!this.src.startsWith('blob:'))return decode.call(this);
                    source=this.src;state.started=true;
                    return new Promise(()=>{});
                };
                URL.revokeObjectURL=value=>{
                    if(value===source)state.released=true;
                    return revoke.call(URL,value);
                };
                return {state,restore(){Image.prototype.decode=decode;URL.revokeObjectURL=revoke}};
            });
            await open.click();
            await page.waitForFunction(controls=>controls.state.started,controls);
            assert.equal(await table.count(),0);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            assert(await controls.evaluate(probe=>probe.state.released));
            await controls.evaluate(probe=>probe.restore());
            await open.click();await table.waitFor();
            await counts(t('Wallpaper display','壁纸显示图'),[1,0,0]);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});

            await page.setViewportSize({width:1280,height:850});
            await page.reload();await page.getByTestId('app-shell').waitFor();await go();await open.click();
            await counts(t('Wallpaper display','壁纸显示图'),[1,0,0]);
            await dialog.getByText(t('Built-in or default theme','内置或默认主题'),{exact:true}).waitFor();
            await table.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'image-integrity-'+mode+'-1280.png')});
            assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.equal(downloads,0);
            await context.close();
            console.log('PASS production image integrity '+locale+' '+mode+': empty, old, mixed, malformed, retry, decode cancellation, refreshed desktop, near-quota, no writes or downloads');
        }
    } finally {
        await browser.close();
        await new Promise(resolve=>server.close(resolve));
    }
})().catch(error=>{console.error(error.stack);process.exitCode=1});
