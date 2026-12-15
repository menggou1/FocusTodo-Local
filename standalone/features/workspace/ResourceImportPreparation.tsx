import {useEffect,useRef,useState} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {remainingQuota} from './ImageStage';

type Trial=Awaited<ReturnType<CoreServices['prepareResourceImport']>>;
type Rehearsal=Awaited<ReturnType<NonNullable<Trial['rehearse']>>>;
type State={mode:'idle'|'checking'|'saving'|'rehearsing'|'candidate-saving'|'revoking'|'stale'|'revoked'}|{mode:'cancelled';rehearsal:boolean}|{mode:'preview'|'done';trial:Trial}|{mode:'rehearsed';trial:Trial;result:Rehearsal}|{mode:'failed';reason:string;rehearsal:boolean};

export function ResourceImportPreparation({t,display}:{t:(zh:string,en:string)=>string;display:(value:number)=>string}){
  const {services}=useWorkspace();
  const [state,setState]=useState<State>({mode:'idle'});
  const [confirmRevoke,setConfirmRevoke]=useState(false);
  const mode=useRef(state.mode);mode.current=state.mode;
  const job=useRef<AbortController|null>(null),action=useRef<HTMLButtonElement>(null),resultElement=useRef<HTMLElement>(null);
  useEffect(()=>{if(state.mode==='rehearsed')resultElement.current?.scrollIntoView({block:'nearest'})},[state.mode]);
  useEffect(()=>{
    const invalidate=(sourceChange:boolean)=>{
      if(['idle','cancelled','stale','failed'].includes(mode.current)||['saving','candidate-saving','revoking'].includes(mode.current)&&!sourceChange)return;
      job.current?.abort();mode.current='stale';setState({mode:'stale'});
    };
    const changed=(event:StorageEvent)=>{
      if(event.storageArea===localStorage&&services.isImageHealthStorageKey(event.key))invalidate(true);
    };
    const unsubscribe=services.subscribeImageHealth(()=>invalidate(false));
    window.addEventListener('storage',changed);
    return()=>{job.current?.abort();unsubscribe();window.removeEventListener('storage',changed)};
  },[services]);
  function run(work:(signal:AbortSignal)=>Promise<State>,next:'checking'|'saving'|'rehearsing'|'candidate-saving'|'revoking'){
    job.current?.abort();const controller=new AbortController();job.current=controller;mode.current=next;setState({mode:next});
    void work(controller.signal).then(value=>{if(!controller.signal.aborted){mode.current=value.mode;setState(value)}},error=>{
      if(!controller.signal.aborted){mode.current='failed';setState({mode:'failed',reason:typeof error?.code==='string'?error.code:'failed',rehearsal:next==='rehearsing'})};
    });
  }
  const check=()=>run(async signal=>({mode:'preview',trial:await services.prepareResourceImport(signal)}),'checking');
  const confirm=(trial:Trial)=>run(async signal=>{
    await trial.commit!(signal,await remainingQuota(signal));
    return {mode:'done',trial};
  },'saving');
  const rehearse=(trial:Trial)=>run(async signal=>({mode:'rehearsed',trial,
    result:await trial.rehearse!(signal,await remainingQuota(signal))}),'rehearsing');
  const saveCandidate=(trial:Trial)=>run(async signal=>{
    await trial.saveCandidate!(signal,await remainingQuota(signal));
    return {mode:'preview',trial:await services.prepareResourceImport(signal)};
  },'candidate-saving');
  const revokeCandidate=()=>{
    setConfirmRevoke(false);
    run(async signal=>{await services.revokeResourceCandidate(signal);return {mode:'revoked'}},'revoking');
  };
  function cancel(){const rehearsal=mode.current==='rehearsing';job.current?.abort();mode.current='cancelled';setState({mode:'cancelled',rehearsal});action.current?.focus()}
  const preview='trial' in state?state.trial.preview:null;
  const waiting=['checking','saving','rehearsing','candidate-saving','revoking'].includes(state.mode);
  const canConfirm=state.mode==='preview'&&!!state.trial.commit&&state.trial.preview.candidateState!=='stale';
  const availableTrial='trial' in state&&(state.mode==='done'||state.mode==='rehearsed'||state.trial.preview.state==='prepared')&&state.trial.rehearse?state.trial:null;
  const canSave=availableTrial?.saveCandidate&&availableTrial.preview.candidateState==='none';
  const roles={avatar:t('头像','Avatar'),avatarOriginal:t('头像原图','Avatar original'),wallpaper:t('壁纸显示图','Wallpaper display'),
    wallpaperOriginal:t('壁纸原图','Wallpaper original'),thumbnail:t('壁纸缩略图','Wallpaper thumbnail')};
  const statuses={readable:t('来源可读','Source readable'),absent:t('原本无此图','Not present in source'),damaged:t('来源损坏','Source damaged'),
    unclassified:t('来源无法核实','Source unverified'),matching:t('暂存字节一致','Staged bytes match'),changed:t('暂存与来源不同','Staged copy differs'),
    missingSource:t('来源缺失','Source missing'),unknownSource:t('暂存尚未核实','Staged copy unverified'),sourceOnly:t('尚未暂存','Not staged'),
    missingCopy:t('暂存副本缺失','Staged Blob missing'),damagedCopy:t('暂存副本损坏','Staged Blob damaged')};
  const errors:Record<string,string>={
    'resource-version':t('当前版本或存储协议无法确认。请关闭旧标签页并重新启动兼容版本。','The current version or storage protocol could not be verified. Close older tabs and restart a compatible version.'),
    'source-changed':t('图片来源已变化或有待恢复日志，请重新检查。','Image sources changed or have a pending recovery. Check again.'),
    verification:t('暂存字节或清单核验失败，未保存准备记录。','Staged bytes or manifest could not be verified. Preparation was not saved.'),
    cleared:t('暂存副本已清除，请重新暂存并检查。','The staged copy was cleared. Stage and check again.'),
    quota:t('浏览器配额不足，本次操作未保存。','Browser quota is too low. This operation was not saved.'),
    'candidate-conflict':t('已有隔离候选或候选有变化，请先核对或明确撤销候选。','An isolated candidate exists or changed. Check or explicitly revoke the candidate first.'),
    locked:t('存储协调不可用或维护尚未完成，请关闭其他标签页后重试。','Storage coordination is unavailable or maintenance is pending. Close other tabs and try again.'),
    unavailable:t('当前浏览器无法核实暂存库或内容摘要。','This browser cannot verify the staging store or content digests.'),
  };
  return <section className="image-stage" aria-labelledby="resource-import-title">
    <h3 id="resource-import-title" tabIndex={-1}>{t('资源导入准备','Resource import preparation')}</h3>
    <p>{t('核对当前版本、原图和既有暂存副本，生成稳定内容 ID 及独立角色引用的准备清单。仅在确认后保存到同一暂存副本，不切换读写来源、不删除原图、不进入备份。旧标签页是否已完全隔离仍未知，此记录不代表可以切换。','Verify the current version, originals and existing staged copy, then prepare stable content IDs and independent role references. Confirmation saves the manifest in the same staging copy; it does not switch reads or writes, delete originals or change backups. Older-tab isolation remains unverified. This record does not authorize switching.')}</p>
    <p>{t('保存准备清单后，可显式运行资源表导入演练：在独立暂存库的专用候选键空间测试资源行、引用行及 Blob 读回，然后主动回滚；不持久保存候选图片或完成标记，不代表正式库结构或迁移切换已通过。','After saving the manifest, explicitly rehearse the resource-table import: write resource/reference rows and reread Blobs in a dedicated candidate namespace within the isolated staging store, then deliberately roll back. No candidate images or completion marker are retained. This does not validate the production schema or authorize migration.')}</p>
    <p>{t('可另行确认保存有界的隔离候选快照（最多 64 项、10 MiB 图片字节）；只在同一暂存记录中保留资源行、引用与核验过的 Blob。刷新后必须重新核对当前来源；仅作非权威候选，不供头像或壁纸读取，不进入备份。重新暂存不同来源或清除暂存会移除该候选，也可单独撤销。','Optionally confirm a bounded isolated candidate snapshot (up to 64 entries and 10 MiB of image bytes) within the same staging record, containing resource rows, references and verified Blobs. Recheck current sources after reload. This is non-authoritative: avatars and wallpapers never read it, and backups exclude it. Restaging different sources or clearing staging removes it; you can also revoke it separately.')}</p>
    {waiting&&<p role="status">{state.mode==='checking'?t('正在核对版本、来源与暂存…','Checking version, sources and staged bytes…'):state.mode==='rehearsing'?t('正在演练写入、读回与回滚…','Rehearsing writes, readback and rollback…'):state.mode==='candidate-saving'?t('正在保存并核对隔离候选…','Saving and verifying the isolated candidate…'):state.mode==='revoking'?t('正在撤销隔离候选…','Revoking the isolated candidate…'):t('正在保存并核验准备清单…','Saving and verifying the preparation manifest…')}</p>}
    {preview&&<>
      <table className="legacy-backup-analysis" aria-label={t('资源导入准备摘要','Resource import preparation summary')}><tbody>
        <tr><th scope="row">{t('已核对版本 / 库结构','Verified client / schema')}</th><td>{preview.clientVersion} / {preview.schemaVersion}</td></tr>
        <tr><th scope="row">{t('独立图片引用','Independent image references')}</th><td>{preview.refs}</td></tr>
        <tr><th scope="row">{t('按内容区分的资源','Distinct content resources')}</th><td>{preview.resources}</td></tr>
        <tr><th scope="row">{t('已识别图片字节','Recognized image bytes')}</th><td>{display(preview.bytes)}</td></tr>
        <tr><th scope="row">{t('未核实图片项','Unverified image entries')}</th><td>{preview.skipped}</td></tr>
        <tr><th scope="row">{t('未纳入的库条目','Library entries outside preparation')}</th><td>{preview.excluded}</td></tr>
      </tbody></table>
      <p role={preview.candidateState==='stale'?'alert':'status'}>{preview.candidateState==='verified'?t('隔离候选已保存，并与当前来源及准备清单重新核对一致；不代表迁移完成。','The isolated candidate is saved and reverified against current sources and manifest; migration is not complete.'):
        preview.candidateState==='stale'?t('隔离候选过时或损坏，不可使用；请撤销后重新检查。','The isolated candidate is stale or damaged and cannot be used. Revoke and check again.'):
        preview.candidateState==='unknown'?t('当前来源无法核实候选状态；可单独撤销候选。','Current sources cannot verify candidate status; you can revoke the candidate separately.'):
        t('未保存隔离候选。','No isolated candidate saved.')}</p>
      {preview.cachedBing&&<p>{t('Bing 缓存不纳入本次准备。','Bing cache is outside this preparation.')}</p>}
      <details className="image-health-details"><summary>{t('逐项引用与内容 ID','Per-reference results and content IDs')}</summary>
        {preview.sourceDigest&&<p>{t('当前来源快照摘要','Current source snapshot digest')}<br/><code>{preview.sourceDigest}</code></p>}
        <ul>{preview.rows.map(row=><li key={row.kind+'/'+row.themeId}>
          <strong>{roles[row.kind]}{row.themeId?' · '+row.themeId:''}</strong> — {statuses[row.state]}{row.stageState?' · '+statuses[row.stageState]:''}
          {row.resourceId&&<><br/><code>{row.resourceId}</code></>}
        </li>)}</ul>
      </details>
      {state.mode==='done'||state.mode==='rehearsed'||preview.state==='prepared'?<p role="status">{t('本次来源与已保存准备清单一致，原数据已保留。此准备不等于正式资源表已迁移。','This source matches the saved preparation manifest. Originals were retained. Preparation is not a completed resource-table migration.')}</p>:
        preview.state==='ready'?<p role="status">{preview.candidateState==='stale'?t('来源与暂存逐字节一致，但必须先撤销过时的隔离候选。','Source and staging match byte for byte, but revoke the stale isolated candidate first.'):t('来源与暂存逐字节一致，可确认保存准备清单。','Source and staging match byte for byte. Confirm to save the preparation manifest.')}</p>:
        preview.state==='needs-stage'?<p role="status">{t('暂存副本不存在或与当前来源不完全一致。请先重新暂存。','The staged copy is missing or does not fully match the current source. Stage the images again first.')}</p>:
        preview.state==='empty'?<p role="status">{t('没有需要准备的本地图片。','No local images need preparation.')}</p>:
        <p role="alert">{t('存在未核实图片、主题、未知库条目或范围限制，本次不能保存准备清单。','Unverified images, themes, unknown library entries or scope limits prevent saving a preparation manifest.')}</p>}
    </>}
    {state.mode==='rehearsed'&&<section ref={resultElement} className="image-health-details" aria-label={t('演练结果','Rehearsal result')}>
      <p role="status"><strong>{t('候选行写入与读回核验通过，已确认整笔演练回滚。','Candidate rows written and verified; rehearsal rollback confirmed.')}</strong></p>
      <p>{t('资源','Resources')}: {state.result.resources} · {t('引用','References')}: {state.result.references} · {display(state.result.bytes)}</p>
      <p>{t('没有保存候选图片或完成标记；原图及暂存保持原样。','No candidate images or completion marker saved; originals and staging are unchanged.')}</p>
    </section>}
    {state.mode==='failed'&&<p role="alert">{state.rehearsal?({
      'candidate-conflict':t('候选键空间被占用；未覆盖或清除已有条目。','The candidate namespace is occupied; existing entries were not overwritten or cleared.'),
      verification:t('暂存清单、候选行或 Blob 读回核验失败。','Staged manifest, candidate rows or Blob readback could not be verified.'),
      quota:t('浏览器配额不足，演练未完成。','Browser quota is too low; rehearsal did not complete.'),
    } as Record<string,string>)[state.reason]??errors[state.reason]??t('无法完成演练。','Could not complete rehearsal.'):errors[state.reason]??t('无法完成资源导入准备。','Could not complete resource import preparation.')} {state.rehearsal?t('未记录演练完成，请重新检查。','No rehearsal completion recorded; check again.'):t('原数据已保留。','Originals were retained.')}</p>}
    {state.mode==='revoked'&&<p role="status">{t('隔离候选已撤销或原本不存在；暂存与原图保留。请重新检查。','The isolated candidate was revoked or was absent; staging and originals are retained. Check again.')}</p>}
    {state.mode==='stale'&&<p role="status">{t('来源或暂存已变化，结果已作废，请重新检查。','Sources or staging changed. This result is stale; check again.')}</p>}
    {state.mode==='cancelled'&&<p role="status">{state.rehearsal?t('已停止演练，未记录完成。请重新检查。','Rehearsal stopped; no completion recorded. Check again.'):t('已停止准备操作。可重新检查已保存的清单或候选。','Preparation stopped. Check again to verify any saved manifest or candidate.')}</p>}
    <div className="image-stage-actions">
      <button ref={action} type="button" aria-disabled={waiting} onClick={()=>{if(!waiting)check()}}>{t('检查资源导入准备','Check resource import preparation')}</button>
      {canConfirm&&<button type="button" className="primary" onClick={()=>confirm(state.trial)}>{t('确认保存准备清单','Confirm preparation manifest')}</button>}
      {availableTrial&&<button type="button" className="primary" onClick={()=>rehearse(availableTrial)}>{t('执行资源导入演练','Run resource import rehearsal')}</button>}
      {canSave&&<button type="button" className="primary" onClick={()=>saveCandidate(availableTrial!)}>{t('确认保存隔离候选','Confirm isolated candidate')}</button>}
      {!waiting&&!confirmRevoke&&<button type="button" onClick={()=>setConfirmRevoke(true)}>{t('撤销隔离候选','Revoke isolated candidate')}</button>}
      {!waiting&&confirmRevoke&&<><p>{t('仅撤销隔离候选，保留现有暂存和原图。','Revoke only the isolated candidate, keeping staging and originals.')}</p><button type="button" onClick={revokeCandidate}>{t('确认撤销候选','Confirm candidate revocation')}</button><button type="button" onClick={()=>setConfirmRevoke(false)}>{t('取消撤销','Cancel revocation')}</button></>}
      {(waiting||canConfirm)&&<button type="button" onClick={cancel}>{state.mode==='rehearsing'?t('取消演练','Cancel rehearsal'):t('取消准备','Cancel preparation')}</button>}
    </div>
  </section>;
}
