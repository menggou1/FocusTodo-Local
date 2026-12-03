import {useRef,useState} from 'react';
import type {BackupInspection,StoreName} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

const categories = [
  ['Project','清单、文件夹、标签及系统视图','Lists, folders, tags and system views'],
  ['Task','任务','Tasks'],
  ['Subtask','子任务','Subtasks'],
  ['Schedule','日程','Schedules'],
  ['Pomodoro','专注记录','Focus records'],
  ['TimerSession','计时会话','Timer sessions'],
  ['Group','群组','Groups'],
  ['GroupUser','群组成员','Group members'],
  ['Message','消息','Messages'],
] as const satisfies readonly (readonly [StoreName,string,string])[];

function summarize({data,format}:BackupInspection) {
  const date = typeof data.meta.exportDate === 'string' ? new Date(data.meta.exportDate) : null;
  // Both exporters record UTC in toISOString() form. Do not infer from a
  // filename, file timestamp or a loosely parsed date in the supplied JSON.
  const exportDate = date && Number.isFinite(date.valueOf()) && date.toISOString() === data.meta.exportDate ? date : null;
  const counts = categories.map(([key])=>{
    const rows = Object.hasOwn(data.indexedDB,key) ? data.indexedDB[key] : undefined;
    return Array.isArray(rows) ? rows.length : null;
  });
  return {version:data.meta.exportVersion,format,exportDate,counts};
}

type State =
  | {kind:'empty'|'loading'|'oversize'|'invalid'}
  | {kind:'result';summary:ReturnType<typeof summarize>};

export function HistoricalBackupCheck({close}:{close():void}) {
  const {services,text}=useWorkspace();
  const locale=services.language.locale;
  const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const title=t('检查历史备份','Check historical backup');
  const unknown=t('未知','Unknown');
  const input=useRef<HTMLInputElement>(null);
  const [state,setState]=useState<State>({kind:'empty'});
  const limit=services.backup.maxBytes/1000000;

  async function inspect(file:File) {
    if(file.size>services.backup.maxBytes){setState({kind:'oversize'});return}
    setState({kind:'loading'});
    try {
      const checked=await services.backup.inspect(file);
      setState({kind:'result',summary:summarize(checked)});
    } catch {
      // Existing validators can include identifiers from the supplied file.
      setState({kind:'invalid'});
    }
  }

  return <Dialog className="legacy-backup-dialog local-data-check historical-backup-check" title={title} close={close}>{dismiss=><>
    <div className="historical-backup-scroll">
      <p className="legacy-meta">{t('选择 V1/V2 JSON 或 Gzip 文件进行只读检查。取消选择会保留上一份结果。','Choose a V1/V2 JSON or Gzip file for a read-only check. Cancelling the file picker keeps the previous result.')}</p>
      <input ref={input} hidden type="file" accept=".json,.gz,.gzip,application/json,application/gzip"
        aria-label={title} onChange={event=>{
          const file=event.currentTarget.files?.[0];
          event.currentTarget.value='';
          if(file)void inspect(file);
        }}/>
      {state.kind==='loading'&&<p role="status">{t('正在检查备份…','Checking backup…')}</p>}
      {state.kind==='oversize'&&<p className="legacy-backup-error" role="alert">{t(`备份文件超过 ${limit} MB 大小限制。`,`The backup file exceeds the ${limit} MB size limit.`)}</p>}
      {state.kind==='invalid'&&<p className="legacy-backup-error" role="alert">{t('无法读取或校验此备份。请选择受支持且未损坏的 V1/V2 文件。','Could not read or validate this backup. Choose a supported, undamaged V1/V2 backup.')}</p>}
      {state.kind==='result'&&<section aria-label={t('备份摘要','Backup summary')}>
        <p role="status">V{state.summary.version} · {state.summary.format==='gzip'?'Gzip':'JSON'}</p>
        <p>{t('备份标注的导出时间','Export time recorded in the backup')}{t('：',': ')}
          {state.summary.exportDate
            ? <time dateTime={state.summary.exportDate.toISOString()}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(state.summary.exportDate)} UTC</time>
            : unknown}</p>
        <p>{t('旧格式，无法验证真实性或是否被篡改。','Legacy format. The authenticity of this backup and whether it has been tampered with cannot be verified.')}</p>
        <table className="legacy-backup-analysis"><caption>{t('文件中的记录数（含软删除记录）','Rows in the file (including soft-deleted rows)')}</caption>
          <tbody>{categories.map(([key,zh,en],index)=><tr key={key}><th scope="row">{t(zh,en)}</th>
            <td>{state.summary.counts[index]??unknown}</td></tr>)}</tbody>
        </table>
      </section>}
    </div>
    <footer>
      <button type="button" disabled={state.kind==='loading'} onClick={()=>input.current?.click()}>{t('选择备份文件','Choose backup file')}</button>
      <button type="button" onClick={dismiss}>{text.close}</button>
    </footer>
  </>}</Dialog>;
}
