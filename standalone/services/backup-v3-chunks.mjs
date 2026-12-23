import { readLegacyJson } from './legacy-json-keys.mjs';
import { preferenceDefinitions } from './preferences.mjs';

export const chunkEncoding = 3;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true});
const chunkHeaderSize = 44, maxChunks = 4096;
const optional = 1, gzip = 2;
const types = { manifest:1, settings:2, index:3, resource:4, recordStart:16 };
const imageFields = ['dataUrl','thumbnail','originalDataUrl'];
const themesKey = 'lexible-custom-themes';
const boolKeys = new Set(Object.values(preferenceDefinitions).filter(([,value])=>typeof value==='boolean').map(([key])=>key).concat('DarkMode'));
const numberKeys = new Set(Object.values(preferenceDefinitions).filter(([,value])=>typeof value==='number').map(([key])=>key).concat('DefaultDeadline','Sunlight'));
const own = (object,key) => Object.hasOwn(object,key);
const object = value => value!==null && typeof value==='object' && !Array.isArray(value);
const json = value => encoder.encode(JSON.stringify(value));
const parse = (bytes,initialDepth=0) => readLegacyJson(decoder.decode(bytes),{strict:true,initialDepth}).data;
const hex = bytes => Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
const exact = (value,keys) => object(value) && Object.keys(value).length===keys.length && keys.every(key=>own(value,key));
const sameBytes = (a,b) => a.length===b.length && a.every((byte,index)=>byte===b[index]);
const fail = code => { throw Object.assign(new Error(code),{code}); };

function concat(parts) {
    const result=new Uint8Array(parts.reduce((size,part)=>size+part.length,0));
    let offset=0;
    for(const part of parts){result.set(part,offset);offset+=part.length;}
    return result;
}
function base64(bytes) {
    let binary='';
    for(let offset=0;offset<bytes.length;offset+=32768)
        binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
    return btoa(binary);
}
function image(value) {
    const match=/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(value);
    if(!match)fail('v3-content');
    // atob returns one byte per code unit. Copy directly instead of walking
    // a string iterator and materializing its entries before writing bytes.
    const binary=atob(match[2].replace(/\s/g,''));
    const bytes=new Uint8Array(binary.length);
    for(let offset=0;offset<binary.length;offset++)bytes[offset]=binary.charCodeAt(offset);
    return {mime:match[1].toLowerCase(),bytes};
}

// Canonical values are stored in their binary type. Keep noncanonical legacy
// strings losslessly, including explicit empty values; never synthesize keys.
function settingType(key,value) {
    if(boolKeys.has(key)&&(value==='true'||value==='false'))return 1;
    if(numberKeys.has(key)&&value!==''&&String(Number(value))===value&&Number.isFinite(Number(value)))
        return Number.isSafeInteger(Number(value))?2:3;
    return 0;
}
function encodeSettings(values,portraitRef) {
    const parts=[];
    for(const [key,value] of Object.entries(values)){
        const name=encoder.encode(key), type=key==='Portrait'&&portraitRef?4:settingType(key,value);
        let bytes;
        if(type===1)bytes=Uint8Array.of(value==='true'?1:0);
        else if(type===2||type===3){
            bytes=new Uint8Array(8);const view=new DataView(bytes.buffer);
            if(type===2)view.setBigInt64(0,BigInt(value));else view.setFloat64(0,Number(value));
        }else bytes=type===4?encoder.encode(portraitRef):json(value);
        const header=new Uint8Array(7),view=new DataView(header.buffer);
        view.setUint16(0,name.length);view.setUint8(2,type);view.setUint32(3,bytes.length);
        parts.push(header,name,bytes);
    }
    return concat(parts);
}
function decodeSettings(bytes,allowed) {
    const values=Object.create(null);
    let offset=0,portraitRef;
    while(offset<bytes.length){
        if(bytes.length-offset<7)fail('v3-content');
        const view=new DataView(bytes.buffer,bytes.byteOffset+offset,7);
        const nameSize=view.getUint16(0),type=view.getUint8(2),size=view.getUint32(3);
        offset+=7;
        if(!nameSize||nameSize+size>bytes.length-offset)fail('v3-content');
        const key=decoder.decode(bytes.subarray(offset,offset+nameSize));offset+=nameSize;
        if(!allowed(key)||own(values,key))fail('v3-content');
        const value=bytes.subarray(offset,offset+size);offset+=size;
        let text;
        if(type===1){
            if(size!==1||value[0]>1)fail('v3-content');
            text=value[0]?'true':'false';
        }else if(type===2||type===3){
            if(size!==8)fail('v3-content');
            const number=new DataView(value.buffer,value.byteOffset,size);
            const decoded=type===2?Number(number.getBigInt64(0)):number.getFloat64(0);
            if(type===2&&!Number.isSafeInteger(decoded)||!Number.isFinite(decoded))fail('v3-content');
            text=String(decoded);
        }else if(type===0){text=parse(value);if(typeof text!=='string')fail('v3-content');}
        else if(type===4)text=decoder.decode(value);
        else fail('v3-content');
        if(type===4){
            if(key!=='Portrait'||!text)fail('v3-content');
            portraitRef=text;
        }else if(type!==settingType(key,text))fail('v3-content');
        values[key]=text;
    }
    return {values,portraitRef};
}
async function streamBytes(bytes,Transform,limit,signal) {
    signal?.throwIfAborted();
    const reader=new Blob([bytes]).stream().pipeThrough(new Transform('gzip')).getReader();
    const parts=[];let size=0;
    const abort=()=>{void reader.cancel().catch(()=>{})};
    signal?.addEventListener('abort',abort,{once:true});
    try{
        while(true){
            const {value,done}=await reader.read();signal?.throwIfAborted();
            if(done)break;
            size+=value.length;
            if(size>limit)fail('v3-size');
            parts.push(value);
        }
        return concat(parts);
    }finally{
        signal?.removeEventListener('abort',abort);
        await reader.cancel().catch(()=>{});
        reader.releaseLock();
    }
}

// A record block is a JSON array of objects. Decode each complete object
// with the same strict parser and original nesting limit. Keeping only the
// current row's bytes avoids a second complete decompressed table and its
// UTF-16 JSON text living alongside the resulting records.
async function decodeRecordBlock(chunk, compression, signal) {
    const rows = [];
    let state = 'start', depth = 0, quoted = false, escaped = false;
    let parts = [], decoded = 0;
    function consume(bytes) {
        decoded += bytes.length;
        if (decoded > chunk.decoded) fail('v3-size');
        let start = depth ? 0 : -1;
        for (let i = 0; i < bytes.length; i++) {
            const byte = bytes[i];
            if (depth) {
                if (quoted) {
                    if (escaped) escaped = false;
                    else if (byte === 92) escaped = true;
                    else if (byte === 34) quoted = false;
                } else if (byte === 34) quoted = true;
                else if (byte === 123 || byte === 91) depth++;
                else if (byte === 125 || byte === 93) {
                    if (--depth === 0) {
                        parts.push(bytes.subarray(start, i + 1));
                        rows.push(parse(parts.length === 1 ? parts[0] : concat(parts), 3));
                        parts = [];
                        start = -1;
                        state = 'separator';
                        signal?.throwIfAborted();
                    }
                }
                continue;
            }
            if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
            if (state === 'start' && byte === 91) state = 'first';
            else if ((state === 'first' || state === 'separator') && byte === 93) state = 'end';
            else if (state === 'separator' && byte === 44) state = 'next';
            else if ((state === 'first' || state === 'next') && byte === 123) {
                depth = 1;
                start = i;
            } else fail('v3-content');
        }
        if (depth) parts.push(bytes.subarray(start));
    }
    if (chunk.flags & gzip) {
        if (typeof compression.DecompressionStream !== 'function') fail('v3-gzip-unavailable');
        const reader = new Blob([chunk.data]).stream().pipeThrough(new compression.DecompressionStream('gzip')).getReader();
        const abort = () => { void reader.cancel().catch(() => {}); };
        signal?.addEventListener('abort', abort, {once:true});
        try {
            while (true) {
                const {value, done} = await reader.read();
                signal?.throwIfAborted();
                if (done) break;
                consume(value);
            }
        } finally {
            signal?.removeEventListener('abort', abort);
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    } else consume(chunk.data);
    if (decoded !== chunk.decoded || depth || state !== 'end') fail('v3-content');
    return rows;
}

// Each chunk: type u8, flags u8, reserved u16, stored length u32,
// decoded length u32, SHA-256(stored payload) 32 bytes, stored payload.
export async function encodeChunked(payload,{prefix,tables,checksum,maxBytes,compress,compression,signal}) {
    let useGzip=false;
    if(compress&&typeof compression.CompressionStream==='function'){
        try {
            // Probe only when requested; a browser can expose the constructor
            // without supporting this format.
            new compression.CompressionStream('gzip');
            useGzip=true;
        }catch(error){
            if(!['TypeError','NotSupportedError'].includes(error?.name))throw error;
        }
    }
    const settings={...payload.localStorage},resources=[],index=[],known=new Map();
    async function ref(value) {
        signal?.throwIfAborted();
        const {mime,bytes}=image(value),id=hex(await checksum(bytes));
        signal?.throwIfAborted();
        if(known.has(id)){
            const previous=known.get(id);
            if(previous.mime!==mime||!sameBytes(resources[previous.ordinal],bytes))fail('v3-content');
        }else{
            if(resources.length+tables.length+3>=maxChunks)fail('v3-chunks');
            const entry={id,mime,ordinal:resources.length,length:bytes.length};
            known.set(id,entry);index.push(entry);resources.push(bytes);
        }
        return id;
    }
    let portraitRef;
    if(settings.Portrait&&settings.Portrait!=='img/header-portrait.png')portraitRef=await ref(settings.Portrait);
    if(own(settings,themesKey)){
        const themes=readLegacyJson(settings[themesKey],{strict:true}).data;
        for(const theme of Object.values(themes))for(const field of imageFields)
            if(own(theme,field))theme[field]=await ref(theme[field]);
        settings[themesKey]=JSON.stringify(themes);
    }
    if(resources.length+tables.length+3>maxChunks)fail('v3-chunks');
    let storedSize=0,decodedSize=0;
    const chunks=[];
    async function add(type,plain,compressed=false) {
        decodedSize+=plain.length;
        if(plain.length>maxBytes||decodedSize>maxBytes)fail('v3-size');
        const data=compressed?await streamBytes(plain,compression.CompressionStream,maxBytes,signal):plain;
        const header=new Uint8Array(chunkHeaderSize),view=new DataView(header.buffer);
        view.setUint8(0,type);view.setUint8(1,compressed?gzip:0);view.setUint32(4,data.length);view.setUint32(8,plain.length);
        storedSize+=header.length+data.length;
        if(storedSize+prefix.length+32>maxBytes)fail('v3-size');
        signal?.throwIfAborted();
        header.set(await checksum(data),12);chunks.push(header,data);
    }
    await add(types.manifest,json({schema:payload.schema,created:payload.created}));
    await add(types.settings,encodeSettings(settings,portraitRef));
    await add(types.index,json(index));
    for(const bytes of resources)await add(types.resource,bytes);
    for(const [i,table] of tables.entries())await add(types.recordStart+i,json(payload.indexedDB[table]),useGzip);
    // SHA-256 requires the complete signed envelope. Copy each block directly
    // into that one buffer, including the file header; do not first allocate a
    // concatenated block body and then copy the entire body into a second array.
    signal?.throwIfAborted();
    return {signed:concat([prefix,...chunks]),compressed:useGzip,fallback:compress&&!useGzip};
}

export async function decodeChunked(bytes,{tables,checksum,maxBytes,allowed,compression,signal}) {
    const single=new Map(),resources=[];
    let offset=0,decodedSize=0,count=0;
    // Check all structure and declared decoded bounds before decompression.
    while(offset<bytes.length){
        signal?.throwIfAborted();
        if(++count>maxChunks)fail('v3-chunks');
        if(bytes.length-offset<chunkHeaderSize)fail('v3-content');
        const header=bytes.subarray(offset,offset+chunkHeaderSize),view=new DataView(header.buffer,header.byteOffset,header.length);
        const type=view.getUint8(0),flags=view.getUint8(1),size=view.getUint32(4),decoded=view.getUint32(8);
        if(view.getUint16(2)!==0||(flags&~(optional|gzip))||size>bytes.length-offset-chunkHeaderSize)fail('v3-content');
        if(!(flags&gzip)&&size!==decoded)fail('v3-content');
        decodedSize+=decoded;
        if(decoded>maxBytes||decodedSize>maxBytes)fail('v3-size');
        offset+=chunkHeaderSize;
        const data=bytes.subarray(offset,offset+size);offset+=size;
        const digest=await checksum(data);
        if(!sameBytes(digest,header.subarray(12)))fail('v3-checksum');
        const isRecord=type>=types.recordStart&&type<types.recordStart+tables.length;
        if(type===types.resource||[types.manifest,types.settings,types.index].includes(type)||isRecord){
            if(flags&optional||!isRecord&&flags&gzip)fail('v3-content');
            const chunk={data,decoded,flags,digest};
            if(type===types.resource)resources.push(chunk);
            else{
                if(single.has(type))fail('v3-content');
                single.set(type,chunk);
            }
        }else if(!(flags&optional))fail('v3-format');
    }
    const required=[types.manifest,types.settings,types.index,...tables.map((_,i)=>types.recordStart+i)];
    if(required.some(type=>!single.has(type)))fail('v3-content');
    const manifest=parse(single.get(types.manifest).data),index=parse(single.get(types.index).data);
    if(!exact(manifest,['schema','created'])||!Array.isArray(index)||index.length!==resources.length)fail('v3-content');
    const resourceMap=new Map(),used=new Set();
    for(const [i,entry] of index.entries()){
        const chunk=resources[i];
        if(!exact(entry,['id','mime','ordinal','length'])||entry.ordinal!==i||entry.length!==chunk.data.length||
            entry.id!==hex(chunk.digest)||resourceMap.has(entry.id)||typeof entry.mime!=='string'||!/^image\/[a-z0-9.+-]+$/.test(entry.mime))fail('v3-content');
        resourceMap.set(entry.id,{mime:entry.mime,bytes:chunk.data});
    }
    const {values,portraitRef}=decodeSettings(single.get(types.settings).data,allowed);
    let rebuiltImages=0;
    function resolve(id){
        if(typeof id!=='string'||!resourceMap.has(id))fail('v3-content');
        const resource=resourceMap.get(id);
        rebuiltImages+=4*Math.ceil(resource.bytes.length/3)+resource.mime.length+13;
        if(rebuiltImages>maxBytes)fail('v3-size');
        used.add(id);
        return resource.url??= 'data:'+resource.mime+';base64,'+base64(resource.bytes);
    }
    if(portraitRef)values.Portrait=resolve(portraitRef);
    else if(values.Portrait&&values.Portrait!=='img/header-portrait.png')fail('v3-content');
    if(own(values,themesKey)){
        const themes=readLegacyJson(values[themesKey],{strict:true}).data;
        if(!object(themes))fail('v3-content');
        for(const theme of Object.values(themes)){
            if(!object(theme))fail('v3-content');
            for(const field of imageFields)if(own(theme,field))theme[field]=resolve(theme[field]);
        }
        values[themesKey]=JSON.stringify(themes);
    }
    if(used.size!==resourceMap.size)fail('v3-content');
    const indexedDB=Object.create(null);
    for(const [i,table] of tables.entries()){
        signal?.throwIfAborted();
        const chunk=single.get(types.recordStart+i);
        indexedDB[table]=await decodeRecordBlock(chunk,compression,signal);
    }
    return {schema:manifest.schema,created:manifest.created,indexedDB:{...indexedDB},localStorage:{...values}};
}
