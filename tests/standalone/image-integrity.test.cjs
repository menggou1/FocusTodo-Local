const assert = require('node:assert/strict');
const { test } = require('node:test');

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
const raw = png.slice(png.indexOf(',') + 1);
const defaultSnapshot = {portrait:null,library:null,active:null,theme:null};
const table = rows => JSON.stringify(rows);
const check = async (snapshot, options = {}) => {
    const { inspectLocalImages } = await import('../../standalone/services/image-integrity.mjs');
    return inspectLocalImages({...defaultSnapshot, ...snapshot},{decode:async ()=>'readable', ...options});
};

test('image inventory captures only the known settings and rejects pending or changing themes', async () => {
    const { captureImageSettings } = await import('../../standalone/services/image-integrity.mjs');
    const keys = {themes:'library',active:'active',theme:'theme'};
    const reads = [];
    const snapshot = captureImageSettings(key=>{reads.push(key); return key==='Portrait'?png:null}, keys, 'journal', ()=>false);
    assert.equal(snapshot.portrait,png);
    assert.deepEqual(reads, ['journal','Portrait','library','active','theme','journal','Portrait','library','active','theme']);
    assert.throws(()=>captureImageSettings(key=>key==='journal'?'pending':null,keys,'journal',()=>false), /changed/);
    let version = 0;
    assert.throws(()=>captureImageSettings(key=>key==='active'?String(version++):null,keys,'journal',()=>false),/changed/);
    assert.throws(()=>captureImageSettings(()=>assert.fail(),keys,'journal',()=>true),/maintenance/);
});

test('checks known images and embedded source bytes without treating missing optional variants as damage', async () => {
    const { retainAvatarSource } = await import('../../standalone/services/avatar-source.mjs');
    const original = Buffer.from(raw,'base64');
    const portrait = retainAvatarSource(png,original);
    const alternate = 'data:IMAGE/PNG;base64,'+raw.replace('AAAA','AAAA\n');
    const result = await check({portrait,active:'custom_old',library:table({
        custom_old:{dataUrl:alternate,originalName:'Creek\u202e.png'},
        custom_render:{dataUrl:png,thumbnail:'data:image/png;base64,bad!',name:'Evening'},
        retained_unknown:{dataUrl:png},
        custom_cached:{dataUrl:png,type:'bing'},
        __bing_daily__:{dataUrl:png},
    })});
    assert.equal(result.activeState,'present');
    assert.equal(result.counts.avatar.readable,1);
    assert.equal(result.counts.avatarOriginal.readable,1);
    assert.deepEqual(result.counts.wallpaperOriginal,{readable:0,damaged:0,unclassified:0});
    assert.equal(result.counts.thumbnail.damaged,1);
    assert.equal(result.duplicateGroups,1);
    assert.equal(result.duplicateEntries,3);
    assert.deepEqual(result.duplicateDetails, [{
        bytesPerImage:original.length,duplicateBytes:original.length,members:[
            {kind:'avatarOriginal',themeId:null},
            {kind:'wallpaper',themeId:'custom_old',themeName:'Creek.png'},
            {kind:'wallpaper',themeId:'custom_render',themeName:'Evening'},
        ],
    }]);
    const onlyOneField=await check({portrait,library:table({custom_old:{dataUrl:alternate}})});
    assert.equal(onlyOneField.duplicateDetails[0].duplicateBytes,0);
    assert.equal(result.excludedEntries,1);
    const bytes=Buffer.from(portrait.split(',')[1],'base64');
    bytes[bytes.indexOf('foCA')+6]^=1;
    const corrupt = await check({portrait:'data:image/png;base64,'+bytes.toString('base64')});
    assert.equal(corrupt.counts.avatarOriginal.damaged,1);
    assert.equal((await check({theme:'Sea'})).activeState,'builtin');
});

test('missing active target, malformed storage, unknown types, and caps have distinct results', async () => {
    assert.equal((await check({active:'custom_missing'})).activeState,'missing');
    for(const [dataUrl,state] of [[null,'damaged'],['bad','damaged'],['https://example.invalid/sample','unclassified']]){
        const active=await check({active:'custom_sample',library:table({custom_sample:{dataUrl}})});
        assert.equal(active.activeState,state);
    }
    const malformed=await check({active:'custom_missing',library:'{'});
    assert.equal(malformed.libraryState,'damaged');
    assert.equal(malformed.activeState,'unclassified');
    assert.equal(malformed.bytes.wallpapers,null);
    const huge = Buffer.from(raw,'base64');
    huge.writeUInt32BE(150000,16);
    let decoderCalls = 0;
    const limited = await check({portrait:'data:image/png;base64,'+huge.toString('base64'),
        library:table({custom_remote:{dataUrl:'https://example.invalid/img'},custom_svg:{dataUrl:'data:image/svg+xml;base64,AAAA'}})},
        {decode:async ()=>{decoderCalls++;return 'damaged'}});
    assert.equal(limited.counts.avatar.unclassified,1);
    assert.equal(limited.counts.wallpaper.unclassified,2);
    assert.equal(decoderCalls,0);
    const tooBig=await check({library:' '.repeat(4*1024*1024+1)});
    assert.equal(tooBig.libraryState,'unclassified');
    assert.equal(tooBig.bytes.wallpapers,null);
    const many=await check({library:table(Object.fromEntries(Array.from({length:132},(_,i)=>['custom_'+i,{dataUrl:png}])))});
    assert.equal(many.counts.wallpaper.readable,64);
    assert.equal(many.counts.wallpaper.unclassified,64);
    assert.equal(many.unscannedEntries,4);
    assert.equal(many.duplicateDetails[0].duplicateBytes,63*Buffer.from(raw,'base64').length);
    const controller = new AbortController();
    await assert.rejects(check({portrait:png},{signal:controller.signal,yieldTurn:async()=>controller.abort()}), {name:'AbortError'});
});

test('different encodings with equal lengths stay separate and limits retain reference identities',async()=>{
    const a=Buffer.from(raw,'base64'), b=Buffer.from(raw,'base64');
    a[a.length-1]^=1;
    b[b.length-1]^=2;
    const url=bytes=>'data:image/png;base64,'+bytes.toString('base64');
    const oversized=Buffer.from(raw,'base64');
    oversized.writeUInt32BE(8193,16);
    const result=await check({portrait:url(a),library:table({
        custom_equalLength:{dataUrl:url(b),thumbnail:url(a),originalDataUrl:url(oversized)},
    })});
    assert.equal(result.duplicateGroups,1);
    assert.deepEqual(result.duplicateDetails, [{
        bytesPerImage:a.length,duplicateBytes:a.length,
        members:[{kind:'avatar',themeId:null},{kind:'thumbnail',themeId:'custom_equalLength'}],
    }]);
    assert(result.references.some(row=>row.kind==='wallpaperOriginal'&&row.themeId==='custom_equalLength'&&row.state==='unclassified'));
});
