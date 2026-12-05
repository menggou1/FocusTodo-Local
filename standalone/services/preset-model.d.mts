export type PresetCategory='timer'|'sound'|'appearance';
export type PresetValue=string|number|boolean|null;
export type SettingPreset={id:string;name:string;categories:PresetCategory[];values:Record<string,PresetValue>};
export const presetKey:string;
export const presetLimit:number;
export const presetNameLimit:number;
export const builtinThemes:Readonly<Record<string,string>>;
export const presetFields:Readonly<Record<PresetCategory,readonly string[]>>;
