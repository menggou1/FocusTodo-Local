import {invariant,snapshotSource} from './errors.mjs';
import {preferenceDefinitions} from './preferences.mjs';
import {activeThemeKey,builtinThemes,parsePresets,presetCategoryFields,presetFieldValid,presetKey,presetLimit,presetName} from './preset-model.mjs';

export function createPresetService({data,storage,settings,journal,themeJournalKey,randomUUID}) {
    const state=snapshotSource(storage.getItem(presetKey));
    const list=()=>parsePresets(storage.getItem(presetKey));
    const checked=()=>invariant(storage.getItem(themeJournalKey)===null,'Theme recovery is pending','preset-recovery');
    const inspect=body=>data.themeStorageOperation(()=>{checked();return body()},{inspect:true});
    function write(body) {
        return data.themeStorageOperation(()=>{
            checked();
            const updated=body(list());
            const raw=JSON.stringify({version:1,items:updated});
            parsePresets(raw);
            storage.setItem(presetKey,raw);
            data.changed('settings');
        });
    }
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
        return {...settings.readCurrent(),theme:!active&&Object.hasOwn(builtinThemes,builtin)?builtin:null};
    }
    return Object.freeze({
        list,subscribe:state.subscribe,getSnapshot:state.getSnapshot,dispose:state.dispose,
        refresh:()=>state.publish(storage.getItem(presetKey)),
        create(name,categories) {
            return write(items=>{
                const values={}, valuesNow=current();
                for(const field of presetCategoryFields(categories))if(presetFieldValid(field,valuesNow[field]))values[field]=valuesNow[field];
                invariant(Object.keys(values).length,'No portable fields selected','preset-content');
                return [...items,{id:freshId(items),name:presetName(name),categories:[...categories],values}];
            });
        },
        rename(id,name,expected) {
            return write(items=>{
                const original=find(items,id);
                invariant(original.name===expected,'Preset changed','preset-stale');
                return items.map(item=>item===original?{...item,name:presetName(name)}:item);
            });
        },
        copy(id,name) {
            return write(items=>[...items,{...find(items,id),id:freshId(items),name:presetName(name)}]);
        },
        remove(id,expected) {
            return write(items=>{
                const original=find(items,id);
                invariant(original.name===expected,'Preset changed','preset-stale');
                return items.filter(item=>item!==original);
            });
        },
        prepareApply(id,categories) {
            return inspect(()=>{
                const preset=find(list(),id), expected=JSON.stringify(preset), valuesNow=current();
                invariant(categories.every(category=>preset.categories.includes(category)),'Preset categories changed','preset-stale');
                const fields=presetCategoryFields(categories).filter(field=>Object.hasOwn(preset.values,field));
                const watch={}, before={}, target={}, changes=[];
                for(const field of fields){
                    const value=preset.values[field];
                    const pair=field==='theme'?{Theme:value,[activeThemeKey]:null}:
                        {[preferenceDefinitions[field][0]]:value===null?null:String(value)};
                    for(const key of Object.keys(pair))watch[key]=storage.getItem(key);
                    if(Object.is(valuesNow[field],value))continue;
                    changes.push(Object.freeze({field,from:valuesNow[field],to:value}));
                    for(const [key,value] of Object.entries(pair)){
                        if(watch[key]!==value){before[key]=watch[key];target[key]=value}
                    }
                }
                let applied=false;
                return Object.freeze({changes:Object.freeze(changes),apply:async()=>{
                    invariant(!applied,'Preview already used','preset-stale');
                    await data.themeStorageOperation(()=>{
                        checked();
                        invariant(!applied&&JSON.stringify(find(list(),id))===expected&&
                            Object.entries(watch).every(([key,value])=>storage.getItem(key)===value),
                            'Preset preview changed','preset-stale');
                        if (Object.keys(target).length) journal.commit(before,target);
                        applied=true;
                        if (changes.length){settings.refresh();data.changed('settings')}
                    },{inspect:true});
                }});
            });
        },
    });
}
