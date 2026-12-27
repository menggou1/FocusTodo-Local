/* Actual download and preview from the production on-device report entry. */
const {seedSettingsFixture,assert,fs,path,evidence,launch,contextFor,deferred}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.env.FOCUS_EXPORTS_STANDALONE==='1';
const prefix=standalone?'FocusTodoStandalone.data.':'';
const databaseName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
const engine=process.env.FOCUS_EXPORTS_ENGINE||'chromium';
const nickname='很长的本地昵称 Private nickname '.repeat(17);
const listName='=SUM(1,2) "计划"\nNext line';
const now=new Date('2026-03-08T20:00:00-04:00');

function csvRows(text) {
    return [...text.replace(/^\ufeff/,'').matchAll(/"((?:[^"]|"")*)"(,|\r\n)/g)].reduce((rows,[,value,separator])=>{
        rows.at(-1).push(value.replaceAll('""','"'));
        if(separator==='\r\n')rows.push([]);
        return rows;
    },[[]]).slice(0,-1);
}

async function seed(page, fixture) {
    const avatar=await page.evaluate(async ({nickname,listName,dark,prefix,databaseName})=>{
        const canvas=document.createElement('canvas');canvas.width=24;canvas.height=24;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#ff00ff';ctx.fillRect(0,0,24,24);
        const avatar=canvas.toDataURL();
        localStorage.setItem(prefix+'cookie.NAME',btoa(unescape(encodeURIComponent(nickname))));
        localStorage.setItem(prefix+'DarkMode',String(dark));
        const open=indexedDB.open(databaseName);
        const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
        const tx=db.transaction(['Project','Task','Pomodoro'],'readwrite');
        for(const [id,name] of [['projection',listName],['other','Other list']])
            tx.objectStore('Project').put({id,name,type:1000,order:0,color:'AEBDC3',state:0});
        for(const [id,projectId,state] of [['task-a','projection',0],['task-b','other',0],['task-deleted','projection',-1]])
            tx.objectStore('Task').put({id,projectId,name:id,state,isFinished:true,finishedDate:Date.parse('2026-03-08T04:15:00-04:00')});
        for(const [id,taskId,when,interval,state] of [
            ['p1','task-a','2026-03-08T00:10:00-05:00',1200,0],
            ['p2','task-a','2026-03-08T03:30:00-04:00',3600,0],
            ['p-edge','task-a','2026-03-09T00:10:00-04:00',1200,0],
            ['p-feb','task-a','2026-02-10T04:00:00-05:00',600,0],
            ['p-other','task-b','2026-03-08T04:00:00-04:00',600,0],
            ['p-deleted','task-a','2026-03-08T23:00:00-04:00',1800,-1],
        ])tx.objectStore('Pomodoro').put({id,objType:'POMODORO',taskId,subtaskId:'',name:'原记录 '+id,projectId:'other',endDate:Date.parse(when),creationDate:Date.parse(when),interval,state,pomodoroInterval:1800,isManual:id!=='p2',sync:0});
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});db.close();
        return avatar;
    },{...fixture,prefix,databaseName});
    await seedSettingsFixture(page,prefix,{Portrait:avatar});
    return avatar;
}

async function persisted(page) {
    return page.evaluate(async databaseName=>{
        const open=indexedDB.open(databaseName);
        const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
        const names=[...db.objectStoreNames],tx=db.transaction(names);
        const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{
            const request=tx.objectStore(name).getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
        })));
        db.close();
        return {rows:Object.fromEntries(names.map((name,i)=>[name,rows[i]])),settings:{...localStorage}};
    },databaseName);
}

async function download(page,button,expectedName) {
    let saved;
    try{[saved]=await Promise.all([page.waitForEvent('download'),button.click()])}
    catch(error){
        const dialog=page.locator('dialog.focus-export-dialog[open]');
        await page.screenshot({path:path.join(evidence,'download-failure.png')}).catch(()=>{});
        console.error('Download failure',await dialog.innerText().catch(()=>''));
        throw error;
    }
    assert.equal(await saved.failure(),null);
    if(expectedName)assert.equal(saved.suggestedFilename(),expectedName);
    return fs.readFileSync(await saved.path());
}
function pngSize(bytes,width,height) {
    assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
    assert(bytes.length>4000);
    assert.equal(bytes.readUInt32BE(16),width);
    assert.equal(bytes.readUInt32BE(20),height);
}

(async()=>{
    const server=standalone?createStandaloneServer():createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch(engine);
    fs.mkdirSync(evidence,{recursive:true});
    try {
        for(const [locale,mode] of [['en','light'],['zh-CN','dark']]){
            const zh=locale==='zh-CN', t=(en,cn)=>zh?cn:en;
            const {page,context,errors,external}=await contextFor(browser,origin,{locale,colorScheme:mode,timezoneId:'America/New_York',viewport:{width:375,height:720}});
            // Hold the real bold face in a cold Chinese profile. The preview must
            // wait for that face rather than let canvas paint with a fallback.
            // Windows WebKit can fail the intercepted font request while it
            // is held. Its download still asserts the actual loaded face.
            const boldFace=zh&&engine!=='webkit'?deferred():null;
            if(boldFace){
                await page.addInitScript(()=>{
                    const load=FontFaceSet.prototype.load;
                    FontFaceSet.prototype.load=function(font,text){
                        const pending=load.call(this,font,text);
                        if(font.startsWith('700 ')&&text?.includes('专注纪念卡片'))
                            document.documentElement.dataset.cardBoldRequested='true';
                        return pending;
                    };
                });
            }
            await page.clock.setFixedTime(now);
            await page.goto(origin+'/index.html');await page.getByTestId('app-shell').waitFor();
            const avatar=await seed(page,{nickname,listName,dark:mode==='dark'});
            if(boldFace){
                // Use a fresh URL for the same bundled bytes on reload. Holding
                // the first navigation's request can otherwise abort that face.
                await page.route(/\/assets\/app-[\w-]+\.css$/,async route=>{
                    const response=await route.fetch(),css=await response.text();
                    await route.fulfill({response,body:css.replace(/NotoSansSC-Bold-[\w-]+\.ttf/g,'$&?acceptance=held')});
                });
                await page.route(/NotoSansSC-Bold-[\w-]+\.ttf\?acceptance=held$/,async route=>{
                    await boldFace.promise;
                    await route.continue();
                });
            }
            await page.reload();await page.getByTestId('app-shell').waitFor();
            // The app reconciles focus, check-ins and achievements on startup independently of reports.
            await page.waitForFunction(prefix=>{
                const forest=JSON.parse(localStorage.getItem(prefix+'FocusTodo.forestState')||'{}');
                return forest.calendar?.['2026-03-08']==='real'&&
                    Object.hasOwn(forest.focus||{},'id:p1')&&forest.achievements?.['focus-1']&&forest.achievements?.['task-1'];
            },prefix);
            const before=await persisted(page);
            await page.locator('[data-view=reports]').click();
            const reports=page.getByTestId('reports-page');
            const cardName=t('Focus keepsake card','专注纪念卡片'),csvName=t('Export focus statistics CSV','导出专注统计 CSV');
            const card=page.getByRole('dialog',{name:cardName,exact:true}),csv=page.getByRole('dialog',{name:csvName,exact:true});
            const exportMenu=page.getByRole('button',{name:t('Export','导出'),exact:true});
            const openExport=async name=>{await exportMenu.click();await page.locator('.focus-report-menu').getByRole('button',{name,exact:true}).click()};
            await exportMenu.focus();await page.keyboard.press('Enter');
            const firstFormat=page.locator('.focus-report-menu button').first();
            assert(await firstFormat.evaluate(element=>element===document.activeElement));
            await page.keyboard.press('Enter');
            const period=card.getByRole('combobox',{name:t('Period','日期范围'),exact:true});
            await period.focus();await page.keyboard.press('Enter');await page.keyboard.press('ArrowUp');await page.keyboard.press('Enter');
            assert.equal(await period.inputValue(),'year');
            const pngButton=card.getByRole('button',{name:t('Download PNG','下载 PNG'),exact:true});
            const preview=card.getByRole('img',{name:/Card preview|卡片预览/});
            if(boldFace){
                try {
                    const requested=await Promise.race([
                        page.locator('html[data-card-bold-requested]').waitFor({state:'attached'}).then(()=>true),
                        preview.waitFor().then(()=>false),
                    ]);
                    assert(requested,'The first Chinese card must request its bold face before painting');
                    // check() can return true without a matching face. Inspect the
                    // actual declared face whose HTTP response this test is holding.
                    const font=await page.evaluate(()=>[...document.fonts]
                        .find(face=>face.family.replace(/["']/g,'')==='Noto Sans SC'&&face.weight==='700')?.status);
                    assert.equal(font,'loading');
                    assert.equal(await preview.isVisible(),false,'The Chinese preview must wait for the held font');
                    assert(await pngButton.isDisabled(),'Download remains unavailable while the card font is pending');
                } finally {boldFace.resolve()}
            }
            pngSize(await download(page,pngButton),1200,700);
            if(zh)assert.equal(await page.evaluate(()=>[...document.fonts]
                .find(face=>face.family.replace(/["']/g,'')==='Noto Sans SC'&&face.weight==='700')?.status),'loaded');
            assert.match(await preview.getAttribute('aria-label'),/7,200|7200/);
            await period.press('Enter');await period.press('Escape');
            assert(await period.evaluate(el=>el===document.activeElement));
            await period.selectOption('month');
            await card.getByRole('combobox',{name:t('Month','月份'),exact:true}).selectOption('3');
            pngSize(await download(page,pngButton),1200,700);
            assert.match(await preview.getAttribute('aria-label'),/6,600|6600/);
            await period.selectOption('custom');
            const setDates=async(dialog,first,last)=>{
                await dialog.getByLabel(t('Start date','开始日期'),{exact:true}).fill(first);
                await dialog.getByLabel(t('End date (inclusive)','结束日期（含当天）'),{exact:true}).fill(last);
            };
            await setDates(card,'2026-03-07','2026-03-08');
            const list=dialog=>dialog.getByRole('combobox',{name:t('List filter','清单筛选'),exact:true});
            await list(card).selectOption('list:projection');
            await preview.waitFor();
            assert.match(await preview.getAttribute('aria-label'),/5,400|5400/);
            assert.match(await preview.getAttribute('aria-label'),/(?:Pomodoro equivalents|番茄当量) 2/);
            const sizing=await card.evaluate(el=>{
                const box=el.getBoundingClientRect(),scroll=el.querySelector('.focus-export-scroll');
                return {left:box.left,right:box.right,bottom:box.bottom,width:innerWidth,height:innerHeight,
                    scroll:scroll.scrollWidth,client:scroll.clientWidth,
                    children:[...scroll.children].map(child=>[child.className,child.scrollWidth,child.clientWidth])};
            });
            const fits=sizing.left>=0&&sizing.right<=sizing.width+1&&sizing.bottom<=sizing.height+1&&sizing.scroll<=sizing.client+1;
            if(!fits)await page.screenshot({path:path.join(evidence,'layout-failure-'+mode+'.png')});
            assert(fits,JSON.stringify(sizing));
            const labels=[t('Nickname','昵称'),t('Avatar','头像'),t('List name','清单名称'),t('Dates','日期')];
            for(const label of labels)assert.equal(await card.getByRole('checkbox',{name:label,exact:true}).isChecked(),false);
            assert(await card.getByRole('checkbox',{name:t('Forest image','森林画面'),exact:true}).isDisabled());
            const base=await download(page,pngButton);
            pngSize(base,1200,700);
            fs.writeFileSync(path.join(evidence,'card-private-'+mode+'.png'),base);
            await preview.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'card-private-'+mode+'-375.png')});
            for(const label of labels){
                const checkbox=card.getByRole('checkbox',{name:label,exact:true});
                await checkbox.check();
                const opted=await download(page,pngButton);
                pngSize(opted,1200,700);
                assert(!base.equals(opted),'Checking one field must change its visible pixels');
                if(label===t('Avatar','头像')){
                    const pixel=await preview.evaluate(canvas=>[...canvas.getContext('2d').getImageData(1088,130,1,1).data]);
                    assert.deepEqual(pixel,[255,0,255,255]);
                }
                await checkbox.uncheck();
                assert(base.equals(await download(page,pngButton)),'Hiding the field restores the original private rendering');
            }
            await page.evaluate(source=>{
                const original=Image.prototype.decode;
                Image.prototype.decode=function(){return this.src===source?Promise.reject(Error('synthetic avatar decode fault')):original.call(this)};
                window.restoreAvatarDecoder=()=>{Image.prototype.decode=original};
            },avatar);
            const avatarToggle=card.getByRole('checkbox',{name:t('Avatar','头像'),exact:true});
            await avatarToggle.check();
            await card.getByRole('alert').getByText(t(/Could not render the card/,/无法渲染卡片/)).waitFor();
            await avatarToggle.uncheck();
            await page.evaluate(()=>window.restoreAvatarDecoder());
            await page.evaluate(()=>{
                const encode=HTMLCanvasElement.prototype.toBlob;
                HTMLCanvasElement.prototype.toBlob=function(done,...args){
                    if(!this.closest('.focus-card-preview'))return encode.call(this,done,...args);
                    HTMLCanvasElement.prototype.toBlob=encode;done(null);
                };
            });
            await pngButton.click();
            await card.getByRole('alert').getByText(t(/Could not create or start the download/,/无法生成或发起下载/)).waitFor();
            await card.getByRole('combobox',{name:t('Layout','版式'),exact:true}).selectOption('stacked');
            await page.setViewportSize({width:1280,height:900});
            await list(card).selectOption('list:projection');
            for(const label of labels)await card.getByRole('checkbox',{name:label,exact:true}).check();
            const portrait=await download(page,pngButton);
            pngSize(portrait,900,960);
            fs.writeFileSync(path.join(evidence,'card-portrait-'+mode+'.png'),portrait);
            await preview.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(evidence,'card-portrait-'+mode+'-1280.png')});
            await setDates(card,'2025-01-01','2025-01-02');
            pngSize(await download(page,pngButton),900,960);
            await card.getByText(t('No records for this period','该区间没有记录'),{exact:true}).waitFor({state:'attached'});
            await page.keyboard.press('Escape');await card.waitFor({state:'detached'});
            assert(await exportMenu.evaluate(el=>el===document.activeElement));

            await page.setViewportSize({width:375,height:720});
            await openExport(csvName);
            await csv.getByRole('combobox',{name:t('Period','日期范围'),exact:true}).selectOption('custom');
            await setDates(csv,'2026-03-07','2026-03-08');
            await list(csv).selectOption('list:projection');
            const csvButton=csv.getByRole('button',{name:t('Download CSV','下载 CSV'),exact:true});
            const csvFile=await download(page,csvButton);
            assert(csvFile.subarray(0,3).equals(Buffer.from([239,187,191])));
            fs.writeFileSync(path.join(evidence,'statistics-'+mode+'.csv'),csvFile);
            const rows=csvRows(csvFile.toString('utf8'));
            assert.deepEqual(rows,[
                ['local_date','time_zone','day_start_utc','day_end_utc_exclusive','list_filter','focus_seconds','pomodoro_equivalents','completed_tasks'],
                ['2026-03-07','America/New_York','2026-03-07T05:00:00.000Z','2026-03-08T05:00:00.000Z',"'"+listName,'600','0.333333','0'],
                ['2026-03-08','America/New_York','2026-03-08T05:00:00.000Z','2026-03-09T04:00:00.000Z',"'"+listName,'4800','1.666667','1'],
            ]);
            await page.screenshot({path:path.join(evidence,'csv-'+mode+'-375.png')});
            await setDates(csv,'2026-03-09','2026-03-07');
            assert(await csvButton.isDisabled());
            await setDates(csv,'2025-01-01','2025-01-02');
            await csv.getByText(t(/headers only/,/仅含表头/)).waitFor();
            assert.equal(csvRows((await download(page,csvButton)).toString('utf8')).length,1);
            let cancelledDownloads=0;page.on('download',()=>cancelledDownloads++);
            await page.keyboard.press('Escape');await csv.waitFor({state:'detached'});
            assert.equal(cancelledDownloads,0);
            assert(await exportMenu.evaluate(el=>el===document.activeElement),'Escape restores focus to the CSV opener');

            const jsonName=t('Export focus records JSON','导出专注记录 JSON');
            const box=await exportMenu.boundingBox(),closeBox=await page.getByTestId('close-page').boundingBox();
            assert(box&&closeBox&&box.x>=0&&box.x+box.width<=closeBox.x,JSON.stringify({box,closeBox}));
            await exportMenu.click();
            const menu=page.locator('.focus-report-menu');
            assert.equal(await menu.getByRole('button').count(),3);
            for(const action of await menu.getByRole('button').all()){
                const actionBox=await action.boundingBox();
                assert(actionBox&&actionBox.x>=0&&actionBox.x+actionBox.width<=375,JSON.stringify(actionBox));
            }
            await page.keyboard.press('Escape');
            await menu.waitFor({state:'detached'});
            assert(await exportMenu.evaluate(el=>el===document.activeElement));
            await exportMenu.click();
            await menu.getByRole('button',{name:jsonName,exact:true}).click();
            const json=page.getByRole('dialog',{name:jsonName,exact:true});
            const jsonButton=json.getByRole('button',{name:t('Download JSON','下载 JSON'),exact:true});
            await json.getByRole('combobox',{name:t('Period','日期范围'),exact:true}).selectOption('custom');
            await setDates(json,'2026-03-08','2026-03-08');
            await list(json).selectOption('list:projection');
            const {createBackupCodec}=await import('../../standalone/services/backup-codec.mjs');
            const v1=await createBackupCodec().encode({
                meta:{app:'FocusTodo',exportVersion:1,dbVersion:2},localStorage:{},
                indexedDB:Object.fromEntries(Object.entries(before.rows).filter(([name])=>!['LocalMeta','TimerSession'].includes(name))),
            },{format:'json'});
            const v1Records=JSON.parse(Buffer.from(v1.bytes).toString('utf8')).indexedDB.Pomodoro;
            const expected=v1Records.filter(row=>['p1','p2','p-edge'].includes(row.id));
            const fileName='FocusTodo-focus-records.json';
            const bytes=await download(page,jsonButton,fileName);
            assert.deepEqual(JSON.parse(bytes.toString('utf8')),expected);
            assert.equal(bytes.toString('utf8'),JSON.stringify(expected));
            fs.writeFileSync(path.join(evidence,'records-'+mode+'.json'),bytes);
            await page.screenshot({path:path.join(evidence,'json-'+mode+'-375.png')});
            const jsonBox=await json.boundingBox();
            assert(jsonBox.x>=0&&jsonBox.x+jsonBox.width<=375&&jsonBox.y+jsonBox.height<=720);
            assert(await json.locator('header .legacy-dialog-tile').isVisible());
            const jsonGeometry=await json.evaluate(el=>{
                const heading=el.querySelector('header h2').getBoundingClientRect();
                const tile=el.querySelector('header .legacy-dialog-tile').getBoundingClientRect();
                const body=el.querySelector('.focus-export-scroll').getBoundingClientRect();
                const footer=el.querySelector('footer').getBoundingClientRect();
                return {titleGap:heading.left-tile.right,bodyGap:body.top-heading.bottom,footerGap:footer.top-body.bottom};
            });
            assert(Object.values(jsonGeometry).every(gap=>gap>=0),JSON.stringify(jsonGeometry));
            assert(await json.locator('.focus-export-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            await page.setViewportSize({width:1280,height:900});
            await list(json).selectOption('all');
            assert.deepEqual(JSON.parse((await download(page,jsonButton,fileName)).toString('utf8')),
                v1Records.filter(row=>['p1','p2','p-edge','p-other'].includes(row.id)));
            await page.screenshot({path:path.join(evidence,'json-'+mode+'-1280.png')});
            const jsonPeriod=json.getByRole('combobox',{name:t('Period','日期范围'),exact:true});
            await jsonPeriod.selectOption('year');
            assert.deepEqual(JSON.parse((await download(page,jsonButton,fileName)).toString('utf8')),
                v1Records.filter(row=>row.state!==-1));
            await jsonPeriod.selectOption('month');
            await json.getByRole('combobox',{name:t('Month','月份'),exact:true}).selectOption('3');
            assert.deepEqual(JSON.parse((await download(page,jsonButton,fileName)).toString('utf8')),
                v1Records.filter(row=>!['p-feb','p-deleted'].includes(row.id)));
            await jsonPeriod.selectOption('custom');
            await setDates(json,'2026-03-09','2026-03-07');
            assert(await jsonButton.isDisabled());
            await setDates(json,'2025-01-01','2025-01-02');
            await json.getByText(t(/empty array/,/空数组/)).waitFor();
            assert.equal((await download(page,jsonButton,fileName)).toString('utf8'),'[]');

            await page.evaluate(()=>{
                const create=URL.createObjectURL;
                URL.createObjectURL=function(value){
                    if(value.type.startsWith('application/json'))throw Error('synthetic download failure');
                    return create.call(this,value);
                };
                window.restoreJsonDownload=()=>{URL.createObjectURL=create};
            });
            const countBeforeFailure=cancelledDownloads;
            await jsonButton.click();
            await json.getByRole('alert').getByText(t(/Could not create or start the download/,/无法生成或发起下载/)).waitFor();
            assert.equal(cancelledDownloads,countBeforeFailure);
            await page.evaluate(()=>window.restoreJsonDownload());
            assert.equal((await download(page,jsonButton,fileName)).toString('utf8'),'[]');
            await page.keyboard.press('Escape');await json.waitFor({state:'detached'});
            assert(await exportMenu.evaluate(el=>el===document.activeElement),'Escape restores focus to the JSON opener');
            assert.equal(await reports.getByTestId('report-total').count(),1);
            const after=await persisted(page);
            const changed=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])]
                .filter(key=>JSON.stringify(a[key])!==JSON.stringify(b[key]));
            assert.deepEqual(changed(before.settings,after.settings),[],'Changed setting keys');
            assert.deepEqual(changed(before.rows,after.rows),[],'Changed IndexedDB stores');
            assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
            await context.close();
            console.log('PASS '+(standalone?'standalone':'production')+' focus exports '+locale+' '+mode+': real PNGs, privacy, keyboard, DST CSV, V1 JSON rows, failures and no writes');
        }
    } finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
