const {forestUI}=require('./forest-ui.cjs');
/* Real forest dialogs on isolated production origins. No user dataset is used. */
const {seedForestFixture,assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const now=Date.parse('2026-11-08T12:00:00+08:00');
const thresholds=[0,500,1000,1600,2400,3400,4900,7000,10100,15100,23100,36000];
const widths=[15,22,22,22,34,34,34,41,41,50,66,84];

const initial=(balance,{pending=[],badges=4,log=[]}={})=>({
    fields:{Sunlight:String(balance),LaunchReward:'[]',DailyTaskReward:'[]',PomodoroReward:'[]',TaskReward:'[]'},
    day:'',awarded:0,version:2,baseline:now-86400000,lifetime:1e7,badges,
    focus:Object.fromEntries(pending.map(row=>['id:'+row.id,row.powerValue])),
    pending,calendar:{'2026-11-08':'real'},log,achievements:{},
});

function persisted(page) {
    return page.evaluate(async()=>{
        const request=indexedDB.open('PomodoroDB6');
        const db=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
        const names=[...db.objectStoreNames], tx=db.transaction(names,'readonly');
        const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{
            const read=tx.objectStore(name).getAll();read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);
        })));
        db.close();
        return {stores:Object.fromEntries(names.map((name,i)=>[name,rows[i]])),settings:{...localStorage}};
    });
}
async function unchanged(page,before) {
    const after=await persisted(page);
    const changes=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>JSON.stringify(a[key])!==JSON.stringify(b[key]));
    assert.deepEqual(changes(before.settings,after.settings),[],'Changed source settings');
    assert.deepEqual(changes(before.stores,after.stores),[],'Changed source stores');
}
async function measure(tree) {
    // A lazy image can be visible before Firefox has installed its current
    // image request. Wait for the actual load before asking it to decode.
    await tree.evaluate(img=>new Promise((resolve,reject)=>{
        if(img.complete&&img.naturalWidth){resolve();return}
        img.addEventListener('load',resolve,{once:true});
        img.addEventListener('error',reject,{once:true});
    }));
    await tree.evaluate(img=>img.decode());
    return tree.evaluate(img=>{
        const image=img.getBoundingClientRect();
        const frame=img.parentElement.getBoundingClientRect();
        return {src:img.currentSrc,ratio:image.width/frame.width, bottom:(frame.bottom-image.bottom)/frame.height,
            w:img.naturalWidth,h:img.naturalHeight};
    });
}
const near=(actual,expected)=>assert(Math.abs(actual-expected)<0.01,actual+' != '+expected);

(async()=>{
    const server=createAppServer({root:process.env.FOCUS_TREE_GUIDE_APP_ROOT});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch(process.env.FOCUS_TREE_GUIDE_ENGINE||'chromium');
    fs.mkdirSync(path.join(evidence,'levels'),{recursive:true});
    try {
        for(const [locale,mode,first] of [['en','light',0],['zh-CN','dark',6]]){
            const t=(en,zh)=>locale==='zh-CN'?zh:en;
            const {page,context,errors,external}=await contextFor(browser,origin,
                {locale,colorScheme:mode,viewport:{width:375,height:720},timezoneId:'Asia/Shanghai'});
            await page.clock.setFixedTime(new Date(now));
            await page.goto(origin+'/index.html');await page.getByTestId('app-shell').waitFor();
            const forest=page.getByTestId('forest-page');
            const live=forest.locator('.domain-forest-scene>.domain-tree');
            const guideName=t('Tree guide','树木图鉴');
            const ui=forestUI(page,locale==='zh-CN');
            const guide=ui.settings.getByRole('region',{name:guideName});
            const tile=level=>guide.locator('[data-guide-level="'+level+'"]');
            const open=async(balance,options)=>{
                await seedForestFixture(page,'',JSON.stringify(initial(balance,options)));
                await page.evaluate(dark=>localStorage.setItem('DarkMode',String(dark)),mode==='dark');
                await page.reload();await page.getByTestId('app-shell').waitFor();
                await page.locator('[data-view=forest]').click();
                await forest.locator('.forest-capacity strong').waitFor();
            };
            const width=locale==='zh-CN'?375:1280;
            await page.setViewportSize({width,height:width===375?720:900});
            for(let level=first;level<first+6;level++){
                const log=level===10?[{kind:'badge',time:now-60000,amount:-36000}]:[];
                await open(thresholds[level],{log});
                const levelLabel=forest.locator('.legacy-forest-level-top strong');
                assert.equal(await levelLabel.textContent(),'LV.'+level);
                assert.equal(await levelLabel.locator('button,a,[tabindex]').count(),0);
                const growth=forest.getByRole('progressbar',{name:t('Current level progress','当前等级进度')});
                assert.equal(await growth.getAttribute('aria-valuenow'),level===11?'1':'0');
                await forest.getByText(level===11?t('Maximum level','最高等级'):
                    t('To next level','距下一级')+' '+(thresholds[level+1]-thresholds[level])+' g',{exact:true}).waitFor();
                const real=await measure(live);
                const before=await persisted(page);
                if(level===first)await page.screenshot({path:path.join(evidence,'forest-home-'+mode+'.png')});
                near(real.ratio,widths[level]/100);near(real.bottom,.16);
                await ui.settingsButton.press('Enter');await ui.settings.waitFor();
                assert.equal(await ui.settings.locator('.legacy-dialog-tile').count(),1);
                assert.equal(await guide.locator('[data-guide-level]').count(),12);
                assert.equal(await guide.getByRole('button').count(),0);
                assert.equal(await guide.locator('[aria-current=true]').count(),1);
                assert.equal(await tile(level).getAttribute('aria-current'),'true');
                assert.match(await tile(level).textContent(),new RegExp(Intl.NumberFormat(locale).format(thresholds[level])+' g'));
                const preview=tile(level).locator('img');
                await preview.scrollIntoViewIfNeeded();
                const visual=await measure(preview);
                assert.equal(visual.src,real.src);
                assert.equal(visual.w,real.w);assert.equal(visual.h,real.h);
                near(visual.ratio,real.ratio);near(visual.bottom,real.bottom);
                if(level===10)assert.match(await tile(11).textContent(),/曾达到/);
                else if(level!==11)assert.match(await tile(11).textContent(),locale==='zh-CN'?/历史未知/:/History unknown/);
                const body=ui.settings.locator('[data-local-scroll]');
                const footer=ui.settings.locator('footer');
                const beforeScroll=await footer.boundingBox();
                await body.press('End');
                await page.waitForFunction(()=>{const el=document.querySelector('.forest-settings-body');return el.scrollHeight-el.clientHeight-el.scrollTop<=1});
                assert.deepEqual(await footer.boundingBox(),beforeScroll);
                assert(await ui.settings.evaluate(el=>el.scrollTop===0&&el.scrollWidth<=el.clientWidth+1));
                if(level===first)await page.screenshot({path:path.join(evidence,'forest-catalog-end-'+mode+'.png')});
                await page.keyboard.press('Escape');await ui.settings.waitFor({state:'detached'});
                assert(await ui.settingsButton.evaluate(el=>el===document.activeElement));
                await unchanged(page,before);
            }
            await open(3400);
            await ui.moreButton.press('Enter');
            await ui.more.waitFor();
            assert.equal(await ui.more.locator('.legacy-dialog-tile').count(),1);
            await page.screenshot({path:path.join(evidence,'forest-more-'+mode+'.png')});
            await ui.more.getByRole('button',{name:t('Sunlight log','阳光日志'),exact:true}).press('Enter');
            const drawer=forest.locator('aside[data-drawer=log]');
            const drawerClose=drawer.getByRole('button',{name:t('Close','关闭'),exact:true});
            await drawerClose.waitFor();
            await page.waitForFunction(()=>document.activeElement?.matches('.legacy-forest-drawer-close'));
            assert.equal(await drawer.getByRole('progressbar').count(),0);
            assert.equal(await drawer.locator('.forest-tools button').count(),3);
            await drawerClose.press('Escape');await drawer.waitFor({state:'detached'});
            assert(await ui.moreButton.evaluate(el=>el===document.activeElement));
            await page.evaluate(()=>{localStorage.setItem('ForestScene','invalid-scene');localStorage.setItem('ForestStage','invalid-stage')});
            await page.reload();await page.getByTestId('app-shell').waitFor();
            await page.locator('[data-view=forest]').click();
            await ui.open();
            assert.equal(await ui.stage.inputValue(),'auto');
            assert.equal(await ui.sceneCard('meadow').getAttribute('aria-pressed'),'true');
            const cards=ui.settings.locator('[data-forest-scene-option]');
            assert.equal(await cards.count(),6);
            // Firefox's Playwright locator.evaluateAll repeatedly crashes at
            // this layout read after the reload sequence. Read the same six
            // DOM elements and exact offsets directly in the page realm.
            assert(await page.evaluate(()=>{
                const items=[...document.querySelectorAll('[data-forest-scene-option]')];
                return items.length===6&&items.every(el=>Math.abs(el.offsetWidth-el.offsetHeight)<=1)&&
                    new Set(items.map(el=>el.offsetTop)).size>1;
            }));
            assert(await ui.settings.locator('[data-local-scroll]').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollLeft===0));
            await page.screenshot({path:path.join(evidence,'forest-settings-'+mode+'.png')});
            const peer=await context.newPage();
            try{
                await peer.goto(origin+'/index.html');await peer.getByTestId('app-shell').waitFor();
                await peer.locator('[data-view=forest]').click();
                await ui.sceneCard('creek-dusk').press('Enter');
                await page.waitForFunction(()=>localStorage.getItem('ForestScene')==='creek-dusk');
                await ui.stage.selectOption('4');
                await peer.waitForFunction(()=>{const el=document.querySelector('.domain-forest-scene');
                    return el?.dataset.scene==='creek-dusk'&&el.dataset.stage==='4'&&getComputedStyle(el).backgroundImage.includes('creek-dusk-4-')});
            }finally{await peer.close()}
            assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
            await context.close();
            console.log('PASS production consolidated forest '+locale+' '+mode+': static levels and source art, tiled settings, keyboard and drawer focus, invalid preferences, cross-tab');
        }
    } finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
