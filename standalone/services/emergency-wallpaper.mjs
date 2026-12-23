import {invariant,ServiceError} from './errors.mjs';
import {inspectLocalImages,parseImage} from './image-integrity.mjs';
import {readLegacyJson} from './legacy-json-keys.mjs';

const header=new Uint8Array([70,84,82,69,83,67,85,69,1]);
const fileLimit=4*1024*1024;
const libraryLimit=2*1024*1024;
const fields={dataUrl:'wallpaper',originalDataUrl:'wallpaperOriginal',thumbnail:'thumbnail'};
const rowFields=['dataUrl','originalDataUrl','thumbnail','crop','name','originalName','createdAt','type','presetOnly'];
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=code=>new ServiceError(code,code);
const validId=id=>typeof id==='string'&&/^custom_[\w-]{1,100}$/.test(id);
const emptySignal=()=>new AbortController().signal;
const library=raw=>readLegacyJson(raw??'{}',{strict:true}).data;

async function checkedImages(id,row,roles,decode,signal){
    signal.throwIfAborted();
    const selected=Object.fromEntries(roles.map(field=>[field,row[field]]));
    const inventory=await inspectLocalImages({portrait:null,theme:null,active:null,
        library:JSON.stringify({[id]:selected})},{decode,signal});
    const expected=roles.map(field=>fields[field]);
    if(expected.some(kind=>inventory.counts[kind].readable!==1))throw fail('rescue-wallpaper-image');
}

async function verify(payload,decode,signal){
    const {id,row}=payload;
    invariant(Object.keys(payload).length===6&&payload.kind==='custom-wallpaper'&&payload.part===1&&payload.parts===1&&
        validId(id)&&typeof payload.created==='string'&&Number.isFinite(Date.parse(payload.created))&&
        new Date(payload.created).toISOString()===payload.created&&object(row)&&row.type==='custom'&&
        Object.keys(row).every(key=>rowFields.includes(key))&&
        ['name','originalName'].every(key=>row[key]===undefined||typeof row[key]==='string'&&row[key].length<=1000)&&
        (row.createdAt===undefined||Number.isSafeInteger(row.createdAt)&&row.createdAt>=0&&row.createdAt<=8.64e15)&&
        (row.presetOnly===undefined||typeof row.presetOnly==='boolean'),'Invalid wallpaper rescue format','rescue-format');
    invariant(Object.hasOwn(row,'dataUrl')&&(!Object.hasOwn(row,'crop')||object(row.crop)&&Object.keys(row.crop).length===4&&
        ['x','y','width','height'].every(key=>Number.isFinite(row.crop[key])&&row.crop[key]>=0)&&
        row.crop.width>0&&row.crop.height>0&&Object.hasOwn(row,'originalDataUrl')),
        'Invalid wallpaper crop','rescue-format');
    await checkedImages(id,row,Object.keys(fields).filter(field=>Object.hasOwn(row,field)),decode,signal);
    return {name:row.name||row.originalName||id,original:!!row.originalDataUrl,thumbnail:!!row.thumbnail};
}

export function createEmergencyWallpaper({crypto,decode,read,add,now=Date.now}){
    const supported=typeof crypto?.subtle?.digest==='function'&&typeof decode==='function';
    const digest=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    function requireSupport(){if(!supported)throw fail('rescue-unavailable')}
    return Object.freeze({supported,
        ...(read?{
            discover:signal=>read(null,signal),
            async download(id,field,signal=emptySignal()){
                requireSupport();
                if(field&&!Object.hasOwn(fields,field))throw fail('rescue-format');
                const row=await read({id,field},signal);
                if(!row||field&&!row[field])throw fail('rescue-empty');
                if(field){
                    await checkedImages(validId(id)?id:'custom_cached',row,[field],decode,signal);
                    const {bytes,mime}=parseImage(row[field]);
                    return {file:new Blob([bytes],{type:mime}),extension:mime.slice(6).replace('jpeg','jpg')};
                }
                const payload={kind:'custom-wallpaper',part:1,parts:1,created:new Date(now()).toISOString(),id,row};
                const summary=await verify(payload,decode,signal);
                const bytes=new TextEncoder().encode(JSON.stringify(payload));
                if(header.length+bytes.length+32>fileLimit)throw fail('rescue-size');
                const signed=new Uint8Array(header.length+bytes.length);signed.set(header);signed.set(bytes,header.length);
                const hash=await digest(signed);signal.throwIfAborted();
                return {file:new Blob([signed,hash],{type:'application/octet-stream'}),extension:'ftrescue',summary};
            },
        }:{}),
        ...(add?{async prepare(file,signal=emptySignal()){
            requireSupport();signal.throwIfAborted();
            if(!Number.isSafeInteger(file?.size)||file.size>fileLimit)throw fail('rescue-size');
            if(file.size<=header.length+32)throw fail('rescue-format');
            const bytes=new Uint8Array(await file.arrayBuffer());signal.throwIfAborted();
            if(bytes.length!==file.size||!header.every((byte,i)=>byte===bytes[i]))throw fail('rescue-format');
            const signed=bytes.subarray(0,-32),hash=await digest(signed);signal.throwIfAborted();
            if(!hash.every((byte,i)=>byte===bytes[bytes.length-32+i]))throw fail('rescue-checksum');
            let payload;
            try{payload=library(new TextDecoder('utf-8',{fatal:true}).decode(signed.subarray(header.length)))}
            catch{throw fail('rescue-format')}
            if(!object(payload))throw fail('rescue-format');
            const summary=await verify(payload,decode,signal),restore=add(payload.row);
            return {summary,restore};
        }}:{}),
    });
}

export function prepareWallpaperCopy({read,write,randomUUID},row){
    const before=read(),rows=library(before);
    invariant(object(rows),'Invalid wallpaper inventory','rescue-conflict');
    const id='custom_'+randomUUID();
    if(Object.hasOwn(rows,id))throw fail('rescue-conflict');
    const {presetOnly,...copy}=row;
    const next=JSON.stringify({...rows,[id]:copy});
    if(next.length>libraryLimit)throw fail('rescue-size');
    return ()=>write(before,next);
}
