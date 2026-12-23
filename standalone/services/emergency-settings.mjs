// Narrow FTRESCUE v1 slices: separate whitelisted scalars, not a storage backup.
import {readLegacyJson} from './legacy-json-keys.mjs';
import {preferenceDefinitions,validatePreferenceValue} from './preferences.mjs';
import {immutable,sameValue,ServiceError} from './errors.mjs';
import {inspectLocalImages} from './image-integrity.mjs';
import {presetFields,presetFieldValid} from './preset-model.mjs';

const header=new Uint8Array([70,84,82,69,83,67,85,69,1]);
const scopes=Object.freeze({
    'timer-defaults':Object.freeze(['workInterval','shortBreakInterval','longBreakInterval','longBreakPomodoros']),
    'timer-behavior':Object.freeze(['autoWorkEnabled','autoBreakEnabled','banBreakEnabled','isCountdown']),
    'sound-settings':presetFields.sound,
    // DarkMode already participates in the preset recovery journal. Do not
    // add sidebar width (not journaled), wallpaper IDs or preset references.
    'appearance-display':Object.freeze(['isDarkMode']),
    'profile-avatar':Object.freeze(['portrait']),
});
const excluded=Object.freeze(['other-settings','images-presets-identity','network-consent','locks-versions','timers-business-forest']);
const encoder=new TextEncoder();
const fail=code=>{throw new ServiceError(code,code)};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const key=field=>field==='portrait'?'Portrait':preferenceDefinitions[field][0];
const isBoolean=field=>field==='isDarkMode'||typeof preferenceDefinitions[field][1]==='boolean';
const isSoundName=field=>['workAlarm','breakAlarm','bgMusic'].includes(field);
const isVolume=field=>['ringtoneVolume','whiteNoiseVolume'].includes(field);
function checked(field,value){
    if(field==='portrait'){
        if(typeof value!=='string'||value.length>4*1024*1024-4096||!/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/.test(value))fail('rescue-settings-value');
        return value;
    }
    if(isBoolean(field)&&typeof value!=='boolean')fail('rescue-settings-value');
    if(presetFields.sound.includes(field)&&!presetFieldValid(field,value))fail('rescue-settings-value');
    try{return validatePreferenceValue(field,value)}catch{fail('rescue-settings-value')}
}
function readScalar(field,raw){
    if(raw===null)return null;
    if(field==='portrait')return raw==='img/header-portrait.png'?null:checked(field,raw);
    if(isBoolean(field)){
        if(raw!=='true'&&raw!=='false')fail('rescue-settings-value');
        return checked(field,raw==='true');
    }
    if(isSoundName(field))return checked(field,raw);
    if(isVolume(field)){
        if(typeof raw!=='string'||raw.length>24||String(Number(raw))!==raw)fail('rescue-settings-value');
        return checked(field,Number(raw));
    }
    // Canonical strings only. Never silently coerce dirty storage or synthesize defaults.
    if(typeof raw!=='string'||raw.length>5||!/^\d+$/.test(raw)||String(Number(raw))!==raw)fail('rescue-settings-value');
    return checked(field,Number(raw));
}
function validate(payload,kind,fields,allowedExclusions){
    if(!exact(payload,['kind','part','parts','created','values','missing','excluded'])||payload.kind!==kind||
        payload.part!==1||payload.parts!==1||!sameValue(payload.excluded,allowedExclusions)||!object(payload.values)||
        !Array.isArray(payload.missing)||typeof payload.created!=='string'||!Number.isFinite(Date.parse(payload.created))||
        new Date(payload.created).toISOString()!==payload.created)fail('rescue-format');
    const keys=Object.keys(payload.values);
    if(!keys.length)fail('rescue-empty');
    if(keys.some(field=>!fields.includes(field))||!sameValue(payload.missing,fields.filter(field=>!Object.hasOwn(payload.values,field))))
        fail('rescue-incomplete');
    for(const field of keys)checked(field,payload.values[field]);
    return immutable(payload);
}
const summary=p=>immutable({created:p.created,values:p.values,missing:p.missing});
export function createEmergencySettingsService({crypto,now=Date.now,readSource,protect,storage,journal,decodeImage,onApplied=()=>{},kind='timer-defaults'}){
    if(!Object.hasOwn(scopes,kind))fail('rescue-format');
    const fields=scopes[kind];
    const avatar=kind==='profile-avatar', maxBytes=avatar?4*1024*1024:4096;
    const allowedExclusions=avatar?['other-settings','other-images-presets-identity','network-consent','locks-versions','timers-business-forest']:excluded;
    async function verify(payload,signal=new AbortController().signal){
        if(!avatar)return;
        const inventory=await inspectLocalImages({portrait:payload.values.portrait,library:null,active:null,theme:null},{decode:decodeImage,signal});
        if(inventory.counts.avatar.readable!==1||inventory.references.some(ref=>ref.kind==='avatarOriginal'&&ref.state!=='absent'&&ref.state!=='readable'))fail('rescue-settings-value');
    }
    const supported=typeof crypto?.subtle?.digest==='function';
    const checksum=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const requireSupport=()=>{if(!supported)fail('rescue-unavailable')};
    async function encode(payload,signal){
        const json=encoder.encode(JSON.stringify(payload));
        if(header.length+json.length+32>maxBytes)fail('rescue-size');
        const signed=new Uint8Array(header.length+json.length);signed.set(header);signed.set(json,header.length);
        const digest=await checksum(signed);signal?.throwIfAborted();
        return new Blob([signed,digest],{type:'application/octet-stream'});
    }
    async function decode(file,signal){
        signal?.throwIfAborted();requireSupport();
        if(!Number.isSafeInteger(file?.size)||file.size>maxBytes)fail('rescue-size');
        if(file.size<=header.length+32)fail('rescue-format');
        const bytes=new Uint8Array(await file.arrayBuffer());signal?.throwIfAborted();
        if(bytes.length!==file.size||!header.every((b,i)=>b===bytes[i]))fail('rescue-format');
        const signed=bytes.subarray(0,-32),digest=await checksum(signed);signal?.throwIfAborted();
        if(!digest.every((b,i)=>b===bytes[bytes.length-32+i]))fail('rescue-checksum');
        let payload;try{payload=readLegacyJson(new TextDecoder('utf-8',{fatal:true}).decode(signed.subarray(header.length)),{strict:true}).data}
        catch{fail('rescue-format')}
        const checkedPayload=validate(payload,kind,fields,allowedExclusions);
        await verify(checkedPayload,signal);
        return checkedPayload;
    }
    return Object.freeze({supported,maxBytes,
        ...(readSource?{async exportSettings(signal=new AbortController().signal){
            signal.throwIfAborted();requireSupport();
            const payload=await readSource(signal,get=>{
                const values={},missing=[];
                for(const field of fields){
                    const value=readScalar(field,get(key(field)));
                    if(value===null)missing.push(field);else values[field]=value;
                }
                return validate({kind,part:1,parts:1,created:new Date(now()).toISOString(),values,missing,excluded:allowedExclusions},kind,fields,allowedExclusions);
            });
            await verify(payload,signal);
            signal.throwIfAborted();return {file:await encode(payload,signal),summary:summary(payload)};
        }}:{}),
        ...(protect&&storage&&(journal||avatar)?{async prepare(file,signal){
            const payload=await decode(file,signal);
            return protect(guard=>{
                signal?.throwIfAborted();guard();
                const watch={},changes=[],before={},target={};
                for(const field of fields){
                    if(!Object.hasOwn(payload.values,field))continue;
                    const raw=storage.getItem(key(field)),from=avatar?raw:readScalar(field,raw),to=payload.values[field];
                    watch[key(field)]=raw;changes.push({field,from,to});
                    if(raw!==String(to)){before[key(field)]=raw;target[key(field)]=String(to)}
                }
                let applied=false,applying=false;
                return Object.freeze({summary:summary(payload),changes:immutable(changes),async restore(){
                    if(applied||applying)fail('rescue-conflict');
                    applying=true;
                    try{await protect(async guard=>{
                        guard();
                        if(applied||Object.entries(watch).some(([name,value])=>storage.getItem(name)!==value))fail('rescue-conflict');
                        if(Object.keys(target).length){
                            if(avatar)storage.setItem('Portrait',target.Portrait);
                            else await journal.commit(before,target);
                        }
                    });applied=true; if(Object.keys(target).length)onApplied();}
                    finally{applying=false}
                    return summary(payload);
                }});
            });
        }}:{})
    });
}
