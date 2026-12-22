import type {Entity,BusinessSnapshot} from '../services/core.mjs';
export function isFocusFence(row:unknown):boolean;
export function isRecycledFocus(row:unknown):boolean;
export function readFocusTrashLedger(raw:unknown):unknown;
export function focusTrashReason(row:Entity,values:BusinessSnapshot,ledger:unknown,purge:boolean):string|null;
