import {downloadV3} from '../../services/v3-download';
import {useEffect,useRef,useState} from 'react';
import {Dialog,useWindowClose} from './Dialog';
import {useWorkspace} from './Context';
import type {V3BackupPreview,V3ExportPhase,V3InspectionPhase} from '../../services/core.mjs';

export function V3BackupDialog({mode,initialFile,close,onRestored}:{mode:'export'|'inspect';initialFile?:File;close():void;onRestored():void}) {
  const {services,text,run,blocked}=useWorkspace();
  const backup=services.backupV3, exporting=mode==='export';
  const closing=useWindowClose(close);
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [file,setFile]=useState<File|undefined>(initialFile),[busy,setBusy]=useState(false);
  const [preview,setPreview]=useState<V3BackupPreview>();
  const [restoring,setRestoring]=useState(false);
  const [phase,setPhase]=useState<V3InspectionPhase|V3ExportPhase>();
  const [cancelled,setCancelled]=useState(false);
  const result=preview?.summary;
  const [error,setError]=useState(''),[download,setDownload]=useState<'idle'|'started'|'confirmed'>('idle');
  const [compressRecords,setCompressRecords]=useState(true),[compressionFallback,setCompressionFallback]=useState(false);
  const [confirming,setConfirming]=useState(false);
  const input=useRef<HTMLInputElement>(null),submitButton=useRef<HTMLButtonElement>(null);
  const live=useRef(true),working=useRef(false),inspection=useRef<AbortController|null>(null);
  const exportJob=useRef<AbortController|null>(null),confirmingSave=useRef(false);
  const retained=useRef<V3BackupPreview|undefined>(undefined);
  useEffect(()=>{
    live.current=true;
    return()=>{
      live.current=false;
      inspection.current?.abort();
      exportJob.current?.abort();
      exportJob.current=null;
      retained.current?.discard();
    };
  },[]);
  useEffect(()=>{if(cancelled||download==='confirmed')submitButton.current?.focus()},[cancelled,download]);

  useEffect(()=>{if(initialFile)void submit()},[initialFile]);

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
  function cancelExport(notice=false) {
    const controller=exportJob.current;
    if(!controller)return;
    exportJob.current=null;
    controller.abort();
    setBusy(false);
    setPhase(undefined);
    setCancelled(notice);
  }
  function dismiss(callback:()=>void) {
    live.current=false;
    cancelCheck();
    cancelExport();
    clearPreview();
    callback();
  }

  async function submit() {
    if(working.current||inspection.current||exportJob.current||confirmingSave.current||!backup.supported||!live.current||(!exporting&&(!file||preview)))return;
    setError('');
    setCancelled(false);
    setDownload('idle');
    setCompressionFallback(false);
    setBusy(true);
    if(!exporting&&file){
      const controller=new AbortController();
      inspection.current=controller;
      try {
        const prepared=await backup.prepareRestore(file,controller.signal,value=>{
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
    const controller=new AbortController();
    exportJob.current=controller;
    const current=()=>live.current&&exportJob.current===controller;
    try {
      const data=await backup.exportChunked(compressRecords,controller.signal,value=>{
        if(current())setPhase(value);
      });
      if(!current())return;
      downloadV3(data.file);
      setCompressionFallback(data.fallback);
      setDownload('started');
    } catch(failure) {
      if(current())setError((failure as {code?:string})?.code||'failed');
    } finally {
      if(current()){
        exportJob.current=null;
        setBusy(false);
        setPhase(undefined);
      }
    }
  }

  async function confirmSave() {
    if(!live.current||download!=='started'||confirmingSave.current||exportJob.current)return;
    confirmingSave.current=true;
    setConfirming(true);
    setError('');
    try {
      await backup.confirmedSave.confirm();
      if(live.current)setDownload('confirmed');
    } catch {
      if(live.current)setError('confirm-save');
    } finally {
      confirmingSave.current=false;
      if(live.current)setConfirming(false);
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
            const failure=error as {code?:string;rolledBack?:boolean;restorePhase?:string;recoveryRequired?:boolean};
            if(failure.rolledBack)setError('rolled-back');
            else if(failure.recoveryRequired)setError(failure.restorePhase==='refresh'?'restore-refresh':failure.restorePhase==='rollback'?'restore-rollback':'restore-recovery');
            else if(failure.code!=='cancelled'&&failure.restorePhase==='safety-backup'){
              if(failure.code==='v3-size')setError('safety-backup-size');
              else if(failure.code==='v3-chunks')setError('safety-backup-chunks');
              else setError('safety-backup');
            }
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
    'v3-size':t('文件或解码后的数据超过 32 MiB 大小限制。','The file or decoded data exceeds the 32 MiB limit.'),
    'v3-chunks':t('备份超出支持的区块数量限制（4096）。','The backup exceeds the supported block count (4096).'),
    'v3-gzip-unavailable':t('当前环境无法解压 gzip 记录。请使用支持 gzip 的浏览器检查此备份。','This browser cannot decompress gzip records. Inspect this backup in a browser with gzip support.'),
    'v3-format':t('文件不完整，或其 V3 版本不受支持。','The file is truncated or uses an unsupported V3 format.'),
    'v3-checksum':t('校验和不匹配。文件可能已损坏或被修改。','Checksum mismatch. The file may be damaged or changed.'),
    'v3-content':exporting?t('完整 V3 备份生成失败，当前数据含有未通过校验的字段或引用。请保留现有数据。','Full V3 backup generation failed because a field or reference did not pass validation. Keep your existing data.'):
      t('数据含有此预览不支持的字段或引用。请保留 V1/V2 备份。','The data contains fields or references this preview does not support. Keep a V1/V2 backup.'),
    'v3-active-timer':t('请先结束当前计时会话，再恢复备份。','End the current timer session before restoring this backup.'),
    'rolled-back':t('恢复写入失败，原数据已恢复。','Restore failed during writing. The previous data was restored.'),
    'safety-backup':text.backupSafetyFailed,
    'safety-backup-size':t('当前数据的完整安全备份超过 32 MiB 限制，未覆盖任何数据。','The current data exceeds the 32 MiB full safety backup limit. No data was replaced.'),
    'safety-backup-chunks':t('当前数据的完整安全备份超过区块数量限制，未覆盖任何数据。','The current data exceeds the full safety backup block limit. No data was replaced.'),
    'restore-recovery':text.backupRecoveryRequired,
    'restore-rollback':text.backupRollbackRequired,
    'restore-refresh':text.backupRefreshFailed,
    'confirm-save':t('无法记录这次保存确认，请重试。','Could not record this save confirmation. Try again.'),
    failed:t('操作未完成，请重试。','The operation could not be completed. Try again.'),
  };
  const labels:Record<string,string>={Project:t('项目与清单','Projects and lists'),Task:t('任务','Tasks'),Subtask:t('子任务','Subtasks'),
    Pomodoro:t('专注记录','Focus records'),Schedule:t('日程','Schedules'),Group:t('群组','Groups'),
    GroupUser:t('群组成员','Group members'),Message:t('消息','Messages'),TimerSession:t('计时会话','Timer sessions')};

  return <Dialog appTile className="legacy-backup-dialog local-data-check v3-backup-dialog" title={exporting?t('下载完整 V3 备份','Download full V3 backup'):t('检查 V3 备份','Inspect V3 backup')} motion={closing.motion} close={()=>dismiss(closing.close)}>{callback=>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <div className="v3-backup-scroll">
        <div className="v3-backup-body" data-local-scroll tabIndex={result ? 0 : undefined}>
          <p>{exporting?t('下载完整的 .ftbackup 文件，可在「导入数据」中预览和恢复。','Download a complete .ftbackup file. Use Import data to preview or restore it.'):
            t('请选择完整的 V3 .ftbackup 文件进行只读检查。历史 V1 JSON 和 V2 Gzip 文件请使用「导入数据」。','Choose a complete V3 .ftbackup file for read-only inspection. Use Import data for historical V1 JSON and V2 Gzip files.')}</p>
          <p>{t('备份未加密，含本地数据和图片，请妥善保管。校验和可检测损坏，无法验证来源或防止故意改写。','This unencrypted backup contains local data and images. Keep it secure. The checksum detects corruption and provides no proof of origin or protection from deliberate changes.')}</p>
          {!backup.supported&&<p role="alert">{t('当前环境不可使用 Web Crypto。','Web Crypto is unavailable in this context.')}</p>}
          {exporting&&<label className="domain-setting"><span>{t('压缩记录（文件更小）','Compress records (smaller file)')}</span><input className="legacy-switch" type="checkbox" checked={compressRecords} disabled={busy||confirming} onChange={event=>setCompressRecords(event.currentTarget.checked)}/></label>}
          {compressionFallback&&<p>{t('当前浏览器不支持 gzip，已生成未压缩记录的备份。','Gzip is unavailable in this browser. The backup contains uncompressed records.')}</p>}
          {!exporting&&<>
            <button type="button" disabled={restoring} onClick={()=>{cancelCheck();input.current?.click()}}>{t('选择 V3 文件','Choose V3 file')}</button>
            <input type="file" hidden ref={input} accept=".ftbackup,application/octet-stream" aria-label={t('V3 文件','V3 file')} onChange={event=>{
              const selected=event.currentTarget.files?.[0];event.currentTarget.value='';
              if(!selected||restoring)return;
              cancelCheck();
              clearPreview();
              setCancelled(false);
              if(selected.size>backup.maxBytes){setFile(undefined);setError('v3-size');return}
              setError('');setFile(selected);
            }}/>
            {file&&<p className="legacy-meta">{file.name}</p>}
          </>}
          {busy&&restoring&&<p role="status">{t('正在处理备份…','Processing backup…')}</p>}
          {busy&&exporting&&<p role="status" data-v3-phase={phase}>{phase==='encoding'?t('正在编码备份…','Encoding backup…'):
            phase==='validating'?t('正在验证并打包备份数据…','Validating and packing backup data…'):
            phase==='checksumming'?t('正在计算备份校验和…','Computing the backup checksum…'):
            t('正在读取本地数据快照…','Reading a snapshot of local data…')}</p>}
          {busy&&!exporting&&!restoring&&<p role="status" data-v3-phase={phase}>{phase==='reading'?t('正在读取文件…','Reading file…'):
            phase==='checksumming'?t('正在验证文件校验和…','Verifying the file checksum…'):
            phase==='validating'?t('正在验证备份结构和引用…','Validating backup structure and references…'):
            t('正在准备检查…','Preparing to inspect…')}</p>}
          {cancelled&&<p role="status">{exporting?
            t('已取消生成备份，未发起下载。可以重试。','Backup generation cancelled. No download started. You can try again.'):
            t('已取消检查。可以使用当前文件重试。','Inspection cancelled. You can retry the current file.')}</p>}
          {download==='started'&&<p role="status">{t('已发起下载，请在浏览器中确认文件已保存。','Download started. Confirm the file was saved in your browser.')}</p>}
          {download==='confirmed'&&<p role="status">{t('已记录你的保存确认。','Your save confirmation was recorded.')}</p>}
          {error&&<p role="alert" className="legacy-backup-error">{errors[error]||errors.failed}</p>}
          {result&&<section aria-label={t('备份摘要','Backup summary')}>
            <p>V3 · <time dateTime={result.created}>{result.created}</time></p>
            <p>{t('文件校验和与内容检查通过。','Checksum and content checks passed.')}</p>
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
            <p>{t('覆盖前会发起下载当前数据的未加密 V3 安全备份。请妥善保存，并确认它可读取后再继续。','Before replacement, the app starts an unencrypted V3 safety backup download. Store it securely and confirm it is readable before continuing.')}</p>
          </section>}
        </div>
      </div>
      <footer><button type="button" disabled={restoring} onClick={exporting&&busy?()=>cancelExport(true):callback}>{exporting&&busy?text.cancel:text.close}</button>
        {busy&&!exporting&&!restoring&&<button type="button" onClick={()=>cancelCheck(true)}>{t('取消检查','Cancel inspection')}</button>}
        {preview?<button type="button" className="primary" disabled={busy||blocked} onClick={()=>void restore(callback)}>{t('替换数据并恢复 V3','Replace data and restore V3')}</button>:
          <button ref={submitButton} className={download==='started'?undefined:'primary'} disabled={!backup.supported||busy||confirming||(!exporting&&!file)}>
            {exporting?t('下载备份','Download backup'):t('检查文件','Inspect file')}
          </button>}
        {download==='started'&&<button type="button" className="primary" disabled={confirming} onClick={()=>void confirmSave()}>{t('我已保存','I saved it')}</button>}</footer>
    </form>
  }</Dialog>;
}
