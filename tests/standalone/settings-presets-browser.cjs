const {readV3Download,assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');

const isolated=process.env.FOCUS_PRESETS_STANDALONE==='1';
const prefix=isolated?'FocusTodoStandalone.data.':'';
const presetKey='FocusTodo.settingPresets',journalKey='FocusTodo.presetApplyJournal';
const snapshot=page=>page.evaluate(prefix=>Object.fromEntries(Object.entries(localStorage)
    .filter(([key])=>key.startsWith(prefix)).map(([key,value])=>[key.slice(prefix.length),value])),prefix);
const seed=(page,fields)=>page.evaluate(({prefix,fields})=>{
    for(const [key,value] of Object.entries(fields))localStorage.setItem(prefix+key,value);
},{prefix,fields});
const ready=page=>page.getByTestId('app-shell').waitFor();
const session=page=>page.evaluate(database=>new Promise((resolve,reject)=>{
    const open=indexedDB.open(database,3);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
        const db=open.result,read=db.transaction('TimerSession').objectStore('TimerSession').get('active');
        read.onerror=()=>{db.close();reject(read.error)};
        read.onsuccess=()=>{db.close();resolve(read.result)};
    };
}),isolated?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6');

async function exercise(browser,origin,url,{locale,colorScheme,width,complete}) {
    const h=await contextFor(browser,origin,{locale,colorScheme,viewport:{width,height:width===375?680:900}});
    const {page}=h,t=(en,zh)=>locale==='en'?en:zh;
    const name=t('Deep work','深度专注'),defaultName=t('Default','默认');
    const label=t('Setting presets','设置预设'),createLabel=t('Create preset','创建预设');
    const selector=page.getByRole('combobox',{name:t('Current preset','当前预设'),exact:true});
    const region=page.getByRole('region',{name:label,exact:true});
    const review=region.getByRole('region',{name:t('Preview preset changes','预览预设差异'),exact:true});
    const activeLabel=()=>selector.locator('option:checked').textContent();
    const submit=region.getByRole('button',{name:t('Apply selected categories','应用所选类别'),exact:true});
    const readLibrary=async()=>JSON.parse((await snapshot(page))[presetKey]??'null');
    const action=(en,zh,item=name)=>region.getByRole('button',{name:t(en,zh)+' · '+item,exact:true});
    const file=locale+'-'+colorScheme+'-'+width;
    async function open(search=false){
        await page.locator('[data-view=settings]').click();
        if(search){
            await page.getByRole('searchbox',{name:t('Search settings','搜索设置')}).fill(createLabel);
            await page.getByRole('region',{name:t('Search results','搜索结果')}).getByRole('button',{name:createLabel,exact:true}).click();
        } else await page.locator('[data-settings-tab=presets]').click();
        await region.waitFor();
    }
    async function menu(){
        await selector.click();
        const list=page.getByRole('listbox');
        await list.waitFor();return list;
    }
    async function choose(text){
        const list=await menu();await list.getByRole('option',{name:text,exact:true}).click();
        await list.waitFor({state:'detached'});
    }
    async function createPreset(title,keyboard=false){
        if(keyboard){
            await selector.press('ArrowDown');
            await page.getByRole('listbox').waitFor();
            await page.keyboard.press('End');
            await page.keyboard.press('Enter');
        } else await choose(createLabel);
        const dialog=page.getByRole('dialog',{name:createLabel,exact:true});
        assert.equal(await dialog.locator('.legacy-dialog-tile').count(),1);
        await dialog.getByLabel(t('Name','名称'),{exact:true}).fill(title);
        await dialog.getByLabel(t('Name','名称'),{exact:true}).press('Enter');
        await dialog.waitFor({state:'detached'});
    }
    async function cancel(){
        await region.getByRole('button',{name:t('Cancel','取消'),exact:true}).click();
        await review.waitFor({state:'detached'});
        assert(await selector.evaluate(el=>el===document.activeElement));
    }
    async function doApply(){
        await submit.click();
        await review.waitFor({state:'detached'});
    }
    async function ordinaryWork(tab,minutes) {
        await tab.locator('[data-settings-tab=pomodoro]').click();
        await tab.getByRole('combobox',{name:t('Pomodoro length (minutes)','番茄时长（分钟）'),exact:true}).selectOption(String(minutes));
        await tab.waitForFunction(({prefix,minutes})=>localStorage.getItem(prefix+'WorkInterval')===String(minutes*60),{prefix,minutes});
    }
    const shot=part=>page.screenshot({path:path.join(evidence,'preset-'+part+'-'+file+'.png'),animations:'disabled'});
    try {
        await page.goto(url);await ready(page);
        await seed(page,{WorkInterval:'1500',ShortBreakInterval:'300',LongBreakInterval:'900',LongBreakPomodoros:'4',
            RtnVol:'0',WNVol:'65',Theme:'Leaf',AutoWork:'false',AutoBreak:'true',BanBreak:'false',Countdown:'true',
            DarkMode:String(colorScheme==='dark')});
        await page.reload();await ready(page);await open(true);
        assert.equal(await activeLabel(),defaultName);
        const rail=await page.locator('.legacy-settings > nav > button[data-settings-tab]').evaluateAll(buttons=>
            Object.fromEntries(buttons.map(button=>{
                const icon=button.querySelector('img, svg');
                const label=button.querySelector('span');
                const row=button.getBoundingClientRect();
                const glyph=icon.getBoundingClientRect();
                const text=label.getBoundingClientRect();
                const style=getComputedStyle(icon);
                // Wrapped mobile rows can be different heights, with each icon and label centered in its button.
                const baseline=row.y+(matchMedia('(max-width:620px)').matches?row.height/2:0);
                return [button.dataset.settingsTab,{
                    iconX:glyph.x-row.x,iconY:glyph.y-baseline,width:glyph.width,height:glyph.height,
                    labelX:text.x-row.x,labelY:text.y-baseline,
                    marginTop:style.marginTop,marginLeft:style.marginLeft,marginRight:style.marginRight,
                    tag:icon.localName,
                }];
            })));
        const {tag:presetTag,...presetSlot}=rail.presets;
        assert.equal(presetTag,'svg','Presets retain their dedicated icon');
        for(const [tab,{tag,...slot}] of Object.entries(rail)){
            if(tab!=='presets')assert.deepEqual(presetSlot,slot,'Preset icon and label slot differs from '+tab);
        }
        console.log('Preset rail '+file+': '+JSON.stringify(presetSlot));
        await shot('rail');
        const initial=await menu();
        assert.deepEqual(await initial.getByRole('option').allTextContents(),[defaultName,createLabel]);
        assert(await initial.getByRole('option',{name:defaultName,selected:true}).evaluate(el=>
            getComputedStyle(el).backgroundImage.includes('new-task-project-selected')));
        await shot('menu');
        await page.keyboard.press('Escape');await initial.waitFor({state:'detached'});
        assert.equal(await readLibrary(),null);
        await createPreset(name,true);
        const original=(await readLibrary()).items[0];
        assert.equal((await readLibrary()).activeId,'');
        assert.equal(original.values.ringtoneVolume,0);
        assert.equal(original.values.isDarkMode,colorScheme==='dark');
        assert.equal(original.values.theme,'Leaf');
        if(complete){
            await choose(name);
            await action('Rename','重命名').click();
            const rename=page.getByRole('dialog',{name:'Rename preset'});
            assert.equal(await rename.locator('.legacy-dialog-tile').count(),1);
            await rename.getByLabel('Name').fill('Renamed');
            await rename.getByRole('button',{name:'Save',exact:true}).click();
            await rename.waitFor({state:'detached'});
            await action('Copy','复制','Renamed').click();
            const copy=page.getByRole('dialog',{name:'Copy preset'});
            assert.equal(await copy.locator('.legacy-dialog-tile').count(),1);
            await copy.getByLabel('Name').fill(name);
            await copy.getByRole('button',{name:'Save',exact:true}).click();
            await copy.waitFor({state:'detached'});
            const {items}=await readLibrary();
            assert.equal(items[0].id,original.id);assert.notEqual(items[0].id,items[1].id);
            assert.deepEqual(items[0].values,items[1].values);
            await action('Delete','删除','Renamed').click();
            await page.keyboard.press('Escape');
            assert.equal((await readLibrary()).items.length,2);
            await action('Delete','删除','Renamed').click();
            await page.getByRole('button',{name:'Confirm deletion',exact:true}).click();
            await page.getByRole('dialog',{name:'Delete preset'}).waitFor({state:'detached'});
            assert.equal((await readLibrary()).items.length,1);
        }
        await ordinaryWork(page,30);
        await seed(page,{ShortBreakInterval:'600',LongBreakInterval:'1200',LongBreakPomodoros:'5',RtnVol:'75',
            WNVol:'10',WorkAlarm:'alm_Beeps',BreakAlarm:'alm_PianoMusic',BgMusic:'bgm_Rain',
            AutoWork:'true',AutoBreak:'false',BanBreak:'true',Countdown:'false',TskCmpSnd:'false'});
        await page.reload();await ready(page);
        let running;
        if(width===1280){
            await page.getByTestId('timer-floating').hover();
            await page.getByRole('button',{name:'Expand timer',exact:true}).click();
            const timer=page.getByTestId('timer-expanded');
            await timer.getByRole('button',{name:'Start',exact:true}).click();
            await page.locator('[data-testid=timer-expanded][data-state=work]').waitFor();
            running=await session(page);assert.equal(running.config.interval,1800);
            await timer.getByRole('button',{name:'Close',exact:true}).click();
        }
        await open();
        const before=await snapshot(page);
        await choose(name);
        await review.getByRole('table').waitFor();
        assert.equal(await activeLabel(),defaultName);
        const switches=review.getByRole('switch');
        assert(await switches.count()>=2);
        assert(await switches.evaluateAll(elements=>elements.every(el=>el.disabled)&&elements.some(el=>el.checked)&&elements.some(el=>!el.checked)));
        assert.equal(await page.getByRole('dialog').count(),1,'Applying stays in the Settings page');
        assert(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await shot('diff');
        const body=region.locator('.preset-page-body'),footer=region.locator('footer');
        const fixed=await footer.boundingBox();
        if(width===375){
            assert(await body.evaluate(el=>el.scrollHeight>el.clientHeight));
            await body.press('End');
            await page.waitForFunction(()=>{const el=document.querySelector('.preset-page-body');
                return el.scrollTop>0&&el.scrollHeight-el.clientHeight-el.scrollTop<=1});
            assert.deepEqual(await footer.boundingBox(),fixed);
            await shot('diff-end');
        }
        const checked=await menu();
        assert.equal(await checked.getByRole('option',{selected:true}).textContent(),defaultName);
        await page.keyboard.press('Escape');await checked.waitFor({state:'detached'});
        await cancel();assert.deepEqual(await snapshot(page),before);
        await choose(name);
        await review.getByRole('table').waitFor();
        await page.keyboard.press('Escape');await region.waitFor({state:'detached'});
        assert.deepEqual(await snapshot(page),before);
        await open();await choose(name);
        await review.getByRole('checkbox',{name:t('Sounds','声音'),exact:true}).uncheck();
        await review.getByRole('checkbox',{name:t('Appearance','外观'),exact:true}).uncheck();
        await review.getByRole('row',{name:t('Focus duration 30 min 25 min','专注时长 30 分钟 25 分钟'),exact:true}).waitFor();
        assert.equal(await review.getByRole('row').filter({hasText:t('Alert volume','提示音音量')}).count(),0);
        if(complete){
            const peer=await h.context.newPage();
            try {
                await peer.goto(url);await ready(peer);
                await peer.locator('[data-view=settings]').click();
                await ordinaryWork(peer,40);
                await submit.click();
                await region.getByRole('alert').filter({hasText:'Settings or the preset changed'}).waitFor();
                assert.equal((await snapshot(page)).WorkInterval,'2400');
                await region.getByRole('button',{name:'Review again',exact:true}).click();
                await review.getByRole('row',{name:'Focus duration 40 min 25 min',exact:true}).waitFor();
                await page.evaluate(prefix=>{
                    const write=Storage.prototype.setItem;
                    Storage.prototype.setItem=function(key,value){
                        if(key===prefix+'ShortBreakInterval'&&value==='300'){
                            Storage.prototype.setItem=write;
                            throw new DOMException('Synthetic quota failure','QuotaExceededError');
                        }
                        return write.call(this,key,value);
                    };
                },prefix);
                const beforeFailure=await snapshot(page);
                await submit.click();
                await region.getByRole('alert').filter({hasText:'The operation did not finish.'}).waitFor();
                assert.deepEqual(await snapshot(page),beforeFailure);
                await region.getByRole('button',{name:'Review again',exact:true}).click();
            }finally{await peer.close()}
        }
        await doApply();assert.equal(await activeLabel(),name);
        if(running){
            const current=await session(page);
            assert.equal(current.sessionId,running.sessionId);
            assert.equal(current.state,'work');
            assert.equal(current.mode,running.mode);assert.deepEqual(current.config,running.config);
        }
        await page.reload();await ready(page);await open();
        const after=await snapshot(page);
        assert.equal(after.WorkInterval,'1500');assert.equal(after.ShortBreakInterval,'300');assert.equal(after.RtnVol,'75');
        assert.equal(await activeLabel(),name);assert(!Object.hasOwn(after,journalKey));
        await ordinaryWork(page,35);await page.locator('[data-settings-tab=presets]').click();
        assert.equal((await readLibrary()).items[0].values.workInterval,1500);
        await region.getByRole('button',{name:t('Save current settings','保存当前设置'),exact:true}).click();
        await region.getByRole('status').getByText(t('Current settings saved.','已保存当前设置。'),{exact:true}).waitFor();
        assert.equal((await readLibrary()).items[0].values.workInterval,2100);
        await choose(defaultName);await doApply();
        assert.equal((await snapshot(page)).WorkInterval,complete?'2400':'1800');
        const equal=t('Same settings','相同设置');
        await createPreset(equal);
        await choose(equal);
        await review.getByText(t('The selected categories have no changes. Confirm to switch the active preset.','所选类别没有差异。确认后会切换当前预设。')).waitFor();
        await doApply();assert.equal(await activeLabel(),equal);
        await action('Delete','删除',equal).click();
        const deletion=page.getByRole('dialog',{name:t('Delete preset','删除预设'),exact:true});
        await deletion.getByText(t('Your settings will stay as they are, with no active preset.','删除当前预设后会保留设置，但暂时没有当前预设。')).waitFor();
        await deletion.getByRole('button',{name:t('Confirm deletion','确认删除'),exact:true}).click();
        await deletion.waitFor({state:'detached'});
        await page.waitForFunction(()=>document.activeElement?.matches('.preset-page-picker select'));
        assert.equal((await readLibrary()).activeId,null);
        assert.equal((await snapshot(page)).WorkInterval,complete?'2400':'1800');

        if(complete){
            await choose(name);await doApply();
            await page.locator('[data-settings-tab=appearance]').click();
            await page.getByRole('button',{name:'Trees',exact:true}).click();
            await page.waitForFunction(prefix=>localStorage.getItem(prefix+'Theme')==='Trees',prefix);
            await page.locator('[data-settings-tab=presets]').click();await choose(name);
            await review.getByRole('checkbox',{name:'Focus and breaks'}).uncheck();
            await review.getByRole('checkbox',{name:'Sounds'}).uncheck();
            await review.getByRole('row',{name:'Built-in wallpaper Trees Leaf',exact:true}).waitFor();
            await doApply();
            await page.locator('[data-settings-tab=appearance]').click();
            assert.equal(await page.getByRole('button',{name:'Leaf',exact:true}).getAttribute('aria-pressed'),'true');
            await page.locator('[data-settings-tab=data]').click();
            await page.getByTestId('data-export-menu').click();await page.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
            const exporter=page.getByRole('dialog',{name:'Download full V3 backup',exact:true});
            const [download]=await Promise.all([page.waitForEvent('download'),exporter.getByRole('button',{name:'Download backup',exact:true}).click()]);
            const archive=fs.readFileSync(await download.path());
            const saved=(await snapshot(page))[presetKey];
            assert.equal((await readV3Download(download)).localStorage[presetKey],saved);
            await exporter.locator('footer').getByRole('button',{name:'Close',exact:true}).click();
            await exporter.waitFor({state:'detached'});
            await page.getByRole('button',{name:'Delete data',exact:true}).click();
            const reset=page.getByRole('dialog',{name:'Reset app data',exact:true});
            const [safe]=await Promise.all([page.waitForEvent('download'),reset.locator('button.primary').click()]);
            assert.equal((await readV3Download(safe)).localStorage[presetKey],saved);
            await page.locator('.legacy-task-delete button.primary').click();
            await reset.waitFor({state:'detached'});
            assert.equal(await readLibrary(),null);
            await page.getByRole('button',{name:'Inspect V3 backup',exact:true}).click();
            const inspector=page.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
            const [picker]=await Promise.all([page.waitForEvent('filechooser'),inspector.getByRole('button',{name:'Choose V3 file',exact:true}).click()]);
            await picker.setFiles({name:'preset.ftbackup',mimeType:'application/octet-stream',buffer:archive});
            await inspector.getByRole('button',{name:'Inspect file',exact:true}).click();
            await inspector.getByRole('region',{name:'Backup summary',exact:true}).waitFor();
            await inspector.getByRole('button',{name:'Replace data and restore V3',exact:true}).click();
            await page.locator('.legacy-task-delete button.primary').click();
            await inspector.waitFor({state:'detached'});
            await page.reload();await ready(page);await open();
            assert.equal((await snapshot(page))[presetKey],saved);
            assert.equal(await activeLabel(),name);
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS '+(isolated?'standalone':'production')+' setting presets '+file);
    }catch(error){
        await shot('failure').catch(()=>{});
        throw error;
    }finally{await h.context.close()}
}

(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const server=isolated?createStandaloneServer():createAppServer({basePath:'/FocusTodo-Local/'});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    try{
        for(const [locale,colorScheme,width,complete] of [['en','light',375,true],['zh-CN','dark',375,false],['en','light',1280,false]]){
            if(process.env.FOCUS_PRESETS_FILTER&&!process.env.FOCUS_PRESETS_FILTER.split(',').includes(locale+'-'+width))continue;
            await exercise(browser,origin,origin+(isolated?'/':'/FocusTodo-Local/'),{locale,colorScheme,width,complete});
        }
    }finally{await browser.close();server.close()}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
