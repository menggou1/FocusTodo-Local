import {useEffect,useRef,useState} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import {useWorkspace} from './Context';

type Trial = Awaited<ReturnType<CoreServices['prepareImageStage']>>;
type State =
  | {mode:'idle'|'preparing'|'saving'|'cancelled'}
  | {mode:'confirm'|'empty';trial:Trial}
  | {mode:'done';trial:Trial;result:'created'|'reused'}
  | {mode:'failed';reason:string};

export async function remainingQuota(signal:AbortSignal):Promise<number|null> {
  try {
    if(signal.aborted||typeof navigator.storage?.estimate!=='function')return null;
    const budget=AbortSignal.any([signal,AbortSignal.timeout(1500)]);
    const result=await new Promise<StorageEstimate|null>((resolve)=>{
      const stop=()=>resolve(null);
      budget.addEventListener('abort',stop,{once:true});
      void navigator.storage.estimate().then(resolve,()=>resolve(null)).finally(()=>budget.removeEventListener('abort',stop));
    });
    if(typeof result?.quota==='number'&&typeof result.usage==='number'&&Number.isFinite(result.quota-result.usage))
      return Math.max(0,result.quota-result.usage);
  } catch { /* The transaction still handles an unknown quota. */ }
  return null;
}

export function ImageStage({t,display}:{t:(zh:string,en:string)=>string;display:(value:number)=>string}) {
  const {services}=useWorkspace();
  const [state,setState]=useState<State>({mode:'idle'});
  const current=useRef<AbortController|null>(null);
  const action=useRef<HTMLButtonElement>(null);
  useEffect(()=>()=>current.current?.abort(),[]);

  function run(work:(signal:AbortSignal)=>Promise<State>,mode:'preparing'|'saving') {
    current.current?.abort();
    const job=new AbortController();
    current.current=job;
    setState({mode});
    void work(job.signal).then(value=>{
      if(!job.signal.aborted)setState(value);
    },error=>{
      if(!job.signal.aborted)setState({mode:'failed',reason:typeof error?.code==='string'?error.code:'failed'});
    });
  }
  function prepare() {
    run(async signal=>{
      const trial=await services.prepareImageStage(signal);
      return {mode:trial.preview.refs?'confirm':'empty',trial};
    },'preparing');
  }
  function apply(trial:Trial) {
    run(async signal=>({mode:'done',trial,result:await trial.commit(signal,await remainingQuota(signal))}),'saving');
  }
  function cancel() {
    current.current?.abort();
    setState({mode:'cancelled'});
    action.current?.focus();
  }
  const reason = state.mode==='failed' && ({
    quota:t('浏览器剩余配额不足，无法保存暂存副本。','Browser quota is too low to save a staging copy.'),
    'source-changed':t('图片设置已变化或有待恢复的日志。请关闭旧标签页，再重新检查。','Image settings changed or have a pending recovery. Close older tabs and prepare again.'),
    cleared:t('另一项操作已清除暂存。请重新准备副本。','The staging copy was cleared. Prepare again before creating a new copy.'),
    locked:t('无法协调存储操作。请在其它标签页的操作完成后重试。','Storage coordination was unavailable. Retry after other tabs finish.'),
    unavailable:t('当前环境不支持图片摘要。','Image hashing is unavailable in this browser context.'),
    verification:t('读回的字节与来源不一致，暂存已取消。','Read-back bytes did not match the source. The staging write was cancelled.'),
  }[state.reason]||t('无法创建或核验暂存副本。','Could not create or verify a staging copy.'));
  const preview='trial' in state?state.trial.preview:null;
  const waiting=state.mode==='preparing'||state.mode==='saving';
  return <section className="image-stage" aria-labelledby="image-stage-title">
    <h3 id="image-stage-title">{t('图片暂存试运行','Image staging trial')}</h3>
    <p>{t('可将可读头像和自定义壁纸复制到此浏览器的独立暂存库。Bing 缓存及未识别的资源不纳入。应用仍使用原数据。暂存占用同源配额，且不会随备份导出。可在本地数据区清除暂存图片。建议先关闭旧标签页并保存备份。','Copy readable avatars and custom wallpapers to a separate staging store in this browser. Bing cache and unrecognized assets are outside the trial. The app continues to use the originals. The copy uses this origin’s quota and stays outside backups. You can clear it under Local data. Close older tabs and save a backup first.')}</p>
    {preview&&<table className="legacy-backup-analysis" aria-label={t('暂存副本摘要','Staging copy summary')}>
      <tbody>
        <tr><th scope="row">{state.mode==='done'?t('已核验引用','Verified references'):t('可暂存引用','Eligible references')}</th><td>{preview.refs}</td></tr>
        <tr><th scope="row">{t('不同图片内容','Distinct image contents')}</th><td>{preview.unique}</td></tr>
        <tr><th scope="row">{t('未暂存的图片项','Image entries left out')}</th><td>{preview.skipped}</td></tr>
        <tr><th scope="row">{t('未纳入的库条目','Library entries outside the trial')}</th><td>{preview.excluded}</td></tr>
        <tr><th scope="row">{t('图片副本字节','Copied image bytes')}</th><td>{display(preview.bytes)}</td></tr>
        {state.mode==='confirm'&&<tr><th scope="row">{t('建议预留配额（含余量）','Suggested quota headroom')}</th><td>{display(preview.reserve)}</td></tr>}
      </tbody>
    </table>}
    {preview?.libraryUnknown&&<p>{t('壁纸库中还有无法确认的内容。','Some wallpaper contents could not be inventoried.')}</p>}
    {preview?.missingActive&&<p>{t('缺失的当前主题图片没有副本。','The missing active theme image could not be copied.')}</p>}
    {state.mode==='confirm'&&<p>{t('确认会创建或更新这一份暂存副本。若替换不同来源，原隔离候选也会移除。目标浏览器可能额外占用空间。','Confirmation creates or replaces this one staging copy. Replacing it with different sources also removes the isolated candidate. Actual browser storage costs may be higher.')}</p>}
    {waiting&&<p role="status">{state.mode==='saving'?t('正在写入并读回核验…','Saving and verifying the staged bytes…'):t('正在准备可复制的图片…','Preparing eligible images…')}</p>}
    {state.mode==='empty'&&<p role="status">{t('未发现可暂存的本地图片，本次没有写入。','No eligible local images were found. This run made no writes.')}</p>}
    {state.mode==='done'&&<p role="status">{state.result==='created'?t('暂存副本已逐字节核验。原数据已保留。','The staging copy was verified byte for byte. Originals were retained.'):t('已有副本与本次来源一致，重新核验通过。原数据已保留。','The existing copy matches this source and was verified again. Originals were retained.')}</p>}
    {state.mode==='failed'&&<p role="alert">{reason} {t('原数据已保留。','Originals were retained.')}</p>}
    {state.mode==='cancelled'&&<p role="status">{t('已停止本次操作。可重新检查已保存的副本。','Operation stopped. You can prepare again to check the committed copy.')}</p>}
    <div className="image-stage-actions">
      {state.mode==='confirm'?<button ref={action} type="button" className="primary" onClick={()=>apply(state.trial)}>{t('确认暂存并核验','Confirm and verify copy')}</button>
        :<button ref={action} type="button" aria-disabled={waiting} onClick={()=>{if(!waiting)prepare()}}>{t('准备暂存副本','Prepare staging copy')}</button>}
      {(state.mode==='confirm'||waiting)&&<button type="button" onClick={cancel}>{t('取消暂存','Cancel staging')}</button>}
    </div>
  </section>;
}
