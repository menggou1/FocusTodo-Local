import {useEffect,useRef,useState} from 'react';
import {Dialog,useWindowClose} from './Dialog';
import {useWorkspace} from './Context';

export function V3BackupDialog({mode,close}:{mode:'export'|'inspect';close():void}) {
  const {services,text}=useWorkspace();
  const backup=services.backupV3, exporting=mode==='export';
  const closing=useWindowClose(close);
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [pass,setPass]=useState(''),[confirm,setConfirm]=useState('');
  const [file,setFile]=useState<File>(),[busy,setBusy]=useState(false);
  const [result,setResult]=useState<Awaited<ReturnType<typeof backup.inspect>>>();
  const [error,setError]=useState(''),[downloaded,setDownloaded]=useState(false);
  const input=useRef<HTMLInputElement>(null),live=useRef(true),working=useRef(false);
  useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  function dismiss(callback:()=>void) {live.current=false;setPass('');setConfirm('');callback()}

  async function submit() {
    if(working.current||!backup.supported||(!exporting&&!file))return;
    setError('');setResult(undefined);setDownloaded(false);
    if(exporting&&pass!==confirm){setError('mismatch');return}
    const submitted=pass;
    setPass('');setConfirm('');setBusy(true);working.current=true;
    try {
      if(exporting){
        const data=await backup.export(submitted);
        if(!live.current)return;
        const url=URL.createObjectURL(data),link=document.createElement('a');
        link.href=url;link.download='FocusTodo-V3-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ftbackup';
        document.body.append(link);
        try {link.click();setDownloaded(true)}
        finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
      } else if(file) {
        const summary=await backup.inspect(file,submitted);
        if(live.current)setResult(summary);
      }
    } catch (failure) {
      if(live.current)setError((failure as {code?:string})?.code||'failed');
    } finally {
      working.current=false;
      if(live.current)setBusy(false);
    }
  }

  const errors:Record<string,string>={
    mismatch:t('两次输入的口令不一致。','The passphrases do not match.'),
    'v3-passphrase':t('口令至少需要 12 个字符，UTF-8 编码最多 1024 字节。','Use at least 12 characters and at most 1024 UTF-8 bytes.'),
    'v3-size':t('文件超过 32 MiB 大小限制。','The file exceeds the 32 MiB limit.'),
    'v3-format':t('文件不完整，或其 V3 版本不受支持。','The file is truncated or uses an unsupported V3 format.'),
    'v3-auth':t('无法解锁。口令不正确，或文件已损坏或被修改。','Could not unlock the file. The passphrase is incorrect, or the file is damaged or changed.'),
    'v3-content':t('数据含有此预览不支持的字段或引用。请保留 V1/V2 备份。','The data contains fields or references this preview does not support. Keep a V1/V2 backup.'),
    failed:t('操作未完成，请重试。','The operation could not be completed. Try again.'),
  };
  const labels:Record<string,string>={Project:t('项目与清单','Projects and lists'),Task:t('任务','Tasks'),Subtask:t('子任务','Subtasks'),
    Pomodoro:t('专注记录','Focus records'),Schedule:t('日程','Schedules'),Group:t('群组','Groups'),
    GroupUser:t('群组成员','Group members'),Message:t('消息','Messages'),TimerSession:t('计时会话','Timer sessions')};

  return <Dialog className="legacy-backup-dialog local-data-check v3-backup-dialog" title={exporting?t('下载 V3 加密备份','Download encrypted V3 backup'):t('检查 V3 加密备份','Inspect encrypted V3 backup')} motion={closing.motion} close={()=>dismiss(closing.close)}>{callback=>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <p>{t('V3 目前仅支持下载和只读检查。需要恢复数据时，请同时保留可导入的 V1/V2 备份。','V3 currently supports download and read-only inspection. Keep an importable V1/V2 backup for restoring your data.')}</p>
      {!backup.supported&&<p role="alert">{t('当前环境不可使用 Web Crypto。','Web Crypto is unavailable in this context.')}</p>}
      {!exporting&&<>
        <button type="button" disabled={busy} onClick={()=>input.current?.click()}>{t('选择 V3 文件','Choose V3 file')}</button>
        <input type="file" hidden ref={input} accept=".ftbackup,application/octet-stream" aria-label={t('V3 文件','V3 file')} onChange={event=>{
          const selected=event.currentTarget.files?.[0];event.currentTarget.value='';
          if(!selected)return;
          setResult(undefined);
          if(selected.size>backup.maxBytes){setFile(undefined);setError('v3-size');return}
          setError('');setFile(selected);
        }}/>
        {file&&<p className="legacy-meta">{file.name}</p>}
      </>}
      <label>{t('备份口令','Backup passphrase')}<input type="password" autoComplete={exporting?'new-password':'off'} maxLength={1024}
        required value={pass} disabled={busy||!backup.supported} onChange={e=>setPass(e.currentTarget.value)}/></label>
      {exporting&&<label>{t('确认口令','Confirm passphrase')}<input type="password" autoComplete="new-password" maxLength={1024}
        required value={confirm} disabled={busy||!backup.supported} onChange={e=>setConfirm(e.currentTarget.value)}/></label>}
      {exporting&&<p className="legacy-meta">{t('请使用独立口令，至少 12 个字符。忘记口令后无法解锁该文件。','Use a unique passphrase of at least 12 characters. The file cannot be unlocked if you lose it.')}</p>}
      {busy&&<p role="status">{t('正在处理备份…','Processing backup…')}</p>}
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
        </tbody></table>
      </section>}
      <footer><button type="button" onClick={callback}>{busy?text.cancel:text.close}</button>
        <button className="primary" disabled={!backup.supported||busy||!pass||(exporting?!confirm:!file)}>
          {exporting?t('加密并下载','Encrypt and download'):t('解锁并检查','Unlock and inspect')}
        </button></footer>
    </form>
  }</Dialog>;
}
