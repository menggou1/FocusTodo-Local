import {invariant,snapshotSource} from './errors.mjs';
import {preferenceDefinitions} from './preferences.mjs';
import {activeThemeKey,builtinThemes,customPresetTheme,themeLibraryKey,parsePresetLibrary,presetCategoryFields,presetFieldValid,presetFields,presetKey,presetLimit,presetName,presetRawKeys,validatePresetThemes} from './preset-model.mjs';

const categories=Object.keys(presetFields);
const reserveName=value=>{
    const name=presetName(value);
    invariant(!['default','默认'].includes(name.toLowerCase()),'Reserved preset name','preset-name');
    return name;
};

export function createPresetService({data,storage,settings,journal,themeJournalKey,randomUUID}) {
    const committed=()=>journal.committedSettings()(presetKey);
    const state=snapshotSource(committed());
    const list=()=>parsePresetLibrary(committed()).items;
    const activeId=()=>parsePresetLibrary(committed()).activeId;
    const checked=()=>invariant(storage.getItem(themeJournalKey)===null,'Theme recovery is pending','preset-recovery');
    const inspect=body=>data.themeStorageOperation(()=>{checked();return body()},{inspect:true});
    async function write(body) {
        await data.themeStorageOperation(()=>{
            checked();
            const library=parsePresetLibrary(storage.getItem(presetKey));
            body(library);
            const raw=encode(library),themeRaw=storage.getItem(themeLibraryKey);
            const owners=validatePresetThemes(raw,themeRaw),retained=new Set(owners.map(row=>row.themeId));
            let themes;
            try{themes=JSON.parse(themeRaw||'{}')}catch{/* Preserve an unrelated malformed legacy library. */}
            if(themes&&typeof themes==='object'&&!Array.isArray(themes)){
                const active=storage.getItem(activeThemeKey);
                let changed=false;
                for(const [id,theme] of Object.entries(themes))if(theme?.presetOnly===true&&!retained.has(id)&&id!==active){delete themes[id];changed=true}
                if(changed)storage.setItem(themeLibraryKey,JSON.stringify(themes));
            }
            storage.setItem(presetKey,raw);
        });
        refresh();data.changed('settings');
    }
    function encode(library) {
        const raw=JSON.stringify(library);
        parsePresetLibrary(raw);
        return raw;
    }
    const refresh=()=>state.publish(committed());
    const find=(items,id)=>{
        const item=items.find(row=>row.id===id);
        invariant(item,'Preset changed','preset-stale');
        return item;
    };
    const freshId=items=>{
        invariant(items.length<presetLimit,'Preset limit reached','preset-limit');
        return randomUUID();
    };
    function current() {
        const active=storage.getItem(activeThemeKey), raw=storage.getItem('Theme')||'Leaf';
        const builtin=raw==='Sea'?'Ocean':raw;
        let theme=!active&&Object.hasOwn(builtinThemes,builtin)?builtin:null;
        const custom=active||raw;
        if(customPresetTheme(custom)){
            try{if(JSON.parse(storage.getItem(themeLibraryKey)||'{}')[custom]?.dataUrl)theme=custom}catch{/* Unknown legacy library. */}
        }
        return {...settings.readCurrent(),theme};
    }
    function capture(selected,valuesNow=current()) {
        const values={};
        for(const field of presetCategoryFields(selected))if(presetFieldValid(field,valuesNow[field]))values[field]=valuesNow[field];
        invariant(Object.keys(values).length,'No portable fields selected','preset-content');
        return values;
    }
    return Object.freeze({
        list,activeId,subscribe:state.subscribe,getSnapshot:state.getSnapshot,dispose:state.dispose,refresh,
        create(name,selected) {
            return write(library=>library.items.push({id:freshId(library.items),name:reserveName(name),categories:[...selected],values:capture(selected)}));
        },
        rename(id,name,expected) {
            return write(library=>{
                const original=find(library.items,id);
                invariant(original.name===expected,'Preset changed','preset-stale');
                original.name=reserveName(name);
            });
        },
        copy(id,name) {
            return write(library=>library.items.push({...find(library.items,id),id:freshId(library.items),name:reserveName(name)}));
        },
        remove(id,expected,expectedActive) {
            return write(library=>{
                const original=find(library.items,id);
                invariant(original.name===expected&&(expectedActive===undefined||library.activeId===expectedActive),
                    'Preset changed','preset-stale');
                library.items=library.items.filter(item=>item!==original);
                if(library.activeId===id)library.activeId=null;
            });
        },
        save(id,expected) {
            return write(library=>{
                const original=find(library.items,id);
                invariant(library.activeId===id&&JSON.stringify(original)===expected,'Preset changed','preset-stale');
                original.values=capture(original.categories);
            });
        },
        prepareApply(id,selected) {
            return inspect(()=>{
                const raw=storage.getItem(presetKey),library=parsePresetLibrary(raw),valuesNow=current();
                const preset=id===''?{categories,values:library.activeId===''?capture(categories,valuesNow):library.defaults}:
                    find(library.items,id);
                invariant(selected.every(category=>preset.categories.includes(category)),'Preset categories changed','preset-stale');
                const fields=presetCategoryFields(selected).filter(field=>Object.hasOwn(preset.values,field));
                validatePresetThemes(raw,storage.getItem(themeLibraryKey));
                const watch=Object.fromEntries([...presetRawKeys,presetKey,themeLibraryKey].map(key=>[key,storage.getItem(key)]));
                const before={},target={},changes=[];
                for(const field of fields){
                    const value=preset.values[field];
                    if(Object.is(valuesNow[field],value))continue;
                    changes.push(Object.freeze({field,from:valuesNow[field],to:value}));
                    const pair=field==='theme'?{Theme:value,[activeThemeKey]:customPresetTheme(value)?value:null}:
                        {[preferenceDefinitions[field][0]]:value===null?null:String(value)};
                    for(const [key,value] of Object.entries(pair)){
                        if(watch[key]!==value){before[key]=watch[key];target[key]=value}
                    }
                }
                if(library.activeId!==id){
                    // While Default is selected, the effective preferences are its snapshot.
                    // Freeze them in the same journal transaction that changes identity.
                    if(library.activeId==='')library.defaults=capture(categories,valuesNow);
                    library.activeId=id;
                    before[presetKey]=raw;
                    target[presetKey]=encode(library);
                }
                let applied=false;
                return Object.freeze({changes:Object.freeze(changes),apply:async()=>{
                    invariant(!applied,'Preview already used','preset-stale');
                    await data.themeStorageOperation(async flush=>{
                        checked();
                        invariant(!applied&&Object.entries(watch).every(([key,value])=>storage.getItem(key)===value),
                            'Preset preview changed','preset-stale');
                        if(Object.keys(target).length)await journal.commit(before,target,flush);
                        applied=true;
                    },{inspect:true});
                    if(Object.keys(target).length){settings.refresh();refresh();data.changed('settings')}
                }});
            });
        },
    });
}
