const { assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');

const presetKey = 'FocusTodo.settingPresets';
const snapshot = page => page.evaluate(() => ({...localStorage}));
const ready = page => page.getByTestId('app-shell').waitFor();
const timerSession=page=>page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('PomodoroDB6',3);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
        const db=open.result;
        const get=db.transaction('TimerSession').objectStore('TimerSession').get('active');
        get.onerror=()=>{db.close();reject(get.error)};
        get.onsuccess=()=>{db.close();resolve(get.result)};
    };
}));

async function exercise(browser,origin,url,{ locale,colorScheme,viewport,complete }) {
    const h = await contextFor(browser,origin,{locale,colorScheme,viewport});
    const {page} = h;
    const t=(en,zh)=>locale==='en'?en:zh;
    const name=t('Deep work','深度专注');
    const open = async (search=false) => {
        await page.locator('[data-view=settings]').click();
        if (search) {
            await page.getByRole('searchbox',{name:t('Search settings','搜索设置')}).fill(t('Create preset','创建预设'));
            await page.getByRole('region',{name:t('Search results','搜索结果')}).getByRole('button',{name:t('Create preset','创建预设'),exact:true}).click();
        } else await page.locator('[data-settings-tab=presets]').click();
        await page.getByRole('region',{name:t('Setting presets','设置预设')}).waitFor();
    };
    const action=(en,zh,label=name)=>page.getByRole('button',{name:t(en,zh)+' · '+label,exact:true});
    const dialog=page.getByRole('dialog',{name:t('Preview preset changes','预览预设差异'),exact:true});
    const partial=async()=>{
        await action('Preview and apply','预览并应用').click();
        await dialog.getByRole('checkbox',{name:t('Sounds','声音'),exact:true}).uncheck();
        await dialog.getByRole('checkbox',{name:t('Appearance','外观'),exact:true}).uncheck();
        await dialog.getByRole('row',{name:t('Focus duration 30 min 25 min','专注时长 30 分钟 25 分钟'),exact:true}).waitFor();
        assert.equal(await dialog.getByRole('row').filter({hasText:t('Alert volume','提示音音量')}).count(),0);
    };
    try {
        await page.goto(url); await ready(page);
        await page.evaluate(({colorScheme})=>{
            localStorage.setItem('WorkInterval','1500');
            localStorage.setItem('ShortBreakInterval','300');
            localStorage.setItem('RtnVol','0');
            localStorage.setItem('Theme','Leaf');
            localStorage.setItem('DarkMode',String(colorScheme==='dark'));
        },{colorScheme});
        await page.reload(); await ready(page);
        await open(true);
        await page.getByText(t('No presets yet.','还没有预设。'),{exact:true}).waitFor();
        await page.getByRole('button',{name:t('Create preset','创建预设'),exact:true}).click();
        const create=page.getByRole('dialog',{name:t('Create preset','创建预设'),exact:true});
        await create.getByLabel(t('Name','名称'),{exact:true}).fill(name);
        await create.getByLabel(t('Name','名称'),{exact:true}).press('Enter');
        await create.waitFor({state:'detached'});
        const original=JSON.parse((await snapshot(page))[presetKey]).items[0];
        assert.equal(original.values.ringtoneVolume,0);
        assert.equal(original.values.isDarkMode,colorScheme==='dark');
        assert.equal(original.values.theme,'Leaf');
        if (complete) {
            await action('Rename','重命名').click();
            const rename=page.getByRole('dialog',{name:'Rename preset'});
            await rename.getByLabel('Name').fill('Renamed');
            await rename.getByRole('button',{name:'Save',exact:true}).click();
            await action('Copy','复制','Renamed').click();
            const copy=page.getByRole('dialog',{name:'Copy preset'});
            await copy.getByLabel('Name').fill(name);
            await copy.getByRole('button',{name:'Save',exact:true}).click();
            await copy.waitFor({state:'detached'});
            const items=JSON.parse((await snapshot(page))[presetKey]).items;
            assert.equal(items[0].id,original.id);
            assert.notEqual(items[0].id,items[1].id);
            assert.deepEqual(items[0].values,items[1].values);
            await action('Delete','删除','Renamed').click();
            await page.keyboard.press('Escape');
            assert.equal(JSON.parse((await snapshot(page))[presetKey]).items.length,2);
            await action('Delete','删除','Renamed').click();
            await page.getByRole('button',{name:'Confirm deletion',exact:true}).click();
            await action('Delete','删除','Renamed').waitFor({state:'detached'});
        }
        await page.evaluate(()=>{
            localStorage.setItem('WorkInterval','1800');
            localStorage.setItem('ShortBreakInterval','600');
            localStorage.setItem('RtnVol','75');
        });
        await page.reload(); await ready(page);
        let active;
        if(viewport.width===1280){
            await page.getByTestId('timer-floating').hover();
            await page.getByRole('button',{name:'Expand timer',exact:true}).click();
            const timer=page.getByTestId('timer-expanded');
            await timer.getByRole('button',{name:'Start',exact:true}).click();
            await page.locator('[data-testid=timer-expanded][data-state=work]').waitFor();
            active=await timerSession(page);
            assert.equal(active.config.interval,1800);
            await timer.getByRole('button',{name:'Close',exact:true}).click();
        }
        await open();
        await partial();
        assert(await dialog.evaluate(el=>el.getBoundingClientRect().right<=innerWidth && el.scrollWidth<=el.clientWidth+1));
        const file = locale+'-'+colorScheme+'-'+viewport.width;
        await page.screenshot({path:path.join(evidence,'preset-diff-'+file+'.png')});
        const before=await snapshot(page);
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'detached'});
        assert(await action('Preview and apply','预览并应用').evaluate(el=>el===document.activeElement));
        assert.deepEqual(await snapshot(page),before);
        assert(await page.getByRole('region',{name:t('Setting presets','设置预设')}).evaluate(el=>
            el.clientWidth>=260&&el.scrollWidth<=el.clientWidth+1));
        await page.screenshot({path:path.join(evidence,'preset-list-'+file+'.png')});
        await partial();
        const submit=dialog.getByRole('button',{name:t('Apply selected categories','应用所选类别'),exact:true});
        if(complete) {
            const other=await h.context.newPage();
            await other.goto(url); await ready(other);
            await other.locator('[data-view=settings]').click();
            await other.locator('[data-settings-tab=pomodoro]').click();
            await other.getByRole('combobox',{name:'Pomodoro length (minutes)',exact:true}).selectOption('40');
            await other.waitForFunction(()=>localStorage.getItem('WorkInterval')==='2400');
            await submit.click();
            await dialog.getByRole('alert').filter({hasText:'Settings or the preset changed'}).waitFor();
            assert.equal((await snapshot(page)).WorkInterval,'2400');
            await other.close();
            await dialog.getByRole('button',{name:'Review again',exact:true}).click();
            await dialog.getByRole('row',{name:'Focus duration 40 min 25 min',exact:true}).waitFor();
            await page.evaluate(()=>{
                const set=Storage.prototype.setItem;
                Storage.prototype.setItem=function(key,value){
                    if(key==='ShortBreakInterval'&&value==='300'){
                        Storage.prototype.setItem=set;
                        throw new DOMException('Synthetic quota failure','QuotaExceededError');
                    }
                    return set.call(this,key,value);
                };
            });
            const beforeFailure=await snapshot(page);
            await submit.click();
            await dialog.getByRole('alert').filter({hasText:'The operation did not finish.'}).waitFor();
            assert.deepEqual(await snapshot(page),beforeFailure);
            await dialog.getByRole('button',{name:'Review again',exact:true}).click();
        }
        await submit.click();
        await dialog.waitFor({state:'detached'});
        if(active){
            const current=await timerSession(page);
            assert.equal(current.sessionId,active.sessionId);
            assert.equal(current.state,'work');
            assert.equal(current.mode,active.mode);
            assert.deepEqual(current.config,active.config);
        }
        await page.reload(); await ready(page); await open();
        const after=await snapshot(page);
        assert.equal(after.WorkInterval,'1500');
        assert.equal(after.ShortBreakInterval,'300');
        assert.equal(after.RtnVol,'75');
        assert.equal(JSON.parse(after[presetKey]).items[0].name,name);
        assert(!Object.hasOwn(after,'FocusTodo.presetApplyJournal'));
        if (complete) {
            await page.locator('[data-settings-tab=appearance]').click();
            await page.getByRole('button',{name:'Trees',exact:true}).click();
            await page.waitForFunction(()=>localStorage.getItem('Theme')==='Trees');
            await page.locator('[data-settings-tab=presets]').click();
            await action('Preview and apply','预览并应用').click();
            await dialog.getByRole('checkbox',{name:'Focus and breaks'}).uncheck();
            await dialog.getByRole('checkbox',{name:'Sounds'}).uncheck();
            await dialog.getByRole('row',{name:'Built-in wallpaper Trees Leaf',exact:true}).waitFor();
            await submit.click();
            await dialog.waitFor({state:'detached'});
            await page.locator('[data-settings-tab=appearance]').click();
            assert.equal(await page.getByRole('button',{name:'Leaf',exact:true}).getAttribute('aria-pressed'),'true');
            assert.equal((await snapshot(page)).RtnVol,'75');
            await page.locator('[data-settings-tab=account]').click();
            await page.getByRole('button',{name:'Delete data',exact:true}).click();
            const reset=page.getByRole('dialog',{name:'Reset app data',exact:true});
            const [safe]=await Promise.all([page.waitForEvent('download'),reset.locator('button.primary').click()]);
            assert.equal(JSON.parse(fs.readFileSync(await safe.path(),'utf8')).localStorage[presetKey],after[presetKey]);
            await page.locator('.legacy-task-delete button.primary').click();
            await page.waitForFunction(key=>localStorage.getItem(key)===null,presetKey);
            await page.reload(); await ready(page); await open();
            await page.getByText('No presets yet.',{exact:true}).waitFor();
        }
        assert.deepEqual(h.errors,[]); assert.deepEqual(h.external,[]);
        console.log('PASS production setting presets '+file);
    } catch(error) {
        await page.screenshot({path:path.join(evidence,'preset-failure-'+locale+'-'+viewport.width+'.png')}).catch(()=>{});
        throw error;
    } finally { await h.context.close(); }
}

(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const server=createAppServer({basePath:'/FocusTodo-Local/'});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    try {
        for (const [locale,colorScheme,width,complete] of [['en','light',375,true],['zh-CN','dark',375,false],['en','light',1280,false]]) {
            await exercise(browser,origin,origin+'/FocusTodo-Local/',{locale,colorScheme,viewport:{width,height:800},complete});
        }
    } finally {await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
