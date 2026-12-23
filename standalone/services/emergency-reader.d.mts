import type {CoreServices,Entity,EmergencySettingsExport} from './core.mjs';
export function createEmergencyReader(options:{indexedDB:IDBFactory;storage:Storage;databaseName:string;storagePrefix:string;storageVersion:string;crypto:Crypto;decodeImage?:(bytes:Uint8Array<ArrayBuffer>,mime:string,signal:AbortSignal)=>Promise<'readable'|'damaged'|'unclassified'>;now?:()=>number;waitMs?:number}):{
  settings:EmergencySettingsExport;
  appearance:EmergencySettingsExport;
  behavior:EmergencySettingsExport;
  sound:EmergencySettingsExport;
  avatar:EmergencySettingsExport;
  discover(signal:AbortSignal):Promise<{projects:Entity[];limited:boolean}>;
  list:Pick<CoreServices['emergencyList'],'supported'|'exportList'>;
  focus:Pick<CoreServices['emergencyFocus'],'supported'|'exportRange'>;
};
