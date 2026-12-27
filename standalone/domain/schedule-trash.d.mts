import type {Entity,BusinessSnapshot} from '../services/core.mjs';
export function isScheduleFence(row:unknown):boolean;
export function isRecycledSchedule(row:unknown):row is Entity&{scheduleTrash:{deletedAt:number}};
export function scheduleRestoreAvailable(row:Entity,values:BusinessSnapshot):boolean;
export function schedulePurgeAvailable(row:unknown):boolean;
