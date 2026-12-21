/* Built entries, synthetic browser profiles, no external image traffic. */
const {assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.env.FOCUS_IMAGE_INTEGRITY_STANDALONE==='1';
const prefix=standalone?'FocusTodoStandalone.data.':'';
const databaseName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';

async function snapshot(page) {
    return page.evaluate(async ({databaseName,prefix})=>{
        const db=await new Promise((resolve,reject)=>{
            const request=indexedDB.open(databaseName,3);
            request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
        });
        const keys=Array.from(db.objectStoreNames);
        const tx=db.transaction(keys,'readonly');
        const rows=await Promise.all(keys.map(key=>new Promise((resolve,reject)=>{
            const req=tx.objectStore(key).getAll();
            req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
        })));
        db.close();
        const settings=Object.fromEntries(Object.entries(localStorage)
            .filter(([key])=>key.startsWith(prefix)).map(([key,value])=>[key.slice(prefix.length),value]));
        return {settings,rows};
    },{databaseName,prefix});
}

(async()=>{
    const server=standalone?createStandaloneServer():createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    const {retainAvatarSource,pngChunkChecksum}=await import('../../standalone/services/avatar-source.mjs');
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
            const report=dialog.getByRole('region',{name:t('Duplicate image content','重复图片内容'),exact:true});
            const estimate=t('Estimated duplicate bytes in verified groups:','已核验的重复字节估计：');
            const partial=t('Verification is incomplete.','核验不完整。');
            const estimateBytes=async bytes=>{
                const row=report.getByText(estimate,{exact:false});
                await row.waitFor();
                assert.equal(await row.locator('strong').textContent(),bytes+' B');
            };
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
            const seed=(settings)=>page.evaluate(({settings,prefix})=>{
                const keys=['Portrait','Theme','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.themeJournal','UnknownImage'];
                for(const k of keys)localStorage.removeItem(prefix+k);
                for(const [k,v] of Object.entries(settings))localStorage.setItem(prefix+k,v);
            },{settings,prefix});
            const original={Portrait:image.png,Theme:'Sea','lexible-custom-themes':JSON.stringify({custom_older:{dataUrl:image.jpeg}})};
            const verifyTiledDialog=async width=>{
                const tile=dialog.locator('header>.legacy-dialog-tile');
                await tile.evaluate(img=>img.decode());
                assert.equal(await tile.getAttribute('alt'),'');
                const geometry=()=>dialog.evaluate(el=>{
                    const header=el.querySelector('header'),title=header.querySelector('h2');
                    const body=el.querySelector('.migration-storage-scroll'),footer=el.querySelector('footer');
                    const bounds=node=>node.getBoundingClientRect().toJSON();
                    const text=document.createRange();text.selectNodeContents(title);
                    return {panel:bounds(el),header:bounds(header),title:bounds(title),body:bounds(body),footer:bounds(footer),
                        tile:bounds(header.querySelector('img')),lines:Array.from(text.getClientRects(),rect=>rect.toJSON()),
                        buttons:Array.from(footer.querySelectorAll('button'),bounds),
                        overflow:body.scrollHeight-body.clientHeight};
                });
                const before=await geometry();
                assert.equal(before.tile.width,44);
                assert.equal(before.tile.height,44);
                assert(before.title.left>=before.tile.right&&before.header.bottom<=before.body.top,
                    JSON.stringify(before));
                assert(before.lines.every(line=>line.right<=before.header.right+1&&line.bottom<=before.body.top),
                    JSON.stringify(before.lines));
                if(width===375)assert(before.lines.length>1,'Long title wraps at 375 px');
                assert(before.buttons.every(button=>button.width>0&&button.left>=before.panel.left&&
                    button.right<=before.panel.right&&button.top>=before.body.bottom&&button.bottom<=before.panel.bottom));
                assert(before.overflow>0);
                await page.screenshot({path:path.join(evidence,'image-tile-'+mode+'-'+width+'-top.png')});
                const body=dialog.locator('.migration-storage-scroll');
                await body.press('End');
                await page.waitForFunction(()=>{
                    const body=document.querySelector('.migration-storage-scroll');
                    return body.scrollTop>0&&body.scrollHeight-body.clientHeight-body.scrollTop<=1;
                });
                const after=await geometry();
                assert.deepEqual(after.header,before.header);
                assert.deepEqual(after.footer,before.footer);
                await page.screenshot({path:path.join(evidence,'image-tile-'+mode+'-'+width+'-end.png')});
            };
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
            await estimateBytes(0);
            assert.equal(await report.getByText(partial).count(),0);
            assert.equal(await report.locator('details').count(),0);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            await seed(original);
            const before=await snapshot(page);
            await open.click();await table.waitFor();
            await counts(t('Avatar','头像'),[1,0,0]);
            await counts(t('Avatar original','头像原图'),[0,0,0]);
            await counts(t('Wallpaper display','壁纸显示图'),[1,0,0]);
            await counts(t('Wallpaper thumbnail','壁纸缩略图'),[0,0,0]);
            await verifyTiledDialog(375);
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
                    custom_old:{dataUrl:image.webp,originalDataUrl:image.other,originalName:t('Creek original.png','溪边原图.png')},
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
            await dialog.getByText(t(/Same-byte groups among readable images: 1 · image references: 3/,/内容完全相同的组数：1，涉及引用数：3/)).waitFor();
            const oneOriginal=Buffer.from(image.other.split(',')[1],'base64').length;
            await estimateBytes(oneOriginal);
            await report.getByText(partial).waitFor();
            await report.locator('summary').click();
            await report.getByText(t('Avatar original (embedded reference)','头像原图（内嵌引用）'),{exact:true}).waitFor();
            await report.getByText(t('Creek original.png','溪边原图.png'),{exact:true}).waitFor();
            await report.getByText(t('Each: ','单份 ')+oneOriginal+' B'+t(' · Estimated duplicate bytes: ',' · 重复字节估计 ')+oneOriginal+' B',{exact:true}).waitFor();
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
            await verifyTiledDialog(1280);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            await page.setViewportSize({width:zh?375:1280,height:zh?720:850});
            await setEstimate(32*1024*1024);
            const scan=dialog.getByRole('region',{name:t('Staged copy comparison','暂存副本核对')});
            const again=dialog.getByRole('button',{name:t('Check images again','重新检查图片')});
            const stageName=databaseName+'-image-stage';
            const samePicture=character=>{
                const png=Buffer.from(image.png.split(',')[1],'base64'), payload=Buffer.from('tEXtFixture\0'+character);
                const length=Buffer.alloc(4), crc=Buffer.alloc(4);
                length.writeUInt32BE(payload.length-4);
                crc.writeUInt32BE(pngChunkChecksum(payload));
                return 'data:image/png;base64,'+Buffer.concat([png.subarray(0,-12),length,payload,crc,png.subarray(-12)]).toString('base64');
            };
            const identA=samePicture('A'),identB=samePicture('B');
            assert.equal(identA.length,identB.length);
            assert.notEqual(identA,identB);
            const initial={custom_shared:{dataUrl:image.png,thumbnail:image.png,originalName:t('Shared wallpaper.png','共用壁纸.png')},custom_changed:{dataUrl:identA},
                custom_remove:{dataUrl:image.jpeg},custom_limited:{dataUrl:image.webp}};
            const imagesKey='lexible-custom-themes';
            await seed({Portrait:image.png,Theme:'Sea',[imagesKey]:JSON.stringify(initial)});
            const stagedNames=()=>page.evaluate(async()=> (await indexedDB.databases()).map(db=>db.name));
            const stageSignature=()=>page.evaluate(async name=>{
                const db=await new Promise((resolve,reject)=>{
                    const q=indexedDB.open(name);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
                });
                try{
                    const row=await new Promise((resolve,reject)=>{
                        const q=db.transaction('snapshots').objectStore('snapshots').get('verified');
                        q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
                    });
                    return {refs:row.refs,resources:await Promise.all(row.resources.map(async ({digest,blob})=>[
                        digest,blob.size,Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))),
                    ]))};
                }finally{db.close()}
            },stageName);
            await open.click();
            await scan.getByText(t('No staged copy exists.','尚无暂存副本。'),{exact:true}).waitFor();
            assert(!(await stagedNames()).includes(stageName));
            await dialog.getByText(t(/Same-byte groups among readable images: 1 · image references: 3/,/内容完全相同的组数：1，涉及引用数：3/)).waitFor();
            await dialog.getByRole('button',{name:t('Prepare staging copy','准备暂存副本'),exact:true}).click();
            await dialog.getByRole('button',{name:t('Confirm and verify copy','确认暂存并核验'),exact:true}).click();
            const stale=dialog.getByText(t('Images changed during or after this check. Check again for current results.','检查期间或之后图片来源已变化，请重新检查。'),{exact:true});
            await stale.waitFor();await again.click();
            const stageCount=async(name,count)=>{
                const label=scan.getByRole('rowheader',{name,exact:true});
                await label.waitFor();
                assert.equal(await label.locator('..').getByRole('cell').textContent(),String(count),name);
            };
            await stageCount(t('Matches current source','与当前来源一致'),6);
            const intactCopy=await stageSignature();
            const other=await context.newPage();
            await other.goto(origin+'/index.html');await other.getByTestId('app-shell').waitFor();
            const oversizedPng=Buffer.from(image.png.split(',')[1],'base64');oversizedPng.writeUInt32BE(10000,16);
            const current={custom_shared:initial.custom_shared,custom_changed:{dataUrl:identB},
                custom_new:{dataUrl:identA},custom_limited:{dataUrl:'data:image/png;base64,'+oversizedPng.toString('base64')}};
            await other.evaluate(({key,value})=>localStorage.setItem(key,value),{key:prefix+imagesKey,value:JSON.stringify(current)});
            await stale.waitFor();assert.equal(await table.count(),0);assert.equal(await report.count(),0);
            await setEstimate(null);
            const currentData=await snapshot(page);
            await again.click();
            await stageCount(t('Matches current source','与当前来源一致'),3);
            await stageCount(t('Different bytes from current source','与当前来源字节不同'),1);
            await stageCount(t('Current source is missing','当前来源确实缺失'),1);
            await stageCount(t('Current source could not be verified','当前来源无法核验'),1);
            await stageCount(t('Current source has no staged reference','当前来源未暂存'),1);
            await dialog.getByText(t(/Same-byte groups among readable images: 1 · image references: 3/,/内容完全相同的组数：1，涉及引用数：3/)).waitFor();
            const oneDisplay=Buffer.from(image.png.split(',')[1],'base64').length;
            await estimateBytes(2*oneDisplay);
            await report.getByText(partial).waitFor();
            await dialog.getByText(t('View same-byte groups','查看同字节组'),{exact:true}).click();
            await dialog.locator('details[open]').getByText(/custom_shared/).first().waitFor();
            assert.equal(await report.getByText(/custom_changed|custom_new|custom_limited/).count(),0);
            assert.equal(await report.getByText(t('Shared wallpaper.png','共用壁纸.png'),{exact:true}).count(),2);
            await report.getByRole('heading').evaluate(el=>el.scrollIntoView({block:'start'}));
            await page.screenshot({path:path.join(evidence,'image-duplicates-overview-'+mode+'-'+(zh?375:1280)+'.png')});
            await report.locator('details').scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'image-duplicates-'+mode+'-'+(zh?375:1280)+'.png')});
            await scan.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'image-health-'+mode+'-'+(zh?375:1280)+'.png')});
            assert.deepEqual(await snapshot(page),currentData);
            assert.deepEqual(await stageSignature(),intactCopy);

            // Change storage while a real asynchronous decode is pending. Do
            // not publish counts from the captured, superseded settings.
            const delay=await page.evaluateHandle(()=>{
                const decode=Image.prototype.decode;
                const probe={started:false,restore(){Image.prototype.decode=decode}};
                Image.prototype.decode=function(){
                    if(!this.src.startsWith('blob:'))return decode.call(this);
                    probe.started=true;
                    return new Promise(()=>{});
                };
                return probe;
            });
            await again.click();
            await page.waitForFunction(probe=>probe.started,delay);
            await other.evaluate(key=>localStorage.setItem(key,'Leaf'),prefix+'Theme');
            await stale.waitFor();assert.equal(await table.count(),0);assert.equal(await report.count(),0);
            await delay.evaluate(probe=>probe.restore());await delay.dispose();
            await again.click();
            await stageCount(t('Different bytes from current source','与当前来源字节不同'),1);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});

            // Inject invalid staging fixtures only from the isolated test tab.
            await other.evaluate(async name=>{
                const db=await new Promise((resolve,reject)=>{
                    const q=indexedDB.open(name);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
                });
                await new Promise((resolve,reject)=>{
                    const tx=db.transaction('snapshots','readwrite'),store=tx.objectStore('snapshots');
                    const q=store.get('verified');
                    q.onsuccess=()=>{
                        const row=q.result;
                        const missing=row.refs.find(ref=>ref.themeId==='custom_remove').digest;
                        const altered=row.refs.find(ref=>ref.themeId==='custom_changed').digest;
                        row.resources=row.resources.filter(item=>item.digest!==missing)
                            .map(item=>item.digest===altered?{...item,blob:new Blob([new Uint8Array(item.blob.size)])}:item);
                        store.put(row,'verified');
                    };
                    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
                });
                db.close();
            },stageName);
            const damagedStage=await stageSignature();
            const unchanged=await snapshot(page);
            await open.click();
            await stageCount(t('Staged reference has no copy','暂存引用缺少副本'),1);
            await stageCount(t('Staged copy failed verification','暂存副本校验失败'),1);
            assert.deepEqual(await stageSignature(),damagedStage);
            assert.deepEqual(await snapshot(page),unchanged);
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
            await other.close();
            assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.equal(downloads,0);
            await context.close();
            console.log('PASS '+(standalone?'standalone':'production')+' image integrity '+locale+' '+mode+': empty, old, mixed, malformed, retry, decode cancellation, refreshed desktop, near-quota, grouped bytes, stage drift, cross-tab invalidation, missing/corrupt copies, no diagnostic writes or downloads');
        }
    } finally {
        await browser.close();
        await new Promise(resolve=>server.close(resolve));
    }
})().catch(error=>{console.error(error.stack);process.exitCode=1});
