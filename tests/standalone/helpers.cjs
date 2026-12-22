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

async function launch(engine) {
    const executablePath = engine === 'chromium' && (process.env.FOCUS_TEST_BROWSER ||
        (!process.env.FOCUS_TEST_BUNDLED_BROWSER && [
            'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
            'C:/Program Files/Google/Chrome/Application/chrome.exe'
        ].find(fs.existsSync)));
    return playwright[engine].launch({ headless: true, ...(engine==='chromium'?{args:['--mute-audio']}:{ }), ...(executablePath ? { executablePath } : {}) });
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
    await page.locator('[data-settings-tab=data]').click();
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

module.exports = { readV3Archive, readV3Download, downloadCompatibility, assert, fs, path, root, evidence, deferred, launch, contextFor, collectFiles, assertNoLegacyRuntime, diagnoseClick };
