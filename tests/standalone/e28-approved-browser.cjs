const {assert,fs,path,evidence,launch,contextFor,seedForestFixture}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {forestUI}=require('./forest-ui.cjs');

async function check(browser,origin,locale,dark){
    const zh=locale==='zh-CN',name=locale+'-'+(dark?'dark':'light');
    const {page,context}=await contextFor(browser,origin,{locale,colorScheme:dark?'dark':'light'});
    const now=Date.parse('2026-12-24T12:00:00+08:00');
    try{
        await page.clock.setFixedTime(new Date(now));await page.goto(origin);await page.getByTestId('app-shell').waitFor();
        await page.evaluate(dark=>localStorage.setItem('DarkMode',String(dark)),dark);
        await page.reload();await page.getByTestId('app-shell').waitFor();
        await page.locator('[data-view=tasks]').click();
        const input=page.locator('.workspace-add-task input');await input.fill('E28 check');await input.press('Enter');
        await page.getByRole('button',{name:'E28 check',exact:true}).click();
        const trigger=page.locator('.workspace-details summary:has(img[src*="/detail-repetition-"])');
        const surface=page.locator('.workspace-picker-surface:not(.is-closing):has(.legacy-repeat-popover)');
        for(const width of [1280,768,375]){
            await page.setViewportSize({width,height:720});await trigger.scrollIntoViewIfNeeded();await trigger.click();await surface.waitFor();
            const geometry=await surface.evaluate(el=>{
                const rect=el.getBoundingClientRect(),field=document.querySelector('.workspace-details summary:has(img[src*="/detail-repetition-"])').getBoundingClientRect();
                const button=el.querySelector('button.primary'),b=button.getBoundingClientRect();
                return {inside:rect.left>=-1&&rect.top>=-1&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1,
                    fieldVisible:field.right>0&&field.left<innerWidth&&field.bottom>0&&field.top<innerHeight,
                    controls:button.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))};
            });
            assert.deepEqual(geometry,{inside:true,fieldVisible:true,controls:true},name+' '+width);
            await surface.locator('select').selectOption('weeks');await surface.locator('input[type=number]').fill('2');
            await page.screenshot({path:path.join(evidence,name+'-repeat-'+width+'.png')});
            await page.keyboard.press('Escape');await surface.waitFor({state:'hidden'});
        }
        await page.setViewportSize({width:1280,height:900});
        await page.locator('[data-view=notifications]').click();
        const panel=page.locator('.legacy-notification-popover');await panel.waitFor();
        const contrast=await panel.evaluate(el=>{
            const luminance=color=>{const rgb=color.match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722};
            return [...el.querySelectorAll('header,h3,.legacy-notification-entry strong,.legacy-notification-entry small,.legacy-notification-entry > span')].map(node=>{
                const style=getComputedStyle(node);let background=node;
                while(background&&getComputedStyle(background).backgroundColor==='rgba(0, 0, 0, 0)')background=background.parentElement;
                const a=luminance(style.color),b=luminance(getComputedStyle(background).backgroundColor);
                return {text:node.textContent,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
            });
        });
        assert(contrast.length>4);assert(contrast.every(row=>row.ratio>=4.5),JSON.stringify(contrast.filter(row=>row.ratio<4.5)));
        fs.writeFileSync(path.join(evidence,name+'-contrast.json'),JSON.stringify(contrast,null,2));
        const unread=panel.locator('.legacy-notification-entry[data-unread]');assert.equal(await unread.count(),1);
        assert.notEqual(await unread.evaluate(el=>getComputedStyle(el,'::after').content),'none');
        await page.screenshot({path:path.join(evidence,name+'-notifications.png')});
        await unread.click();await page.getByTestId('release-entry').waitFor();
        await page.getByTestId('release-entry').locator('footer button').click();await page.getByTestId('release-entry').waitFor({state:'detached'});
        await page.locator('[data-view=notifications]').click();await panel.waitFor();await unread.waitFor({state:'detached'});assert.equal(await unread.count(),0);
        await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});

        await seedForestFixture(page,'',JSON.stringify({fields:{Sunlight:'1000',LaunchReward:'[]',DailyTaskReward:'[]',PomodoroReward:'[]',TaskReward:'[]'},day:'',awarded:0,version:2,baseline:now-86400000,lifetime:1000,badges:0,focus:{},pending:[{itemType:2,id:'',date:now-25*3600000,powerValue:30}],calendar:{},log:[],achievements:{}}));
        let failed=0;
        const matcher=url=>url.origin===origin&&/\/assets\/forest-scene-/.test(url.pathname);
        await page.route(matcher,route=>{failed++;return route.abort()});
        await page.reload();await page.getByTestId('app-shell').waitFor();await page.locator('[data-view=forest]').click();
        const scene=page.locator('.domain-forest-scene');await scene.waitFor();
        await page.waitForFunction(()=>document.querySelector('.domain-forest-scene img.domain-tree')?.naturalWidth>0);
        assert.equal(await scene.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(181, 218, 250)');
        assert(failed>0);assert(await scene.locator('.domain-tree').isVisible());
        const sunlight=scene.locator('.legacy-forest-sun[data-mature=true]');await sunlight.waitFor();
        const beforeCollect=await page.evaluate(()=>Number(JSON.parse(localStorage.getItem('FocusTodo.forestState')).fields.Sunlight));
        await sunlight.click();
        await page.waitForFunction(before=>{
            const ledger=JSON.parse(localStorage.getItem('FocusTodo.forestState'));
            return Number(ledger.fields.Sunlight)===before+30&&!ledger.pending.some(row=>row.itemType===2&&row.powerValue===30);
        },beforeCollect);
        const ui=forestUI(page,zh);await ui.open();assert.equal(await ui.settings.locator('[data-guide-level]').count(),12);await ui.close();
        await page.screenshot({path:path.join(evidence,name+'-forest-fallback.png')});
        await page.unroute(matcher);
        const response=page.waitForResponse(response=>matcher(new URL(response.url()))&&response.ok());
        await page.reload();await page.getByTestId('app-shell').waitFor();await page.locator('[data-view=forest]').click();await response;
        await page.screenshot({path:path.join(evidence,name+'-forest-recovered.png')});
        console.log('PASS '+name+' repeat, notification readability and read state, forest fallback and recovery');
    }finally{await context.close()}
}

(async()=>{
    fs.mkdirSync(evidence,{recursive:true});const server=createAppServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const browser=await launch(process.env.FOCUS_E28_ENGINE||'chromium');
    try{for(const locale of ['en','zh-CN'])for(const dark of [false,true])await check(browser,'http://127.0.0.1:'+server.address().port,locale,dark)}
    finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
