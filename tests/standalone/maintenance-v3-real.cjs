const {listenMaintenance}=require('./maintenance-helpers.cjs');
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const {launch,contextFor}=require('./helpers.cjs');
const evidence=path.resolve('dist/acceptance/2.99.0');
const released=version=>path.join(evidence,'released',version,'FocusTodo-'+version);
(async()=>{
  const app=require(path.join(released('3.0.0'),'scripts/app-server.cjs')).createAppServer();
  const server=http.createServer((req,res)=>app.emit('request',req,res));
  const origin=await listenMaintenance(server);
  const browser=await launch(process.env.FOCUS_MAINTENANCE_ENGINE || 'chromium');
  try {
    const {context,page:p}=await contextFor(browser,origin,{locale:'en'});
    await context.addInitScript(()=>{if(!localStorage.getItem('FocusTodo.language'))localStorage.setItem('FocusTodo.language','en')});
    await p.goto(origin); await p.getByTestId('app-shell').waitFor();
    await p.locator('.workspace-add-task input').fill('Real V3 export task');
    await p.locator('.workspace-add-task input').press('Enter');
    await p.getByText('Real V3 export task',{exact:true}).waitFor();
    await p.locator('[data-view=settings]').click();await p.locator('[data-settings-tab=account]').click();
    for(const compressed of [false,true]){
      await p.getByTestId('data-export-menu').click();
      await p.getByRole('button',{name:'Download full V3 backup',exact:true}).click();
      const dialog=p.getByRole('dialog',{name:'Download full V3 backup',exact:true});
      const checkbox=dialog.getByRole('checkbox',{name:'Compress records (smaller file)'});
      await checkbox.setChecked(compressed);
      const [download]=await Promise.all([p.waitForEvent('download'),dialog.getByRole('button',{name:'Download backup'}).click()]);
      const target=path.join(evidence,compressed?'official-v3-gzip.ftbackup':'official-v3-json.ftbackup');
      await download.saveAs(target);
      const {createV3InputReader}=await import('../../standalone/services/v3-import/reader.mjs');
      const reader=createV3InputReader({crypto:globalThis.crypto});
      const input=fs.readFileSync(target);
      assert.equal(input.subarray(0,10).toString('hex'),'46544241434b55500303');
      const {payload,format}=await reader.open(new Blob([input]));
      assert(format.endsWith(compressed?'Gzip':'JSON'));
      assert(payload.indexedDB.Task.some(row=>row.name==='Real V3 export task'));
      const damaged=Buffer.from(input); damaged[damaged.length-1]^=1;
      await assert.rejects(reader.open(new Blob([damaged])),error=>error.code==='v3-checksum');
      console.log('PASS official 3.0.0 export',compressed?'Gzip':'JSON',input.length);
      await dialog.getByRole('button',{name:'Close',exact:true}).click();
    }
    await context.close();
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(error=>{console.error(error);process.exitCode=1});
