import type {Entity,BusinessSnapshot} from '../services/core.mjs';
export function isFocusFence(row:unknown):boolean;
export function isRecycledFocus(row:unknown):row is Entity&{focusTrash:{deletedAt:number}};
export function isGroupedFocus(row:unknown):boolean;
export function readFocusTrashLedger(raw:unknown):unknown;
export function focusTrashReason(row:Entity,values:BusinessSnapshot,ledger:unknown,purge:boolean):string|null;
export type FocusEntitlementReview={id:string;restored:number;forfeited:number};
export function focusEntitlementReview(rows:readonly Entity[],ledger:unknown,purge:boolean):FocusEntitlementReview[];
