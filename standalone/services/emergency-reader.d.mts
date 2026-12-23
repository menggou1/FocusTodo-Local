import type {CoreServices,Entity,EmergencySettingsExport,EmergencyWallpaperSummary} from './core.mjs';
export type WallpaperExport={
    readonly supported:boolean;
    discover(signal:AbortSignal):Promise<{id:string;name:string}[]>;
    download(id:string,field:string,signal:AbortSignal):Promise<{file:Blob;extension:string;summary?:EmergencyWallpaperSummary}>;
};
export function createEmergencyReader(options:{indexedDB:IDBFactory;storage:Storage;databaseName:string;storagePrefix:string;storageVersion:string;crypto:Crypto;decodeImage?:(bytes:Uint8Array<ArrayBuffer>,mime:string,signal:AbortSignal)=>Promise<'readable'|'damaged'|'unclassified'>;now?:()=>number;waitMs?:number}):{
  settings:EmergencySettingsExport;
  appearance:EmergencySettingsExport;
  behavior:EmergencySettingsExport;
  sound:EmergencySettingsExport;
  avatar:EmergencySettingsExport;
  wallpaper:WallpaperExport;
  discover(signal:AbortSignal):Promise<{projects:Entity[];limited:boolean}>;
  list:Pick<CoreServices['emergencyList'],'supported'|'exportList'>;
  focus:Pick<CoreServices['emergencyFocus'],'supported'|'exportRange'>;
};
