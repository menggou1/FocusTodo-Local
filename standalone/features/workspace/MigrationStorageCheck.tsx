import {useEffect,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ImageStage} from './ImageStage';
import {ResourceImportPreparation} from './ResourceImportPreparation';
import {confirmInApp} from '../../services/confirmation';
import type {CoreServices, ImageResourceHealth, LocalImageReference} from '../../services/core.mjs';

type Estimate =
  | {state:'pending'|'unavailable'|'failed'}
  | {state:'reported';usage:number|null;quota:number|null};

type Images = Awaited<ReturnType<CoreServices['inspectStoredImages']>>;
type Health = Images|'pending'|'failed'|'stale';
export const storageHealthLabel = ['迁移前空间预检 · 本地图片完整性','Migration storage check · Local image integrity'] as const;

const bytes = (value?:number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function MigrationStorageCheck({close,openClearStage,openBackup}:{close():void;openClearStage():void;openBackup():void}) {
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
    setEstimate({state:'pending'});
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
  },[attempt]);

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
      <ResourceHealth attempt={attempt} display={display} t={t}/>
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
      <StagingSpace space={images?.stageSpace??null} t={t} display={display} available={available}
        openClearStage={openClearStage} openBackup={openBackup}/>
      <p>{t('升级前请先保存旧版备份并关闭旧标签页。当前资源表的完整性检查独立于暂存副本。','Save a backup from the old version and close old tabs before upgrading. The current resource table is checked independently of the staging copy.')}</p>
      <ImageHealth health={health} t={t} display={display}/>
      <ImageStage t={t} display={display}/>
      <ResourceImportPreparation t={t} display={display}/>
    </div>
    <footer><button type="button" aria-disabled={health==='pending'} onClick={()=>{if(health!=='pending'){setHealth('pending');setAttempt(n=>n+1)}}}>{t('重新检查图片','Check images again')}</button><button type="button" onClick={dismiss}>{text.close}</button></footer>
  </>}</Dialog>;
}

function ResourceHealth({attempt,display,t}:{attempt:number;display:(bytes:number|null)=>string;t:(zh:string,en:string)=>string}){
  const {services,busy,blocked,run}=useWorkspace();
  const [health,setHealth]=useState<ImageResourceHealth|'failed'|'stale'|null>(null);
  const [revision,setRevision]=useState(0),[notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true;
    setHealth(null);
    const unsubscribe=services.subscribeImageHealth(()=>{if(live){live=false;setHealth('stale')}});
    void services.inspectImageResources().then(value=>{if(live)setHealth(value)},()=>{if(live)setHealth('failed')});
    return()=>{live=false;unsubscribe()};
  },[services,attempt,revision]);
  const detail=typeof health==='object'?health:null;
  async function clear(){
    if(!detail||!detail.orphanIds.length||busy||blocked)return;
    if(!await confirmInApp(t('清理孤立资源','Clear orphan resources'),t('删除 '+detail.orphanIds.length+' 个已核验无引用的图片资源（'+display(detail.orphanBytes)+'）？','Delete '+detail.orphanIds.length+' verified unreferenced image resources ('+display(detail.orphanBytes)+')?')))return;
    setNotice('');
    await run(async()=>{const result=await services.clearImageOrphans(detail);setNotice(t('已清理 '+result.count+' 个孤立资源。','Cleared '+result.count+' orphan resources.'))});
    setRevision(n=>n+1);
  }
  return <section className="image-stage-health" aria-label={t('正式图片资源','Persistent image resources')}>
    <h3>{t('正式图片资源','Persistent image resources')}</h3>
    {detail?<><table className="legacy-backup-analysis"><tbody>
      <tr><th scope="row">{t('资源总数','Resources')}</th><td>{detail.resources}</td></tr>
      <tr><th scope="row">{t('图片引用','Image references')}</th><td>{detail.references}</td></tr>
      <tr><th scope="row">{t('已核验孤立资源','Verified orphan resources')}</th><td>{detail.orphanIds.length} · {display(detail.orphanBytes)}</td></tr>
      <tr><th scope="row">{t('未核验孤立资源','Unverified orphan resources')}</th><td>{detail.unverifiedOrphans}</td></tr>
    </tbody></table><button className="reset-clear-stage" type="button" disabled={busy||blocked||!detail.orphanIds.length} onClick={()=>void clear()}>{t('清理孤立资源','Clear orphan resources')}</button></>:
      <p role="status">{health==='failed'?t('资源或引用核验失败。','Resource or reference verification failed.'):health==='stale'?t('结果已失效，请重新检查。','Results are stale. Check again.'):t('正在核验正式资源和引用…','Verifying persistent resources and references…')}</p>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}

function StagingSpace({space,t,display,available,openClearStage,openBackup}:{space:Images['stageSpace']|null;
  t:(zh:string,en:string)=>string;display:(value:number|null)=>string;available:number|null;openClearStage():void;openBackup():void}) {
  const status=(part:Extract<Images['stageSpace'],{state:'reported'}>['staged'])=>{
    if(part.state==='absent')return t('不存在','Absent')+' · '+display(0);
    if(part.state==='limited')return t('超过检查上限','Over check limit');
    if(part.state==='unknown')return t('无法核实','Unverified');
    return display(part.bytes)+' · '+part.entries+t(' 项',' entries');
  };
  const measured=space?.state==='reported'?space:null;
  const known=measured&&measured.staged.bytes!==null&&measured.candidate.bytes!==null?
    measured.staged.bytes+measured.candidate.bytes:null;
  const hasCandidate=measured&&measured.candidate.state!=='absent'&&measured.staged.state==='measured';
  const hasStage=measured&&measured.staged.state==='measured';
  function locatePreparation(){
    const heading=document.getElementById('resource-import-title');
    heading?.focus();heading?.scrollIntoView({block:'start'});
  }
  return <section className="image-stage-health" aria-labelledby="stage-space-title">
    <h3 id="stage-space-title">{t('隔离副本空间明细','Isolated copy space details')}</h3>
    {!measured?<p role="status">{space===null?t('正在检查或结果已失效，请重新检查。','Checking or results are stale; check again.'):
      t('暂存库范围无法核实，不能认定为零。','The staging-store scope could not be verified; it is not assumed empty.')}</p>:<>
      <table className="legacy-backup-analysis" aria-label={t('隔离副本字节与范围','Isolated copy bytes and scope')}><tbody>
        <tr><th scope="row">{t('已暂存的 Blob','Staged Blobs')}</th><td>{status(measured.staged)}</td></tr>
        <tr><th scope="row">{t('保留候选的 Blob','Retained candidate Blobs')}</th><td>{status(measured.candidate)}</td></tr>
        <tr><th scope="row">{t('两类已识别字节合计','Combined recognized bytes')}</th><td>{display(known)}</td></tr>
        <tr><th scope="row">{t('未知存储键数','Unrecognized storage keys')}</th><td>{measured.unknownKeys}</td></tr>
      </tbody></table>
      {measured.unknownKeys>0&&<p role="alert">{t('发现未识别的暂存键；未读其内容、未计其字节，也没有将其判断为可清理项。','Unrecognized staging keys exist. Their contents and bytes were not read or counted; they are not identified as safe to clear.')}</p>}
      {known===null&&<p role="status">{t('测量范围不完整，合计未知。','Measurement is incomplete; the total is unknown.')}</p>}
      {available!==null&&known!==null&&known>0&&available<known&&<p role="alert">{t('估算剩余配额小于这两类已识别 Blob 的逻辑字节合计。写入或替换可能失败，请先确认备份并核对副本。','Estimated remaining quota is below the combined recognized logical Blob bytes. Writes or replacements may fail; confirm your backup and review the copies first.')}</p>}
    </>}
    <p>{t('按已识别 Blob 的实际 size 求和，暂存和候选分别计入；不读取图片内容来推断容量，也不计未知键、清单元数据或数据库开销。不是磁盘占用、可释放空间或迁移就绪证明；浏览器可能共享底层存储。','Sums actual size of recognized Blobs, counting staging and candidate separately. This does not read image contents to infer size or count unknown keys, manifest metadata or database overhead. It is not disk usage, reclaimable space or proof of migration readiness; the browser may share underlying storage.')}</p>
    <p>{t('应用从正式资源表读取图片。完整 V3 不包含这些隔离副本；可按需撤销候选（保留暂存）或清除整份暂存（同时撤销候选）。','The app reads images from the persistent resource table. Full V3 excludes these isolated copies. You can revoke the candidate (keep staging) or clear staging (also removes the candidate).')}</p>
    <div className="image-stage-actions">
      <button type="button" onClick={openBackup}>{t('打开完整 V3 备份','Open full V3 backup')}</button>
      {hasCandidate&&<button type="button" onClick={locatePreparation}>{t('前往候选核对与撤销','Go to candidate check and revocation')}</button>}
      {hasStage&&<button type="button" onClick={openClearStage}>{t('打开清除暂存确认','Open staging clear confirmation')}</button>}
    </div>
  </section>;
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
