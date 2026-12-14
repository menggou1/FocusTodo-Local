import {useEffect,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ImageStage} from './ImageStage';
import {ResourceImportPreparation} from './ResourceImportPreparation';
import type {CoreServices, LocalImageReference} from '../../services/core.mjs';

type Estimate =
  | {state:'pending'|'unavailable'|'failed'}
  | {state:'reported';usage:number|null;quota:number|null};

type Images = Awaited<ReturnType<CoreServices['inspectStoredImages']>>;
type Health = Images|'pending'|'failed'|'stale';
export const storageHealthLabel = ['迁移前空间预检 · 本地图片完整性','Migration storage check · Local image integrity'] as const;

const bytes = (value?:number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function MigrationStorageCheck({close}:{close():void}) {
  const {services,text}=useWorkspace();
  const locale=services.language.locale;
  const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const [attempt,setAttempt]=useState(0);
  const [health,setHealth]=useState<Health>('pending');
  const images=typeof health==='object'?health:null;

  useEffect(()=>{
    const controller=new AbortController();
    const invalidate=()=>{
      controller.abort();
      setHealth(current=>current==='failed'?current:'stale');
    };
    const changed=(event:StorageEvent)=>{
      if(event.storageArea===localStorage&&services.isImageHealthStorageKey(event.key))invalidate();
    };
    const unsubscribe=services.subscribeImageHealth(invalidate);
    window.addEventListener('storage',changed);
    void services.inspectStoredImages(controller.signal).then(result=>{
      if(!controller.signal.aborted)setHealth(result);
    },error=>{
      if(!controller.signal.aborted)setHealth(error?.code==='image-health-stale'?'stale':'failed');
    });
    return()=>{
      controller.abort();
      unsubscribe();
      window.removeEventListener('storage',changed);
    };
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

  return <Dialog appTile className="legacy-backup-dialog local-data-check migration-storage-check" title={t(...storageHealthLabel)} close={close}>{dismiss=><>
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
      <ImageHealth health={health} t={t} display={display}/>
      <ImageStage t={t} display={display}/>
      <ResourceImportPreparation t={t} display={display}/>
    </div>
    <footer><button type="button" aria-disabled={health==='pending'} onClick={()=>{if(health!=='pending'){setHealth('pending');setAttempt(n=>n+1)}}}>{t('重新检查图片','Check images again')}</button><button type="button" onClick={dismiss}>{text.close}</button></footer>
  </>}</Dialog>;
}

function ImageHealth({health,t,display}:{health:Health;t:(zh:string,en:string)=>string;display:(bytes:number)=>string}) {
  if(health==='pending')return <p role="status">{t('正在检查本地图片…','Checking local images…')}</p>;
  if(health==='stale')return <p role="status">{t('检查期间或之后图片来源已变化，请重新检查。','Images changed during or after this check. Check again for current results.')}</p>;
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
    damaged:t('当前主题的本地图片损坏','Active theme local image is damaged'),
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
    <section className="image-stage-health" aria-label={t('重复图片内容','Duplicate image content')}>
      <h3>{t('重复图片内容','Duplicate image content')}</h3>
      <p>{t('可读图片中内容完全相同的组数：','Same-byte groups among readable images: ')}{health.duplicateGroups}
        {t('，涉及引用数：',' · image references: ')}{health.duplicateEntries}</p>
      <p>{t('已核验的重复字节估计：','Estimated duplicate bytes in verified groups: ')}
        <strong>{display(health.duplicateDetails.reduce((sum,group)=>sum+group.duplicateBytes,0))}</strong></p>
      {(health.libraryState!=='readable'||health.activeState==='missing'||health.activeState==='unclassified'||health.excludedEntries>0||health.unscannedEntries>0||
        Object.values(health.counts).some(count=>count.damaged>0||count.unclassified>0))&&
        <p>{t('核验不完整。估计仅包含已核验的内容，不包括缺失、损坏或未核验的图片。','Verification is incomplete. The estimate covers verified content and excludes missing, damaged or unchecked images.')}</p>}
      <p>{t('假设同字节的独立图片字段每组仅保留一份，按文件字节估算。内嵌头像原图只列作引用，同一画面的不同编码分开。共享图片可能仍需保留，实际可释放空间未知。','Estimates file bytes assuming one separately stored copy per group. Embedded avatar originals count only as references, and different encodings stay separate. Shared images may still be needed. Actual space savings are unknown.')}</p>
      {health.duplicateDetails.length>0&&<details className="image-health-details">
        <summary>{t('查看同字节组','View same-byte groups')}</summary>
        <ol>{health.duplicateDetails.map(({members,bytesPerImage,duplicateBytes},index)=><li key={index}>
          <strong>{t('单份 ','Each: ')}{display(bytesPerImage)}{t(' · 重复字节估计 ',' · Estimated duplicate bytes: ')}{display(duplicateBytes)}</strong>
          <ul>{members.map(ref=><li key={ref.kind+'/'+ref.themeId}>
            {labels[ref.kind]}{ref.kind==='avatarOriginal'&&t('（内嵌引用）',' (embedded reference)')}
            {ref.themeId&&<> · <bdi>{ref.themeName||ref.themeId}</bdi>{ref.themeName&&<> <small>({ref.themeId})</small></>}</>}
          </li>)}</ul>
        </li>)}</ol>
      </details>}
    </section>
    <StageHealth stage={health.stage} labels={labels} t={t}/>
    {(health.excludedEntries>0||health.unscannedEntries>0)&&<p>{t('未检查的库条目：','Unchecked library entries: ')}{health.excludedEntries+health.unscannedEntries}</p>}
    <p>{t('旧图缺少可选原图或缩略图属于正常情况。检查限于本地头像和自定义壁纸的受支持格式，并受大小与解码时限约束。其他格式、远程图片、Bing 缓存内容和未来资源表均未验证。结果不会验证来源，也不会修改任何数据。','Older images may lack optional originals or thumbnails. The check covers supported local avatars and custom wallpapers within size and decoding limits. Other formats, remote images, Bing cache contents and future resource tables are outside this check. It verifies readability, without authenticating provenance or changing data.')}</p>
  </>;
}

function referenceName(ref:LocalImageReference,labels:Record<LocalImageReference['kind'],string>) {
  return ref.themeId ? labels[ref.kind]+' · '+ref.themeId : labels[ref.kind];
}

function StageHealth({stage,labels,t}:{stage:Images['stage'];labels:Record<LocalImageReference['kind'],string>;t:(zh:string,en:string)=>string}) {
  const messages={
    empty:t('尚无暂存副本。','No staged copy exists.'),
    unavailable:t('当前环境无法核验暂存副本。','The staged copy could not be verified in this browser.'),
    damaged:t('暂存清单格式损坏或无法识别。','The staging manifest is damaged or unrecognized.'),
    limited:t('暂存清单超过检查上限。','The staging manifest exceeds this check’s limits.'),
  };
  const states={
    matching:t('与当前来源一致','Matches current source'),
    changed:t('与当前来源字节不同','Different bytes from current source'),
    missingSource:t('当前来源确实缺失','Current source is missing'),
    unknownSource:t('当前来源无法核验','Current source could not be verified'),
    sourceOnly:t('当前来源未暂存','Current source has no staged reference'),
    missingCopy:t('暂存引用缺少副本','Staged reference has no copy'),
    damagedCopy:t('暂存副本校验失败','Staged copy failed verification'),
  };
  return <section className="image-stage-health" aria-label={t('暂存副本核对','Staged copy comparison')}>
    <h3>{t('暂存副本核对','Staged copy comparison')}</h3>
    <p>{t('将已识别的图片角色与暂存清单逐项核对。应用仍使用当前来源，暂存只供试运行。','Compares recognized image roles with the staging manifest. The app uses the current source. Staging is a trial copy.')}</p>
    {stage.state!=='checked'?<p role="status">{messages[stage.state]}</p>:<>
      <table className="legacy-backup-analysis">
        <caption>{t('按图片引用统计','Counts by image reference')}</caption>
        <tbody>{(Object.keys(states) as (keyof typeof states)[]).map(state=><tr key={state}>
          <th scope="row">{states[state]}</th><td>{stage.results.filter(ref=>ref.state===state).length}</td>
        </tr>)}</tbody>
      </table>
      {stage.unlinked>0&&<p>{t('暂存清单未引用的副本：','Copies without a reference in the staging manifest: ')}{stage.unlinked}</p>}
      {stage.results.some(ref=>ref.state!=='matching')&&<details className="image-health-details">
        <summary>{t('查看差异和未核验的引用','View differences and unverified references')}</summary>
        <ul>{stage.results.filter(ref=>ref.state!=='matching').map(ref=><li key={ref.kind+'/'+ref.themeId}>
          <strong>{referenceName(ref,labels)}</strong><div>{states[ref.state]}</div>
        </li>)}</ul>
      </details>}
    </>}
  </section>;
}
