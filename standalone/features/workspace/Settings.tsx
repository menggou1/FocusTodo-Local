import {SettingsPresets, presetLabel} from './SettingsPresets';
import {builtinThemes} from '../../services/preset-model.mjs';
import { ClearImageStage, clearImageStageLabel } from './ClearImageStage';
import { SettingsResults } from './SettingsSearch';
import { LocalDataCheck } from './LocalDataCheck';
import { MigrationStorageCheck, storageHealthLabel } from './MigrationStorageCheck';
import { HistoricalBackupCheck } from './HistoricalBackupCheck';
import {EmergencySettingsDialog,emergencySettingsRestoreLabel,emergencyAppearanceRestoreLabel,emergencyBehaviorRestoreLabel,emergencyAvatarRestoreLabel,emergencySoundRestoreLabel} from './EmergencySettingsDialog';
import {EmergencyWallpaperDialog,wallpaperRestoreLabel} from './EmergencyWallpaperDialog';
import { EmergencyListDialog, emergencyExportLabel, emergencyRestoreLabel, emergencyFocusExportLabel, emergencyFocusRestoreLabel } from './EmergencyListDialog';
import { V3BackupDialog } from './V3BackupDialog';
import { Avatar } from './Avatar';
import { AvatarCrop } from './AvatarCrop';
import { WallpaperCrop } from './WallpaperCrop';
import { confirmInApp } from '../../services/confirmation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WritablePreference, PreferenceState, CoreServices, EncodedBackup, LegacyImportInspection, BackupRecovery } from '../../services/core.mjs';
import { useWorkspace } from './Context';
import { Dialog } from './Dialog';
import { SoundSettings, SettingsSelect } from './SoundSettings';
import { SettingsProjects } from './SettingsProjects';
import { string } from './model';
import { usePreferenceChanges } from './usePreferenceChanges';

const themes=import.meta.glob<string>('../../../public/img/timer-bg-*.jpg',{query:'?url',import:'default',eager:true});
const icons=import.meta.glob<string>('../../../public/img/{setting-*,header-portrait,github,theme-selected}.*',{query:'?url',import:'default',eager:true});
const icon=(name:string)=>icons['../../../public/img/'+name];
export const classicThemes=builtinThemes;
const platformNames = {apple: 'Apple', android: 'Android', windows: 'Windows', mac: 'macOS', chrome: 'Chrome', edge: 'Edge'};
const externalLink = {target: '_blank', rel: 'noopener noreferrer'} as const;
const platformLinks=(zh:boolean):Record<string,string>=>({apple:'https://itunes.apple.com/'+(zh?'CN':'US')+'/app/id966057213?mt=8',android:zh?'https://sj.qq.com/myapp/detail.htm?apkName=com.superelement.pomodoro':'https://play.google.com/store/apps/details?id=com.superelement.pomodoro',windows:'https://www.microsoft.com/store/apps/9N8GPB2TK8GB',mac:'https://itunes.apple.com/'+(zh?'CN':'US')+'/app/id1258530160?mt=12',chrome:'https://chrome.google.com/webstore/detail/ngceodoilcgpmkijopinlkmohnfifjfb',edge:'https://microsoftedge.microsoft.com/addons/detail/ffhiojdfkpecinnmmbhmijmgffknaokd'});
export function themeURL(theme:string) {return themes['../../../public/img/timer-bg-'+(classicThemes[theme==='Sea'?'Ocean':theme]||'leaf')+'.jpg']}
// Cache decoded images, keeping the old painted timer until the next is ready.
const decodedImages=new Map<string,Promise<HTMLImageElement>>();
export function prepareImage(url:string) {
  let pending=decodedImages.get(url);
  if(!pending){const image=new Image();image.src=url;pending=image.decode().then(()=>image);decodedImages.set(url,pending);pending.catch(()=>decodedImages.delete(url))}
  return pending;
}
export function preloadThemes(){for(const url of Object.values(themes))void prepareImage(url).catch(()=>{})}
function download(file:Blob,name:string) {const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
export function Settings({initialTab='pomodoro'}:{initialTab?:string}) {
  const {services,text,run,busy,blocked,report}=useWorkspace(),lt=(value:string)=>services.language.text(value) as string,legacy=services.language.legacyText,t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const {prefs,change}=usePreferenceChanges(),data=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot),permission=useSyncExternalStore(services.notifications.subscribe,services.notifications.getSnapshot);
  const profile=useSyncExternalStore(services.settings.subscribeProfile,services.settings.profile);
  const confirmedSave=useSyncExternalStore(services.backupV3.confirmedSave.subscribe,services.backupV3.confirmedSave.getSnapshot);
  const [tab,setTab]=useState(initialTab),[modal,setModal]=useState<'compat'|'restore'|'reset'|null>(null),[version,setVersion]=useState(0),[file,setFile]=useState<File|null>(null),[countdown,setCountdown]=useState(5),[name,setName]=useState(profile.name),[prepared,setPrepared]=useState<Awaited<ReturnType<CoreServices['backup']['prepareCompatibilityExport']>>|null>(null),[inspection,setInspection]=useState<LegacyImportInspection|null>(null),[backupStatus,setBackupStatus]=useState(''),[backupError,setBackupError]=useState(''),[avatarFile,setAvatarFile]=useState<File|null>(null),[notice,setNotice]=useState('');
  const [clearingStage,setClearingStage]=useState(false);
  const [draft,setDraft]=useState(''),[query,setQuery]=useState('');
  const composing=useRef(false);
  function openTab(key:string){importGeneration.current++;composing.current=false;setDraft('');setQuery('');setTab(key);content.current?.scrollTo(0,0)}
  const content=useRef<HTMLDivElement>(null),themeRequest=useRef(0);
  const selectTheme=async(id:string,url:string)=>{const request=++themeRequest.current,current=services.themes.read();if((current.active||current.theme||'Leaf')===id)return;try{await prepareImage(url);if(request!==themeRequest.current||!mounted.current)return;if(classicThemes[id])await services.wallpaper.classic(id);else await services.wallpaper.select(id)}catch(error){report(error)}};
  useLayoutEffect(()=>{content.current?.scrollTo(0,0)},[tab]);
  const wallpaper=useSyncExternalStore(services.wallpaper.subscribe,services.wallpaper.getSnapshot),bingLoading=wallpaper.loading,bingRequest=useRef(false),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
  const library=tab==='appearance'?services.wallpaper.read():{},selectedTheme=tab==='appearance'?(services.themes.read().active||services.themes.read().theme||'Leaf'):'Leaf';
  const loadBing=async()=>{
    if(!prefs.externalNetwork){setNotice(lt('请打开外部联网'));return}
    if(bingRequest.current)return;themeRequest.current++;const cached=services.wallpaper.read().__bing_daily__?.dataUrl;bingRequest.current=true;setNotice('');
    try{const pending=services.wallpaper.bing();setVersion(v=>v+1);await pending}
    catch(error){const failure=error as {code?:string;recoveryRequired?:boolean};if(failure.recoveryRequired||['disposed','incompatible-client'].includes(failure.code||''))report(error);else if(failure.code!=='cancelled'&&mounted.current&&!cached){setNotice(lt('获取 Bing 每日壁纸失败。')+((error as Error).message||''))}}
    finally{bingRequest.current=false;if(mounted.current)setVersion(v=>v+1)}
  };
  const [wallpaperFile,setWallpaperFile]=useState<File|null>(null);
  const avatarInput=useRef<HTMLInputElement>(null),wallpaperInput=useRef<HTMLInputElement>(null),importInput=useRef<HTMLInputElement>(null);
  void version;
  useEffect(()=>{const refresh=()=>{services.notifications.refresh()};window.addEventListener('focus',refresh);refresh();return()=>window.removeEventListener('focus',refresh)},[services]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),3000);return()=>clearTimeout(timer)},[notice]);
  useEffect(()=>{if(modal!=='reset')return;setCountdown(5);const timer=setInterval(()=>setCountdown(n=>Math.max(0,n-1)),1000);return()=>clearInterval(timer)},[modal]);
  useEffect(()=>{
    if(modal!=='compat')return;
    let active=true;
    setPrepared(null);
    void services.backup.prepareCompatibilityExport().then(result=>{if(active)setPrepared(result)},()=>{
      if(active)setBackupError(services.language.locale.startsWith('zh')
        ?'无法准备兼容备份。请先完成数据维护或刷新后重试。'
        :'Could not prepare the compatibility backup. Finish any data maintenance or reload and try again.');
    });
    return()=>{active=false};
  },[modal,services]);
  useEffect(()=>{if(modal!=='restore'||!file)return;let active=true;setInspection(null);setBackupError('');setBackupStatus(lt('正在识别、解压和校验文件…'));void services.backup.inspectImport(file).then(result=>{if(active){setInspection(result);setBackupStatus('')}},error=>{if(active){setBackupStatus('');setBackupError(lt('导入失败：')+(error as Error).message+lt('。当前数据未被覆盖。'))}});return()=>{active=false}},[modal,file,services]);
  const labels:Record<string,string>={account:legacy('usr_acct'),data:t('数据管理','Data management'),general:legacy('gen'),pomodoro:legacy('pomo'),projects:legacy('gen_project_management'),appearance:legacy('apr'),presets:t(...presetLabel),about:legacy('abt')};
  const navIcons:Record<string,string>={account:'account',data:'general',general:'general',pomodoro:'pomo',projects:'projects',appearance:'theme',about:'about'};
  const toggle=(key:WritablePreference,label:string)=><label className="domain-setting" key={key}><span>{label}</span><input className="legacy-switch" type="checkbox" checked={!!prefs[key]} disabled={busy||blocked} onChange={e=>{void change(key,e.target.checked as never)}}/></label>;
  const minuteOptions=useMemo(()=>Array.from({length:480},(_,i)=><option key={i+1} value={i+1} data-search-value={(i+1)*60}>{legacy('pomo_min',i+1)}</option>),[legacy,services.language.locale]);
  const duration=(key:'workInterval'|'shortBreakInterval'|'longBreakInterval',label:string,accessible:string)=><div className="domain-setting" key={key}><span>{label}</span><SettingsSelect aria-label={accessible} value={prefs[key]/60} disabled={busy||blocked} onChange={e=>{void change(key,Math.round(Number(e.target.value)*60))}}>{minuteOptions}{!Number.isInteger(prefs[key]/60)&&<option value={prefs[key]/60}>{legacy('pomo_min',prefs[key]/60)}</option>}</SettingsSelect></div>;
  const openBackup=(kind:'compat'|'restore'|'reset')=>{setBackupStatus('');setBackupError('');if(kind==='restore'){importInput.current?.click();return}setPrepared(null);if(kind==='reset')setCountdown(5);setModal(kind);setFile(null)};
  useEffect(()=>setName(profile.name),[profile.name]);
  const saveName=async()=>{if(name===profile.name)return;if(await run(()=>services.settings.saveProfile('name',name)))return;setName(profile.name)};
  const [checking,setChecking]=useState(false);
  const [checkingBackup,setCheckingBackup]=useState(false);
  const [emergencySettings,setEmergencySettings]=useState<'timer'|'appearance'|'behavior'|'avatar'|'sound'|null>(null);
  const [wallpaperRescue,setWallpaperRescue]=useState(false);
  const [emergency,setEmergency]=useState<'export'|'restore'|null>(null),[emergencyFocus,setEmergencyFocus]=useState<'export'|'restore'|null>(null);
  const [v3Backup,setV3Backup]=useState<'export'|'inspect'|null>(null);
  const [checkingStorage,setCheckingStorage]=useState(false);
  const [dataMenu,setDataMenu]=useState<'export'|'rescue'|null>(null);
  const [v3File,setV3File]=useState<File>();
  const [importError,setImportError]=useState('');
  const importGeneration=useRef(0);
  const chooseImport=async(picked:File)=>{
    const generation=++importGeneration.current;
    setImportError('');
    try {
      const header=new Uint8Array(await picked.slice(0,8).arrayBuffer());
      if(generation!==importGeneration.current||!mounted.current)return;
      if(new TextDecoder().decode(header)==='FTBACKUP'){
        setV3File(picked);
        setV3Backup('inspect');
      }else{
        setFile(picked);
        setInspection(null);
        setModal('restore');
      }
    }catch{
      if(generation===importGeneration.current&&mounted.current)setImportError(t('无法读取所选文件。','Could not read the selected file.'));
    }
  };
  const menus={
    export:{title:t('选择导出格式','Choose export format'),items:[
      {label:t('下载完整 V3 备份','Download full V3 backup'),action:()=>setV3Backup('export')},
      {label:t('导出旧版兼容备份（V2，有损）','Export legacy compatibility backup (V2, lossy)'),action:()=>openBackup('compat'),testId:'backup-v2-compat'}]},
    rescue:{title:t('应急数据救援','Emergency data rescue'),items:[
      {label:t(...emergencyExportLabel),action:()=>setEmergency('export')},
      {label:t(...emergencyRestoreLabel),action:()=>setEmergency('restore')},
      {label:t(...emergencyFocusExportLabel),action:()=>setEmergencyFocus('export')},
      {label:t(...emergencyFocusRestoreLabel),action:()=>setEmergencyFocus('restore')},
      {label:t(...emergencySettingsRestoreLabel),action:()=>setEmergencySettings('timer')},
      {label:t(...emergencyBehaviorRestoreLabel),action:()=>setEmergencySettings('behavior')},
      {label:t(...emergencySoundRestoreLabel),action:()=>setEmergencySettings('sound')},
      {label:t(...emergencyAvatarRestoreLabel),action:()=>setEmergencySettings('avatar')},
      {label:t(...wallpaperRestoreLabel),action:()=>setWallpaperRescue(true)},
      {label:t(...emergencyAppearanceRestoreLabel),action:()=>setEmergencySettings('appearance')}]}
  } satisfies Record<string,{title:string;items:{label:string;action():void;testId?:string}[]}>;
  return <section data-testid="settings-page" className="domain-settings legacy-settings" data-tab={tab}><nav aria-label={text.settings}><input type="search" className="settings-page-search" value={draft}
    aria-label={t('搜索设置','Search settings')} placeholder={t('搜索设置','Search settings')}
    onCompositionStart={()=>{composing.current=true}}
    onCompositionEnd={e=>{composing.current=false;setDraft(e.currentTarget.value);setQuery(e.currentTarget.value)}}
    onChange={e=>{setDraft(e.target.value);if(!composing.current)setQuery(e.target.value)}}/>{Object.entries(labels).map(([key,label])=><button key={key} data-settings-tab={key} aria-label={key==='account'?t('账号资料','Profile'):key==='projects'?text.manageLists:label} aria-current={!query.trim()&&tab===key?'page':undefined} onClick={()=>openTab(key)}>{key==='presets'?<svg className="preset-settings-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 6h14M5 12h14M5 18h14"/><path fill="var(--workspace-panel)" d="M8 4h3v4H8zM14 10h3v4h-3zM9 16h3v4H9z"/></svg>:<img draggable={false} src={icon('setting-'+navIcons[key]+'.png')} alt=""/>}<span>{label}</span></button>)}</nav><div ref={content} className="domain-card legacy-settings-content">
    {query.trim()?<SettingsResults query={query} chinese={services.language.locale.startsWith('zh')} open={openTab}/>:<>
    {tab==='general'&&<>
      <h2 className="workspace-sr">{labels.general}</h2>
      <div className="domain-setting"><span>{text.language}</span><SettingsSelect searchable={false} selectedMark data-testid="prototype-language" aria-label={text.language} value={prefs.language} disabled={busy||blocked} onChange={e=>{void change('language',e.target.value as PreferenceState['language'])}}><option value="auto">{text.auto}</option><option value="zh-CN">简体中文</option><option value="en">English</option></SettingsSelect></div>
      {toggle('newTaskOnTop',legacy('gen_new_task_on_top'))}
      <hr/>
      <h3 className="legacy-settings-category">{lt('通知')}</h3>
      <div className="domain-setting">
        <span>{lt('桌面通知')}</span>
        <button className="legacy-notification-action" disabled={busy||blocked||permission==='unavailable'||permission==='denied'} aria-describedby="desktop-notification-status" onClick={()=>{void run(async()=>{if(permission==='granted')services.notifications.show(lt('通知测试'),lt('专注完成时将在此显示通知。'));else await services.notifications.requestPermission()})}}>{lt(permission==='granted'?'发送测试通知':'允许通知')}</button>
        <span id="desktop-notification-status" className="workspace-sr" role="status">{lt(permission==='granted'?'通知已允许':permission==='denied'?'通知已被阻止，请在浏览器站点设置中修改。':permission==='unavailable'?'当前浏览器不支持桌面通知。':'通知未授权')}</span>
      </div>
      <hr/>
      <h3 className="legacy-settings-category">{legacy('gen_feature')}</h3>
      {toggle('forestEnabled',legacy('frt'))}{toggle('externalNetwork',lt('外部联网（实验性）'))}
    </>}
    {tab==='pomodoro'&&<><h2 className="workspace-sr">{labels.pomodoro}</h2>{duration('workInterval',legacy('pomo_len'),text.interval)}{duration('shortBreakInterval',legacy('pomo_break_short'),t('短休息（分钟）','Short break (minutes)'))}{duration('longBreakInterval',legacy('pomo_break_long'),t('长休息（分钟）','Long break (minutes)'))}<div className="domain-setting"><span>{legacy('pomo_break_num')}</span><SettingsSelect aria-label={t('长休息间隔番茄数','Pomodoros before long break')} value={prefs.longBreakPomodoros} onChange={e=>{void change('longBreakPomodoros',Number(e.target.value))}}>{[...new Set([...Array.from({length:90},(_,i)=>i+1),prefs.longBreakPomodoros])].map(n=><option key={n} value={n}>{legacy('pomo_unit').replace('{0}',String(n))}</option>)}</SettingsSelect></div><hr/>{toggle('autoWorkEnabled',legacy('pomo_auto_start'))}{toggle('autoBreakEnabled',legacy('pomo_auto_break'))}{toggle('banBreakEnabled',legacy('pomo_ban_break'))}<hr/><SoundSettings inline/></>}
    {tab==='presets'&&<SettingsPresets/>}
    {tab==='appearance'&&<><h2 className="workspace-sr">{labels.appearance}</h2><div className="domain-setting"><span>{legacy('apr_dark_mode')}</span><SettingsSelect data-testid="prototype-theme" aria-label={text.theme} value={prefs.isDarkMode===null?'auto':prefs.isDarkMode?'dark':'light'} disabled={busy||blocked} onChange={e=>{void change('isDarkMode',e.target.value==='auto'?null:e.target.value==='dark')}}><option value="light">{text.light}</option><option value="dark">{text.dark}</option><option value="auto">{legacy('apr_sys')}</option></SettingsSelect></div><hr/><h3 className="legacy-theme-title">{legacy('apr_theme')}</h3><div className="domain-theme-grid">{Object.entries(classicThemes).map(([key,name])=><button key={key} className="legacy-theme" title={key} aria-label={key} disabled={busy||blocked} aria-pressed={(selectedTheme==='Sea'?'Ocean':selectedTheme)===key} onClick={()=>{void selectTheme(key,themeURL(key))}}><span><img draggable={false} src={themes['../../../public/img/timer-bg-'+name+'-shortcut.jpg']} alt=""/></span>{(selectedTheme==='Sea'?'Ocean':selectedTheme)===key&&<img className="legacy-theme-selected" src={icon('theme-selected.png')} alt=""/>}</button>)}
      <button className="legacy-theme legacy-bing" aria-label={t('Bing 每日','Bing daily')} aria-pressed={selectedTheme==='__bing_daily__'} aria-busy={bingLoading} disabled={busy||blocked} onClick={()=>void loadBing()}><span><img src={string(library.__bing_daily__?.thumbnail)||icon('setting-theme.png')} alt=""/></span><small>{bingLoading?lt('下载中...'):t('Bing 每日','Bing daily')}</small>{selectedTheme==='__bing_daily__'&&<img className="legacy-theme-selected" src={icon('theme-selected.png')} alt=""/>}</button><button className="legacy-theme legacy-upload" disabled={busy||blocked} onClick={()=>wallpaperInput.current?.click()}><span><span className="legacy-upload-placeholder"><b aria-hidden="true">📁</b>{lt('本地上传')}</span></span></button>
      {Object.entries(library).filter(([id,row])=>id!=='__bing_daily__'&&row.type!=='bing'&&(row.presetOnly!==true||id===selectedTheme)).sort(([,a],[,b])=>Number(a.createdAt||0)-Number(b.createdAt||0)).map(([id,row])=>{const name=string(row.originalName||row.name)||lt('自定义');return <div className="legacy-custom-theme" key={id}><button className="legacy-theme" aria-label={name} title={name} aria-pressed={selectedTheme===id} disabled={busy||blocked} onClick={()=>{void selectTheme(id,string(row.dataUrl))}}><span><img src={string(row.thumbnail||row.dataUrl)} alt=""/></span><small>{name.length>10?name.slice(0,8)+'...':name}</small>{selectedTheme===id&&<img className="legacy-theme-selected" src={icon('theme-selected.png')} alt=""/>}</button><button className="legacy-theme-remove" disabled={busy||blocked} title={lt('删除此主题')} aria-label={text.remove+': '+name} onClick={async()=>{if(await confirmInApp(lt('删除此主题'),lt('确定要删除此自定义主题吗？')))void run(async()=>{await services.wallpaper.remove(id);setVersion(v=>v+1)})}}>×</button></div>})}
      </div><input ref={wallpaperInput} type="file" hidden accept="image/*" disabled={busy||blocked} aria-label={t('上传图片','Upload image')} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)setWallpaperFile(file)}}/></>}
    {tab==='projects'&&<><h2 className="workspace-sr">{labels.projects}</h2><SettingsProjects projects={data.projects}/></>}
    {tab==='account'&&<><h2 className="workspace-sr">{t('账号资料','Profile')}</h2><div className="legacy-account-row"><span>{legacy('usr_portrait')}</span><div><Avatar className="domain-avatar" src={profile.avatar} alt=""/>
    <button type="button" disabled={busy||blocked} onClick={()=>avatarInput.current?.click()}>{legacy('usr_upload')}</button>
    <input ref={avatarInput} type="file" hidden accept="image/png,image/jpeg,image/gif" aria-label={legacy('usr_portrait')} disabled={busy||blocked} onChange={event=>{
      const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)setAvatarFile(file);
    }}/></div></div><label className="legacy-account-row"><span>{legacy('usr_username')}</span><input aria-label={text.name} required maxLength={50} value={name} onChange={e=>setName(e.target.value)} onBlur={()=>{void saveName()}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}}}/></label></>}
    {tab==='data'&&<><h2 className="workspace-sr">{labels.data}</h2>
      <h3 className="legacy-settings-category">{t('备份与恢复','Backup and restore')}</h3>
      <div className="legacy-account-row"><span>V1 JSON · V2 Gzip · V3</span><button type="button" onClick={()=>openBackup('restore')} disabled={busy||blocked}>{t('导入数据','Import data')}</button></div>
      <div className="legacy-account-row"><span>{t('完整或兼容备份','Full or compatibility backup')}</span><button type="button" data-testid="data-export-menu" onClick={()=>setDataMenu('export')}>{t('导出数据','Export data')}</button></div>
      <div className="legacy-account-row"><span>{t('只读备份检查','Read-only backup checks')}</span><div className="legacy-account-actions"><button type="button" onClick={()=>setCheckingBackup(true)}>{t('检查历史备份','Check historical backup')}</button><button type="button" onClick={()=>setV3Backup('inspect')}>{t('检查 V3 备份','Inspect V3 backup')}</button></div></div>
      {importError&&<p role="alert">{importError}</p>}
      <small role="status" className="legacy-backup-save-status">{t('最近确认保存','Last confirmed save')} · {
        confirmedSave===undefined?t('正在读取…','Reading…'):confirmedSave==='unavailable'?t('无法读取','Unavailable'):
        confirmedSave===null?t('还没有确认记录','No confirmation yet'):
        <>V{confirmedSave.version} · <time dateTime={new Date(confirmedSave.confirmedAt).toISOString()}>{new Intl.DateTimeFormat(services.language.locale,{dateStyle:'medium',timeStyle:'short'}).format(confirmedSave.confirmedAt)}</time></>
      }</small>
      <hr/><h3 className="legacy-settings-category">{t('存储健康','Storage health')}</h3>
      <div className="legacy-account-row"><span>{t('业务数据','Business data')}</span><button type="button" onClick={()=>setChecking(true)}>{t('数据检查','Data check')}</button></div>
      <div className="legacy-account-row"><span>{t('图片资源与空间','Images and storage')}</span><div className="legacy-account-actions"><button type="button" onClick={()=>setCheckingStorage(true)}>{t(...storageHealthLabel)}</button><button type="button" onClick={()=>setClearingStage(true)}>{t(...clearImageStageLabel)}</button></div></div>
      <hr/><h3 className="legacy-settings-category">{menus.rescue.title}</h3>
      <div className="legacy-account-row"><span>{t('按数据类别救援','Rescue by data category')}</span><button type="button" data-testid="data-rescue-menu" onClick={()=>setDataMenu('rescue')}>{t('选择操作','Choose action')}</button></div>
      <hr/><h3 className="legacy-settings-category">{t('危险操作','Danger zone')}</h3>
      <div className="legacy-account-row"><span>{t('删除全部数据','Delete all data')}</span><button type="button" className="danger" onClick={()=>openBackup('reset')} disabled={busy||blocked}>{t('删除数据','Delete data')}</button></div>
    </>}
    {tab==='about'&&<section className="legacy-about" aria-label={labels.about}>
      <div className="legacy-account-row">
        <span>{t('版本','Version')}</span>
        <span data-selectable>{services.release.metadata.version} · {services.release.metadata.date}</span>
      </div>
      <div className="legacy-account-row">
        <span>{t('本地版作者','Local edition by')}</span>
        <div>
          <span>{services.release.metadata.author}</span>
          <a className="about-icon-link" href="https://github.com/menggou1/FocusTodo-Local" {...externalLink} aria-label={t('GitHub 项目仓库','GitHub project repository')}>
            <img className="about-github-icon" src={icon('github.svg')} width="24" height="24" alt="" draggable={false}/>
          </a>
        </div>
      </div>
      <div className="legacy-account-row">
        <span>{t('来源项目','Source project')}</span>
        <a href="https://github.com/lamngockhuong/focustodo" {...externalLink}>FocusTodo {services.release.metadata.sourceVersion} · Lâm Ngọc Khương</a>
      </div>
      <div className="legacy-account-row">
        <span>{t('许可与版权','Licenses and credits')}</span>
        <div>
          <a href="https://github.com/menggou1/FocusTodo-Local/blob/main/LICENSE" {...externalLink}>MIT</a>
          <a href="https://github.com/menggou1/FocusTodo-Local/blob/main/THIRD-PARTY-NOTICES.txt" {...externalLink}>{t('第三方声明','Third-party notices')}</a>
        </div>
      </div>
      <div className="legacy-account-row">
        <span>{t('本地数据','Local data')}</span>
        <p className="legacy-about-note">{t('任务、专注记录和设置保存在当前浏览器中。本地启动后可离线使用，默认关闭外部联网。','Tasks, focus records, and settings are stored in this browser. The local app works offline, with external networking off by default.')}</p>
      </div>
      <div className="legacy-account-row">
        <span>{t('下载官方版本','Download the official version')}</span>
        <div className="legacy-platforms">
          {Object.entries(platformLinks(services.language.locale.startsWith('zh'))).map(([platform,href])=>{
            const name = platformNames[platform as keyof typeof platformNames];
            return <a className="about-icon-link" key={platform} href={href} {...externalLink} aria-label={t(name+' 官方版本下载','Official '+name+' download')}>
              <img draggable={false} src={icon('setting-logo-'+platform+'.png')} alt=""/>
            </a>;
          })}
        </div>
      </div>
      <div className="legacy-account-row">
        <span>{t('官方网站','Official Website')}</span>
        <a data-selectable href="https://www.focustodo.cn/" {...externalLink}>www.focustodo.cn</a>
      </div>
      <div className="legacy-account-row">
        <span>{t('支持正版','Support the official app')}</span>
        <p className="legacy-about-note">{t('本地版基于原项目开发。感谢原作者的工作，欢迎通过官方渠道支持正版 Focus To-Do。','This local edition is based on the original project. We thank its creators and encourage you to support Focus To-Do through its official channels.')}</p>
      </div>
    </section>}
    </>}
  </div>
  {notice&&<div className="legacy-settings-notice" role="status">{notice}</div>}
  <input ref={importInput} type="file" hidden aria-label={lt('导入数据')} onChange={e=>{const picked=e.target.files?.[0];if(picked)void chooseImport(picked);e.target.value=''}}/>
  {tab==='account'&&avatarFile&&<AvatarCrop file={avatarFile} close={()=>setAvatarFile(null)}/>}
  {tab==='appearance'&&wallpaperFile&&<WallpaperCrop file={wallpaperFile} close={()=>setWallpaperFile(null)}/>}
  {checking&&<LocalDataCheck close={()=>setChecking(false)}/>}
  {clearingStage&&<ClearImageStage close={()=>setClearingStage(false)}/>}
  {checkingStorage&&<MigrationStorageCheck close={()=>setCheckingStorage(false)} openClearStage={()=>{setCheckingStorage(false);setClearingStage(true)}} openBackup={()=>{setCheckingStorage(false);setV3Backup('export')}}/>}
  {dataMenu&&<Dialog title={menus[dataMenu].title} close={()=>setDataMenu(null)} className="legacy-backup-dialog">{dismiss=><form onSubmit={event=>event.preventDefault()}><div className="v3-backup-scroll"><div className="data-management-choices" data-local-scroll>{menus[dataMenu].items.map(item=><button key={item.label} type="button" data-testid={'testId' in item?item.testId:undefined} onClick={()=>{setDataMenu(null);item.action()}}>{item.label}</button>)}</div></div><footer><button type="button" onClick={dismiss}>{text.cancel}</button></footer></form>}</Dialog>}
  {v3Backup&&<V3BackupDialog mode={v3Backup} initialFile={v3File} close={()=>{setV3Backup(null);setV3File(undefined)}} onRestored={()=>{setVersion(v=>v+1);setAvatarFile(null);setName(services.settings.profile().name)}}/>}
  {checkingBackup&&<HistoricalBackupCheck close={()=>setCheckingBackup(false)}/>}
  {emergency&&<EmergencyListDialog mode={emergency} projects={data.projects} close={()=>setEmergency(null)}/>}
  {emergencySettings&&<EmergencySettingsDialog scope={emergencySettings} close={()=>setEmergencySettings(null)}/>}
  {wallpaperRescue&&<EmergencyWallpaperDialog close={()=>setWallpaperRescue(false)}/>}
  {emergencyFocus&&<EmergencyListDialog kind="focus" mode={emergencyFocus} projects={data.projects} close={()=>setEmergencyFocus(null)}/>}
  {modal&&<Dialog appTile={modal==='reset'} className={'legacy-backup-dialog legacy-backup-'+(modal==='compat'?'export':modal)} title={modal==='compat'?t('导出旧版兼容备份（V2，有损）','Export legacy compatibility backup (V2, lossy)'):modal==='restore'?lt('导入数据备份'):t('重置应用数据','Reset app data')} close={()=>setModal(null)}>{dismiss=>{
  const scrollable=modal==='restore'||modal==='compat';
  const form=<form tabIndex={scrollable?0:undefined} data-local-scroll={scrollable||undefined}
    onKeyDown={scrollable?event=>{
      if(event.target!==event.currentTarget||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      if(event.key!=='Home'&&event.key!=='End')return;
      event.preventDefault();
      const form=event.currentTarget;
      form.scrollTo({top:event.key==='Home'?0:form.scrollHeight-form.clientHeight,behavior:'instant'});
    }:undefined} onSubmit={async e=>{e.preventDefault();setBackupError('');if(await run(async()=>{
    if(modal==='compat'&&prepared){
      const filename='FocusTodo-compat-2.2.1-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
      download(prepared.file,filename);
      setBackupStatus(t('已发起下载。请在浏览器下载列表确认文件已保存。','Download started. Check your browser downloads to confirm the file was saved.'));
    }
    else if(modal==='restore'&&file&&inspection){
      try { await services.backup.restoreImport(file,(written,total)=>setBackupStatus(t(
        `正在写入记录 ${written}/${total}，完成前请保持页面开启。`,
        `Writing records ${written}/${total}. Keep this page open until restore finishes.`,
      ))) }
      catch(error) {
        const code=(error as {code?:string}).code;
        if(code==='v3-size'||code==='v3-chunks')
          setBackupError(code==='v3-size'?t('当前数据的完整安全备份超过 32 MiB 限制，未覆盖任何数据。','The current data exceeds the 32 MiB full safety backup limit. No data was replaced.'):
            t('当前数据的完整安全备份超过区块数量限制，未覆盖任何数据。','The current data exceeds the full safety backup block limit. No data was replaced.'));
        else if(code==='backup-setting-conflict')
          setBackupError(t('旧备份中的未知设置与本地冲突，当前数据已保留。','An unrecognized legacy setting conflicts with local data. Current data was kept.'));
        else if(code==='v3-content'&&(error as {restorePhase?:string}).restorePhase==='safety-backup')
          setBackupError(t('当前数据未通过完整安全备份校验，未覆盖任何数据。','The current data failed full safety backup validation. No data was replaced.'));
        throw error;
      } finally { setBackupStatus('') }
    }
    else if(modal==='reset'){
      try { await services.backup.reset() }
      catch(error) {
        const code=(error as {code?:string}).code;
        if(code==='v3-size'||code==='v3-chunks')
          setBackupError(code==='v3-size'?t('当前数据的完整安全备份超过 32 MiB 限制，未删除任何数据。','The current data exceeds the 32 MiB full safety backup limit. No data was deleted.'):
            t('当前数据的完整安全备份超过区块数量限制，未删除任何数据。','The current data exceeds the full safety backup block limit. No data was deleted.'));
        else if(code==='v3-content'&&(error as {restorePhase?:string}).restorePhase==='safety-backup')
          setBackupError(t('当前数据未通过完整安全备份校验，未删除任何数据。','The current data failed full safety backup validation. No data was deleted.'));
        else if(code!=='cancelled')setBackupError(t('删除操作未完成。请检查备份和下载后重试。','Deletion did not complete. Check the backup and browser downloads before retrying.'));
        throw error;
      }
    }
  })&&modal!=='compat') {dismiss();setVersion(v=>v+1);setAvatarFile(null);setName(services.settings.profile().name)}}}>
    {modal==='compat'?<>
      <p><strong>{t('已验证的目标版本：2.2.1','Verified target: 2.2.1')}</strong></p>
      <p>{t('这是未加密、有损的 V2 JSON。建议另存完整的 V3 备份。请在独立的 2.2.1 环境导入。','This unencrypted V2 JSON loses data. Keep a full V3 backup and import this file in a separate 2.2.1 environment.')}</p>
      <p>{t('保留可用的清单、文件夹、标签、任务、子任务、日程、专注历史、常用设置、头像与自定义背景成图和缩略图。','Keeps compatible lists, folders, tags, tasks, subtasks, schedules, focus history, common settings, avatars, and custom wallpaper renderings and thumbnails.')}</p>
      <p>{t('不带走阳光账本、奖章、签到、商店、森林背景与阶段、设置预设、任务及日程回收标记与永久删除 ID 防护标记、进行中的计时、群组、已读状态、联网同意、每日壁纸缓存或壁纸原图或应急恢复的专注历史（旧版无法保留不结算标记）。旧版按自己的规则初始化森林。','Omits sunlight accounts, medals, check-ins, shop data, forest scene and stage, setting presets, task and schedule recovery markers and permanent deletion ID fences, active timers, groups, read states, network consent, daily wallpaper cache, and wallpaper originals or emergency-restored focus history (the older app cannot preserve reward exclusion). The older app initializes its own forest.')}</p>
      {prepared&&<CompatibilitySummary summary={prepared.summary}/>}
      <p className="legacy-meta" role="status">{backupStatus||(!prepared&&!backupError?t('正在读取一致快照…','Reading a consistent snapshot…'):'')}</p>
    </>:modal==='restore'?<><p className="legacy-meta" role="status">{backupStatus||(inspection?(inspection.format==='gzip'?lt('Gzip 压缩文件'):lt('JSON 文件'))+lt('，解码后 ')+formatBytes(inspection.decodedBytes)+(inspection.recovery?'':lt('。范围：')+lt(inspection.scope==='full'?'完整备份（含壁纸）':'不含壁纸（恢复后使用默认 Leaf 主题）'))+'。':'')}</p>{inspection&&<>{inspection.recovery&&<LegacyRecoverySummary recovery={inspection.recovery}/>}<BackupAnalysis data={inspection.data} totalBytes={inspection.recovery ? new TextEncoder().encode(JSON.stringify(inspection.data)).length : inspection.decodedBytes}/><p>{lt('将覆盖当前任务、专注记录和设置。导入前会发起完整安全备份下载，请确认下载文件已保存。计时快照不会自动运行。')}</p></>}</>:<><p>{lt('将删除所有任务、专注记录和设置，并重置为默认状态。')}</p><p>{t('删除前会发起完整、未加密的 V3 .ftbackup 下载。请确认文件已保存且可读取，再继续操作。','Deletion starts a complete, unencrypted V3 .ftbackup download. Confirm the file is saved and readable before continuing.')}</p><p>{t('此重置保留独立的图片暂存副本及隔离候选。可在此单独清除暂存图片。','This reset leaves the separate image staging copy and isolated candidate in this browser. You can clear them separately here.')}</p><p><button className="reset-clear-stage" type="button" disabled={busy} onClick={()=>{setModal(null);setClearingStage(true)}}>{t(...clearImageStageLabel)}</button></p></>}
    <p className="legacy-backup-error" role="alert" data-selectable>{backupError}</p><footer><button type="button" disabled={busy} onClick={dismiss}>{modal==='compat'&&backupStatus?text.close:text.cancel}</button><button className="primary" disabled={busy||blocked||(modal==='compat'&&!prepared)||(modal==='restore'&&!inspection)||(modal==='reset'&&countdown>0)}>{modal==='reset'?countdown>0?lt('确认删除（')+countdown+lt(' 秒）'):lt('确认删除'):modal==='compat'?t('下载有损 V2','Download lossy V2'):inspection?.recovery?.kind==='defaults'?t('确认恢复默认','Confirm restore defaults'):inspection?.recovery?.kind==='recovered'&&inspection.recovery.conflicts?t('继续尽力恢复','Continue best-effort recovery'):lt('确认覆盖并导入')}</button></footer>
  </form>;
  return scrollable?<div className="legacy-backup-scroll">{form}</div>:form;
  }}</Dialog>}
  </section>;
}
function CompatibilitySummary({summary}:{summary:Awaited<ReturnType<CoreServices['backup']['prepareCompatibilityExport']>>['summary']}) {
  const {services}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const labels={Project:t('清单、文件夹、标签及系统视图','Lists, folders, tags and system views'),Task:t('任务','Tasks'),Subtask:t('子任务','Subtasks'),Schedule:t('日程','Schedules'),Pomodoro:t('专注记录','Focus records')};
  const rows=[...Object.entries(summary.counts).map(([key,count])=>[labels[key as keyof typeof labels],count]),
    [t('设置项','Settings'),summary.settings],[t('图像资源','Image resources'),summary.images],
    [t('省略记录','Omitted records'),summary.omittedRows],[t('省略设置项','Omitted settings'),summary.omittedSettings],
    [t('省略图像项','Omitted image entries'),summary.omittedImages],[t('修正关联','Adjusted links'),summary.adjustedLinks],
    [t('忽略的无效字段','Invalid fields omitted'),summary.invalidFields]];
  return <><table className="legacy-backup-analysis" data-testid="backup-compat-summary"><caption>{t('兼容预览','Compatibility preview')}</caption><tbody>
    {rows.map(([label,count])=><tr key={label}><th scope="row">{label}</th><td>{count}</td></tr>)}
  </tbody></table>
  {summary.defaultedTheme&&<p>{t('当前壁纸不兼容，恢复时使用 Leaf。','The selected wallpaper is incompatible. Restore will use Leaf.')}</p>}</>;
}
function formatBytes(value:number) { return value>=1000000?(value/1000000).toFixed(2)+' MB':(value/1000).toFixed(1)+' KB'; }
function BackupAnalysis({data,totalBytes}:{data:EncodedBackup['data'];totalBytes:number}) {
  const {services}=useWorkspace(),lt=(value:string)=>services.language.text(value) as string,t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const size=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length,kb=formatBytes;
  const db=data.indexedDB,settings=data.localStorage;
  const themes=JSON.parse(settings['lexible-custom-themes']||'{}') as Record<string,{dataUrl?:string;thumbnail?:string;originalDataUrl?:string}>;
  const taskCount=(db.Task?.length||0)+(db.Subtask?.length||0),taskSize=size(db.Task||[])+size(db.Subtask||[]);
  const other=Object.entries(db).filter(([key])=>!['Task','Subtask','Pomodoro'].includes(key)),otherSettings=Object.fromEntries(Object.entries(settings).filter(([key])=>key!=='lexible-custom-themes')),resources=Object.values(themes).flatMap(row=>[row.dataUrl,row.thumbnail,row.originalDataUrl]).filter(Boolean);
  return <><table className="legacy-backup-analysis"><caption>{lt('紧凑 JSON 体积分析')}</caption><tbody><tr><th>{t('任务及子任务','Tasks and subtasks')}</th><td>{taskCount}{t(' 条',' records')}</td><td>{kb(taskSize)}</td></tr><tr><th>{t('专注记录','Focus records')}</th><td>{db.Pomodoro?.length||0}{t(' 条',' records')}</td><td>{kb(size(db.Pomodoro||[]))}</td></tr><tr><th>{t('其他数据','Other data')}</th><td>{other.reduce((n,[,rows])=>n+(rows?.length||0),0)}{t(' 条记录 / ',' records / ')}{Object.keys(otherSettings).length}{t(' 项设置',' settings')}</td><td>{kb(size({meta:data.meta,indexedDB:Object.fromEntries(other),localStorage:otherSettings}))}</td></tr><tr><th>{t('壁纸图片','Wallpaper images')}</th><td>{Object.keys(themes).length}{t(' 个主题 / ',' themes / ')}{resources.length}{lt(' 张原图及缩略图')}</td><td>{kb(resources.reduce((n,row)=>n+size(row),0))}</td></tr></tbody></table><p className="legacy-meta">{lt('紧凑 JSON 合计 ')}{kb(totalBytes)}{lt('。分项按字段序列化估算，图片为 data URL 编码体积，含缩略图；不含容器开销，分项不直接相加。')}</p></>;
}

function LegacyRecoverySummary({recovery}:{recovery:BackupRecovery}) {
  const {services}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  if(recovery.kind==='defaults')return <p><strong>{t('空 JSON 对象将恢复默认。','The empty JSON object will restore defaults.')}</strong>{' '}{t('确认后会替换全部任务、专注记录、森林账目和设置。','Confirming replaces all tasks, focus records, forest accounts and settings.')}</p>;
  const omitted=Object.entries(recovery.omitted);
  const label={default:t('使用默认值','Used default'),link:t('按关联补齐','Filled from a related field'),
    repeat:t('折叠相同重复项','Folded identical repeat'),conflict:t('证据冲突，未选任何候选','Conflicting evidence, no candidate chosen'),
    selectedConflict:t('仅保留符合字段约束的候选','Kept the only candidate that meets the field rules'),
    mergedConflict:t('合并了可独立确认的分区','Merged independently verifiable sections'),
    omittedConflict:t('无法确定唯一候选，省略此字段','Omitted this field because no unique candidate could be verified'),
    invalid:t('无法补齐，留在原文件','Unable to repair, kept in original'),invalidField:t('无效可选字段已省略','Invalid optional field omitted'),
    orphan:t('原关联保留，未修复','Unresolved link retained'),missing:t('缺失或不可读','Missing or unreadable'),ignored:t('未导入','Skipped')};
  return <section className="legacy-recovery-summary"  aria-label={t('旧备份恢复报告','Legacy recovery report')}>
    <p><strong>{t('请核对旧备份的恢复范围并保留原文件。','Review the legacy restore scope and keep the original file.')}</strong></p>
    {recovery.conflicts>0&&<p>{t(`检测到 ${recovery.conflicts} 处冲突。建议重新导出 JSON 或选择正确备份。若只剩此文件，可继续尽力恢复。`,`Found ${recovery.conflicts} conflict${recovery.conflicts===1?'':'s'}. Export a new JSON file or choose the correct backup if possible. You can continue best-effort recovery with this file.`)}</p>}
    {recovery.preserveForest&&<p>{t('原文件的阳光结算无法确认。本次保留当前森林账目。','The file’s sunlight settlement could not be verified. This import keeps the current forest accounts.')}</p>}
    {!!recovery.rewardExcluded&&<p>{recovery.rewardExcluded} {t('条历史专注记录将计入统计，且不会重新发放专注阳光或专注成就奖励。','historical focus records will count in reports without granting focus sunlight or focus achievement rewards again.')}</p>}
    <ul>
      {recovery.linked>0&&<li>{t(`按关联补齐 ${recovery.linked} 项。`,`Filled ${recovery.linked} fields from verified links.`)}</li>}
      {recovery.defaulted>0&&<li>{t(`按默认值补齐或修正 ${recovery.defaulted} 项。`,`Filled or corrected ${recovery.defaulted} fields with defaults.`)}</li>}
      {recovery.removedInvalid>0&&<li>{t(`保留记录，清除 ${recovery.removedInvalid} 个无效可选字段。`,`Kept the records and removed ${recovery.removedInvalid} invalid optional fields.`)}</li>}
      {recovery.orphaned>0&&<li>{t(`保留 ${recovery.orphaned} 条孤立或关联冲突记录，原关联仍在。`,`Kept ${recovery.orphaned} orphaned records or records with conflicting links and retained their links.`)}</li>}
      {recovery.missingTables.length>0&&<li>{t('缺失或不可读的数据表：','Missing or unreadable tables: ')}{recovery.missingTables.join(', ')}</li>}
      {omitted.length>0&&<li>{t('以下记录或分区只保留在原文件中：','These records or sections remain only in the original file: ')}{omitted.map(([table,total])=>table+' ('+total+')').join(', ')}</li>}
      {!!recovery.unknownSections&&<li>{t(`原文件另有 ${recovery.unknownSections} 条未知分区记录或内容，未导入。`,`Left ${recovery.unknownSections} unrecognized rows or sections in the original file.`)}</li>}
      {recovery.ignoredSettings>0&&<li>{t(`不导入 ${recovery.ignoredSettings} 项未知或设备级设置。`,`Skipped ${recovery.ignoredSettings} unknown or device-specific settings.`)}</li>}
    </ul>
    {recovery.details.length>0&&<details>
      <summary>{t(`查看 ${recovery.detailCount} 条字段与记录详情`,`Show ${recovery.detailCount} field and record details`)}</summary>
      <ul>{recovery.details.map((row,index)=><li key={index}>{label[row.kind]} · <code>{row.position}</code>{row.source&&<> ← <code>{row.source}</code></>}{row.selected!==undefined?<>{' · '}{t('保留值','Kept value')} <code>{row.selected}</code></>:row.kind==='selectedConflict'?' · '+t('值已隐藏','Value hidden'):null}</li>)}</ul>
      {recovery.detailCount>recovery.details.length&&<p>{t('这里只显示前 100 项，完整原始内容仍在源文件。','Showing the first 100 items. The original file retains the complete source.')}</p>}
    </details>}
  </section>;
}
