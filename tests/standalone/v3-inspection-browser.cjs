/* Production V3 checks with bounded synthetic fixtures and browser timings. */
const { assert, fs, path, evidence, launch, contextFor } = require('./helpers.cjs');
const { createAppServer } = require('../../scripts/app-server.cjs');

const sizes=[1,10,50];
const mib=1024*1024;
const samples=3;

async function fixtures() {
    const {createHarness}=require('./core-helpers.cjs');
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const {data,dispose}=await createHarness();
    const snapshot=data.defaultBackup();
    snapshot.localStorage={WorkInterval:"1500"};
    snapshot.meta.exportDate=new Date(Date.UTC(2026,11,6)).toISOString();
    snapshot.indexedDB.TimerSession=[];
    const codec=createV3Backup({crypto:globalThis.crypto,validate:data.validate});
    try {
        for(const size of sizes.slice(0,2)){
            const bytes=size*mib;
            const count=size*1000;
            snapshot.indexedDB.Task=Array.from({length:count},(_,i)=>({
                id:'synthetic-'+i,projectId:'id-task-tasks',state:0,name:'Benchmark task '+i,remark:'',
            }));
            const overhead=(await codec.encode(snapshot)).size;
            const perRow=Math.floor((bytes-overhead)/count);
            const padding='x'.repeat(perRow);
            for(const row of snapshot.indexedDB.Task)row.remark=padding;
            snapshot.indexedDB.Task[0].remark+='x'.repeat(bytes-overhead-perRow*count);
            const file=await codec.encode(snapshot);
            assert.equal(file.size,bytes);
            fs.writeFileSync(path.join(evidence,size+'-MiB.ftbackup'),Buffer.from(await file.arrayBuffer()));
        }
        const fd=fs.openSync(path.join(evidence,'50-MiB.ftbackup'),'w');
        try{fs.ftruncateSync(fd,50*mib)}finally{fs.closeSync(fd)}
    }finally{dispose()}
}

async function openSettings(page,zh=false) {
    await page.locator('[data-view=settings]').click();
    await page.locator('[data-settings-tab=account]').click();
    const title=zh?'检查 V3 备份':'Inspect V3 backup';
    const launcher=page.getByRole('button',{name:title,exact:true});
    return {launcher,dialog:page.getByRole('dialog',{name:title})};
}
const fileInput=dialog=>dialog.locator('input[type=file]');
const ready=page=>page.getByTestId('app-shell').waitFor();

async function installProbe(page) {
    await page.evaluate(()=>{
        const state=window.v3Timings={marks:[],long:[]};
        const stamp=name=>state.marks.push({name,at:performance.now()});
        new PerformanceObserver(data=>{
            for(const entry of data.getEntries())state.long.push({at:entry.startTime,ms:entry.duration});
        }).observe({entryTypes:['longtask']});
        const original=File.prototype.arrayBuffer;
        File.prototype.arrayBuffer=async function(...args){
            stamp('read-start');try{return await original.apply(this,args)}finally{stamp('read-end')}
        };
        const digest=SubtleCrypto.prototype.digest;
        SubtleCrypto.prototype.digest=async function(...args){
            stamp('checksum-start');try{return await digest.apply(this,args)}finally{stamp('checksum-end')}
        };
        const decode=TextDecoder.prototype.decode;
        TextDecoder.prototype.decode=function(bytes,...args){
            if(bytes?.byteLength>=500000)stamp('utf8-decode-start');
            return decode.call(this,bytes,...args);
        };
        new MutationObserver(()=>{
            for(const item of document.querySelectorAll('.v3-backup-dialog [data-v3-phase]')){
                const phase='ui-'+item.dataset.v3Phase;
                if(!state.marks.some(mark=>mark.name===phase))stamp(phase);
            }
        }).observe(document.body,{subtree:true,childList:true,attributes:true});
    });
}

async function benchmark(browser,origin,label) {
    const h=await contextFor(browser,origin,{locale:'en',colorScheme:'light',viewport:{width:1280,height:850}});
    const {page}=h;
    const output=[];
    try {
        await page.goto(origin+'/FocusTodo-Local/');await ready(page);
        await installProbe(page);
        const {dialog,launcher}=await openSettings(page);
        for(const size of sizes)for(let sample=1;sample<=samples;sample++){
            await launcher.click();
            await page.evaluate(()=>{const probe=window.v3Timings;probe.marks=[];probe.long=[];probe.start=performance.now()});
            await fileInput(dialog).setInputFiles(path.join(evidence,size+'-MiB.ftbackup'));
            if(size===50){
                await dialog.getByRole('alert').getByText('The file or decoded data exceeds the 32 MiB limit.').waitFor();
            }else{

                await page.evaluate(()=>{window.v3Timings.start=performance.now()});
                await dialog.getByRole('button',{name:'Inspect file',exact:true}).click();
                await dialog.getByRole('region',{name:'Backup summary'}).waitFor();
            }
            const timing=await page.evaluate(async()=>{
                const end=performance.now();
                await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
                const {start,marks,long}=window.v3Timings;
                return {totalMs:end-start,marks:marks.map(mark=>({name:mark.name,ms:mark.at-start})),
                    longTasks:long.filter(entry=>entry.at>=start&&entry.at<=end).map(entry=>entry.ms)};
            });
            if(size===50)assert.deepEqual(timing.marks,[]);
            if(label==='candidate'&&size!==50){
                assert(timing.marks.some(mark=>mark.name==='ui-validating'));
                assert(timing.marks.every(mark=>mark.name.startsWith('ui-')));
            }
            output.push({sizeMiB:size,sample,rejected:size===50,...timing});
            await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
        }
        fs.writeFileSync(path.join(evidence,label+'-samples.json'),JSON.stringify(output,null,2)+'\n');
        for(const size of sizes){
            const group=output.filter(item=>item.sizeMiB===size);
            console.log(label,size+' MiB',group.map(row=>({total:Math.round(row.totalMs),long:row.longTasks.map(Math.round)})));
        }
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
    } finally {await h.context.close()}
}

async function persistence(page) {
    return page.evaluate(async()=>{
        const db=await new Promise((resolve,reject)=>{
            const req=indexedDB.open('PomodoroDB6',4);
            req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
        });
        try{
            const names=Array.from(db.objectStoreNames),tx=db.transaction(names);
            const rows=await Promise.all(names.map(name=>new Promise((resolve,reject)=>{
                const req=tx.objectStore(name).getAll();
                req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
            })));
            return {settings:{...localStorage},rows};
        }finally{db.close()}
    });
}

async function assertTitleTile(dialog) {
    const tile=dialog.locator('header .legacy-dialog-tile');
    const geometry=await tile.evaluate(async image=>{
        await image.decode();
        const {width,height}=image.getBoundingClientRect();
        const header=image.closest('header'),title=header.querySelector('h2');
        return {width,height,titleOffset:title.getBoundingClientRect().left-image.getBoundingClientRect().right,
            loaded:image.complete&&image.naturalWidth>0,alt:image.alt};
    },undefined,{timeout:3000});
    assert.deepEqual(geometry,{width:44,height:44,titleOffset:16,loaded:true,alt:''});
}

async function assertStableScroll(page,dialog,choose,summary,shots) {
    const body=dialog.locator('[data-local-scroll]');
    const footer=dialog.locator('footer');
    const header=dialog.locator(':scope > header');
    await body.evaluate(el=>el.scrollTop=0);
    await body.locator('..').locator('.legacy-local-scroll-track:not([hidden])').waitFor({state:'attached'});
    const shell=await dialog.evaluate(el=>{
        const body=el.querySelector('[data-local-scroll]');
        const scrollable=[el,...el.querySelectorAll('*')].filter(node=>
            ['auto','scroll'].includes(getComputedStyle(node).overflowY)&&node.scrollHeight>node.clientHeight+1);
        const bounds=el.getBoundingClientRect();
        return {single:scrollable.length===1&&scrollable[0]===body,width:el.scrollWidth<=el.clientWidth+1,
            inViewport:bounds.top>=0&&bounds.left>=0&&bounds.bottom<=innerHeight+1&&bounds.right<=innerWidth+1};
    });
    assert.deepEqual(shell,{single:true,width:true,inViewport:true});
    const before={header:await header.boundingBox(),footer:await footer.boundingBox()};
    const background=await page.locator('.legacy-settings-content').evaluate(el=>el.scrollTop);
    const reachability=()=>footer.locator('button').evaluateAll(buttons=>buttons.every(button=>{
        const box=button.getBoundingClientRect();
        const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
        return box.height>0&&button.contains(hit);
    }));
    assert(await reachability());
    await page.screenshot({path:shots+'-summary.png',animations:'disabled'});
    await choose.focus();
    await page.keyboard.press('Shift+Tab');
    assert(await body.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('End');
    await page.waitForFunction(()=> {
        const el=document.querySelector('.v3-backup-dialog [data-local-scroll]');
        return el.scrollTop>0&&Math.abs(el.scrollHeight-el.clientHeight-el.scrollTop)<=1;
    });
    assert.deepEqual(await header.boundingBox(),before.header);
    assert.deepEqual(await footer.boundingBox(),before.footer);
    assert(await reachability());
    const endReached=await summary.locator('p').last().evaluate(el=>{
        const body=el.closest('[data-local-scroll]').getBoundingClientRect(),end=el.getBoundingClientRect();
        return end.top>=body.top&&end.bottom<=body.bottom+1;
    });
    assert(endReached,'The safety backup guidance is visible at the bottom');
    const box=await body.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(0,500);
    await page.mouse.click(2,2);
    assert.equal(await dialog.evaluate(el=>el.open&&el.scrollTop===0),true);
    assert.equal(await page.locator('.legacy-settings-content').evaluate(el=>el.scrollTop),background);
    await page.screenshot({path:shots+'-scroll-end.png',animations:'disabled'});
    const dismiss=footer.locator('button:not(.primary)'),restore=footer.locator('button.primary');
    await dismiss.focus();
    await page.keyboard.press('Tab');
    assert(await restore.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Tab');
    assert(await dialog.evaluate(el=>el.contains(document.activeElement)||document.activeElement===document.body));
    await restore.focus();
    await page.keyboard.press('Shift+Tab');
    assert(await dismiss.evaluate(el=>el===document.activeElement));
}

async function interaction(browser,origin,zh) {
    const t=(en,cn)=>zh?cn:en;
    const width=zh?375:1280,mode=zh?'dark':'light';
    const h=await contextFor(browser,origin,{locale:zh?'zh-CN':'en',colorScheme:mode,viewport:{width,height:zh?720:850}});
    const {page}=h;
    try {
        await page.clock.setFixedTime(new Date('2026-12-06T12:00:00Z'));
        await page.goto(origin+'/FocusTodo-Local/');await ready(page);
        await page.waitForFunction(()=>!!localStorage.getItem('FocusTodo.forestState'));
        // Capture a real validated result at the last message boundary.
        // Releasing it deliberately after termination also exercises the UI fence.
        await page.evaluate(()=>{
            const native=Object.getOwnPropertyDescriptor(Worker.prototype,'onmessage');
            const terminate=Worker.prototype.terminate, post=Worker.prototype.postMessage;
            const probe=window.v3Race={held:null,hold:false,terminated:0,started:0};
            Worker.prototype.terminate=function(){probe.terminated++;return terminate.call(this)};
            Worker.prototype.postMessage=function(message,...args){
                if(message?.type==='inspect')probe.started++;
                return post.call(this,message,...args);
            };
            Object.defineProperty(Worker.prototype,'onmessage',{
                configurable:true,get:native.get,
                set(handler){
                    native.set.call(this,event=>{
                        if(event.data.type==='preview'&&probe.hold){
                            probe.hold=false;
                            probe.held=()=>handler.call(this,event);
                        }else handler.call(this,event);
                    });
                },
            });
        });
        const {launcher,dialog}=await openSettings(page,zh);
        const summary=dialog.getByRole('region',{name:t('Backup summary','备份摘要')});
        const cancel=dialog.getByRole('button',{name:t('Cancel inspection','取消检查'),exact:true});
        const checkButton=dialog.getByRole('button',{name:t('Inspect file','检查文件'),exact:true});
        const rejected=dialog.getByRole('alert').getByText(t(/^Checksum mismatch/,/^校验和不匹配/));
        const taskCount=summary.getByRole('rowheader',{name:t('Tasks','任务'),exact:true}).locator('..').getByRole('cell');
        const choose=async file=>{
            const [chooser]=await Promise.all([page.waitForEvent('filechooser'),dialog.getByRole('button',{name:t('Choose V3 file','选择 V3 文件'),exact:true}).click()]);
            await chooser.setFiles(path.join(evidence,file));
        };
        const start=async()=>{
            await dialog.getByRole('button',{name:t('Inspect file','检查文件'),exact:true}).click();
        };
        const hold=async()=>{
            await page.evaluate(()=>{window.v3Race.held=null;window.v3Race.hold=true});
            await start();
            await page.waitForFunction(()=>!!window.v3Race.held);
            assert.equal(await summary.count(),0);
        };
        const release=()=>page.evaluate(()=>{
            window.v3Race.held();
            window.v3Race.held=null;
        });
        const stopped=()=>page.evaluate(()=>window.v3Race.terminated);
        const initial=await persistence(page);
        const exportName=t('Download full V3 backup','下载完整 V3 备份');
        const exportLauncher=page.getByTestId('data-export-menu');
        await exportLauncher.click();await page.getByRole('button',{name:exportName,exact:true}).click();
        const exporter=page.getByRole('dialog',{name:exportName,exact:true});
        await exporter.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
        await assertTitleTile(exporter);
        await page.screenshot({path:path.join(evidence,'v3-export-'+mode+'-'+width+'.png'),animations:'disabled'});
        const [download]=await Promise.all([page.waitForEvent('download'),
            exporter.getByRole('button',{name:t('Download backup','下载备份'),exact:true}).click()]);
        assert.match(download.suggestedFilename(),/\.ftbackup$/);
        await page.keyboard.press('Escape');
        await exporter.waitFor({state:'detached'});
        assert(await exportLauncher.evaluate(el=>el===document.activeElement));
        assert.deepEqual(await persistence(page),initial);
        let downloads=0;page.on('download',()=>downloads++);
        await launcher.click();
        await dialog.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
        await assertTitleTile(dialog);
        const openedBefore=await page.evaluate(()=>window.v3Race.started);
        await choose('50-MiB.ftbackup');
        await dialog.getByRole('alert').getByText(t('The file or decoded data exceeds the 32 MiB limit.','文件或解码后的数据超过 32 MiB 大小限制。')).waitFor();
        assert.equal(await page.evaluate(()=>window.v3Race.started),openedBefore);
        assert.equal(await summary.count(),0);

        const workerRoute='**/v3-inspection.worker-*.js';
        let unblock;
        const gate=new Promise(resolve=>{unblock=resolve});
        await page.route(workerRoute,async route=>{
            await gate;
            await route.continue().catch(()=>{});
        },{times:1});
        try{
            await choose('10-MiB.ftbackup');
            await Promise.all([page.waitForRequest(workerRoute),start()]);
            const loading=await stopped();
            await cancel.click();
            assert.equal(await stopped(),loading+1);
            assert.equal(await summary.count(),0);
        }finally{
            unblock();
            await page.unroute(workerRoute);
        }

        await hold();
        const beforeCancel=await stopped();
        await page.screenshot({path:path.join(evidence,'v3-inspection-'+mode+'-'+width+'-running.png')});
        await cancel.click();
        await dialog.getByRole('status').getByText(t('Inspection cancelled. You can retry the current file.','已取消检查。可以使用当前文件重试。')).waitFor();
        assert.equal(await stopped(),beforeCancel+1);
        await release();
        assert.equal(await summary.count(),0);
        assert(await checkButton.evaluate(el=>el===document.activeElement));

        await hold();
        const beforeClosing=await stopped();
        await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
        assert.equal(await stopped(),beforeClosing+1);
        await launcher.click();
        await release();
        assert.equal(await summary.count(),0);

        await choose('10-MiB.ftbackup');await hold();
        const beforeReplace=await stopped();
        await choose('1-MiB.ftbackup');
        assert.equal(await stopped(),beforeReplace+1);
        await start();await summary.waitFor();
        assert.equal(await taskCount.textContent(),'1000');
        await release();
        assert.equal(await taskCount.textContent(),'1000');
        await assertStableScroll(page,dialog,dialog.getByRole('button',{name:t('Choose V3 file','选择 V3 文件'),exact:true}),summary,
            path.join(evidence,'v3-inspection-'+mode+'-'+width));

        await choose('tampered-1-MiB.ftbackup');await start();await rejected.waitFor();
        assert.equal(await summary.count(),0);
        await choose('1-MiB.ftbackup');await start();await summary.waitFor();
        const beforeClosePreview=await stopped();
        await dialog.locator('footer').getByRole('button',{name:t('Close','关闭'),exact:true}).click();
        await dialog.waitFor({state:'detached'});
        assert(await launcher.evaluate(el=>el===document.activeElement));
        assert.equal(await stopped(),beforeClosePreview+1);
        assert.deepEqual(await persistence(page),initial);
        assert.equal(downloads,0);
        assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
        console.log('PASS production V3 inspection '+mode+' '+width+': tiled export, single scroll, stable actions, cancel, Escape, replacement, stale delivery, checksum rejection, retry and no writes');
    } finally{await h.context.close()}
}

async function main(){
    fs.mkdirSync(evidence,{recursive:true});
    if(!sizes.every(size=>fs.existsSync(path.join(evidence,size+'-MiB.ftbackup'))))await fixtures();
    const baseline=process.env.FOCUS_V3_BASELINE;
    const server=createAppServer({basePath:'/FocusTodo-Local/',...(baseline?{root:path.resolve(baseline)}:{})});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port,browser=await launch('chromium');
    try {
        if(!process.env.FOCUS_V3_INTERACTION_ONLY)await benchmark(browser,origin,baseline?'baseline':'candidate');
        if(!baseline){
            const damaged=fs.readFileSync(path.join(evidence,'1-MiB.ftbackup'));
            damaged[damaged.length-1]^=1;
            fs.writeFileSync(path.join(evidence,'tampered-1-MiB.ftbackup'),damaged);
            await interaction(browser,origin,false);
            await interaction(browser,origin,true);
        }
    } finally{await browser.close();server.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
