const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const root = path.resolve(__dirname, '../..');
const evidence = path.resolve(process.env.FOCUS_ACCEPTANCE_DIR || path.join(root, 'dist/acceptance'));

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

async function launch(engine, args=[]) {
    const executablePath = engine === 'chromium' && (process.env.FOCUS_TEST_BROWSER ||
        (!process.env.FOCUS_TEST_BUNDLED_BROWSER && [
            'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
            'C:/Program Files/Google/Chrome/Application/chrome.exe'
        ].find(fs.existsSync)));
    return playwright[engine].launch({ headless: true, ...(engine==='chromium'?{args:['--mute-audio',...args]}:{ }), ...(executablePath ? { executablePath } : {}) });
}

// Test-only projection of persisted settings. No application APIs are mocked;
// reads traverse the actual formal image resource graph in the browser.
async function logicalSettings(page) {
    return page.evaluate(async()=>{
        const values={...localStorage},infos=await indexedDB.databases();
        const info=infos.find(row=>row.name==='FocusTodoStandalone.PomodoroDB6')??infos.find(row=>row.name==='PomodoroDB6');
        if(!info||info.version<4)return values;
        const prefix=info.name.startsWith('FocusTodoStandalone.')?'FocusTodoStandalone.data.':'';
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(info.name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        try{
            const tx=db.transaction(['ImageSettings','ImageResource','ImageReference'],'readonly');
            const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
            const [state,resources,refs]=await Promise.all([request(tx.objectStore('ImageSettings').get('settings')),request(tx.objectStore('ImageResource').getAll()),request(tx.objectStore('ImageReference').getAll())]);
            if(!state||state.phase!=='active')throw Error('Expected an active resource graph');
            const byResource=new Map(resources.map(row=>[row.id,row]));
            const asUrl=async ref=>{
                const resource=byResource.get(ref?.resourceId);if(!resource)throw Error('Missing physical image resource');
                const bytes=resource.bytes??new Uint8Array(await resource.blob.arrayBuffer());let binary='';
                for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
                let payload=btoa(binary);
                if(ref.format){
                    payload=payload.slice(0,ref.format.length-ref.format.tail.length)+ref.format.tail;
                    let offset=0,text='';for(const item of ref.format.spacing){text+=payload.slice(offset,item.offset)+item.text;offset=item.offset}
                    payload=text+payload.slice(offset);
                }
                return ref.prefix+payload;
            };
            for(const key of ['Portrait','Theme','lexible-custom-themes','lexible-active-custom-theme','FocusTodo.settingPresets']){
                if(Object.hasOwn(values,prefix+key))throw Error('Unexpected legacy image setting: '+key);
                const setting=state.settings[key];if(!setting)continue;
                if(setting.kind==='raw')values[prefix+key]=setting.value;
                else if(setting.kind==='image')values[prefix+key]=await asUrl(refs.find(ref=>ref.id===setting.reference));
                else if(setting.kind==='library'){
                    const library=structuredClone(setting.value);
                    for(const ref of refs)if(['wallpaper','wallpaperOriginal','thumbnail'].includes(ref.kind))library[ref.owner][ref.field]=await asUrl(ref);
                    values[prefix+key]=JSON.stringify(library);
                }else throw Error('Unrecognized persisted image setting');
            }
            return values;
        }finally{db.close()}
    });
}

async function waitLogicalSetting(page,key,expected){
    const deadline=Date.now()+12000;
    let value;
    do{
        value=(await logicalSettings(page))[key]??null;
        if(typeof expected==='function'?expected(value):value===expected)return value;
        await new Promise(resolve=>setTimeout(resolve,50));
    }while(Date.now()<deadline);
    throw Error('Timed out waiting for persisted setting '+key);
}

async function waitForestReady(page,prefix=''){
    // Startup posts the daily reward before completing its first achievement
    // reconciliation. Snapshot the finished ledger so both writes are known.
    await page.waitForFunction(key=>{
        const ledger=JSON.parse(localStorage.getItem(key)||'{}');
        const date=new Date();
        const day=[date.getFullYear(),date.getMonth()+1,date.getDate()].map(value=>String(value).padStart(2,'0')).join('-');
        return ledger.version===2&&ledger.calendar?.[day]==='real'&&Object.hasOwn(ledger,'achievements');
    },prefix+'FocusTodo.forestState');
}

async function seedSettingsFixture(page,prefix,fields){
    const {encodeImageSettings,imageSettingKeys}=await import('../../standalone/services/image-resources.mjs');
    const current=await logicalSettings(page),values={},ordinary={};
    for(const key of imageSettingKeys)if(Object.hasOwn(current,prefix+key))values[key]=current[prefix+key];
    for(const [key,value] of Object.entries(fields)){
        if(imageSettingKeys.includes(key)){if(value===null)delete values[key];else values[key]=value}
        else ordinary[key]=value;
    }
    const graph=await encodeImageSettings(values,require('node:crypto').webcrypto);
    const resources=graph.resources.map(({bytes,...row})=>({...row,base64:Buffer.from(bytes).toString('base64')}));
    await page.evaluate(async({prefix,ordinary,settings,references,resources})=>{
        const name=prefix?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        try{
            await new Promise((resolve,reject)=>{
                const tx=db.transaction(['ImageSettings','ImageResource','ImageReference'],'readwrite'),meta=tx.objectStore('ImageSettings');
                const current=meta.get('settings');current.onsuccess=()=>{
                    const state=current.result;if(!state||state.phase!=='active'){tx.abort();return}
                    if(JSON.stringify(state.settings)===JSON.stringify(settings)&&JSON.stringify(state.references)===JSON.stringify(references))return;
                    const refs=tx.objectStore('ImageReference'),blobs=tx.objectStore('ImageResource');refs.clear();
                    for(const ref of references)refs.put(ref);
                    for(const row of resources){const {base64,...value}=row;blobs.put({...value,bytes:Uint8Array.from(atob(base64),char=>char.charCodeAt(0))})}
                    meta.put({...state,settings,references,revision:state.revision+1});
                };
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('Fixture write aborted'));
            });
            for(const [key,value] of Object.entries(ordinary))if(value===null)localStorage.removeItem(prefix+key);else localStorage.setItem(prefix+key,value);
            const channel=new BroadcastChannel(name+':services');channel.postMessage({type:'settings'});channel.close();
        }finally{db.close()}
    },{prefix,ordinary,settings:graph.settings,references:graph.references,resources});
}

// Synthetic fixture only: write the same authoritative record as the
// current application, with the legacy mirror for older visual probes.
async function seedForestFixture(page,prefix,raw){
    await page.evaluate(async({prefix,raw})=>{
        const name=prefix?'FocusTodoStandalone.PomodoroDB6':'PomodoroDB6';
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        try{
            await new Promise((resolve,reject)=>{
                const tx=db.transaction('LocalMeta','readwrite');
                tx.objectStore('LocalMeta').put({id:'forest-ledger',raw});
                tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            });
            localStorage.setItem(prefix+'FocusTodo.forestState',raw);
            const channel=new BroadcastChannel(name+':services');channel.postMessage({type:'achievements'});channel.close();
        }finally{db.close()}
    },{prefix,raw});
}

async function contextFor(browser, origin, options = {}) {
    const { volumeTipFixture = false, ...browserOptions } = options;
    const context = await browser.newContext({
        locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 },
        reducedMotion: 'reduce', deviceScaleFactor: 1, ...browserOptions
    });
    // Headless UI checks must not play alarms or background music on the host.
    // Keep native playback and volume semantics; mute only the output.
    await context.addInitScript(volumeTip => {
        const prototype = HTMLMediaElement.prototype;
        const muted = Object.getOwnPropertyDescriptor(prototype, 'muted');
        const play = prototype.play;
        if (muted?.set) {
            Object.defineProperty(prototype, 'muted', { ...muted, set() { muted.set.call(this, true); } });
            prototype.play = function (...args) { muted.set.call(this, true); return play.apply(this, args); };
        }
        // Keep native decoding/playback, but feed this short WAV from an
        // identical local fixture. Host download managers can capture a WAV
        // media response even in a disposable browser profile.
        if (!volumeTip) return;
        const NativeAudio = window.Audio;
        window.Audio = function (src) {
            if (!src || !/VolumeTip(?:-[\w-]+)?\.wav(?:[?#]|$)/.test(String(src))) return new NativeAudio(src);
            const bytes = Uint8Array.from(atob(volumeTip), char => char.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
            const audio = new NativeAudio(url + '#VolumeTip.wav');
            const remove = audio.removeAttribute.bind(audio);
            audio.removeAttribute = name => { remove(name); if (name === 'src') URL.revokeObjectURL(url); };
            return audio;
        };
        window.Audio.prototype = NativeAudio.prototype;
    }, volumeTipFixture ? fs.readFileSync(path.join(root, 'public/audio/VolumeTip.wav')).toString('base64') : null);
    if (volumeTipFixture) {
        // This transport-only fixture needs blob media permission; production
        // CSP and all ordinary browser regressions retain their original policy.
        await context.route(url => url.origin === origin && (url.pathname === '/' || url.pathname.endsWith('/index.html')), async route => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace("object-src 'none'", "media-src 'self' blob:; object-src 'none'") });
        });
    }
    const external = [];
    await context.route(url => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin,
        route => { external.push(route.request().url()); return route.abort(); });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [], requests = [], failed = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(request.url()));
    page.on('requestfailed', request => failed.push({ url: request.url(), error: request.failure()?.errorText }));
    return { context, page, errors, requests, failed, external };
}

function collectFiles(directory, prefix = '') {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const relative = prefix + entry.name;
        return entry.isDirectory() ? collectFiles(path.join(directory, entry.name), relative + '/') : [relative];
    });
}

async function assertNoLegacyRuntime(page, requests) {
    assert.equal(requests.some(url => /\/(?:js\/main\.js|patch\.js)(?:[?#]|$)/.test(url)), false);
    const globals = await page.evaluate(() => Object.keys(window).filter(key => /^Focus(?:Local|Calendar|Settings|Timer|Backup|AppUI|Network)/.test(key)));
    assert.deepEqual(globals, [], 'The candidate must not install legacy runtime globals');
}

async function diagnoseClick(page, name, selector, click) {
    if (process.env.FOCUS_INTERACTION_DIAGNOSTICS !== '1') return click();
    await page.evaluate(selector => {
        let lastFrame = performance.now(), request;
        const samples = [];
        const frame = time => { lastFrame = time; request = requestAnimationFrame(frame); };
        request = requestAnimationFrame(frame);
        const interval = setInterval(() => {
            const element = document.querySelector(selector), active = document.activeElement;
            const rect = element?.getBoundingClientRect();
            const hit = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            const style = element && getComputedStyle(element);
            samples.push({ time: performance.now(), lastFrame, hidden: document.hidden, rect: rect?.toJSON(),
                target: element?.outerHTML.slice(0, 300), hit: hit?.outerHTML.slice(0, 200), active: active?.outerHTML.slice(0, 200),
                state: style && [style.visibility, style.display, style.pointerEvents],
                animations: document.getAnimations().map(a => [a.playState, a.currentTime]) });
        }, 50);
        window.stopInteractionSample = () => { cancelAnimationFrame(request); clearInterval(interval); return samples; };
    }, selector);
    let error;
    try { await click(); } catch (failure) { error = failure; throw failure; }
    finally {
        const samples = await page.evaluate(() => window.stopInteractionSample()).catch(() => []);
        fs.writeFileSync(path.join(evidence, name + '.json'), JSON.stringify({ error: error?.message, samples }, null, 2));
    }
}

async function downloadCompatibility(page) {
    await page.locator('[data-settings-tab=account]').click();
    await page.getByTestId('data-export-menu').click();
    await page.getByTestId('backup-v2-compat').click();
    const dialog = page.locator('.legacy-backup-export');
    await dialog.getByTestId('backup-compat-summary').waitFor();
    const [file] = await Promise.all([page.waitForEvent('download'), dialog.locator('footer button.primary').click()]);
    await dialog.locator('footer button:not(.primary)').click();
    await dialog.waitFor({ state: 'detached' });
    return fs.readFileSync(await file.path());
}

async function readV3Archive(bytes) {
    assert.deepEqual(bytes.subarray(0,9), Buffer.from('FTBACKUP\x03'));
    assert([2,3].includes(bytes[9]));
    const content = bytes.subarray(0,-32);
    assert.deepEqual(bytes.subarray(-32), createHash('sha256').update(content).digest());
    if(bytes[9]===2){
        const payload=JSON.parse(content.subarray(10));
        assert.equal(payload.schema,3);
        return payload;
    }
    const {createV3Backup}=await import('../../standalone/services/backup-v3.mjs');
    const {createTimerCore}=await import('../../standalone/domain/timer-core.mjs');
    const {createBackupCodec}=await import('../../standalone/services/backup-codec.mjs');
    const {validateBackup}=await import('../../standalone/services/backup-validation.mjs');
    const timerCore=createTimerCore(),{validateScope}=createBackupCodec();
    const {data}=await createV3Backup({crypto:require('node:crypto').webcrypto,
        validate:input=>validateBackup(input,{timerCore,validateScope})}).open(new Blob([bytes]));
    return {schema:data.meta.dbVersion,created:data.meta.exportDate,indexedDB:data.indexedDB,localStorage:data.localStorage};
}
async function readV3Download(file) {
    assert.match(file.suggestedFilename(), /\.ftbackup$/);
    return readV3Archive(fs.readFileSync(await file.path()));
}

module.exports = { logicalSettings, waitLogicalSetting, waitForestReady, seedSettingsFixture, seedForestFixture, readV3Archive, readV3Download, downloadCompatibility, assert, fs, path, root, evidence, deferred, launch, contextFor, collectFiles, assertNoLegacyRuntime, diagnoseClick };
