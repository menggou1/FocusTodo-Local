import {parsePresetLibrary,presetKey,presetRawKeys} from './preset-model.mjs';
import {invariant} from './errors.mjs';

export const presetJournalKey='FocusTodo.presetApplyJournal';
const settings=new Set([...presetRawKeys,presetKey]);
const owns=(record,key)=>Object.hasOwn(record,key);

function readJournal(raw) {
    if (raw===null) return null;
    invariant(raw.length<=400000,'Invalid preset recovery log','preset-recovery');
    const log=JSON.parse(raw);
    const valid=record=>record&&typeof record==='object'&&!Array.isArray(record)&&Object.entries(record).every(([key,value])=>
        settings.has(key)&&(value===null||typeof value==='string'&&value.length<=(key===presetKey?65536:256)));
    invariant(log?.version===1&&valid(log.before)&&valid(log.target)&&
        Object.keys(log.before).length===Object.keys(log.target).length&&Object.keys(log.before).every(key=>owns(log.target,key)),
        'Invalid preset recovery log','preset-recovery');
    for(const values of [log.before,log.target])if(owns(values,presetKey))parsePresetLibrary(values[presetKey]);
    return log;
}

export function createPresetJournal(storage,fault=()=>{},committedRead=key=>storage.getItem(key)) {
    const read=()=>readJournal(storage.getItem(presetJournalKey));
    const put=(key,value)=>value===null?storage.removeItem(key):storage.setItem(key,value);
    async function recover(flush=async()=>{}) {
        const log=read();
        if (!log) return;
        const entries=Object.entries(log.before);
        // Never overwrite a different value written by a non-participating old tab.
        invariant(entries.every(([key,value])=>{
            const actual=storage.getItem(key);
            return actual===value||actual===log.target[key];
        }),'Preset recovery conflicts with another writer','preset-recovery');
        for(const [key,value] of entries)if(storage.getItem(key)!==value)put(key,value);
        await flush();
        storage.removeItem(presetJournalKey);
    }
    async function commit(before,target,flush=async()=>{}) {
        invariant(storage.getItem(presetJournalKey)===null,'Preset recovery is pending','preset-recovery');
        const raw=JSON.stringify({version:1,before,target});
        readJournal(raw);
        storage.setItem(presetJournalKey,raw);
        try {
            for(const [key,value] of Object.entries(target)){
                invariant(storage.getItem(key)===before[key],'Settings changed while applying','preset-stale');
                put(key,value);
                fault('preset-setting-written',{key});
            }
            invariant(Object.entries(target).every(([key,value])=>storage.getItem(key)===value),
                'Settings changed while applying','preset-stale');
            await flush();
            storage.removeItem(presetJournalKey);
        } catch(error) {
            try { await recover(flush); } catch { throw Object.assign(Error('Preset recovery pending'),{code:'preset-recovery'}); }
            throw error;
        }
    }
    return {recover,commit,committedSettings(){
        const before=read()?.before;
        return key=>before&&owns(before,key)?before[key]:committedRead(key);
    }};
}
