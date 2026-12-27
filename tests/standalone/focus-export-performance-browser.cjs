/* Same deterministic long-history fixture for baseline/candidate UI comparisons. */
const {assert,fs,path,root,evidence,launch,contextFor}=require('./helpers.cjs');
const {createHash}=require('node:crypto');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const standalone=process.argv.includes('--standalone'),tag=process.env.FOCUS_EXPORT_PERF_TAG||'candidate',zh=standalone;
const databaseName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
const first='2024-01-01',last='2026-12-31',days=1096,perDay=60;
const at=new Date('2027-01-02T12:00:00-05:00'),t=(en,cn)=>zh?cn:en;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function seed(page){
    return page.evaluate(async ({databaseName,days,perDay})=>{
        const db=await new Promise((resolve,reject)=>{const request=indexedDB.open(databaseName,4);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
        const tx=db.transaction(['Project','Task','Pomodoro'],'readwrite');
        for(const [id,name] of [['perf-a','Performance list A'],['perf-b','Performance list B']]){
            tx.objectStore('Project').put({id,name,type:1000,state:0,order:10,color:'4670F6',parentId:''});
            tx.objectStore('Task').put({id:'task-'+id,projectId:id,name:'Synthetic task '+id,state:0,isFinished:false});
        }
        let all=0,selected=0,visible=0;
        const store=tx.objectStore('Pomodoro');
        for(let day=0;day<days;day++){
            const date=+new Date(2024,0,1+day,12);
            for(let j=0;j<perDay;j++){
                const state=j===0?-1:0,interval=60+j%3*30,taskId='task-perf-'+(j%2?'a':'b'),endDate=date+j*1000;
                store.put({id:'perf-'+String(day).padStart(4,'0')+'-'+String(j).padStart(2,'0'),state,interval,taskId,
                    creationDate:endDate,endDate,pomodoroInterval:120,objType:'POMODORO',subtaskId:'',isManual:true,sync:0,emergencyHistory:true});
                if(state===0){all+=interval;visible++;if(j%2)selected+=interval}
            }
        }
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});db.close();return {all,selected,visible,rows:days*perDay};
    },{databaseName,days,perDay});
}
async function measure(page,action,wait){
    await page.evaluate(()=>{
        const native=Date.prototype.setHours;let calls=0,entries=[];
        Date.prototype.setHours=function(...args){calls++;return native.apply(this,args)};
        let observer;try{observer=new PerformanceObserver(list=>entries.push(...list.getEntries().map(e=>e.duration)));observer.observe({type:'longtask'})}catch{}
        const start=performance.now();
        window.finishExportProbe=()=>{const elapsed=performance.now()-start;Date.prototype.setHours=native;observer?.disconnect();return {elapsed,calls,longTasks:entries}};
    });
    try{await action();await wait();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));return await page.evaluate(()=>window.finishExportProbe())}
    catch(error){await page.evaluate(()=>window.finishExportProbe()).catch(()=>{});throw error}
}
(async()=>{
    fs.mkdirSync(evidence,{recursive:true});
    const server=standalone?createStandaloneServer({root:path.join(root,'dist/standalone/site')}):createAppServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch('chromium');
    const h=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',timezoneId:'America/New_York',viewport:zh?{width:375,height:720}:{width:1280,height:850}});
    const results=[],downloads=[];
    try{
        const p=h.page;await p.clock.setFixedTime(at);await p.goto(origin+'/index.html');await p.getByTestId('app-shell').waitFor();
        const fixture=await seed(p);await p.reload();await p.getByTestId('app-shell').waitFor();
        await p.locator('[data-view=reports]').click();
        const name=t('Export focus statistics CSV','导出专注统计 CSV');
        await p.getByRole('button',{name:t('Export','导出'),exact:true}).click();
        await p.locator('.focus-report-menu').getByRole('button',{name,exact:true}).click();const dialog=p.getByRole('dialog',{name,exact:true});
        const period=dialog.getByRole('combobox',{name:t('Period','日期范围'),exact:true});
        const list=dialog.getByRole('combobox',{name:t('List filter','清单筛选'),exact:true});
        const start=dialog.getByLabel(t('Start date','开始日期'),{exact:true}),end=dialog.getByLabel(t('End date (inclusive)','结束日期（含当天）'),{exact:true});
        const button=dialog.getByRole('button',{name:t('Download CSV','下载 CSV'),exact:true});
        await period.selectOption('custom');await start.fill(first);await end.fill('2024-01-02');
        const wait=async seconds=>{
            const expected=await p.evaluate(seconds=>new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:3}).format(seconds),seconds);
            await p.waitForFunction(expected=>document.querySelector('dialog[open] .focus-export-totals dd')?.textContent.includes(expected),expected);
        };
        // Same warmed short/long transition and list filter, repeated three times.
        for(let i=0;i<3;i++){
            await list.selectOption('all');await end.fill('2024-01-02');
            results.push({round:i+1,action:'long range',...await measure(p,()=>end.fill(last),()=>wait(fixture.all))});
            results.push({round:i+1,action:'list filter',...await measure(p,()=>list.selectOption('list:perf-a'),()=>wait(fixture.selected))});
        }
        for(const [filter,seconds] of [['all',fixture.all],['list:perf-a',fixture.selected]]){
            await list.selectOption(filter);await wait(seconds);
            const [saved]=await Promise.all([p.waitForEvent('download'),button.click()]);
            const bytes=fs.readFileSync(await saved.path());
            const csv=bytes.toString('utf8');
            const rows=csv.trim().split('\r\n');
            assert.equal(rows.length,days+1);assert(csv.includes('America/New_York'));
            downloads.push({filter,sha256:hash(bytes),bytes:bytes.length,rows:rows.length,totals:await dialog.locator('.focus-export-totals dd').allTextContents()});
            fs.writeFileSync(path.join(evidence,tag+'-'+(standalone?'standalone':'formal')+'-'+filter.replace(':','-')+'.csv'),bytes);
        }
        await p.screenshot({path:path.join(evidence,tag+'-'+(standalone?'standalone':'formal')+'-export.png'),animations:'disabled'});
        assert(await dialog.locator('.focus-export-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await p.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
        assert(await reports.isVisible());assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        const result={tag,mode:standalone?'standalone':'formal',fixture,results,downloads,browser:browser.version()};
        fs.writeFileSync(path.join(evidence,tag+'-'+result.mode+'-export-performance.json'),JSON.stringify(result,null,2));
        console.log(JSON.stringify(result,null,2));
        if(tag!=='baseline'){
            assert(results.every(row=>row.calls<=days*2),'Date boundaries should be bounded by distinct dates, not record count');
            const baselinePath=path.join(evidence,'baseline-'+result.mode+'-export-performance.json');
            if(fs.existsSync(baselinePath)){
                const baseline=JSON.parse(fs.readFileSync(baselinePath));
                assert.deepEqual(result.fixture,baseline.fixture);
                assert.deepEqual(result.downloads,baseline.downloads,'Both full CSV files and displayed totals must match baseline');
            }
        }
    }finally{await h.context.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
