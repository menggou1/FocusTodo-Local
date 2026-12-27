/* Synthetic near-limit marker 3 export and actual restore. Allocation probe
 * records explicit large typed-array and TextEncoder allocations in the real
 * worker, not GC reachability, native Blob storage or whole-browser peak RSS. */
const {logicalSettings,seedSettingsFixture,assert,fs,path,root,evidence,launch,contextFor,readV3Archive}=require('./helpers.cjs');
const {createAppServer}=require('../../scripts/app-server.cjs');
const {createStandaloneServer}=require('../../scripts/standalone-server.cjs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const standalone=process.argv.includes('--standalone'),measureOnly=process.argv.includes('--measure-only');
const label=standalone?'standalone':'formal',stage=process.env.FOCUS_NEAR_STAGE||'candidate';
const dbName=standalone?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6',prefix=standalone?'FocusTodoStandalone.data.':'';
const clock=new Date('2026-12-14T00:00:00Z'),MiB=1024*1024,count=305,remarkLength=104000;
const benchmark=process.env.FOCUS_NEAR_WINDOWS_PEAK==='1';
const restoreBenchmark=process.env.FOCUS_NEAR_RESTORE_PEAK==='1';
const benchmarkCompression=process.env.FOCUS_NEAR_COMPRESSION;
const customRoot=process.env.FOCUS_NEAR_APP_ROOT;
const restoreHeapMiB=Number(process.env.FOCUS_NEAR_RESTORE_HEAP_MIB||0);
const engine=process.env.FOCUS_NEAR_ENGINE||'chromium';
const restoreFormat=process.env.FOCUS_NEAR_RESTORE_FORMAT||(standalone?'gzip':'plain');
const profile=async p=>{await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click()};
const ready=async(p,url)=>{await p.clock.setFixedTime(clock);await p.goto(url);await p.getByTestId('app-shell').waitFor();await p.waitForFunction(k=>!!localStorage.getItem(k),prefix+'FocusTodo.forestState')};
function t(zh,en,cn){return zh?cn:en}
async function processPeaks(browser){
    const session=await browser.newBrowserCDPSession();
    try{
        const {processInfo}=await session.send('SystemInfo.getProcessInfo');
        const ids=processInfo.map(({id})=>id).filter(Number.isSafeInteger);
        const command='Get-Process -Id '+ids.join(',')+' -ErrorAction SilentlyContinue | '+
            'Select-Object Id,WorkingSet64,PeakWorkingSet64 | ConvertTo-Json -Compress; exit 0';
        const peaks=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8'}));
        const result=[].concat(peaks).map(({Id,WorkingSet64,PeakWorkingSet64})=>({
            type:processInfo.find(row=>row.id===Id).type,pid:Id,workingSetBytes:WorkingSet64,peakWorkingSetBytes:PeakWorkingSet64,
        }));
        assert(result.some(row=>row.type==='browser'&&row.peakWorkingSetBytes>0));
        assert(result.some(row=>row.type==='renderer'&&row.peakWorkingSetBytes>0));
        return result;
    }finally{await session.detach()}
}
const photo=(p,name)=>p.screenshot({path:path.join(evidence,stage+'-'+label+'-'+name+'.png'),animations:'disabled'});
async function seed(p){
    const images=await p.evaluate(async({dbName,count,remarkLength})=>{
        function image(width,height,seed){
            const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d'),data=ctx.createImageData(width,height);
            for(let i=0;i<data.data.length;i+=4){for(let j=0;j<3;j++){seed=(1664525*seed+1013904223)>>>0;data.data[i+j]=seed>>>24}data.data[i+3]=255}
            ctx.putImageData(data,0,0);return c.toDataURL();
        }
        const images={Portrait:image(64,64,12),'lexible-custom-themes':JSON.stringify({custom_fixture:{
            dataUrl:image(320,180,4),thumbnail:image(80,45,5),originalDataUrl:image(640,360,6)
        }})};
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(dbName,4);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        await new Promise((resolve,reject)=>{
            const tx=db.transaction(['Task','Pomodoro'],'readwrite'),tasks=tx.objectStore('Task');
            for(let i=0;i<count;i++)tasks.put({id:'near-'+String(i).padStart(3,'0'),name:'Synthetic '+i+' 中文',projectId:'id-task-tasks',state:-1,remark:'x'.repeat(remarkLength-8)+'尾部'+String(i).padStart(6,'0')});
            tx.objectStore('Pomodoro').put({id:'near-focus',taskId:'',subtaskId:'',state:0,creationDate:Date.now()-86400000,endDate:Date.now()-86400000,interval:60,pomodoroInterval:60,isManual:true,objType:'POMODORO',sync:0,emergencyHistory:true});
            tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
        });db.close();
        return images;
    },{dbName,count,remarkLength});
    await seedSettingsFixture(p,prefix,images);
    return images;
}
async function fingerprint(p,full=false){
    const settings=await logicalSettings(p);
    return p.evaluate(async({dbName,prefix,full,settings})=>{
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(dbName,4);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        const tables=full?[...db.objectStoreNames]:['Task','Pomodoro'],tx=db.transaction(tables,'readonly');
        const rows=await Promise.all(tables.map(table=>new Promise((resolve,reject)=>{const r=tx.objectStore(table).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})));db.close();
        const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
        return {rows:await Promise.all(rows.map(r=>hash(JSON.stringify(r)))),counts:rows.map(r=>r.length),
            images:await Promise.all(['Portrait','lexible-custom-themes'].map(k=>hash(settings[prefix+k]||''))),
            ...(full?{storage:await hash(JSON.stringify(Object.entries(settings).sort(([a],[b])=>a.localeCompare(b))))}:{})};
    },{dbName,prefix,full,settings});
}

async function benchmarkFingerprint(page){
    const settings=await logicalSettings(page);
    return page.evaluate(async({dbName,prefix,settings})=>{
        const db=await new Promise((resolve,reject)=>{
            const request=indexedDB.open(dbName,4);
            request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
        });
        try{
            const tx=db.transaction(['Task','Pomodoro'],'readonly');
            const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
            const rows=await Promise.all(['Task','Pomodoro'].map(table=>new Promise((resolve,reject)=>{
                const request=tx.objectStore(table).openCursor(),digests=[];
                request.onerror=()=>reject(request.error);
                request.onsuccess=()=>{
                    const cursor=request.result;
                    if(!cursor){resolve(Promise.all(digests));return}
                    digests.push(hash(JSON.stringify(cursor.value)));cursor.continue();
                };
            })));
            const images=await Promise.all(['Portrait','lexible-custom-themes'].map(key=>hash(settings[prefix+key]||'')));
            return {rows,images};
        }finally{db.close()}
    },{dbName,prefix,settings});
}
const workerProbe=`
const nearAlloc=[],nearPhases=[],nearStart=performance.now();
let nearPhase='start';
const NearArray=Uint8Array, nearEncode=TextEncoder.prototype.encode, nearPost=self.postMessage;
globalThis.Uint8Array=new Proxy(NearArray,{construct(target,args,newTarget){
    const value=Reflect.construct(target,args,newTarget);
    if(typeof args[0]==='number'&&value.byteLength>=1048576)nearAlloc.push({kind:'array',size:value.byteLength,phase:nearPhase});
    return value;
}});
TextEncoder.prototype.encode=function(...args){
    const result=nearEncode.apply(this,args);
    if(result.byteLength>=1048576)nearAlloc.push({kind:'utf8',size:result.byteLength,phase:nearPhase});
    return result;
};
self.postMessage=function(message,...args){
    if(message?.type==='phase'){nearPhase=message.phase;nearPhases.push([nearPhase,performance.now()-nearStart])}
    if(message?.type==='exported'||message?.type==='preview')message.nearMetrics={allocations:nearAlloc,phases:nearPhases,workerMs:performance.now()-nearStart};
    return nearPost.call(this,message,...args)
};
`;
async function instrument(h){
    await h.context.route(/v3-inspection\.worker-.*\.js(?:\?.*)?$/,async route=>{
        const response=await route.fetch();await route.fulfill({response,body:workerProbe+'\n'+await response.text()});
    });
    await h.page.evaluate(()=>{
        window.nearJobs=[];window.nearHold=false;window.nearHeld=[];
        window.nearReads=[];
        window.nearWrites=[];
        window.nearTrace=[];
        const writes=new WeakMap();
        for(const method of ['add','put','clear']){
            const original=IDBObjectStore.prototype[method];
            IDBObjectStore.prototype[method]=function(...args){
                let group=writes.get(this.transaction);
                if(!group){
                    group={started:performance.now(),tables:{}};writes.set(this.transaction,group);
                    this.transaction.addEventListener('complete',()=>{window.nearWrites.push({...group,finished:performance.now()})},{once:true});
                }
                group.tables[this.name]=(group.tables[this.name]||0)+1;
                return original.apply(this,args);
            };
        }
        for(const method of ['getAll','get']){
            const original=IDBObjectStore.prototype[method];
            IDBObjectStore.prototype[method]=function(...args){
                const started=performance.now(),table=this.name,request=original.apply(this,args);
                request.addEventListener('success',()=>{window.nearReads.push({table,method,started,finished:performance.now()})},{once:true});
                return request;
            };
        }
        const post=Worker.prototype.postMessage,desc=Object.getOwnPropertyDescriptor(Worker.prototype,'onmessage'),active=new WeakMap();
        Worker.prototype.postMessage=function(message,...args){
            if(message?.type==='restore')window.nearTrace.push({event:'candidate-request',at:performance.now()});
            if(!['export','inspect'].includes(message?.type))return post.call(this,message,...args);
            const job={started:performance.now()};active.set(this,job);window.nearJobs.push(job);
            try{return post.call(this,message,...args)}finally{job.handoffMs=performance.now()-job.started}
        };
        Object.defineProperty(Worker.prototype,'onmessage',{configurable:true,get:desc.get,set(handler){desc.set.call(this,event=>{
            if(event.data.type==='candidate')window.nearTrace.push({event:'candidate-received',at:performance.now()});
            const job=active.get(this);if(job&&['exported','preview'].includes(event.data.type)){
                job.metrics=event.data.nearMetrics;if(window.nearHold&&event.data.type==='exported'){window.nearHeld.push(()=>handler.call(this,event));return}
            }
            handler.call(this,event)
        })}});
    });
}
(async()=>{
 fs.mkdirSync(evidence,{recursive:true});
 assert(['chromium','firefox','webkit'].includes(engine));
 assert(['plain','gzip'].includes(restoreFormat));
 assert(!benchmark||process.platform==='win32'&&measureOnly&&engine==='chromium');
 assert(!restoreBenchmark||process.platform==='win32'&&!measureOnly&&engine==='chromium');
 assert(!restoreHeapMiB||restoreBenchmark&&Number.isSafeInteger(restoreHeapMiB)&&restoreHeapMiB>=128&&restoreHeapMiB<=1024);
 assert(!benchmarkCompression||measureOnly&&['plain','gzip'].includes(benchmarkCompression));
 const server=standalone?createStandaloneServer({root:customRoot||path.join(root,'dist/standalone/site'),basePath:'/FocusTodo-Local/'}):createAppServer({root:customRoot,basePath:'/FocusTodo-Local/'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/FocusTodo-Local/',browser=await launch(engine);
 const zh=standalone,tr=(en,cn)=>t(zh,en,cn);
 const source=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:zh?{width:375,height:720}:{width:1280,height:850}});
 const heapArgs=restoreHeapMiB?['--enable-precise-memory-info','--js-flags=--max-old-space-size='+restoreHeapMiB]:[];
 const restoreBrowser=restoreBenchmark?await launch('chromium',heapArgs):browser;
 const target=await contextFor(restoreBrowser,origin,{locale:'en',colorScheme:standalone?'dark':'light',viewport:standalone?{width:375,height:720}:{width:1280,height:850}});
 try{
    const p=source.page,q=target.page;
    const startupStarted=performance.now();
    await ready(p,url);
    const startupMs=performance.now()-startupStarted;
    const startupPeaks=benchmark?await processPeaks(browser):undefined;
    const images=await seed(p);await profile(p);
    const seededPeaks=benchmark?await processPeaks(browser):undefined;
    const before=await (benchmark?benchmarkFingerprint(p):fingerprint(p)),fullBefore=measureOnly?null:await fingerprint(p,true);await instrument(source);
    const preExportPeaks=benchmark?await processPeaks(browser):undefined;
    const title=tr('Download full V3 backup','下载完整 V3 备份'),dialog=p.getByRole('dialog',{name:title});
    await p.getByTestId('data-export-menu').click();await p.getByRole('button',{name:title,exact:true}).click();
    const submit=dialog.getByRole('button',{name:tr('Download backup','下载备份'),exact:true}),check=dialog.getByRole('checkbox',{name:tr('Compress records (smaller file)','压缩记录（文件更小）')});
    const status=dialog.getByRole('status'),metrics=[],files={};
    let downloads=0;p.on('download',()=>downloads++);
    if(!measureOnly){
        await p.evaluate(()=>{window.nearHold=true});
        await submit.click();await p.waitForFunction(()=>window.nearHeld.length===1,{},{timeout:60000});
        await dialog.getByRole('button',{name:tr('Cancel','取消'),exact:true}).click();
        await status.getByText(tr(/Backup generation cancelled/,/已取消生成备份/)).waitFor();
        await p.evaluate(()=>{window.nearHeld.shift()();window.nearHold=false});assert.equal(downloads,0);
        await p.evaluate(()=>{const old=URL.createObjectURL;URL.createObjectURL=function(blob){if(blob.type==='application/octet-stream'){URL.createObjectURL=old;throw Error('Synthetic download launch failure')}return old.call(this,blob)}});
        await submit.click();await dialog.getByRole('alert').getByText(tr(/could not be completed/,/操作未完成/)).waitFor({timeout:60000});
        assert.equal(downloads,0);assert.deepEqual(await fingerprint(p,true),fullBefore);
    }
    const variants=benchmarkCompression?[benchmarkCompression==='gzip']:[false,true];
    for(const compression of variants){
        await check.setChecked(compression);
        await submit.evaluate(button=>{
            const longTasks=[];
            const observer=PerformanceObserver.supportedEntryTypes?.includes('longtask')
                ? new PerformanceObserver(list=>longTasks.push(...list.getEntries())) : null;
            observer?.observe({type:'longtask'});
            const probe={observer,longTasks,started:null};
            button.addEventListener('pointerdown',()=>{probe.started=performance.now()},{once:true});
            window.nearExportProbe=probe;
        });
        const start=performance.now();
        const [download]=await Promise.all([p.waitForEvent('download',{timeout:60000}),submit.click()]);
        const ms=performance.now()-start;
        const phaseTiming=await p.evaluate(()=>{
            const {observer,longTasks,started}=window.nearExportProbe;
            if(started===null)throw Error('Missing pointer input for export measurement');
            if(observer){longTasks.push(...observer.takeRecords());observer.disconnect()}
            const job=window.nearJobs.at(-1);
            return {snapshotToWorkerMs:job.started-started,workerHandoffMs:job.handoffMs,
                snapshotReads:window.nearReads.filter(read=>read.started>=started&&read.started<=job.started)
                    .map(({table,method,started:from,finished})=>({table,method,startMs:from-started,elapsedMs:finished-from})),
                mainLongTasks:observer?longTasks.filter(entry=>entry.startTime+entry.duration>started)
                    .map(entry=>({startMs:entry.startTime-started,durationMs:entry.duration})):null};
        });
        const bytes=fs.readFileSync(await download.path());
        const job=await p.evaluate(()=>window.nearJobs.at(-1).metrics);assert(job,'real worker allocation probe');
        const peakWorkingSets=benchmark?await processPeaks(browser):undefined;
        assert.equal(bytes[9],3);
        const fullAllocations=job.allocations.filter(a=>a.kind==='array'&&a.size>=bytes.length-42&&a.size<=bytes.length);
        if(stage!=='baseline')assert.deepEqual(fullAllocations.map(a=>a.size),[bytes.length-32],'one signed-envelope allocation, no full block-body intermediate');
        if(!compression)assert(bytes.length>=30*MiB&&bytes.length<32*MiB,'legal near-limit stored file '+bytes.length);
        const flags=[];for(let offset=10;offset<bytes.length-32;offset+=44+bytes.readUInt32BE(offset+4)){if(bytes[offset]>=16)flags.push(bytes[offset+1])}
        assert.equal(flags.length,9);assert(flags.every(f=>f===(compression?2:0)));
        const payload=await readV3Archive(bytes);
        assert.equal(payload.indexedDB.Task.length,count);assert.equal(payload.indexedDB.Pomodoro.length,1);
        assert.deepEqual(payload.indexedDB.Task.map(row=>row.remark),Array.from({length:count},(_,i)=>'x'.repeat(remarkLength-8)+'尾部'+String(i).padStart(6,'0')));
        for(const [key,value]of Object.entries(images))assert.equal(payload.localStorage[key],value,'original image bytes '+key);
        const logicalBytes=Buffer.byteLength(JSON.stringify(payload))+42;assert(logicalBytes>=30*MiB&&logicalBytes<=32*MiB);
        metrics.push({compression,fileBytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),logicalBytes,
            elapsedMs:Math.round(ms),startupPeaks,seededPeaks,preExportPeaks,peakWorkingSets,phaseTiming,...job});
        files[compression?'gzip':'plain']=bytes;
        await status.getByText(tr(/Download started. Confirm the file was saved/,/已发起下载，请在浏览器中确认文件已保存/)).waitFor();
        await photo(p,compression?'gzip':'plain');
    }
    if(measureOnly)assert.deepEqual(await (benchmark?benchmarkFingerprint(p):fingerprint(p)),before);else assert.deepEqual(await fingerprint(p,true),fullBefore);assert.equal(downloads,variants.length);
    fs.writeFileSync(path.join(evidence,stage+'-'+label+'-near-metrics.json'),JSON.stringify(metrics,null,2));
    console.log(label,stage,JSON.stringify(metrics));
    if(!measureOnly){
        const restoreMetrics={engine,browserVersion:browser.version(),startupMs,restoreFormat,previews:[]};
        if(restoreHeapMiB){
            const limit=await q.evaluate(()=>performance.memory.jsHeapSizeLimit);
            assert(Number.isFinite(limit)&&limit>0&&limit<=(restoreHeapMiB+128)*MiB,'Chromium reported heap limit '+limit);
            restoreMetrics.rendererHeap={oldSpaceLimitMiB:restoreHeapMiB,reportedLimitBytes:limit};
        }
        const targetStartupStarted=performance.now();
        await ready(q,url);
        await instrument(target);
        restoreMetrics.targetStartupMs=performance.now()-targetStartupStarted;
        await profile(q);const untouched=await fingerprint(q,true);
        if(restoreBenchmark)restoreMetrics.beforePreview=await processPeaks(restoreBrowser);
        const inspect=q.getByRole('dialog',{name:'Inspect V3 backup',exact:true});
        async function preview(format){
            const bytes=files[format];
            const started=performance.now();
            const [chooser]=await Promise.all([q.waitForEvent('filechooser'),q.getByRole('button',{name:'Import data',exact:true}).click()]);
            await chooser.setFiles({name:'near-limit.ftbackup',mimeType:'application/octet-stream',buffer:bytes});
            await inspect.getByRole('region',{name:'Backup summary'}).waitFor({timeout:60000});
            const worker=await q.evaluate(()=>window.nearJobs.at(-1));
            restoreMetrics.previews.push({format,fileBytes:bytes.length,elapsedMs:performance.now()-started,
                worker,
                ...(restoreBenchmark?{peaks:await processPeaks(restoreBrowser)}:{})});
        }
        await preview(restoreFormat==='plain'?'gzip':'plain');await inspect.getByRole('button',{name:'Close',exact:true}).click();await inspect.waitFor({state:'detached'});
        assert.deepEqual(await fingerprint(q,true),untouched);
        await preview(restoreFormat);await photo(q,'preview');
        const safety=q.waitForEvent('download',{timeout:60000});
        const started=performance.now();
        await inspect.evaluate(dialog=>{
            window.nearTrace.push({event:'restore-click',at:performance.now()});
            const observer=new MutationObserver(()=>{
                if(!dialog.isConnected||!dialog.open){
                    window.nearTrace.push({event:'dialog-closed-in-dom',at:performance.now()});observer.disconnect();
                }
            });
            observer.observe(document.body,{childList:true,subtree:true});observer.observe(dialog,{attributes:true,attributeFilter:['open']});
        });
        await inspect.getByRole('button',{name:'Replace data and restore V3',exact:true}).click();await safety;
        restoreMetrics.safetyDownloadMs=performance.now()-started;
        const confirm=q.locator('.legacy-task-delete');await confirm.locator('button.primary').click();
        await inspect.waitFor({state:'hidden',timeout:60000});
        const restoreTrace=await q.evaluate(()=>({events:[...window.nearTrace,{event:'dialog-hidden',at:performance.now()}],
            transactions:window.nearWrites.map(row=>({tables:row.tables,started:row.started,finished:row.finished,elapsedMs:row.finished-row.started})),
            reads:window.nearReads.filter(row=>row.started>=window.nearTrace.find(event=>event.event==='restore-click').at&&row.method==='getAll')}));
        restoreMetrics.transactions=restoreTrace.transactions;
        restoreMetrics.trace=restoreTrace.events;
        restoreMetrics.reads=restoreTrace.reads;
        const timeOf=event=>restoreTrace.events.find(row=>row.event===event)?.at;
        const domClosed=timeOf('dialog-closed-in-dom');
        assert(Number.isFinite(domClosed),'Missing actual restore dialog close event');
        restoreMetrics.restoreDomMs=domClosed-timeOf('restore-click');
        restoreMetrics.automationWaitMs=timeOf('dialog-hidden')-domClosed;
        const reloadStarted=performance.now();
        await q.reload();await q.getByTestId('app-shell').waitFor({timeout:60000});
        restoreMetrics.reloadMs=performance.now()-reloadStarted;
        restoreMetrics.restoreBeforeReloadMs=reloadStarted-started;
        restoreMetrics.restoreAndReloadMs=performance.now()-started;
        if(restoreBenchmark)restoreMetrics.afterRestore=await processPeaks(restoreBrowser);
        const after=await fingerprint(q);assert.deepEqual(after,before);await photo(q,'restored');
        fs.writeFileSync(path.join(evidence,stage+'-'+label+'-restore-metrics.json'),JSON.stringify(restoreMetrics,null,2));
    }
    assert.deepEqual(source.external,[]);assert.deepEqual(target.external,[]);assert.deepEqual(source.errors,[]);assert.deepEqual(target.errors,[]);
    console.log('PASS '+label+' '+stage+' near-limit legal image/record V3'+(measureOnly?' measurement-only run':', two compression modes, cancelled/failed download and retry, preview cancel, safety restore and refresh'));
 }catch(e){await photo(source.page,'failure').catch(()=>{});await photo(target.page,'target-failure').catch(()=>{});throw e}
 finally{await source.context.close();await target.context.close();if(restoreBrowser!==browser)await restoreBrowser.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
