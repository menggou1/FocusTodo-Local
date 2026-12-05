/* Real forest dialogs on isolated production origins. No user dataset is used. */
const {assert,fs,path,evidence,launch,contextFor}=require('./helpers.cjs');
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
    const server=createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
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
            const guide=page.getByRole('dialog',{name:guideName,exact:true});
            const openGuide=forest.getByRole('button',{name:guideName,exact:true});
            const openCurrent=forest.getByRole('button',{name:t('View current tree','查看当前树木'),exact:true});
            const tile=level=>guide.locator('button[data-guide-level="'+level+'"]');
            const larger=guide.locator('.forest-tree-guide-stage img');
            const back=guide.getByRole('button',{name:t('Back to guide','返回图鉴'),exact:true});
            const closeGuide=async()=>{await page.keyboard.press('Escape');await guide.waitFor({state:'detached'})};
            const open=async(balance,options)=>{
                await page.evaluate(({state,dark})=>{
                    localStorage.setItem('FocusTodo.forestState',JSON.stringify(state));
                    localStorage.setItem('DarkMode',String(dark));
                },{state:initial(balance,options),dark:mode==='dark'});
                await page.reload();await page.getByTestId('app-shell').waitFor();
                await page.locator('[data-view=forest]').click();
                await forest.locator('.forest-capacity strong').waitFor();
            };
            for(let level=first;level<first+6;level++){
                await page.setViewportSize(level===first?{width:375,height:720}:{width:1280,height:900});
                await open(thresholds[level]);
                await page.waitForFunction(n=>document.querySelector('.domain-forest-scene>.domain-tree')?.dataset.treeLevel===String(n),level);
                const real=await measure(live);
                const before=await persisted(page);
                await forest.locator('.domain-forest-scene').screenshot({path:path.join(evidence,'levels','forest-'+level+'.png')});
                near(real.ratio,widths[level]/100);near(real.bottom,.16);
                await openGuide.click();
                const all=guide.getByRole('list',{name:t('All tree levels','全部树木等级')});
                assert.equal(await all.getByRole('button').count(),12);
                assert.equal(await all.locator('[aria-current=true]').count(),1);
                assert.equal(await tile(level).getAttribute('aria-current'),'true');
                if(level===first){
                    for(const [n,floor] of thresholds.entries()){
                        assert((await tile(n).innerText()).includes('LV.'+n));
                        assert((await tile(n).innerText()).includes(new Intl.NumberFormat(locale).format(floor)+' g'));
                    }
                    assert.equal(await all.getByText(t('Previously reached','曾达到'),{exact:true}).count(),0);
                    await tile(11).scrollIntoViewIfNeeded();
                    await tile(11).click();
                    await guide.getByRole('heading',{name:'LV.11',exact:true}).waitFor();
                    await guide.getByText(t('History unknown','历史未知'),{exact:true}).waitFor();
                    await back.click();
                    assert(await tile(11).evaluate(el=>el===document.activeElement));
                    assert(await guide.evaluate(el=>{
                        const box=el.getBoundingClientRect(),body=el.querySelector('.forest-tree-guide-scroll'),footer=el.querySelector('footer');
                        return box.left>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1&&body.scrollWidth<=body.clientWidth+1&&footer.getBoundingClientRect().bottom<=box.bottom;
                    }));
                    await tile(0).scrollIntoViewIfNeeded();
                    await page.screenshot({path:path.join(evidence,'guide-grid-'+mode+'-375.png')});
                }
                await tile(level).scrollIntoViewIfNeeded();
                const small=await measure(tile(level).locator('img'));
                assert.equal(small.src,real.src);assert.equal(small.w,real.w);assert.equal(small.h,real.h);
                await tile(level).focus();await page.keyboard.press('Enter');
                assert.equal(await guide.getByRole('heading',{name:'LV.'+level,exact:true}).count(),1);
                const large=await measure(larger);
                assert.equal(large.src,real.src);assert.equal(large.w,real.w);assert.equal(large.h,real.h);
                near(large.ratio,real.ratio);near(large.bottom,real.bottom);
                await larger.scrollIntoViewIfNeeded();
                await guide.locator('.forest-tree-guide-stage').screenshot({path:path.join(evidence,'levels','guide-'+level+'.png')});
                if(level===first||level===first+5)await page.screenshot({path:path.join(evidence,'guide-level-'+level+'-'+mode+'.png')});
                const zoom=guide.getByRole('button',{name:t('Enlarge preview','放大预览'),exact:true});
                await zoom.click();
                const expanded=await measure(larger);
                assert(expanded.ratio>large.ratio);
                assert(expanded.ratio<=.95);
                assert(await larger.evaluate(img=>{const a=img.getBoundingClientRect(),b=img.parentElement.getBoundingClientRect();return a.top>=b.top-1&&a.left>=b.left-1&&a.right<=b.right+1}));
                near(expanded.bottom,large.bottom);
                await guide.getByRole('button',{name:t('Reset preview size','还原预览'),exact:true}).click();
                await back.click();assert(await tile(level).evaluate(el=>el===document.activeElement));
                await closeGuide();assert(await openGuide.evaluate(el=>el===document.activeElement));
                await openCurrent.click();
                assert.equal(await guide.getByRole('heading',{name:'LV.'+level,exact:true}).count(),1);
                const direction=level===11?-1:1;
                await guide.getByRole('button',{name:direction===1?t('Next level','下一级'):t('Previous level','上一级'),exact:true}).press('Enter');
                await guide.getByRole('heading',{name:'LV.'+(level+direction),exact:true}).waitFor();
                assert.equal((await measure(live)).src,real.src);
                await closeGuide();assert(await openCurrent.evaluate(el=>el===document.activeElement));
                await unchanged(page,before);
            }
            if(mode==='light'){
                await open(499,{pending:[{itemType:0,id:'guide-demo',date:now-2*86400000,powerValue:1}]});
                await forest.getByRole('button',{name:/Collect all.*1 g/}).click();
                await page.waitForFunction(()=>document.querySelector('.domain-forest-scene>.domain-tree')?.dataset.treeLevel==='1');
                await openCurrent.click();
                await guide.getByRole('heading',{name:'LV.1',exact:true}).waitFor();await closeGuide();

                await open(39400,{badges:0});
                await forest.getByRole('button',{name:'Shop',exact:true}).click();
                await forest.getByRole('button',{name:/Buy medal/}).click();
                await page.waitForFunction(()=>document.querySelector('.domain-forest-scene>.domain-tree')?.dataset.treeLevel==='5');
                await forest.locator('[data-drawer=shop]').getByRole('button',{name:'Close',exact:true}).click();
                await forest.locator('.legacy-forest-drawer').waitFor({state:'detached'});
                await openGuide.click();
                await tile(11).getByText('Previously reached',{exact:true}).waitFor();
                await tile(10).getByText('History unknown',{exact:true}).waitFor();
                await tile(11).click();
                await guide.getByText(/A medal purchase records/).waitFor();
                await page.screenshot({path:path.join(evidence,'guide-verified-receipt.png')});
                await closeGuide();
            }
            assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
            await context.close();
            console.log('PASS actual forest tree guide '+locale+' '+mode+': shared assets/geometry, keyboard, enlargement, unknown history and no writes');
        }
    } finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
