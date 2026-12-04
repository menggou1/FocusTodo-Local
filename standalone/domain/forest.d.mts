export const forestSceneIds: readonly ['meadow','creek-dusk','wind-carved-yardang','rainforest-valley','misty-cliffs','snowy-foothills'];
export type ForestScene = typeof forestSceneIds[number];
export const defaultForestScene: 'meadow';
export const forestRules:{levels:readonly number[];singleLimit:number;pendingLimit:number;makeupPrice:number;loginBase:number;loginBonusCap:number};
export const day:number;
export function localDay(time:number|Date,offset?:number):string;
export function streak(dates:Set<string>,end:string):number;
export function forestLevel(balance:number):number;
export function flightDuration(distance:number,grams:number):number;
