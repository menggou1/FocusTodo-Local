import {useEffect,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ImageStage} from './ImageStage';
import type {CoreServices} from '../../services/core.mjs';

type Estimate =
  | {state:'pending'|'unavailable'|'failed'}
  | {state:'reported';usage:number|null;quota:number|null};

type Images = Awaited<ReturnType<CoreServices['inspectStoredImages']>>;
export const storageHealthLabel = ['迁移前空间预检 · 本地图片完整性','Migration storage check · Local image integrity'] as const;

const bytes = (value?:number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function MigrationStorageCheck({close}:{close():void}) {
  const {services,text}=useWorkspace();
  const locale=services.language.locale;
  const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const [attempt,setAttempt]=useState(0);
  const [health,setHealth]=useState<Images|'pending'|'failed'>('pending');
  const images=typeof health==='object'?health:null;

  useEffect(()=>{
    const controller=new AbortController();
    void services.inspectStoredImages(controller.signal).then(result=>{
      if(!controller.signal.aborted)setHealth(result);
    },()=>{if(!controller.signal.aborted)setHealth('failed')});
    return()=>controller.abort();
  },[services,attempt]);
  const [estimate,setEstimate]=useState<Estimate>({state:'pending'});

  useEffect(()=>{
    let live=true;
    async function read() {
      try {
        const storage=navigator.storage;
        if(typeof storage?.estimate!=='function')return {state:'unavailable'} as const;
        const reported=await storage.estimate();
        return {state:'reported',usage:bytes(reported.usage),quota:bytes(reported.quota)} as const;
      } catch { return {state:'failed'} as const; }
    }
    void read().then(result=>{if(live)setEstimate(result)});
    return()=>{live=false};
  },[]);

  const number=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const display=(value:number|null)=>{
    if(value===null)return t('未知','Unknown');
    if(value>=1e9)return number.format(value/1e9)+' GB';
    if(value>=1e6)return number.format(value/1e6)+' MB';
    if(value>=1e3)return number.format(value/1e3)+' kB';
    return number.format(value)+' B';
  };
  const usage=estimate.state==='reported'?estimate.usage:null;
  const quota=estimate.state==='reported'?estimate.quota:null;
  const available=usage!==null&&quota!==null?Math.max(0,quota-usage):null;
  const knownImageBytes=(images?.bytes.avatar??0)+(images?.bytes.wallpapers??0);
  const low=available!==null&&(available===0||available<knownImageBytes);

  const table=(caption:string,rows:[string,number|null][])=>(
    <table className="legacy-backup-analysis">
      <caption>{caption}</caption>
      <tbody>{rows.map(([label,value])=><tr key={label}><th scope="row">{label}</th><td>{display(value)}</td></tr>)}</tbody>
    </table>
  );

  return <Dialog className="legacy-backup-dialog local-data-check migration-storage-check" title={t(...storageHealthLabel)} close={close}>{dismiss=><>
    <div className="migration-storage-scroll" tabIndex={0} aria-label={t('空间预检结果','Storage check results')} role="region">
      {table(t('本地图片数据','Local image data'),[
        [t('头像','Avatar'),images?.bytes.avatar??null],
        [t('壁纸与缩略图','Wallpapers and thumbnails'),images?.bytes.wallpapers??null],
      ])}
      <p>{t('统计已识别头像及壁纸设置中的编码文本，含本地 Bing 缓存。内嵌头像原图只计一次。','Measures encoded text in recognized avatar and wallpaper settings, including local Bing cache. The embedded avatar source is counted once.')}</p>
      {table(t('浏览器同源存储估算','Browser storage estimate for this origin'),[
        [t('已用','Usage'),usage],
        [t('配额','Quota'),quota],
        [t('估算剩余','Estimated remaining'),available],
      ])}
      {estimate.state==='pending'&&<p role="status">{t('正在读取浏览器存储估算…','Reading browser storage estimate…')}</p>}
      {estimate.state==='unavailable'&&<p role="status">{t('此浏览器环境未提供存储估算。','Storage estimates are unavailable in this browser context.')}</p>}
      {estimate.state==='failed'&&<p role="status">{t('无法读取浏览器存储估算。','Could not read the browser storage estimate.')}</p>}
      {estimate.state==='reported'&&available===null&&<p role="status">{t('浏览器未返回完整的估算。','The browser returned an incomplete storage estimate.')}</p>}
      <p>{t('估算只涉及当前同源的浏览器配额，无法测量磁盘可用空间。','This estimate covers browser quota for the current origin. Disk free space is unknown.')}</p>
      {low&&<p role="alert">{available===0
        ? t('浏览器估算已无剩余配额。','The browser estimates there is no remaining quota.')
        : t('估算剩余空间小于已测得的图片数据量。','The estimated remaining quota is below the measured image data size.')}</p>}
      <p>{t('迁移前请先保存旧版备份。迁移是否安全仍未知，包括旧标签页是否打开及写入能否隔离。','Save a backup from the old version before migration. Migration readiness remains unknown, including older tabs and whether writes can be isolated.')}</p>
      <ImageHealth health={health} t={t}/>
      <ImageStage t={t} display={display}/>
    </div>
    <footer><button type="button" aria-disabled={health==='pending'} onClick={()=>{if(health!=='pending'){setHealth('pending');setAttempt(n=>n+1)}}}>{t('重新检查图片','Check images again')}</button><button type="button" onClick={dismiss}>{text.close}</button></footer>
  </>}</Dialog>;
}

function ImageHealth({health,t}:{health:Images|'pending'|'failed';t:(zh:string,en:string)=>string}) {
  if(health==='pending')return <p role="status">{t('正在检查本地图片…','Checking local images…')}</p>;
  if(health==='failed')return <p role="status">{t('无法读取一致的图片设置。请在数据维护结束后重试。','Could not read a consistent image inventory. Retry when data maintenance has finished.')}</p>;
  const labels={
    avatar:t('头像','Avatar'),
    avatarOriginal:t('头像原图','Avatar original'),
    wallpaper:t('壁纸显示图','Wallpaper display'),
    wallpaperOriginal:t('壁纸原图','Wallpaper original'),
    thumbnail:t('壁纸缩略图','Wallpaper thumbnail'),
  };
  const active={
    builtin:t('内置或默认主题','Built-in or default theme'),
    present:t('找到当前主题图片条目','Active theme image entry found'),
    missing:t('当前主题缺少本地图片','Active theme image is missing'),
    unclassified:t('无法确认当前主题引用','Active theme reference could not be verified'),
  };
  return <>
    <table className="legacy-backup-analysis image-integrity-counts">
      <caption>{t('本地图片完整性','Local image integrity')}</caption>
      <thead><tr><th scope="col">{t('类型','Type')}</th><th scope="col">{t('可读','Readable')}</th>
        <th scope="col">{t('不可读','Unreadable')}</th><th scope="col">{t('未检查','Unchecked')}</th></tr></thead>
      <tbody>{(Object.keys(labels) as (keyof typeof labels)[]).map(kind=>{
        const count=health.counts[kind];
        const known=kind.startsWith('avatar')||health.libraryState==='readable';
        return <tr key={kind}><th scope="row">{labels[kind]}</th>
          <td>{known?count.readable:'—'}</td><td>{known?count.damaged:'—'}</td><td>{known?count.unclassified:'—'}</td></tr>;
      })}</tbody>
    </table>
    {health.libraryState==='damaged'&&<p>{t('本地壁纸库结构损坏，无法确认其中的图片或引用。','The local wallpaper library is malformed. Its images and references could not be verified.')}</p>}
    {health.libraryState==='unclassified'&&<p>{t('壁纸库超过本次检查的大小上限。','The wallpaper library exceeds this check’s size limit.')}</p>}
    <p>{active[health.activeState]}</p>
    <p>{t('可读图片中内容完全相同的组数：','Same-byte groups among readable images: ')}{health.duplicateGroups}
      {t('，涉及图片数：',' · entries: ')}{health.duplicateEntries}{t('。共享内容和未使用的库图片仍可能需要保留。','. Shared content and inactive library images may still be needed.')}</p>
    {(health.excludedEntries>0||health.unscannedEntries>0)&&<p>{t('未检查的库条目：','Unchecked library entries: ')}{health.excludedEntries+health.unscannedEntries}</p>}
    <p>{t('旧图缺少可选原图或缩略图属于正常情况。检查限于本地头像和自定义壁纸的受支持格式，并受大小与解码时限约束。其他格式、远程图片、Bing 缓存内容和未来资源表均未验证。结果不会验证来源，也不会修改任何数据。','Older images may lack optional originals or thumbnails. The check covers supported local avatars and custom wallpapers within size and decoding limits. Other formats, remote images, Bing cache contents and future resource tables are outside this check. It verifies readability, without authenticating provenance or changing data.')}</p>
  </>;
}
