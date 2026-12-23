import {createRoot} from 'react-dom/client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {DialogTile} from '../features/workspace/Dialog';
import {EmergencyBatchPanel,emergencyExportLabel,emergencyFocusExportLabel} from '../features/workspace/EmergencyListDialog';
import {EmergencySettingsPanel,emergencySettingsExportLabel,emergencyAppearanceExportLabel,emergencyBehaviorExportLabel,emergencyAvatarExportLabel,emergencySoundExportLabel} from '../features/workspace/EmergencySettingsDialog';
import {WallpaperRescueExport,wallpaperExportLabel} from '../features/workspace/EmergencyWallpaperDialog';
import {decodeStoredImage} from '../services/image-decode';
import {createEmergencyReader} from '../services/emergency-reader.mjs';
import {storageClientVersion} from '../services/storage-version.mjs';
import {dataDatabaseName,dataStoragePrefix} from '../services/scoped-storage.mjs';
import {verifyIsolation} from '../services/isolation';
import type {Entity} from '../services/core.mjs';
import '../styles/rescue-startup.css';

declare const __APP_ISOLATED__: boolean;
const boot=window.__prototypeBoot;
const scope=__APP_ISOLATED__?{databaseName:dataDatabaseName,storagePrefix:dataStoragePrefix}:{databaseName:'PomodoroDB6',storagePrefix:''};
const locale=document.documentElement.lang, t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
const url=new URL(location.href);url.searchParams.delete('rescue');
const normalURL=url.href;
function explanation(error:unknown){
  const code=error as {code?:string;versionReason?:string};
  if(code?.code==='rescue-no-library')return t('未发现已受保护的本地资料库。此入口不会新建资料库。','No existing protected data library was found. This entry does not create one.');
  if(code?.versionReason==='newer')return t('资料由更高版本写入。请使用兼容版本，保留站点资料。','Data was written by a newer version. Use a compatible version and keep the site data.');
  if(code?.code==='rescue-busy'||code?.versionReason==='busy')return t('资料维护尚未结束或被占用。请关闭其他标签页并重新检查；不要清除站点资料。','Data maintenance is pending or busy. Close other tabs and check again; do not clear site data.');
  return t('无法核实兼容的受保护资料库，或无法读取。请保留站点资料并使用兼容版本。','A compatible protected data library could not be verified or read. Keep the site data and use a compatible version.');
}
function Rescue(){
  const reader=useRef<ReturnType<typeof createEmergencyReader>|null>(null), job=useRef<AbortController|null>(null);
  const [status,setStatus]=useState<'checking'|'ready'|'stopped'>('checking'),[error,setError]=useState('');
  const [projects,setProjects]=useState<Entity[]>([]),[limited,setLimited]=useState(false),[kind,setKind]=useState<'list'|'focus'|'timer'|'appearance'|'behavior'|'avatar'|'sound'|'wallpaper'|null>(null);
  const choices=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{boot.finishRescue()},[]);
  async function check(){
    job.current?.abort();const controller=new AbortController();job.current=controller;
    setStatus('checking');setError('');setKind(null);setProjects([]);setLimited(false);
    try{
      if(__APP_ISOLATED__)await verifyIsolation(controller.signal,scope);
      else if(!['http:','https:'].includes(location.protocol))throw new Error('HTTP required');
      reader.current=createEmergencyReader({indexedDB,storage:localStorage,...scope,storageVersion:storageClientVersion,crypto,decodeImage:decodeStoredImage});
      const value=await reader.current.discover(controller.signal);
      if(controller.signal.aborted)return;
      setProjects(value.projects);setLimited(value.limited);setStatus('ready');
    }catch(e){if(!controller.signal.aborted){setStatus('stopped');setError(explanation(e))}}
  }
  useEffect(()=>{
    const stop=()=>{job.current?.abort();setKind(null);setStatus('stopped');setError(t('检查已取消。','Check cancelled.'))};
    void check();addEventListener('pagehide',stop);
    return()=>{job.current?.abort();removeEventListener('pagehide',stop)};
  },[]);
  useEffect(()=>{if(kind)document.querySelector<HTMLElement>('.rescue-card .v3-backup-body')?.focus();else choices.current?.focus()},[kind]);
  useEffect(()=>{
    const escape=(event:KeyboardEvent)=>{if(kind&&event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('[role=listbox]')){event.preventDefault();setKind(null)}};
    document.addEventListener('keydown',escape);
    return()=>document.removeEventListener('keydown',escape);
  },[kind]);
  const dataKind=kind==='list'||kind==='focus';
  const settingsSources=reader.current&&{timer:reader.current.settings,appearance:reader.current.appearance,behavior:reader.current.behavior,avatar:reader.current.avatar,sound:reader.current.sound};
  return <main className="rescue-startup" data-testid="startup-rescue">
    {kind==='wallpaper'&&reader.current?<WallpaperRescueExport source={reader.current.wallpaper} locale={locale} close={()=>setKind(null)}/>:
    kind&&kind!=='wallpaper'&&!dataKind&&settingsSources?<EmergencySettingsPanel scope={kind} source={settingsSources[kind]} locale={locale} close={()=>setKind(null)}/>:dataKind&&reader.current?<EmergencyBatchPanel rescue mode="export" kind={kind} projects={projects}
      close={()=>setKind(null)} listAccess={reader.current.list} focusAccess={reader.current.focus}
      locale={locale} text={{cancel:t('取消','Cancel'),close:t('关闭','Close')}}/>:
    <section className="workspace-dialog legacy-backup-dialog v3-backup-dialog rescue-card" aria-labelledby="rescue-heading">
      <header className="legacy-dialog-tile-heading"><DialogTile/><h2 id="rescue-heading">{t('只读应急导出','Read-only emergency export')}</h2></header>
      <div className="rescue-body" data-local-scroll>
        <p>{t('工作区无法启动时，可从这里尝试救出有限批次。不启动工作区、不修改资料、不在此恢复。请在兼容的独立正常资料库中恢复。','If the workspace cannot start, try rescuing bounded batches here. This does not start the workspace, modify data or restore in place. Restore in a separate compatible working library.')}</p>
        <p>{t('只支持现有已通过版本保护的兼容资料库。应急文件不等于完整 V3 安全备份。不要清除站点资料。','Only an existing compatible, version-protected library is supported. Emergency files are not full V3 safety backups. Do not clear site data.')}</p>
        {status==='checking'&&<p role="status">{t('正在只读检查资料库…','Checking the library read-only…')}</p>}
        {status==='ready'&&<><p role="status">{t('已核实兼容的资料库；每次导出都会重新核验。','Compatible library verified; each export checks it again.')}</p>
          {limited&&<p role="alert">{t('清单发现达到上限（扫描500条或100个候选）；只显示已发现的清单。不是全库清单。','List discovery reached its limit (500 scanned or 100 candidates). Only discovered lists are shown; this is not a complete inventory.')}</p>}
          {!projects.length&&<p>{t('未发现符合条件的清单；仍可尝试专注历史、基础计时和基础外观设置。','No eligible lists found; focus history, timer defaults and appearance can still be attempted.')}</p>}
          <div className="rescue-choices">
            <button ref={choices} type="button" disabled={!projects.length} onClick={()=>setKind('list')}>{t(...emergencyExportLabel)}</button>
            <button type="button" onClick={()=>setKind('focus')}>{t(...emergencyFocusExportLabel)}</button>
            <button type="button" onClick={()=>setKind('timer')}>{t(...emergencySettingsExportLabel)}</button>
            <button type="button" onClick={()=>setKind('behavior')}>{t(...emergencyBehaviorExportLabel)}</button>
            <button type="button" onClick={()=>setKind('sound')}>{t(...emergencySoundExportLabel)}</button>
            <button type="button" onClick={()=>setKind('avatar')}>{t(...emergencyAvatarExportLabel)}</button>
            <button type="button" onClick={()=>setKind('wallpaper')}>{t(...wallpaperExportLabel)}</button>
            <button type="button" onClick={()=>setKind('appearance')}>{t(...emergencyAppearanceExportLabel)}</button>
          </div></>}
        {status==='stopped'&&<p role="alert" className="legacy-backup-error">{error}</p>}
      </div>
      <footer className="rescue-footer"><a href={normalURL}>{t('返回正常启动','Return to normal startup')}</a>
        {status==='checking'?<button type="button" onClick={()=>{job.current?.abort();setStatus('stopped');setError(t('检查已取消。','Check cancelled.'))}}>{t('取消','Cancel')}</button>:<button type="button" onClick={()=>void check()}>{t('重新检查','Check again')}</button>}</footer>
    </section>}
  </main>;
}
boot.clientVersion=storageClientVersion;
boot.mark('entry');
createRoot(document.getElementById('prototype-root')!).render(<Rescue/>);
