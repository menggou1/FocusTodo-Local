import type {CoreServices,Entity,EmergencySettingsExport} from './core.mjs';
export function createEmergencyReader(options:{indexedDB:IDBFactory;storage:Storage;databaseName:string;storagePrefix:string;storageVersion:string;crypto:Crypto;now?:()=>number;waitMs?:number}):{
  settings:EmergencySettingsExport;
  appearance:EmergencySettingsExport;
  behavior:EmergencySettingsExport;
  discover(signal:AbortSignal):Promise<{projects:Entity[];limited:boolean}>;
  list:Pick<CoreServices['emergencyList'],'supported'|'exportList'>;
  focus:Pick<CoreServices['emergencyFocus'],'supported'|'exportRange'>;
};
