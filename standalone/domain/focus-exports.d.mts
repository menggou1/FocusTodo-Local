import type {Entity} from '../services/core.mjs';
export type ExportRange = {start:number; end:number};
export type FocusTotals = {seconds:number; equivalents:number; unknownEquivalents:boolean; completed:number};
export type FocusStats = FocusTotals & {days:(ExportRange & FocusTotals)[]};
export function localDateKey(value:number):string;
export function focusExportRange(input:{mode:'year'|'month'|'custom';year:string;month:number;first:string;last:string}):ExportRange|null;
export function focusExportRecords(records:readonly Entity[],tasks:readonly Entity[],range:ExportRange,listId?:string|null):Entity[];
export function focusExportStats(records:readonly Entity[],tasks:readonly Entity[],range:ExportRange,listId?:string|null):FocusStats;
export function focusStatsCsv(stats:FocusStats,zone:string,listName:string):string;
