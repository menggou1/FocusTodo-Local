const {assert,fs,path,evidence,contextFor,readV3Archive}=require('./helpers.cjs');
const {installV3ExportProbe}=require('./v3-export-probe.cjs');

async function v3ExportAcceptance(browser,origin,url,{clock,profile,read}) {
    for(const zh of [false,true]){
        const t=(en,cn)=>zh?cn:en;
        const width=zh?375:1280;
        const h=await contextFor(browser,origin,{
            locale:zh?'zh-CN':'en',colorScheme:zh?'dark':'light',viewport:{width,height:zh?720:850},
        });
        const {page}=h;
        try{
            await page.clock.setFixedTime(clock);
            await page.goto(url);
            await page.waitForFunction(()=>!!localStorage.getItem('FocusTodo.forestState'));
            if(!zh){
                await page.evaluate(()=>new Promise((resolve,reject)=>{
                    const request=indexedDB.open('PomodoroDB6',4);
                    request.onerror=()=>reject(request.error);
                    request.onsuccess=()=>{
                        const db=request.result,tx=db.transaction('Task','readwrite');
                        const task=tx.objectStore('Task'),remark='x'.repeat(50*1024);
                        for(let i=0;i<200;i++)task.put({id:'export-fixture-'+i,name:'Synthetic task '+i,projectId:'id-task-tasks',state:-1,remark});
                        tx.oncomplete=()=>{db.close();resolve()};
                        tx.onabort=()=>{db.close();reject(tx.error)};
                    };
                }));
            }
            await profile(page);
            const title=t('Download full V3 backup','下载完整 V3 备份');
            const launcher=page.getByTestId('data-export-menu');
            const open=async()=>{await launcher.click();await page.getByRole('button',{name:title,exact:true}).click()};
            const dialog=page.getByRole('dialog',{name:title,exact:true});
            const compression=dialog.getByRole('checkbox',{name:t('Compress records (smaller file)','压缩记录（文件更小）')});
            const submit=dialog.getByRole('button',{name:t('Download backup','下载备份'),exact:true});
            const cancel=dialog.getByRole('button',{name:t('Cancel','取消'),exact:true});
            const status=dialog.getByRole('status');
            let downloads=0;
            page.on('download',()=>downloads++);
            await installV3ExportProbe(page);
            const arm=()=>page.evaluate(()=>{window.v3ExportProbe.hold=true});
            const hold=async count=>{
                await submit.click();
                try { await page.waitForFunction(n=>window.v3ExportProbe.held.length===n,count); }
                catch(error){
                    const probe=await page.evaluate(()=>({held:window.v3ExportProbe.held.length,jobs:window.v3ExportProbe.jobs,
                        dialogs:[...document.querySelectorAll('dialog[open]')].map(el=>el.innerText)}));
                    await dialog.screenshot({path:path.join(evidence,'ordinary-export-failed-'+width+'.png')}).catch(()=>{});
                    throw new Error('Export did not reach held result '+count+': '+JSON.stringify(probe),{cause:error});
                }
                await status.getByText(t('Computing the backup checksum…','正在计算备份校验和…')).waitFor();
            };
            const release=()=>page.evaluate(()=>window.v3ExportProbe.held.shift()());
            const initial=await read(page);
            await open();
            assert.equal(await dialog.locator('.legacy-dialog-tile').count(),1);
            assert(await compression.isChecked());
            const initialFooter=await dialog.locator('footer').boundingBox();
            if(!zh){
                await page.evaluate(()=>new Promise(resolve=>{
                    void navigator.locks.request('PomodoroDB6:write',()=>new Promise(release=>{
                        window.releaseExportSnapshot=release;
                        resolve();
                    }));
                }));
                await submit.click();
                await status.getByText('Reading a snapshot of local data…').waitFor();
                await cancel.click();
                await status.getByText(/Backup generation cancelled/).waitFor();
                await page.evaluate(()=>window.releaseExportSnapshot());
                assert.equal(await page.evaluate(()=>window.v3ExportProbe.jobs.length),0);
            }
            await arm();
            await hold(1);
            assert(await submit.isDisabled());
            const bounds=await dialog.boundingBox(),footer=await dialog.locator('footer').boundingBox();
            assert(bounds.x>=0&&bounds.x+bounds.width<=width+1&&footer.y+footer.height<=bounds.y+bounds.height+1);
            assert.deepEqual({x:footer.x,width:footer.width},{x:initialFooter.x,width:initialFooter.width});
            await dialog.screenshot({path:path.join(evidence,'ordinary-export-working-'+width+'.png'),animations:'disabled'});
            await cancel.click();
            await status.getByText(t(/Backup generation cancelled/,/已取消生成备份/)).waitFor();
            assert(await submit.evaluate(el=>document.activeElement===el));
            assert(await page.evaluate(()=>window.v3ExportProbe.jobs.at(-1).terminated));
            await hold(2);
            await release(); // previous real exported message, while the replacement is still pending
            assert.equal(downloads,0);
            assert(await submit.isDisabled());
            await page.keyboard.press('Escape');
            await release(); // next real result after dialog close was already requested
            await dialog.waitFor({state:'detached'});
            assert.equal(downloads,0);
            assert.deepEqual(await read(page),initial);
            assert(await launcher.evaluate(el=>document.activeElement===el));
            await open();

            // Both a failed worker handoff and a failed browser download are retryable.
            await page.evaluate(()=>{window.v3ExportProbe.fail=true;window.v3ExportProbe.hold=false});
            await submit.click();
            const error=dialog.getByRole('alert').getByText(t(/could not be completed/,/操作未完成/));
            await error.waitFor();
            await page.evaluate(()=>{
                const create=URL.createObjectURL;
                URL.createObjectURL=function(blob){
                    if(blob.type==='application/octet-stream'){
                        URL.createObjectURL=create;
                        throw new Error('Synthetic download launch failure');
                    }
                    return create.call(this,blob);
                };
            });
            await submit.click();
            await error.waitFor();
            assert.equal(downloads,0);
            assert.deepEqual(await read(page),initial);
            if(!zh)await compression.uncheck();
            await arm();
            await hold(1);
            let after=initial;
            if(!zh){
                const other=await h.context.newPage();
                await other.clock.setFixedTime(clock);
                await other.goto(url);
                const shell=other.getByTestId('app-shell');
                await shell.or(other.locator('#prototype-startup[data-state=error]')).waitFor();
                if(!await shell.isVisible())throw new Error('Second tab startup failed: '+await other.locator('#prototype-details').textContent());
                const form=other.locator('main .workspace-add-task input');
                await form.fill('Added while a backup was encoding');await form.press('Enter');
                await other.getByRole('button',{name:'Added while a backup was encoding',exact:true}).waitFor();
                await other.close();
                after=await read(page);
                assert.equal(after.rows.Task.length,initial.rows.Task.length+1);
            }
            const [result]=await Promise.all([page.waitForEvent('download'),release()]);
            assert.match(result.suggestedFilename(),/\.ftbackup$/);
            const bytes=fs.readFileSync(await result.path());
            assert.equal(bytes[9],3);
            const payload=await readV3Archive(bytes);
            assert.equal(payload.indexedDB.Task.length,initial.rows.Task.length,'The archive is from the earlier snapshot');
            if(!zh)assert(bytes.length>=9*1024*1024&&bytes.length<11*1024*1024);
            const job=await page.evaluate(()=>window.v3ExportProbe.jobs.at(-1));
            assert.deepEqual(job.phases,['encoding','validating','checksumming']);
            assert.equal(job.taskReads,1,'The download gesture must only read the Task store for the backup snapshot');
            assert(job.terminated);
            await status.getByText(t(/Download started. Confirm the file was saved/,/已发起下载，请在浏览器中确认文件已保存/)).waitFor();
            await dialog.screenshot({path:path.join(evidence,'ordinary-export-started-'+width+'.png'),animations:'disabled'});
            assert.equal(downloads,1);
            assert.deepEqual(await read(page),after);
            assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);
            console.log('PASS production ordinary V3 export '+width+'px: held stages, cancel, stale close, retry and '+bytes.length+' bytes');
        }finally{await h.context.close()}
    }
}

module.exports={v3ExportAcceptance};
