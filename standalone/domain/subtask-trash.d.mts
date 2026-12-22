import type {Entity,BusinessSnapshot} from '../services/core.mjs';
export function isRecycledSubtask(row:unknown):boolean;
export function isSubtaskFence(row:unknown):boolean;
export function subtaskTrashAvailability(values:BusinessSnapshot):{canRestore(row:Entity):boolean;canPurge(row:Entity):boolean};
