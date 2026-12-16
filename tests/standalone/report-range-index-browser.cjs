/* Reproducible built-entry report range timings with disposable IndexedDB. */
const { assert, fs, path, root, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');
const { createStandaloneServer } = require('../../scripts/standalone-server.cjs');
const standalone = process.argv.includes('--standalone');
const variant = process.env.FOCUS_REPORT_RANGE_VARIANT || 'candidate';
const parentRoot = process.env.FOCUS_REPORT_RANGE_ROOT;
const reference = process.env.FOCUS_REPORT_RANGE_REFERENCE;
const chartSlowdown = Number(process.env.FOCUS_REPORT_RANGE_SLOWDOWN || 1);
const database = standalone ? 'FocusTodoStandalone.PomodoroDB6' : 'PomodoroDB6';
const fixed = Date.parse('2026-12-06T19:00:00Z');
const days = 1096, perDay = 32, zone = 'America/New_York';

async function seed(page, dayCount=days, daily=perDay) {
    await page.evaluate(({dayCount,daily,database})=>new Promise((resolve,reject)=>{
        const request=indexedDB.open(database,3);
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
    }),{dayCount,daily,database});
}


async function main() {
    fs.mkdirSync(evidence,{recursive:true});
    const server = standalone ? createStandaloneServer({root:path.join(root,'dist/standalone/site')}) : createAppServer(parentRoot ? {root:path.resolve(parentRoot)} : {});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const browser=await launch('chromium');
    const h=await contextFor(browser,origin,{locale:standalone?'zh-CN':'en',colorScheme:standalone?'dark':'light',
        timezoneId:zone,viewport:{width:standalone?375:1280,height:850}});
    const {page}=h,results=[];
    const cdp=chartSlowdown>1?await h.context.newCDPSession(page):null;
    try {
        await page.clock.setFixedTime(fixed);
        await page.goto(origin);await page.getByTestId('app-shell').waitFor();
        await seed(page);
        for(let round=1;round<=3;round++){
            await page.reload();await page.getByTestId('app-shell').waitFor();
            await page.evaluate(()=>{
                const probe=window.rangeProbe={start:0,fullFilters:0,visited:0,filterMs:0,long:[]};
                const filter=Array.prototype.filter;
                Array.prototype.filter=function(...args){
                    if(this.length>30000&&typeof this[0]?.id==='string'&&this[0].id.startsWith('focus-')){
                        probe.fullFilters++;probe.visited+=this.length;
                        const before=performance.now();
                        const result=filter.apply(this,args);
                        probe.filterMs+=performance.now()-before;
                        return result;
                    }
                    return filter.apply(this,args);
                };
                document.addEventListener('click',event=>{
                    if(!event.target.closest('[data-view=reports],.legacy-period-tabs button'))return;
                    probe.start=performance.now();probe.fullFilters=0;probe.visited=0;probe.filterMs=0;
                },true);
                new PerformanceObserver(entries=>probe.long.push(...entries.getEntries().map(row=>({at:row.startTime,ms:row.duration}))))
                    .observe({type:'longtask'});
            });
            const canvas=page.getByRole('img',{name:standalone?'专注时长图':'Focus duration chart'});
            const report=page.getByTestId('reports-page');
            const sample=async action=>{
                const result=await page.evaluate(async()=>{
                    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                    const end=performance.now(),p=window.rangeProbe;
                    const canvas=document.querySelector('canvas[aria-label="Focus duration chart"],canvas[aria-label="专注时长图"]');
                    return {ms:end-p.start,fullFilters:p.fullFilters,visited:p.visited,filterMs:p.filterMs,
                        long:p.long.filter(row=>row.at>=p.start&&row.at<end).map(row=>row.ms),
                        total:document.querySelector('[data-testid=report-total]').textContent,series:JSON.parse(canvas.dataset.series)};
                });
                results.push({round,action,...result});
            };
            await page.locator('[data-view=reports]').click();
            await report.waitFor();
            await page.waitForFunction(()=>!!document.querySelector('canvas[data-series]'));
            await sample('open');
            const chart=report.locator('.legacy-bar-chart').filter({has:canvas});
            const week=chart.getByRole('button',{name:standalone?'周':'Weekly',exact:true});
            const before=await canvas.getAttribute('data-series');
            await cdp?.send('Emulation.setCPUThrottlingRate',{rate:chartSlowdown});
            await week.click();
            await page.waitForFunction(before=>Array.from(document.querySelectorAll('canvas')).some(canvas=>
                ['Focus duration chart','专注时长图'].includes(canvas.getAttribute('aria-label'))&&canvas.dataset.series!==before),before);
            await sample('weekly');
            await cdp?.send('Emulation.setCPUThrottlingRate',{rate:1});
        }
        await page.screenshot({path:path.join(evidence,variant+'-report-ranges.png'),animations:'disabled'});
        fs.writeFileSync(path.join(evidence,variant+'-report-ranges.json'),JSON.stringify({days,perDay,zone,chartSlowdown,results},null,2)+'\n');
        if(reference){
            const baseline=JSON.parse(fs.readFileSync(reference,'utf8'));
            assert.deepEqual({days,perDay,zone,chartSlowdown},
                {days:baseline.days,perDay:baseline.perDay,zone:baseline.zone,chartSlowdown:baseline.chartSlowdown});
            const summary=({round,action,total,series})=>({round,action,total,series});
            assert.deepEqual(results.map(summary),baseline.results.map(summary));
            for(const row of results){
                const old=baseline.results.find(base=>base.round===row.round&&base.action===row.action);
                assert(row.fullFilters<old.fullFilters,'Selective report windows should avoid full-history filters');
            }
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log(JSON.stringify(results.map(({round,action,ms,fullFilters,visited,filterMs,long})=>({round,action,ms,fullFilters,visited,filterMs,long})),null,2));
    } finally {
        await cdp?.detach();
        await h.context.close();await browser.close();server.close();
    }
}
main().catch(error=>{console.error(error.stack);process.exitCode=1});
