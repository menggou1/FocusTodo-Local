// Source-format validation from official 3.0.0 af2176e.
import {preferenceDefinitions,validatePreferenceValue} from './source-preferences.mjs';
import {readLegacyJson} from './legacy-json-keys.mjs';
import {invariant} from '../errors.mjs';

export const presetKey='FocusTodo.settingPresets';
export const presetLimit=24;
export const presetNameLimit=60;
export const customPresetTheme=id=>typeof id==='string'&&/^custom_[\w-]+$/.test(id);
export const themeLibraryKey='lexible-custom-themes';
export const builtinThemes=Object.freeze({
    Leaf:'leaf',Ocean:'ocean',Trees:'trees',StarrySky:'starrysky',Desert:'desert',Forest:'forest',
    Mountain:'mountain',Beach:'beach',City:'city',Lake:'lake',
});
export const presetFields=Object.freeze({
    timer:Object.freeze(['workInterval','shortBreakInterval','longBreakInterval','longBreakPomodoros',
        'autoWorkEnabled','autoBreakEnabled','banBreakEnabled','isCountdown']),
    sound:Object.freeze(['completeSoundEnabled','workAlarm','breakAlarm','bgMusic','ringtoneVolume','whiteNoiseVolume']),
    appearance:Object.freeze(['isDarkMode','theme']),
});
const alarms=new Set('None Timer AlarmBeep Beeps Bell1 Bell2 BicycleBell Birdcall CarHorn ClownHorn CockCrow Cuckoo DrumCymbalCrash Fanfare Music1 Music2 Music3 PartyHorn Percussion PianoMusic RingTone Satellite SchoolBell ToyNoisemakerHonk Victory Whistle WindChimes WindUp'.split(' ').map(name=>'alm_'+name));
const noises=new Set('Mute Ticking FastTicking WindWithCrickets Classroom Wilderness Stream OceanShore Rain CofficeShop FireBurning Library WindThroughTrees Frogs BrownNoise Metronome'.split(' ').map(name=>'bgm_'+name));
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>record(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

export function presetName(value) {
    invariant(typeof value==='string'&&value.trim()&&value.trim().length<=presetNameLimit&&
        !/[\u0000-\u001f\u007f]/u.test(value),'Invalid preset name','preset-name');
    return value.trim();
}
export function presetCategoryFields(categories) {
    invariant(Array.isArray(categories)&&categories.length&&new Set(categories).size===categories.length&&
        categories.every(key=>Object.hasOwn(presetFields,key)),'Invalid preset categories','preset-content');
    return categories.flatMap(key=>presetFields[key]);
}
export function presetFieldValid(field,value) {
    if (field==='theme') return typeof value==='string'&&(Object.hasOwn(builtinThemes,value)||customPresetTheme(value));
    try {
        if (field==='bgMusic'&&!noises.has(value) || ['workAlarm','breakAlarm'].includes(field)&&!alarms.has(value)) return false;
        validatePreferenceValue(field,value);
        return true;
    } catch { return false; }
}
function validValues(values, allowed) {
    return record(values)&&Object.keys(values).length&&
        Object.entries(values).every(([field,value])=>allowed.has(field)&&presetFieldValid(field,value));
}
const allFields=new Set(Object.values(presetFields).flat());
export function parsePresetLibrary(raw) {
    if (raw===null||raw===undefined) return {version:2,items:[],defaults:null,activeId:''};
    invariant(typeof raw==='string'&&raw.length<=65536,'Invalid preset library','preset-content');
    const parsed=readLegacyJson(raw,{strict:true}).data;
    const legacy=parsed?.version===1&&exact(parsed,['version','items']);
    invariant((legacy||parsed?.version===2&&exact(parsed,['version','items','defaults','activeId']))&&
        Array.isArray(parsed.items)&&parsed.items.length<=presetLimit,'Invalid preset library','preset-content');
    const ids=new Set();
    for(const item of parsed.items){
        invariant(exact(item,['id','name','categories','values'])&&typeof item.id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(item.id)&&
            !ids.has(item.id)&&presetName(item.name)===item.name&&record(item.values)&&Object.keys(item.values).length,
            'Invalid preset item','preset-content');
        const allowed=new Set(presetCategoryFields(item.categories));
        invariant(validValues(item.values,allowed),'Invalid preset settings','preset-content');
        ids.add(item.id);
    }
    if(legacy)return {version:2,items:parsed.items,defaults:null,activeId:''};
    invariant((parsed.activeId===''||parsed.activeId===null||ids.has(parsed.activeId))&&
        (validValues(parsed.defaults,allFields)||parsed.activeId===''&&parsed.defaults===null),
        'Invalid preset identity or default snapshot','preset-content');
    return parsed;
}
export function parsePresets(raw) {
    return parsePresetLibrary(raw).items;
}

export function presetImageOwners(raw){
    const library=parsePresetLibrary(raw),owners=[];
    for(const item of library.items)if(customPresetTheme(item.values.theme))owners.push({id:'item:'+item.id,themeId:item.values.theme});
    if(customPresetTheme(library.defaults?.theme))owners.push({id:'default',themeId:library.defaults.theme});
    return owners;
}

export function validatePresetThemes(raw,themeRaw){
    const owners=presetImageOwners(raw);
    if(!owners.length)return owners;
    const themes=readLegacyJson(themeRaw??'{}',{strict:true}).data;
    invariant(record(themes)&&owners.every(({themeId})=>Object.hasOwn(themes,themeId)&&record(themes[themeId])&&
        typeof themes[themeId].dataUrl==='string'&&/^data:image\//i.test(themes[themeId].dataUrl)),
        'A setting preset references a missing custom wallpaper','preset-content');
    return owners;
}

export const activeThemeKey='lexible-active-custom-theme';
export const presetRawKeys=Object.freeze([
    ...Object.values(presetFields).flat().filter(field=>field!=='theme').map(field=>preferenceDefinitions[field][0]),
    'Theme',activeThemeKey,
]);
