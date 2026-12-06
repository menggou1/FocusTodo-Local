import {useEffect,useRef,useState} from 'react';
import {Dialog,useWindowClose} from './Dialog';
import {useWorkspace} from './Context';
import type {V3BackupPreview,V3InspectionPhase} from '../../services/core.mjs';

export function V3BackupDialog({mode,close,onRestored}:{mode:'export'|'inspect';close():void;onRestored():void}) {
  const {services,text,run,blocked}=useWorkspace();
  const backup=services.backupV3, exporting=mode==='export';
  const closing=useWindowClose(close);
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [pass,setPass]=useState(''),[confirm,setConfirm]=useState('');
  const [file,setFile]=useState<File>(),[busy,setBusy]=useState(false);
  const [preview,setPreview]=useState<V3BackupPreview>();
  const [restoring,setRestoring]=useState(false);
  const [phase,setPhase]=useState<V3InspectionPhase>();
  const [cancelled,setCancelled]=useState(false);
  const result=preview?.summary;
  const [error,setError]=useState(''),[downloaded,setDownloaded]=useState(false);
  const input=useRef<HTMLInputElement>(null),passInput=useRef<HTMLInputElement>(null);
  const live=useRef(true),working=useRef(false),inspection=useRef<AbortController|null>(null);
  const retained=useRef<V3BackupPreview|undefined>(undefined);
  useEffect(()=>{
    live.current=true;
    return()=>{
      live.current=false;
      inspection.current?.abort();
      retained.current?.discard();
    };
  },[]);
  useEffect(()=>{if(cancelled)passInput.current?.focus()},[cancelled]);

  function clearPreview() {
    retained.current?.discard();
    retained.current=undefined;
    setPreview(undefined);
  }
  function cancelCheck(notice=false) {
    const controller=inspection.current;
    if(!controller)return;
    inspection.current=null;
    controller.abort();
    setBusy(false);
    setPhase(undefined);
    setCancelled(notice);
  }
  function dismiss(callback:()=>void) {
    live.current=false;
    cancelCheck();
    clearPreview();
    setPass('');
    setConfirm('');
    callback();
  }

  async function submit() {
    if(working.current||inspection.current||!backup.supported||!live.current||(!exporting&&(!file||preview)))return;
    setError('');
    setCancelled(false);
    setDownloaded(false);
    if(exporting&&pass!==confirm){setError('mismatch');return}
    const submitted=pass;
    setPass('');
    setConfirm('');
    setBusy(true);
    if(!exporting&&file){
      const controller=new AbortController();
      inspection.current=controller;
      try {
        const prepared=await backup.prepareRestore(file,submitted,controller.signal,value=>{
          if(inspection.current===controller)setPhase(value);
        });
        if(inspection.current!==controller||!live.current){prepared.discard();return}
        retained.current=prepared;
        setPreview(prepared);
      } catch(failure) {
        if(inspection.current===controller&&live.current)setError((failure as {code?:string})?.code||'failed');
      } finally {
        if(inspection.current===controller){
          inspection.current=null;
          setBusy(false);
          setPhase(undefined);
        }
      }
      return;
    }
    working.current=true;
    try {
      const data=await backup.export(submitted);
      if(!live.current)return;
      const url=URL.createObjectURL(data),link=document.createElement('a');
      link.href=url;link.download='FocusTodo-V3-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ftbackup';
      document.body.append(link);
      try {link.click();setDownloaded(true)}
      finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
    } catch(failure) {
      if(live.current)setError((failure as {code?:string})?.code||'failed');
    } finally {
      working.current=false;
      if(live.current)setBusy(false);
    }
  }

  async function restore(dismissDialog:()=>void) {
    if(!preview||working.current||blocked)return;
    const selected=preview;
    working.current=true;setBusy(true);setRestoring(true);setError('');
    try {
      if(await run(async()=>{
        try { await selected.restore() }
        catch(error) {
          if(live.current){
            const failure=error as {code?:string;rolledBack?:boolean};
            if(failure.rolledBack)setError('rolled-back');
            else if(failure.code!=='cancelled')setError(failure.code||'failed');
          }
          throw error;
        }
      })){onRestored();dismissDialog()}
    } finally {
      working.current=false;
      if(live.current){setBusy(false);setRestoring(false)}
    }
  }

  const errors:Record<string,string>={
    mismatch:t('两次输入的口令不一致。','The passphrases do not match.'),
    'v3-passphrase':t('口令至少需要 12 个字符，UTF-8 编码最多 1024 字节。','Use at least 12 characters and at most 1024 UTF-8 bytes.'),
    'v3-size':t('文件超过 32 MiB 大小限制。','The file exceeds the 32 MiB limit.'),
    'v3-format':t('文件不完整，或其 V3 版本不受支持。','The file is truncated or uses an unsupported V3 format.'),
    'v3-auth':t('无法解锁。口令不正确，或文件已损坏或被修改。','Could not unlock the file. The passphrase is incorrect, or the file is damaged or changed.'),
    'v3-content':t('数据含有此预览不支持的字段或引用。请保留 V1/V2 备份。','The data contains fields or references this preview does not support. Keep a V1/V2 backup.'),
    'v3-active-timer':t('请先结束当前计时会话，再恢复备份。','End the current timer session before restoring this backup.'),
    'rolled-back':t('恢复写入失败，原数据已恢复。','Restore failed during writing. The previous data was restored.'),
    failed:t('操作未完成，请重试。','The operation could not be completed. Try again.'),
  };
  const labels:Record<string,string>={Project:t('项目与清单','Projects and lists'),Task:t('任务','Tasks'),Subtask:t('子任务','Subtasks'),
    Pomodoro:t('专注记录','Focus records'),Schedule:t('日程','Schedules'),Group:t('群组','Groups'),
    GroupUser:t('群组成员','Group members'),Message:t('消息','Messages'),TimerSession:t('计时会话','Timer sessions')};

  return <Dialog className="legacy-backup-dialog local-data-check v3-backup-dialog" title={exporting?t('下载 V3 加密备份','Download encrypted V3 backup'):t('检查 V3 加密备份','Inspect encrypted V3 backup')} motion={closing.motion} close={()=>dismiss(closing.close)}>{callback=>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <p>{exporting?t('可在检查 V3 加密备份中解锁此文件并选择恢复。','Unlock this file in Inspect encrypted V3 backup to review and optionally restore it.'):
        t('解锁后可只读检查，关闭即退出。','Unlock to inspect this backup. Close the dialog to leave without restoring.')}</p>
      {!backup.supported&&<p role="alert">{t('当前环境不可使用 Web Crypto。','Web Crypto is unavailable in this context.')}</p>}
      {!exporting&&<>
        <button type="button" disabled={restoring} onClick={()=>{cancelCheck();input.current?.click()}}>{t('选择 V3 文件','Choose V3 file')}</button>
        <input type="file" hidden ref={input} accept=".ftbackup,application/octet-stream" aria-label={t('V3 文件','V3 file')} onChange={event=>{
          const selected=event.currentTarget.files?.[0];event.currentTarget.value='';
          if(!selected||restoring)return;
          cancelCheck();
          clearPreview();
          setPass('');
          setCancelled(false);
          if(selected.size>backup.maxBytes){setFile(undefined);setError('v3-size');return}
          setError('');setFile(selected);
        }}/>
        {file&&<p className="legacy-meta">{file.name}</p>}
      </>}
      {!preview&&<label>{t('备份口令','Backup passphrase')}<input ref={passInput} type="password" autoComplete={exporting?'new-password':'off'} maxLength={1024}
        required value={pass} disabled={busy||!backup.supported} onChange={e=>setPass(e.currentTarget.value)}/></label>}
      {exporting&&<label>{t('确认口令','Confirm passphrase')}<input type="password" autoComplete="new-password" maxLength={1024}
        required value={confirm} disabled={busy||!backup.supported} onChange={e=>setConfirm(e.currentTarget.value)}/></label>}
      {exporting&&<p className="legacy-meta">{t('请使用独立口令，至少 12 个字符。忘记口令后无法解锁该文件。','Use a unique passphrase of at least 12 characters. The file cannot be unlocked if you lose it.')}</p>}
      {busy&&(exporting||restoring)&&<p role="status">{t('正在处理备份…','Processing backup…')}</p>}
      {busy&&!exporting&&!restoring&&<p role="status" data-v3-phase={phase}>{phase==='reading'?t('正在读取文件…','Reading file…'):
        phase==='authenticating'?t('正在验证备份口令和文件…','Authenticating the passphrase and file…'):
        phase==='validating'?t('正在验证已解锁的内容…','Validating authenticated contents…'):
        t('正在准备检查…','Preparing to inspect…')}</p>}
      {cancelled&&<p role="status">{t('已取消检查。可以使用当前文件重试。','Inspection cancelled. You can retry the current file.')}</p>}
      {downloaded&&<p role="status">{t('已发起下载，请在浏览器中确认文件已保存。','Download started. Confirm the file was saved in your browser.')}</p>}
      {error&&<p role="alert" className="legacy-backup-error">{errors[error]||errors.failed}</p>}
      {result&&<section aria-label={t('已解锁的备份摘要','Unlocked backup summary')}>
        <p>V3 · <time dateTime={result.created}>{result.created}</time></p>
        <p>{t('口令认证已通过。文件内容的真实性仍无法确认。','Passphrase authentication passed. The authenticity of the contents remains unverified.')}</p>
        <table className="legacy-backup-analysis"><caption>{t('备份中的记录数','Rows in the backup')}</caption><tbody>
          {Object.entries(result.counts).map(([key,count])=><tr key={key}><th scope="row">{labels[key]}</th><td>{count}</td></tr>)}
          <tr><th scope="row">{t('设置项','Settings entries')}</th><td>{result.settings}</td></tr>
          <tr><th scope="row">{t('图片项','Image entries')}</th><td>{result.images}</td></tr>
          <tr><th scope="row">{t('图片字节数','Image bytes')}</th><td>{result.bytes.toLocaleString()}</td></tr>
          <tr><th scope="row">{t('设置预设','Setting presets')}</th><td>{result.presets}</td></tr>
          <tr><th scope="row">{t('头像','Avatars')}</th><td>{result.resources.avatars}</td></tr>
          <tr><th scope="row">{t('背景显示图','Background display images')}</th><td>{result.resources.backgrounds}</td></tr>
          <tr><th scope="row">{t('背景原图','Background originals')}</th><td>{result.resources.originals}</td></tr>
          <tr><th scope="row">{t('背景缩略图','Background thumbnails')}</th><td>{result.resources.thumbnails}</td></tr>
          <tr><th scope="row">{t('森林账目记录','Forest ledger entries')}</th><td>{result.forest.entries}</td></tr>
          <tr><th scope="row">{t('森林待领记录','Pending forest rewards')}</th><td>{result.forest.pending}</td></tr>
        </tbody></table>
        <p>{t('恢复会替换当前任务、历史与统计来源、森林账目、设置和图片。备份中的计时会话不会自动继续。','Restoring replaces current tasks, history and statistics inputs, forest accounts, settings and images. Timers from the backup will not resume automatically.')}</p>
        <p>{t('覆盖前会下载当前数据的未加密安全备份。请妥善保存，并确认它可读取后再继续。','Before replacement, the app downloads an unencrypted safety backup of current data. Store it securely and confirm it is readable before continuing.')}</p>
      </section>}
      <footer><button type="button" disabled={restoring} onClick={callback}>{exporting&&busy?text.cancel:text.close}</button>
        {busy&&!exporting&&!restoring&&<button type="button" onClick={()=>cancelCheck(true)}>{t('取消检查','Cancel inspection')}</button>}
        {preview?<button type="button" className="primary" disabled={busy||blocked} onClick={()=>void restore(callback)}>{t('替换数据并恢复 V3','Replace data and restore V3')}</button>:
          <button className="primary" disabled={!backup.supported||busy||!pass||(exporting?!confirm:!file)}>
            {exporting?t('加密并下载','Encrypt and download'):t('解锁并检查','Unlock and inspect')}
          </button>}</footer>
    </form>
  }</Dialog>;
}
