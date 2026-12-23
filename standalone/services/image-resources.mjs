import {avatarOriginal,parseImage} from './image-integrity.mjs';
import {readLegacyJson} from './legacy-json-keys.mjs';
import {ServiceError} from './errors.mjs';
import {presetImageOwners,presetKey,themeLibraryKey,validatePresetThemes} from './preset-model.mjs';

export const imageResourceStores=Object.freeze(['ImageResource','ImageReference','ImageSettings']);
export const imageSettingKeys=Object.freeze(['Portrait',themeLibraryKey,'lexible-active-custom-theme','Theme',presetKey]);
const imageSettingsId='settings';
const keys=new Set(imageSettingKeys);
const themeFields={dataUrl:'wallpaper',originalDataUrl:'wallpaperOriginal',thumbnail:'thumbnail'};
const sameBytes=(a,b)=>a.length===b.length&&a.every((byte,index)=>byte===b[index]);
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=message=>new ServiceError('image-resource',message);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const requestResult=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
const digest=async(crypto,bytes)=>'sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
const hashSetting=async(crypto,value)=>value===null?null:digest(crypto,new TextEncoder().encode(value));

function validOwners(values){
    // Older malformed preset libraries remain available for diagnostics and
    // explicit replacement. A valid new preset with a missing image is unsafe.
    try{presetImageOwners(values[presetKey])}catch{return []}
    return validatePresetThemes(values[presetKey],values[themeLibraryKey]);
}

function equivalentSettings(expected,actual){
    for(const key of imageSettingKeys){
        const left=expected[key]??null,right=actual[key]??null;
        if(left===right)continue;
        if(key===themeLibraryKey&&left!==null&&right!==null){
            try{if(same(readLegacyJson(left,{strict:true}).data,readLegacyJson(right,{strict:true}).data))continue}catch{/* A malformed value must remain exact. */}
        }
        throw fail('Image setting readback differs from the source: '+key);
    }
}

function encodeDataUrl(bytes,prefix,format){
    let binary='';
    for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
    let payload=btoa(binary);
    if(format){
        if(!Number.isSafeInteger(format.length)||format.length>payload.length||format.length<payload.length-2||
            typeof format.tail!=='string'||format.tail.length>4||!Array.isArray(format.spacing))throw fail('Invalid legacy image encoding');
        payload=payload.slice(0,format.length-format.tail.length)+format.tail;
        let offset=0,result='';
        for(const item of format.spacing){
            if(!Number.isSafeInteger(item.offset)||item.offset<offset||item.offset>payload.length||typeof item.text!=='string'||!/^[ \t\r\n\f]+$/.test(item.text))throw fail('Invalid legacy image whitespace');
            result+=payload.slice(offset,item.offset)+item.text;offset=item.offset;
        }
        payload=result+payload.slice(offset);
        const parsed=parseImage(prefix+payload);
        if(parsed.state||!sameBytes(parsed.bytes,bytes))throw fail('Legacy image encoding does not match resource');
    }
    return prefix+payload;
}

function legacyFormat(value,prefix,bytes){
    const raw=value.slice(prefix.length),canonical=encodeDataUrl(bytes,'');
    if(raw===canonical)return undefined;
    const spacing=[];let count=0,previous=0;
    for(const match of raw.matchAll(/[ \t\r\n\f]+/g)){
        count+=match.index-previous;spacing.push({offset:count,text:match[0]});previous=match.index+match[0].length;
    }
    const payload=raw.replace(/[ \t\r\n\f]+/g,'');
    const format={length:payload.length,tail:payload.slice(-4),spacing};
    if(encodeDataUrl(bytes,prefix,format)!==value)throw fail('Cannot retain legacy image encoding');
    return format;
}

// Preserve the exact decoded image bytes. Historical malformed/non-image values
// are retained as opaque settings so the migration does not erase them.
export async function encodeImageSettings(values,crypto){
    const settings={},resources=new Map(),references=[];
    async function add(kind,owner,field,image,prefix,value){
        const id=await digest(crypto,image.bytes),existing=resources.get(id);
        if(existing&&(existing.mime!==image.mime||!sameBytes(existing.bytes,image.bytes)))throw fail('Image content identifier collision');
        if(!existing)resources.set(id,{id,mime:image.mime,byteLength:image.bytes.length,bytes:image.bytes});
        const reference={id:JSON.stringify([owner,field]),kind,owner,field,resourceId:id,prefix};
        if(value){const format=legacyFormat(value,prefix,image.bytes);if(format)reference.format=format}
        references.push(reference);
        return reference.id;
    }
    for(const key of imageSettingKeys){
        const value=values[key]??null;
        if(value===null)continue;
        if(typeof value!=='string')throw fail('Invalid image setting');
        if(key==='Portrait'){
            const image=parseImage(value);
            if(!image.state&&image.bytes.length){
                const prefix=value.slice(0,value.indexOf(',')+1);
                settings[key]={kind:'image',reference:await add('avatar',key,'display',image,prefix,value)};
                if(image.mime==='image/png'){
                    const original=avatarOriginal(image.bytes);
                    if(original?.bytes)await add('avatarOriginal',key,'original',original,null);
                }
                continue;
            }
        }
        if(key===themeLibraryKey){
            let library;
            try{library=readLegacyJson(value,{strict:true}).data}catch{/* Keep the original malformed value. */}
            if(record(library)){
                for(const [owner,theme] of Object.entries(library)){
                    if(!record(theme))continue;
                    for(const [field,kind] of Object.entries(themeFields)){
                        if(!Object.hasOwn(theme,field))continue;
                        const image=parseImage(theme[field]);
                        if(image.state||!image.bytes.length)continue;
                        const prefix=theme[field].slice(0,theme[field].indexOf(',')+1);
                        await add(kind,owner,field,image,prefix,theme[field]);
                        theme[field]=null;
                    }
                }
                settings[key]={kind:'library',value:library};
                continue;
            }
        }
        settings[key]={kind:'raw',value};
    }
    const themeReferences=references.filter(ref=>Object.hasOwn(themeFields,ref.field));
    for(const {id,themeId} of validOwners(values)){
        const owner='preset:'+id,related=themeReferences.filter(ref=>ref.owner===themeId);
        if(!related.some(ref=>ref.kind==='wallpaper'))throw fail('Missing preset wallpaper resource');
        for(const ref of related)references.push({id:JSON.stringify([owner,ref.field]),kind:'preset:'+ref.kind,owner,field:ref.field,
            resourceId:ref.resourceId,prefix:null,themeId});
    }
    return {settings,references,resources:[...resources.values()]};
}

async function verifyResource(row,crypto){
    if(!row||typeof row.id!=='string'||typeof row.mime!=='string'||
        !Number.isSafeInteger(row.byteLength)||row.byteLength<=0)throw fail('Invalid resource row');
    const bytes=row.bytes instanceof Uint8Array ? row.bytes :
        row.blob instanceof Blob && row.blob.type===row.mime ? new Uint8Array(await row.blob.arrayBuffer()) : null;
    if(bytes?.byteLength!==row.byteLength)throw fail('Invalid resource row');
    if(await digest(crypto,bytes)!==row.id)throw fail('Image resource checksum mismatch');
    return bytes;
}

async function hydrate(state,references,rows,crypto){
    if(!state||state.id!==imageSettingsId||state.version!==1||!Number.isSafeInteger(state.revision)||state.revision<1||
        !['copied','active'].includes(state.phase)||!record(state.settings)||!Array.isArray(state.references)||
        Object.keys(state.settings).some(key=>!keys.has(key)))throw fail('Unsupported image settings state');
    const byId=new Map(references.map(ref=>[ref.id,ref]));
    if(byId.size!==references.length||state.references.length!==references.length||
        state.references.some(ref=>!same(byId.get(ref.id),ref)))throw fail('Image reference table does not match settings');
    const bytes=new Map();
    const types=new Map();
    for(const row of rows){bytes.set(row.id,await verifyResource(row,crypto));types.set(row.id,row.mime)}
    const values={},used=new Set();
    const read=ref=>{
        const content=bytes.get(ref?.resourceId);
        if(!ref||!content||used.has(ref.id)||ref.id!==JSON.stringify([ref.owner,ref.field]))throw fail('Missing or invalid image reference');
        if(ref.prefix!==null){
            const type=/^data:(image\/[\w.+-]+);base64,$/i.exec(ref.prefix)?.[1].toLowerCase().replace('image/jpg','image/jpeg');
            if(type!==types.get(ref.resourceId))throw fail('Image reference MIME differs from its resource');
        }
        used.add(ref.id);
        return content;
    };
    for(const [key,setting] of Object.entries(state.settings)){
        if(setting.kind==='raw'&&typeof setting.value==='string')values[key]=setting.value;
        else if(key==='Portrait'&&setting.kind==='image'){
            const display=byId.get(setting.reference);
            if(display?.owner!==key||display.kind!=='avatar'||display.field!=='display'||typeof display.prefix!=='string')throw fail('Invalid avatar reference');
            const content=read(display);
            values[key]=encodeDataUrl(content,display.prefix,display.format);
            const original=byId.get(JSON.stringify([key,'original']));
            if(original){
                const embedded=avatarOriginal(content);
                if(original.kind!=='avatarOriginal'||original.prefix!==null||!embedded?.bytes||!sameBytes(read(original),embedded.bytes))throw fail('Invalid avatar original reference');
            }
        }else if(key===themeLibraryKey&&setting.kind==='library'&&record(setting.value)){
            const library=structuredClone(setting.value);
            for(const ref of references){
                if(!Object.hasOwn(themeFields,ref.field)||themeFields[ref.field]!==ref.kind)continue;
                if(!Object.hasOwn(library,ref.owner)||!record(library[ref.owner])||library[ref.owner][ref.field]!==null||typeof ref.prefix!=='string')throw fail('Invalid wallpaper reference');
                library[ref.owner][ref.field]=encodeDataUrl(read(ref),ref.prefix,ref.format);
            }
            values[key]=JSON.stringify(library);
        }else throw fail('Invalid image setting representation');
    }
    for(const {id,themeId} of validOwners(values)){
        const owner='preset:'+id,related=references.filter(ref=>ref.owner===themeId&&Object.hasOwn(themeFields,ref.field));
        if(!related.some(ref=>ref.kind==='wallpaper'))throw fail('Missing preset wallpaper resource');
        for(const theme of related){
            const ref=byId.get(JSON.stringify([owner,theme.field]));
            if(ref?.kind!=='preset:'+theme.kind||ref.themeId!==themeId||ref.prefix!==null||ref.resourceId!==theme.resourceId)throw fail('Invalid preset resource reference');
            read(ref);
        }
    }
    if(used.size!==references.length)throw fail('Unclaimed image reference');
    return values;
}

// Capture only avatar rows. An unreadable wallpaper must not prevent rescue
// of an independently verified portrait.
export function capturePortraitGraph(tx,legacy,done,abort){
    if(!tx.objectStoreNames.contains('ImageSettings')){
        done({legacy});return;
    }
    const request=tx.objectStore('ImageSettings').get(imageSettingsId);
    request.onsuccess=()=>{
        try{
            const state=request.result;
            if(!state||state.phase!=='active'||legacy!==null||!Array.isArray(state.references))throw fail('Avatar migration state cannot be verified');
            const ids=['display','original'].map(field=>JSON.stringify(['Portrait',field]));
            const expected=state.references.filter(ref=>ref.owner==='Portrait'||ids.includes(ref.id));
            const queries=ids.map(id=>tx.objectStore('ImageReference').get(id));
            queries.at(-1).onsuccess=()=>{
                try{
                    const references=queries.map(query=>query.result).filter(Boolean);
                    const resources=[...new Set(references.map(ref=>ref.resourceId))];
                    const subset={...state,settings:Object.hasOwn(state.settings,'Portrait')?{Portrait:state.settings.Portrait}:{},references:expected};
                    const finish=rows=>done({state:subset,references,rows});
                    if(!resources.length){finish([]);return}
                    const reads=resources.map(id=>tx.objectStore('ImageResource').get(id));
                    reads.at(-1).onsuccess=()=>finish(reads.map(query=>query.result));
                }catch(error){abort(error)}
            };
        }catch(error){abort(error)}
    };
}
export async function recoverPortraitGraph(snapshot,crypto){
    if(Object.hasOwn(snapshot,'legacy'))return snapshot.legacy;
    if(snapshot.rows.some(row=>!row||row.byteLength>3*1024*1024))throw fail('Avatar resource exceeds rescue scope');
    const values=await hydrate(snapshot.state,snapshot.references,snapshot.rows,crypto);
    const portrait=values.Portrait??null;
    if(portrait&&snapshot.state.settings.Portrait?.kind==='image'){
        const parsed=parseImage(portrait);
        const original=parsed.mime==='image/png'?avatarOriginal(parsed.bytes):null;
        if(original?.bytes&&!snapshot.references.some(ref=>ref.kind==='avatarOriginal'))throw fail('Missing avatar original reference');
    }
    return portrait;
}

const rescueThemeId=id=>typeof id==='string'&&(id==='__bing_daily__'||/^custom_[\w-]{1,100}$/.test(id));

export function captureWallpaperGraph(tx,legacy,selection,done,abort){
    function readLibrary(state){
        try{
            let setting;
            if(state){
                if(state.phase!=='active'||legacy!==null||!Array.isArray(state.references))throw fail('Wallpaper migration state cannot be verified');
                setting=state.settings[themeLibraryKey];
            }else if(legacy!==null)setting={kind:'raw',value:legacy};
            if(!setting){done(selection?null:[]);return}
            const library=setting.kind==='library'?setting.value:setting.kind==='raw'&&
                readLegacyJson(setting.value,{strict:true}).data;
            if(!record(library))throw fail('Wallpaper inventory is damaged');
            if(!selection){
                done(Object.keys(library).filter(id=>rescueThemeId(id)&&record(library[id])).slice(0,128).map(id=>({
                    id,name:typeof library[id].name==='string'?library[id].name.slice(0,120):id,
                })));
                return;
            }
            const {id,field}=selection;
            if(!rescueThemeId(id)||!Object.hasOwn(library,id)||!record(library[id])){done(null);return}
            const row=library[id];
            if(setting.kind==='raw'){done({row:field?{[field]:row[field]}:row});return}
            const fields=field?[field]:Object.keys(themeFields);
            const ids=fields.map(name=>JSON.stringify([id,name]));
            const expected=state.references.filter(ref=>ids.includes(ref?.id)||
                ref?.owner===id&&fields.includes(ref.field));
            if(fields.some(name=>Object.hasOwn(row,name)&&row[name]===null&&!expected.some(ref=>ref.field===name)))
                throw fail('Missing wallpaper reference');
            const queries=ids.map(key=>tx.objectStore('ImageReference').get(key));
            queries.at(-1).onsuccess=()=>{
                try{
                    const references=queries.map(query=>query.result).filter(Boolean);
                    const resourceIds=[...new Set(references.map(ref=>ref.resourceId))];
                    const subset={...state,settings:{[themeLibraryKey]:{kind:'library',value:{[id]:field?{[field]:row[field]}:row}}},references:expected};
                    const finish=rows=>done({state:subset,references,rows,id});
                    if(!resourceIds.length){finish([]);return}
                    const reads=resourceIds.map(key=>tx.objectStore('ImageResource').get(key));
                    reads.at(-1).onsuccess=()=>finish(reads.map(query=>query.result));
                }catch(error){abort(error)}
            };
        }catch(error){abort(error)}
    }
    if(!tx.objectStoreNames.contains('ImageSettings')){readLibrary(null);return}
    const request=tx.objectStore('ImageSettings').get(imageSettingsId);
    request.onsuccess=()=>request.result?readLibrary(request.result):abort(fail('Wallpaper storage state is missing'));
}

export async function recoverWallpaperGraph(snapshot,crypto){
    if(!snapshot)return null;
    if(Object.hasOwn(snapshot,'row'))return snapshot.row;
    if(snapshot.rows.some(row=>!row||row.byteLength>3*1024*1024))throw fail('Wallpaper resource exceeds rescue scope');
    const values=await hydrate(snapshot.state,snapshot.references,snapshot.rows,crypto);
    return JSON.parse(values[themeLibraryKey])[snapshot.id];
}

// Keep the actual IndexedDB transaction active during Blob reads and SHA-256.
function keepActive(tx,work,done,abort){
    let pending=true;
    const queue=[];
    const request=make=>new Promise((resolve,reject)=>{
        if(!pending){reject(fail('Image transaction ended'));return}
        queue.push({run(){try{requestResult(make()).then(resolve,reject)}catch(error){reject(error)}},reject});
    });
    const stop=()=>{pending=false;for(const next of queue.splice(0))next.reject(tx.error||fail('Image transaction ended'))};
    tx.addEventListener('abort',stop,{once:true});
    const hold=()=>{
        const tick=tx.objectStore('ImageSettings').getKey(imageSettingsId);
        tick.onsuccess=()=>{
            for(const next of queue.splice(0))next.run();
            if(pending)hold();
        };
    };
    hold();
    Promise.resolve().then(()=>work(request)).then(value=>{if(pending){pending=false;done(value)}},error=>{if(pending){pending=false;abort(error)}});
}

async function readGraph(tx,state,request){
    const references=await request(()=>tx.objectStore('ImageReference').getAll());
    const resourceStore=tx.objectStore('ImageResource');
    const ids=[...new Set(references.map(ref=>ref.resourceId))];
    const rows=await Promise.all(ids.map(id=>request(()=>resourceStore.get(id))));
    return {state,references,rows};
}

/** Authoritative logical image settings backed by binary resources in the business database. */
export function createImageResourceStorage(physical,crypto){
    let state,committed,draft;
    const physicalValues=()=>Object.fromEntries(imageSettingKeys.map(key=>[key,physical.getItem(key)]));
    const valueFor=key=>draft&&Object.hasOwn(draft,key)?draft[key]:committed?.[key]??null;
    const availableKeys=()=>{
        const names=[];
        for(let index=0;index<physical.length;index++){
            const key=physical.key(index);
            if(key&&(!committed||!keys.has(key)))names.push(key);
        }
        if(committed)for(const key of imageSettingKeys)if(valueFor(key)!==null)names.push(key);
        return names;
    };
    function set(key,value){
        if(!committed||!keys.has(key)){
            if(value===null)physical.removeItem(key);else physical.setItem(key,value);
            return;
        }
        if(!draft)throw fail('Image settings write requires an owned transaction');
        draft[key]=value;
    }
    const storage=Object.freeze({
        get length(){return availableKeys().length},key:index=>availableKeys()[index]??null,
        getItem:key=>committed&&keys.has(key)?valueFor(key):physical.getItem(key),
        setItem:(key,value)=>set(key,String(value)),removeItem:key=>set(key,null),
    });
    const assertLegacyAbsent=()=>{
        if(Object.values(physicalValues()).some(value=>value!==null))throw fail('Legacy image settings were written after migration. Close old clients and preserve the data.');
    };
    async function load(transaction,verify=false){
        return transaction(imageResourceStores,'readonly',(tx,done,abort)=>{
            keepActive(tx,async request=>{
                const current=await request(()=>tx.objectStore('ImageSettings').get(imageSettingsId));
                if(!current){
                    const counts=await Promise.all(imageResourceStores.map(name=>request(()=>tx.objectStore(name).count())));
                    if(counts.some(Boolean))throw fail('Unrecognized image data without a migration state');
                    return null;
                }
                if(!verify&&state&&same(current,state)&&committed)return {state:current,values:committed};
                const graph=await readGraph(tx,current,request);
                return {state:current,values:await hydrate(current,graph.references,graph.rows,crypto)};
            },done,abort);
        });
    }
    async function write(transaction,graph,marker,expected,lease,purge=false,desired){
        return transaction(imageResourceStores,'readwrite',(tx,done,abort)=>{
            keepActive(tx,async request=>{
                lease?.assert();
                const settings=tx.objectStore('ImageSettings'),refs=tx.objectStore('ImageReference'),resources=tx.objectStore('ImageResource');
                const previous=await request(()=>settings.get(imageSettingsId));
                if(!same(previous,expected))throw fail('Image settings changed before commit');
                if(purge){
                    if(graph.references.length||graph.resources.length)throw fail('Reset unexpectedly retains image resources');
                    await request(()=>resources.clear());
                }
                for(const row of graph.resources){
                    const existing=await request(()=>resources.get(row.id));
                    if(existing){
                        const bytes=await verifyResource(existing,crypto);
                        if(existing.mime!==row.mime||!sameBytes(bytes,row.bytes))throw fail('Conflicting resource identifier');
                    }else await request(()=>resources.add({id:row.id,mime:row.mime,byteLength:row.byteLength,bytes:row.bytes}));
                }
                await request(()=>refs.clear());
                for(const ref of graph.references)await request(()=>refs.add(ref));
                await request(()=>settings.put(marker));
                const readback=await request(()=>settings.get(imageSettingsId));
                if(!same(readback,marker))throw fail('Image settings readback differs');
                const actual=await readGraph(tx,readback,request);
                const values=await hydrate(readback,actual.references,actual.rows,crypto);
                equivalentSettings(desired,values);
                lease?.assert();
                if(marker.phase==='active')assertLegacyAbsent();
                return values;
            },done,abort);
        });
    }
    async function initialize(transaction,lease){
        if(!crypto?.subtle)throw fail('Image migration requires Web Crypto');
        let loaded=await load(transaction);
        if(!loaded){
            const source=physicalValues();
            const graph=await encodeImageSettings(source,crypto);
            if(graph.resources.length&&typeof globalThis.navigator?.storage?.estimate==='function'){
                let estimate;
                try{estimate=await navigator.storage.estimate()}catch{/* The committing transaction remains authoritative. */}
                if(Number.isFinite(estimate?.quota)&&Number.isFinite(estimate?.usage)&&
                    estimate.quota-estimate.usage<graph.resources.reduce((total,row)=>total+row.byteLength,0)+64*1024)
                    throw new DOMException('Insufficient estimated space for the verified image copy','QuotaExceededError');
            }
            const sourceHashes=Object.fromEntries(await Promise.all(imageSettingKeys.map(async key=>[key,await hashSetting(crypto,source[key])])));
            if(!same(source,physicalValues()))throw fail('Legacy images changed during migration');
            const marker={id:imageSettingsId,version:1,revision:1,phase:'copied',settings:graph.settings,references:graph.references,sourceHashes};
            const values=await write(transaction,graph,marker,undefined,lease,false,source);
            loaded={state:marker,values};
        }
        if(loaded.state.phase==='copied'){
            if(!record(loaded.state.sourceHashes))throw fail('Missing image migration source fingerprints');
            for(const key of imageSettingKeys){
                const value=physical.getItem(key);
                if(value!==null&&await hashSetting(crypto,value)!==loaded.state.sourceHashes[key])throw fail('Legacy images changed before migration cutover');
            }
            // A crash between individual removals can resume from the verified
            // graph. A changed source key is never removed by recovery.
            for(const key of imageSettingKeys){
                lease?.assert();
                const value=physical.getItem(key);
                if(value!==null){
                    const hash=await hashSetting(crypto,value);
                    if(hash!==loaded.state.sourceHashes[key]||physical.getItem(key)!==value)throw fail('Legacy image setting changed during cutover');
                    physical.removeItem(key);
                }
            }
            assertLegacyAbsent();
            const {sourceHashes,...active}={...loaded.state,phase:'active'};
            await transaction(['ImageSettings'],'readwrite',(tx,done,abort)=>{
                const store=tx.objectStore('ImageSettings'),request=store.get(imageSettingsId);
                request.onsuccess=()=>{
                    try{lease?.assert();assertLegacyAbsent();if(!same(request.result,loaded.state))throw fail('Image migration state changed');store.put(active);done()}
                    catch(error){abort(error)}
                };
            });
            loaded.state=active;
        }
        assertLegacyAbsent();
        state=loaded.state;committed=loaded.values;
    }
    async function refresh(transaction,verify=false){
        assertLegacyAbsent();
        const loaded=await load(transaction,verify);
        if(!loaded||loaded.state.phase!=='active')throw fail('Image migration is incomplete');
        const changed=!same(state,loaded.state);
        state=loaded.state;committed=loaded.values;
        return changed;
    }
    function begin(){if(draft||!committed)throw fail('Image settings transaction unavailable');draft={...committed}}
    async function commit(transaction,lease,purge=false){
        if(!draft)throw fail('No image settings transaction');
        const next=Object.fromEntries(Object.entries(draft).filter(([,value])=>value!==null));
        if(!purge&&same(next,committed))return false;
        assertLegacyAbsent();
        const graph=await encodeImageSettings(next,crypto);
        const marker={id:imageSettingsId,version:1,revision:state.revision+1,phase:'active',settings:graph.settings,references:graph.references};
        const values=await write(transaction,graph,marker,state,lease,purge,next);
        state=marker;committed=values;draft={...values};
        return true;
    }
    async function review(tx,request){
        const marker=await request(()=>tx.objectStore('ImageSettings').get(imageSettingsId));
        if(!marker||marker.phase!=='active')throw fail('Image migration is incomplete');
        const graph=await readGraph(tx,marker,request);
        await hydrate(marker,graph.references,graph.rows,crypto);
        const used=new Set(graph.references.map(ref=>ref.resourceId)),rows=await request(()=>tx.objectStore('ImageResource').getAll());
        const orphanIds=[];let orphanBytes=0,unverifiedOrphans=0;
        for(const row of rows)if(!used.has(row.id)){
            try{await verifyResource(row,crypto);orphanIds.push(row.id);orphanBytes+=row.byteLength}
            catch{unverifiedOrphans++}
        }
        orphanIds.sort();
        return {marker,summary:{revision:marker.revision,resources:rows.length,references:graph.references.length,
            orphanIds,orphanBytes,unverifiedOrphans}};
    }
    function inspect(transaction){
        return transaction(imageResourceStores,'readonly',(tx,done,abort)=>keepActive(tx,async request=>(await review(tx,request)).summary,done,abort));
    }
    async function clearOrphans(transaction,expected,lease){
        const result=await transaction(imageResourceStores,'readwrite',(tx,done,abort)=>keepActive(tx,async request=>{
            lease.assert();assertLegacyAbsent();
            const {marker,summary}=await review(tx,request);
            if(!same(summary,expected)||!summary.orphanIds.length)throw fail('Image resource cleanup preview changed');
            const store=tx.objectStore('ImageResource');
            for(const id of summary.orphanIds)await request(()=>store.delete(id));
            for(const id of summary.orphanIds)if(await request(()=>store.getKey(id))!==undefined)throw fail('Orphan cleanup readback failed');
            const next={...marker,revision:marker.revision+1};
            await request(()=>tx.objectStore('ImageSettings').put(next));lease.assert();assertLegacyAbsent();
            return {state:next,count:summary.orphanIds.length,bytes:summary.orphanBytes};
        },done,abort));
        state=result.state;
        return {count:result.count,bytes:result.bytes};
    }
    const committedValue=key=>committed&&keys.has(key)?committed[key]??null:physical.getItem(key);
    return {storage,committedValue,initialize,refresh,begin,commit,inspect,clearOrphans,checkLegacy:assertLegacyAbsent,finish(){draft=undefined}};
}
