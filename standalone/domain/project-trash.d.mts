import type {Entity} from '../services/core.mjs';
type RecycledProject=Entity&{projectTrash:{tasks:readonly {id:string;groupId:string}[]}};
export function isRecycledProject(row:unknown):row is RecycledProject;
export function isProjectFence(row:unknown):row is Entity;
