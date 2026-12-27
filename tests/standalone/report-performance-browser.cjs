/* Production report performance with disposable browser profiles and synthetic history. */
const { assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');
const fixed = Date.parse('2026-12-06T19:00:00Z');
const stress = process.env.FOCUS_REPORT_STRESS === '1';
const days = stress ? 1500 : 1096, perDay = stress ? 32 : 8;
const zone = 'America/New_York';

async function seed(page, dayCount=days, daily=perDay) {
    await page.evaluate(({dayCount,daily})=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('PomodoroDB6',4);
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result;
            const tx=db.transaction(['Project','Task','Pomodoro'],'readwrite');
            const records=tx.objectStore('Pomodoro'),tasks=tx.objectStore('Task');
            const list={id:'report-list',type:1000,state:0,order:1000,name:'Synthetic report list',parentId:'',color:'4670F6'};
            tx.objectStore('Project').put(list);
            const extra={...list,id:'report-other',order:2000,name:'Other synthetic list',color:'EC6B66'};
            tx.objectStore('Project').put(extra);
            tx.objectStore('Project').put({...list,id:'report-tag',type:3000,name:'Synthetic tag'});
            for(let i=0;i<16;i++)tasks.put({id:'task-'+i,name:'Synthetic focus task '+i,projectId:i%2?list.id:extra.id,
                state:i===15?-1:0,isFinished:i%3===0,finishedDate:new Date(2026,11,6,9,i).getTime(),tags:i%2?'report-tag':''});
            for(let day=0;day<dayCount;day++){
                const midnight=new Date(2026,11,6-day).getTime();
                const count=daily-day%5;
                for(let slot=0;slot<count;slot++){
                    const ordinal=day*daily+slot, id='focus-'+(Math.imul(ordinal,2654435761)>>>0).toString(16).padStart(8,'0');
                    records.put({id,state:ordinal%159===0?-1:0,interval:900+ordinal%601,pomodoroInterval:1500,
                        endDate:midnight+(slot*700+300)*1000,taskId:'task-'+(ordinal%17),subtaskId:''});
                }
            }
            tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};
        };
    }),{dayCount,daily});
}

async function observe(page) {
    await page.evaluate(()=>{
        const sample=window.reportProbe={started:0,long:[],observer:null};
        new PerformanceObserver(entries=>sample.long.push(...entries.getEntries().map(entry=>({at:entry.startTime,ms:entry.duration}))))
            .observe({type:'longtask'});
        document.addEventListener('click',event=>{
            if(event.target.closest('[data-view=reports]')||event.target.closest('.legacy-period-tabs button,.legacy-report-date button,.legacy-bar-chart header button')){
                sample.started=performance.now();
            }
        },true);
    });
}

async function measure(page,action,settle) {
    await page.evaluate(()=>{window.reportProbe.started=0});
    await action();
    await settle();
    return page.evaluate(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const end=performance.now(),{started,long}=window.reportProbe;
        if(!started)throw Error('Missing report action event');
        const canvas=document.querySelector('canvas[aria-label="Focus duration chart"],canvas[aria-label="专注时长图"]');
        return {durationMs:end-started,longTasks:long.filter(row=>row.at<=end&&row.at+row.ms>=started).map(row=>row.ms),
            total:document.querySelector('[data-testid=report-total]').textContent,
            series:JSON.parse(canvas.dataset.series)};
    });
}

async function benchmark(browser,url,variant) {
    const h=await contextFor(browser,new URL(url).origin,{locale:'en',colorScheme:'light',timezoneId:zone,viewport:{width:1280,height:850}});
    const {page}=h,results=[];
    try {
        await page.clock.setFixedTime(fixed);
        await page.goto(url);await page.getByTestId('app-shell').waitFor();
        await seed(page);
        for(let round=1;round<=(stress?1:3);round++){
            await page.reload();await page.getByTestId('app-shell').waitFor();
            await observe(page);
            const canvas=page.getByRole('img',{name:'Focus duration chart'});
            const reportTabs=page.getByRole('group',{name:'Report period options'});
            const chartTabs=page.getByRole('group',{name:'Focus chart period options'});
            const chart=page.locator('.legacy-bar-chart').filter({has:canvas});
            const summary=page.getByTestId('report-total');
            await page.clock.setFixedTime(fixed);
            const entry=await measure(page,()=>page.locator('[data-view=reports]').click(),async()=>{
                await summary.waitFor({state:'attached'});
                await page.waitForFunction(()=>!!document.querySelector('canvas[aria-label="Focus duration chart"]')?.dataset.series);
            });
            assert(Number(entry.total)>0);
            results.push({round,state:'cold',action:'open',...entry});
            await page.mouse.move(1,1);
            const periods=[['Daily','day'],['Weekly','week'],['Monthly','month'],['Yearly','year']];
            const perform=async (state,action,run,wait)=>{
                // Date.now advances within the same ranges, as during real use.
                await page.clock.setFixedTime(fixed+(results.length+1)*1000);
                const sample=await measure(page,run,wait);
                results.push({round,state,action,...sample});
            };
            for(const state of stress?['cold']:['cold','warm']){
                if(state==='warm'){
                    await chartTabs.getByRole('button',{name:'Daily',exact:true}).click();
                    await reportTabs.getByRole('button',{name:'Daily',exact:true}).click();
                }
                for(const [name,period] of periods){
                    await perform(state,'report '+period,()=>reportTabs.getByRole('button',{name,exact:true}).click(),async()=>{
                        assert.equal(await page.getByLabel('Report period',{exact:true}).inputValue(),period);
                    });
                    const oldDate=await page.getByLabel('Report date',{exact:true}).inputValue();
                    await perform(state,'report previous '+period,()=>page.getByRole('button',{name:'Report date previous'}).click(),async()=>{
                        assert.notEqual(await page.getByLabel('Report date',{exact:true}).inputValue(),oldDate);
                    });
                    const current=await canvas.getAttribute('data-series');
                    await perform(state,'chart '+period,()=>chartTabs.getByRole('button',{name,exact:true}).click(),async()=>{
                        assert.equal(await page.getByLabel('Focus chart period',{exact:true}).inputValue(),period);
                        if(period!=='day')await page.waitForFunction(before=>document.querySelector('canvas[aria-label="Focus duration chart"]').dataset.series!==before,current);
                    });
                    const before=await canvas.getAttribute('data-series');
                    await perform(state,'chart previous '+period,()=>chart.getByRole('button',{name:'Previous period',exact:true}).click(),async()=>{
                        await page.waitForFunction(previous=>document.querySelector('canvas[aria-label="Focus duration chart"]').dataset.series!==previous,before);
                    });
                }
            }
        }
        const cdp=await h.context.newCDPSession(page);
        await page.reload();await page.getByTestId('app-shell').waitFor();
        await page.locator('[data-view=reports]').click();
        await page.getByTestId('report-total').waitFor({state:'attached'});
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval',{interval:500});
        await cdp.send('Profiler.start');
        const chart=page.getByRole('group',{name:'Report period options'});
        for(const name of ['Weekly','Monthly','Yearly'])await chart.getByRole('button',{name,exact:true}).click();
        const {profile}=await cdp.send('Profiler.stop');
        await cdp.detach();
        fs.writeFileSync(path.join(evidence,variant+'-profile.json'),JSON.stringify(profile)+'\n');
        fs.writeFileSync(path.join(evidence,variant+'-samples.json'),JSON.stringify(results,null,2)+'\n');
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS '+variant+': production report date and chart switches, '+(stress?'one large cold stress round':'3 cold/warm rounds'));
    }finally{await h.context.close()}
}

async function boundaries(browser,url,zh) {
    const t=(en,cn)=>zh?cn:en,mode=zh?'dark':'light',width=zh?375:1280;
    const h=await contextFor(browser,new URL(url).origin,{locale:zh?'zh-CN':'en',colorScheme:mode,timezoneId:zone,viewport:{width,height:850}});
    const {page}=h;
    const now=Date.parse('2026-11-01T17:00:00Z');
    const load=async tab=>{await tab.clock.setFixedTime(now);await tab.goto(url);await tab.getByTestId('app-shell').waitFor()};
    const open=async tab=>{await tab.locator('[data-view=reports]').click();await tab.getByTestId('report-total').waitFor({state:'attached'})};
    const report=page.getByTestId('reports-page'),date=page.getByLabel(t('Report date','报表日期'),{exact:true});
    const total=value=>page.waitForFunction(value=>document.querySelector('[data-testid=report-total]')?.textContent===String(value),value);
    try{
        await load(page);
        await page.evaluate(()=>new Promise((resolve,reject)=>{
            const request=indexedDB.open('PomodoroDB6',4);
            request.onsuccess=()=>{
                const db=request.result,tx=db.transaction(['Project','Task','Pomodoro'],'readwrite');
                tx.objectStore('Project').put({id:'dst-list',type:1000,state:0,order:1000,name:'DST fixture list',parentId:'',color:'4670F6'});
                const tasks=tx.objectStore('Task');
                tasks.put({id:'dst-task',state:0,name:'Crossing task',projectId:'dst-list',isFinished:true,finishedDate:Date.parse('2026-11-01T10:00:00-05:00')});
                tasks.put({id:'dst-deleted-task',state:-1,name:'Deleted task',projectId:'dst-list',isFinished:true,finishedDate:Date.parse('2026-11-01T10:00:00-05:00')});
                for(const [id,end,interval,state] of [
                    ['cross-midnight','2026-11-01T00:10:00-04:00',1200,0],
                    ['cross-fall-back','2026-11-01T01:10:00-05:00',1200,0],
                    ['deleted-record','2026-11-01T12:10:00-05:00',1800,-1],
                ])tx.objectStore('Pomodoro').put({id,state,endDate:Date.parse(end),interval,pomodoroInterval:1500,taskId:'dst-task',subtaskId:''});
                tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};
            };
            request.onerror=()=>reject(request.error);
        }));
        await page.reload();await page.getByTestId('app-shell').waitFor();await open(page);
        await total(30);
        assert.equal(await report.locator('.legacy-report-stat').nth(5).locator('p').getAttribute('aria-label'),'1');
        await date.fill('2026-10-31');await total(10);
        await date.fill('2026-10-20');await total(0);
        assert(await report.locator('.legacy-focus-time .legacy-report-empty').isVisible());
        await date.fill('2026-11-01');await total(30);
        const focusMode=report.locator('.legacy-focus-mode>button');
        // The legacy report keeps a desktop-width canvas at 375 px. Its
        // existing keyboard actions work even when controls are offscreen.
        const chooseFocus=async name=>{
            await focusMode.press('Enter');
            await report.getByRole('menuitem',{name,exact:true}).press('Enter');
        };
        await chooseFocus(t('Show Projects','显示清单'));
        await report.locator('.legacy-focus-items').getByRole('button',{name:'DST fixture list',exact:true}).waitFor();
        await chooseFocus(t('Show Tasks','显示任务'));
        await report.locator('.legacy-focus-items').getByRole('button',{name:'Crossing task',exact:true}).waitFor();
        const timeline=report.getByRole('region',{name:t('Pomodoro records timeline','番茄记录时间轴')});
        const offsetButton=timeline.getByRole('button',{name:/GMT-5|GMT-05:00/});
        assert.equal(await offsetButton.count(),1,'Only the second supplied occurrence ends in EST');
        await offsetButton.focus();
        await page.keyboard.press('Enter');
        const record=page.getByRole('dialog',{name:t('Edit Pomodoro Record','编辑番茄记录')});
        await record.waitFor();
        await page.keyboard.press('Escape');
        await record.waitFor({state:'detached'});
        await page.evaluate(()=>{
            window.scrollTo(0,0);
            const body=document.querySelector('.legacy-report-overlay > .domain-overlay-body');
            body.scrollTop=0;
            body.scrollLeft=0;
        });
        await page.screenshot({path:path.join(evidence,'report-'+mode+'-'+width+'.png')});

        if(!zh){
            for(const title of ['Focus keepsake card','Export focus statistics CSV']){
                await page.getByRole('button',{name:'Export',exact:true}).click();
                await page.locator('.focus-report-menu').getByRole('button',{name:title,exact:true}).click();
                const output=page.getByRole('dialog',{name:title,exact:true});
                await output.getByRole('combobox',{name:'Period',exact:true}).selectOption('custom');
                await output.getByLabel('Start date',{exact:true}).fill('2026-11-01');
                await output.getByLabel('End date (inclusive)',{exact:true}).fill('2026-11-01');
                await output.getByRole('combobox',{name:'List filter',exact:true}).selectOption('list:dst-list');
                if(title==='Focus keepsake card'){
                    const card=output.getByRole('img',{name:/Card preview.*1,?800/});
                    await card.waitFor();
                    assert.match(await card.getAttribute('aria-label'),/Completed tasks 1/);
                }else{
                    const [file]=await Promise.all([page.waitForEvent('download'),output.getByRole('button',{name:'Download CSV',exact:true}).click()]);
                    const csv=fs.readFileSync(await file.path(),'utf8');
                    assert.match(csv,/2026-11-01T04:00:00.000Z.*2026-11-02T05:00:00.000Z.*1800.*1.2.*1/);
                }
                await page.keyboard.press('Escape');await output.waitFor({state:'detached'});
            }
            const other=await h.context.newPage();
            try{
                await load(other);
                await other.getByRole('button',{name:'Completed',exact:true}).click();
                await other.getByRole('button',{name:'Add focus record',exact:true}).click();
                const form=other.locator('dialog.legacy-record-modal[open]');
                await form.getByRole('button',{name:'OK',exact:true}).click();
                await form.waitFor({state:'detached'});
                await total(55);
                await page.reload();await page.getByTestId('app-shell').waitFor();await open(page);await total(55);
                await other.getByRole('button',{name:'Schedule',exact:true}).click();
                await other.getByRole('combobox',{name:'Schedule view',exact:true}).selectOption('day');
                await other.locator('[data-event-id="cross-fall-back"] .legacy-event-title').click();
                await other.locator('.legacy-record-inspector').getByRole('button',{name:'Delete',exact:true}).click();
                const confirmation=other.getByRole('dialog',{name:'Delete this focus record?',exact:true});
                await confirmation.getByRole('button',{name:'Delete',exact:true}).click();
                await confirmation.waitFor({state:'detached'});
                await total(35);
                await page.reload();await page.getByTestId('app-shell').waitFor();await open(page);await total(35);
            }finally{await other.close()}
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production '+mode+' '+width+': midnight, DST, deleted record, completion, list filter, empty range'+(zh?'':', two tabs and refresh'));
    }finally{await h.context.close()}
}

async function main(){
    fs.mkdirSync(evidence,{recursive:true});
    const baseline=process.env.FOCUS_REPORT_BASELINE;
    const server=createAppServer({basePath:'/FocusTodo-Local/',...(baseline?{root:path.resolve(baseline)}:{})});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+server.address().port+'/FocusTodo-Local/',browser=await launch('chromium');
    try{
        if(!process.env.FOCUS_REPORT_BOUNDARIES_ONLY)await benchmark(browser,url,baseline?'baseline':'candidate');
        if(!stress&&(!baseline||process.env.FOCUS_REPORT_BOUNDARIES_ONLY)){await boundaries(browser,url,false);await boundaries(browser,url,true)}
    }
    finally{await browser.close();server.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
