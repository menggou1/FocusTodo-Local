const {assert, path, evidence, contextFor}=require('./helpers.cjs');

async function metadata(page, databaseName, entries) {
    return page.evaluate(({databaseName,entries})=>new Promise((resolve,reject)=>{
        const request=indexedDB.open(databaseName);
        request.onupgradeneeded=()=>request.transaction.abort();
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result, tx=db.transaction('LocalMeta',entries?'readwrite':'readonly');
            const meta=tx.objectStore('LocalMeta');
            for(const entry of entries||[])meta.put(entry);
            const rows=meta.getAll();
            tx.oncomplete=()=>{db.close();resolve(rows.result)};
            tx.onabort=()=>{db.close();reject(tx.error)};
        };
    }),{databaseName,entries});
}

async function exerciseStorageVersion(browser, origin, url, databaseName, mode) {
    const { storageClientVersion:version }=await import('../../standalone/services/storage-version.mjs');
    const record=(id,appVersion,schemaVersion=3)=>({id,appVersion,schemaVersion,protocol:1,family:'FocusTodoStandalone'});
    const key='storage-version';
    const shell=page=>page.getByTestId('app-shell');
    const blocked=page=>page.locator('#prototype-startup[data-state=error]');
    const start=async page=>{
        await page.goto(url,{waitUntil:'domcontentloaded'});
        await shell(page).or(blocked(page)).waitFor({timeout:22000});
        assert(await shell(page).isVisible(),await page.locator('#prototype-details').textContent());
    };
    const marker=async page=>(await metadata(page,databaseName)).find(row=>row.id===key);
    const kind=mode+'-'+browser.browserType().name();
    const fixtureURL=origin+'/__storage-version-test-fixture';
    async function run(name,locale,colorScheme,viewport,test) {
        const h=await contextFor(browser,origin,{locale,colorScheme,viewport});
        try {
            await h.context.route(fixtureURL,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Synthetic fixture</title>'}));
            await test(h);
            assert.deepEqual(h.external,[]);
            console.log('PASS '+kind+' storage version '+name);
        }catch(error){
            await h.page.screenshot({path:path.join(evidence,kind+'-version-failure.png'),timeout:2000}).catch(()=>{});
            throw new Error(kind+' storage version '+name+': '+error.message,{cause:error});
        }finally{await h.context.close()}
    }
    async function auditStartupWrites(context) {
        await context.addInitScript(()=>{
            window.bootWrites=[];
            const transaction=IDBDatabase.prototype.transaction;
            IDBDatabase.prototype.transaction=function(stores,mode,...rest){
                if(mode==='readwrite')window.bootWrites.push(this.name+':readwrite');
                return transaction.call(this,stores,mode,...rest);
            };
            for(const method of ['setItem','removeItem','clear']){
                const original=Storage.prototype[method];
                Storage.prototype[method]=function(...args){
                    window.bootWrites.push('storage:'+method);
                    return original.apply(this,args);
                };
            }
        });
    }
    const desktop={width:1280,height:900}, narrow={width:375,height:700};
    await run('fresh concurrent startup and same-version reload','en','light',desktop,async({page,context})=>{
        const peer=await context.newPage();
        await Promise.all([start(page),start(peer)]);
        assert.deepEqual(await marker(page),record(key,version));
        assert.deepEqual(await marker(peer),record(key,version));
        await page.reload();await shell(page).or(blocked(page)).waitFor({timeout:22000});
        assert(await shell(page).isVisible(),await page.locator('#prototype-details').textContent());
        assert.deepEqual(await marker(page),record(key,version));
    });
    await run('zero catalog versions resolve against committed databases','en','light',desktop,async({page,context})=>{
        await start(page);
        // Recreate the transient catalog result observed in Firefox, while
        // exercising the actual native opens, schema checks and marker reads.
        await context.addInitScript(name=>{
            window.pendingCatalog=[];
            const databases=IDBFactory.prototype.databases;
            IDBFactory.prototype.databases=async function(...args){
                const entries=await databases.apply(this,args);
                return entries.map(entry=>{
                    if(entry.name!==name&&entry.name!==name+'-maintenance-lock')return entry;
                    window.pendingCatalog.push([entry.name,entry.version]);
                    return {...entry,version:0};
                });
            };
        },databaseName);
        await page.reload({waitUntil:'domcontentloaded'});
        await shell(page).or(blocked(page)).waitFor({timeout:22000});
        assert(await shell(page).isVisible(),await page.locator('#prototype-details').textContent());
        const catalog=await page.evaluate(()=>window.pendingCatalog);
        assert(catalog.some(([name,version])=>name===databaseName&&version===3));
        assert(catalog.some(([name,version])=>name===databaseName+'-maintenance-lock'&&version===1));
        assert.deepEqual(await marker(page),record(key,version));
    });
    for(const [reason,value,locale,scheme,size] of [
        ['newer','3.10.0','en','light',desktop],
        ['invalid','unknown','zh-CN','dark',narrow],
    ]){
        await run(reason+' marker leaves storage untouched',locale,scheme,size,async({page,context})=>{
            await start(page);
            const input=page.locator('.workspace-add-task input');
            await input.fill('Preserve on blocked startup');await input.press('Enter');
            await page.getByText('Preserve on blocked startup',{exact:true}).waitFor();
            await metadata(page,databaseName,[record(key,value)]);
            const before=await metadata(page,databaseName);
            await auditStartupWrites(context);
            await page.reload({waitUntil:'domcontentloaded'});await blocked(page).waitFor();
            assert.equal(await blocked(page).getAttribute('data-failed-step'),'version');
            assert.equal(await shell(page).count(),0);
            assert.deepEqual(await page.evaluate(()=>window.bootWrites),[]);
            assert.deepEqual(await metadata(page,databaseName),before);
            assert.match(await page.locator('#prototype-error-summary').innerText(),reason==='newer'?/3\.10\.0.*Keep this site's data/:/保留站点数据/);
            assert((await page.locator('#prototype-details').innerText()).includes(version));
            assert(await page.locator('#prototype-diagnostics').evaluate(card=>{
                const box=card.getBoundingClientRect(),retry=card.querySelector('#prototype-retry').getBoundingClientRect();
                return box.left>=0&&box.right<=innerWidth&&retry.right<=innerWidth&&retry.bottom<=innerHeight;
            }),'The full recovery card and Retry button fit on screen');
            await page.screenshot({path:path.join(evidence,kind+'-version-'+reason+'.png')});
        });
    }
    await run('occupied legacy schema retries without replacing the original task','en','light',desktop,async({page,context})=>{
        const peer=await context.newPage();await peer.goto(fixtureURL);
        await peer.evaluate(databaseName=>new Promise((resolve,reject)=>{
            const request=indexedDB.open(databaseName,2);
            request.onupgradeneeded=()=>{
                request.result.createObjectStore('Task',{keyPath:'id'}).put({
                    id:'before-upgrade',objType:'TASK',name:'Task from schema two',projectId:'id-task-tasks',
                    state:0,sync:0,isFinished:false,creationDate:Date.now(),
                });
            };
            request.onsuccess=()=>{window.oldConnection=request.result;resolve()};
            request.onerror=()=>reject(request.error);
        }),databaseName);
        await page.goto(url,{waitUntil:'domcontentloaded'});await blocked(page).waitFor();
        assert.match(await page.locator('#prototype-error-summary').innerText(),/Close older tabs/);
        assert.equal(await peer.evaluate(()=>window.oldConnection.version),2);
        assert.deepEqual(await peer.evaluate(()=>Array.from(window.oldConnection.objectStoreNames)),['Task']);
        await peer.evaluate(()=>window.oldConnection.close());
        await page.locator('#prototype-retry').click();await shell(page).waitFor();
        await page.getByRole('button',{name:'Tasks',exact:true}).click();
        await page.getByText('Task from schema two',{exact:true}).waitFor();
        assert.deepEqual(await marker(page),record(key,version));
    });
    await run('aborted stamp preserves the older marker','zh-CN','dark',narrow,async({page,context})=>{
        await start(page);
        await page.goto(fixtureURL);
        const older=record(key,'2.3.0');
        await metadata(page,databaseName,[older,record('client-protocol','2.3.0')]);
        const forestKey=(mode==='production'?'':'FocusTodoStandalone.data.')+'FocusTodo.forestState';
        await page.evaluate(key=>localStorage.removeItem(key),forestKey);
        await context.addInitScript(()=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(value,...args){
                const request=put.call(this,value,...args);
                if(this.name==='LocalMeta'&&value?.id==='storage-version')
                    request.addEventListener('success',()=>this.transaction.abort(),{once:true});
                return request;
            };
        });
        await page.goto(url,{waitUntil:'domcontentloaded'});await blocked(page).waitFor();
        assert.equal(await blocked(page).getAttribute('data-failed-step'),'version');
        assert(!await shell(page).isVisible());
        assert.deepEqual(await marker(page),older);
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),forestKey),null);
    });
    await run('already-open lower client stops without a broadcast and leaves rows intact','en','light',desktop,async({page,context})=>{
        await start(page);
        const peer=await context.newPage();await peer.goto(fixtureURL);
        const input=page.locator('.workspace-add-task input');
        await input.fill('Stale tab must not write');
        const higher=record(key,'3.10.0');
        await metadata(peer,databaseName,[higher]);
        // A foreground/poll read may freeze the tab before the attempted write.
        if(await input.isVisible())await page.keyboard.press('Enter');
        await blocked(page).waitFor();
        assert.match(await page.locator('#prototype-error-summary').innerText(),/3\.10\.0/);
        assert.deepEqual(await marker(peer),higher);
        const names=await peer.evaluate(databaseName=>new Promise((resolve,reject)=>{
            const open=indexedDB.open(databaseName);
            open.onerror=()=>reject(open.error);
            open.onsuccess=()=>{
                const db=open.result,tx=db.transaction('Task'),q=tx.objectStore('Task').getAll();
                tx.oncomplete=()=>{db.close();resolve(q.result.map(row=>row.name))};
            };
        }),databaseName);
        assert(!names.includes('Stale tab must not write'));
    });
}

module.exports={exerciseStorageVersion};
