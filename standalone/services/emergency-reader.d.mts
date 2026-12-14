import type {CoreServices,Entity} from './core.mjs';
export function createEmergencyReader(options:{indexedDB:IDBFactory;storage:Storage;databaseName:string;storagePrefix:string;storageVersion:string;crypto:Crypto;now?:()=>number;waitMs?:number}):{
  discover(signal:AbortSignal):Promise<{projects:Entity[];limited:boolean}>;
  list:Pick<CoreServices['emergencyList'],'supported'|'exportList'>;
  focus:Pick<CoreServices['emergencyFocus'],'supported'|'exportRange'>;
};
