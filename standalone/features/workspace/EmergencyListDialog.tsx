import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {Entity,EmergencyListSummary,EmergencyFocusSummary,CoreServices} from '../../services/core.mjs';
import {Dialog,DialogTile,useWindowClose} from './Dialog';
import {SettingsSelect} from './SoundSettings';
import {useWorkspace} from './Context';
import {localDateKey} from '../../domain/focus-exports.mjs';

export const emergencyExportLabel=['应急导出清单','Emergency list export'] as const;
export const emergencyRestoreLabel=['恢复应急清单','Restore emergency list'] as const;
export const emergencyFocusExportLabel=['应急导出专注历史','Emergency focus history export'] as const;
export const emergencyFocusRestoreLabel=['恢复应急专注历史','Restore emergency focus history'] as const;

type BatchProps={mode:'export'|'restore';projects:readonly Entity[];close():void;kind?:'list'|'focus'};
type ListAccess=Pick<CoreServices['emergencyList'],'supported'|'exportList'>&Partial<Pick<CoreServices['emergencyList'],'prepare'>>;
type FocusAccess=Pick<CoreServices['emergencyFocus'],'supported'|'exportRange'>&Partial<Pick<CoreServices['emergencyFocus'],'prepare'|'prepareMany'>>;
export function EmergencyListDialog(props:BatchProps) {
  const {services,text,run,busy,blocked}=useWorkspace();
  return <EmergencyBatchPanel {...props} listAccess={services.emergencyList} focusAccess={services.emergencyFocus}
    locale={services.language.locale} text={text} run={run} busy={busy} blocked={blocked}/>;
}
export function EmergencyBatchPanel({mode,projects,close,kind='list',listAccess,focusAccess,locale,text,run,busy=false,blocked=false,rescue=false}:
 BatchProps&{listAccess:ListAccess;focusAccess:FocusAccess;locale:string;text:{close:string;cancel:string};run?:(action:()=>Promise<unknown>)=>Promise<boolean>;busy?:boolean;blocked?:boolean;rescue?:boolean}) {
  const focus=kind==='focus',api=focus?focusAccess:listAccess;
  const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const closing=useWindowClose(close,rescue), live=useRef(true), revision=useRef(0), job=useRef<AbortController|null>(null);
  const [first,setFirst]=useState(localDateKey(Date.now())),[last,setLast]=useState(localDateKey(Date.now()));
  const [list,setList]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [result,setResult]=useState<EmergencyListSummary|EmergencyFocusSummary>(),[preview,setPreview]=useState<Awaited<ReturnType<CoreServices['emergencyList']['prepare']>>|Awaited<ReturnType<CoreServices['emergencyFocus']['prepare']>>|Awaited<ReturnType<CoreServices['emergencyFocus']['prepareMany']>>>();
  const [restored,setRestored]=useState(false);
  const folders=new Map(projects.filter(row=>row.type===2000&&row.state===0&&row.parentId==='').map(row=>[row.id,String(row.name)]));
  const lists=projects.filter(row=>row.type===1000&&row.state===0&&row.isDefault===false&&
    (row.parentId===''||folders.has(String(row.parentId))||typeof row.emergencyFolder==='string'));
  const validRange=!!first&&!!last&&first<=last;
  const exporting=mode==='export', input=useRef<HTMLInputElement>(null),body=useRef<HTMLDivElement>(null);
  useEffect(()=>{live.current=true;return()=>{live.current=false;revision.current++;job.current?.abort()}},[]);
  useEffect(()=>{
    if(!rescue)return;
    const stop=()=>{revision.current++;job.current?.abort();setWorking(false)};
    addEventListener('pagehide',stop);return()=>removeEventListener('pagehide',stop);
  },[rescue]);
  // Reveal the result in the one internal scroll surface; keep the tile
  // heading and footer fixed even when the message extends a narrow dialog.
  useLayoutEffect(()=>{if((result||preview||restored||error)&&body.current)body.current.scrollTop=body.current.scrollHeight},[result,preview,restored,error]);
  function cancel(){revision.current++;job.current?.abort();setWorking(false);setError('')}
  function dismiss(){if(busy)return;live.current=false;revision.current++;job.current?.abort();closing.close()}
  const errors:Record<string,string>={
    'incompatible-client':t('无法安全核实版本；请保留资料，使用兼容版本。','The data version cannot be safely verified. Keep the data and use a compatible version.'),
    'rescue-busy':t('资料维护中或被占用。请关闭其他标签页后重新检查。','Data maintenance is pending or busy. Close other tabs and check again.'),
    'rescue-no-library':t('未发现已受保护的本地资料库。','No protected local data library was found.'),
    'rescue-scope':t('清单或记录不在本次支持范围内。未生成或写入部分数据，请尝试其他清单。','The list or a record is outside the supported scope. No partial batch was exported or written. Try another list.'),
    'rescue-empty':focus?t('该区间没有可恢复的专注记录。','This range has no recoverable focus records.'):t('该清单没有可恢复的任务。','This list has no recoverable tasks.'),
    'rescue-size':focus?t('超过 1 MiB 或 200 条索引记录的应急批次上限，请缩短日期区间。','The batch exceeds 1 MiB or 200 indexed records. Choose a shorter date range.'):t('应急档或目标库超出安全核对范围。请尝试其它清单，或恢复到单独的资料库。','The batch or destination exceeds the verification limits. Try another list or restore into a separate data library.'),
    'rescue-selection-size':t('一次最多选择 4 个文件，每档 1 MiB、200 条索引记录，合计最多 4 MiB、800 条。未处理整个选集。','Select at most 4 files, each up to 1 MiB and 200 indexed records, totaling at most 4 MiB and 800 rows. The whole selection was rejected.'),
    'rescue-selection-overlap':t('选中的文件日期区间重叠或具有相同记录标识。整个选集未处理；请选择不重叠的批次。','Selected files have overlapping date ranges or record IDs. The whole selection was rejected; choose non-overlapping batches.'),
    'rescue-range':t('日期区间无效或超过 31 个当地自然日。','Invalid range or more than 31 local calendar days.'),
    'rescue-focus-scope':t('区间内存在不支持或尚未结束的记录，整批未处理。请缩短区间。','The range contains an unsupported or unfinished record. The entire batch was rejected. Choose a shorter range.'),
    'rescue-reference':t('必要的任务、子任务或清单引用缺失或不可用，未处理整批。','A required task, subtask or list reference is missing or unavailable. The entire batch was rejected.'),
    'rescue-reference-conflict':t('目标任务或子任务身份与备份不一致，整批未写入。','The destination task or subtask identity conflicts with the backup. Nothing was written.'),
    'rescue-focus-session':t('批次记录仍关联当前计时会话，整批未处理。','A record belongs to the current timer session. The entire batch was rejected.'),
    'rescue-format':t('不是此入口支持的应急批次文件。','This is not an emergency batch supported by this entry.'),
    'rescue-incomplete':t('批次或记录数不完整；本版只接受独立的 1/1 批次。','Batch or record counts are incomplete. This version accepts only self-contained 1/1 batches.'),
    'rescue-checksum':t('校验和不匹配，文件可能损坏。未写入数据。','Checksum mismatch. The file may be damaged. No data was written.'),
    'rescue-duplicate':t('此批次的全部原始记录已存在，未重复写入。','All original records in this batch already exist. Nothing was added twice.'),
    'rescue-conflict':t('目标存在相同标识或关联冲突，整批未写入。请在独立资料库恢复。','The destination contains conflicting IDs or references. Nothing was written. Restore in a separate data library.'),
    'rescue-links':t('存在缺失或不受支持的标签、专注、日程或计时关联，整批未处理。','A tag, focus, schedule or timer link is missing or unsupported. The entire batch was rejected.'),
    'rescue-unavailable':t('当前环境无法计算完整性校验。','Integrity checks are unavailable in this context.'),
    failed:exporting?t('操作未完成，未确认的下载不算保存。请检查数据维护状态或重试。','The operation did not complete. An unconfirmed download is not a saved file. Check data maintenance or retry.'):
      t('无法读取文件或写入目标资料库。请检查本地维护状态和存储容量后重试；不会部分添加。','Could not read the file or write to the destination library. Check local maintenance and storage availability, then retry. No partial batch is added.'),
  };
  function failure(value:unknown){setError((value as {code?:string})?.code||'failed')}
  async function save(){
    if(working||!(focus?validRange:lists.some(row=>row.id===list))||!api.supported)return;
    const key=++revision.current,controller=new AbortController();job.current=controller;setWorking(true);setError('');setResult(undefined);
    try {
      const output=focus?await focusAccess.exportRange(first,last,controller.signal):await listAccess.exportList(list,controller.signal);
      if(!live.current||revision.current!==key)return;
      const url=URL.createObjectURL(output.file),link=document.createElement('a');
      try {link.href=url;link.download='FocusTodo-emergency-'+kind+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ftrescue';document.body.append(link);link.click()}
      finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
      setResult(output.summary);
    }catch(value){if(live.current&&revision.current===key)failure(value)}
    finally{if(live.current&&revision.current===key)setWorking(false)}
  }
  async function inspect(files:File[]){
    if(rescue||!api.prepare||!files.length||files.length>1&&(!focus||!focusAccess.prepareMany))return;
    job.current?.abort();const key=++revision.current,controller=new AbortController();job.current=controller;setWorking(true);setError('');setPreview(undefined);setRestored(false);
    try{const candidate=focus&&files.length>1?await focusAccess.prepareMany!(files,controller.signal):await api.prepare(files[0],controller.signal);if(live.current&&revision.current===key)setPreview(candidate)}
    catch(value){if(live.current&&revision.current===key)failure(value)}
    finally{if(live.current&&revision.current===key)setWorking(false)}
  }
  async function restore(){
    if(!preview||restored||busy||blocked||rescue||!run)return;
    setError('');
    const success=await run(async()=>{try{await preview.restore()}catch(value){failure(value);
      // A multi-selection whose destination changed must be inspected again.
      if('batches' in preview.summary&&['rescue-duplicate','rescue-conflict','rescue-reference','rescue-reference-conflict','rescue-focus-session','incompatible-client'].includes((value as {code?:string})?.code||''))setPreview(undefined);
      throw value}});
    if(success&&live.current)setRestored(true);
  }
  const info=exporting?result:preview?.summary;
  const title=focus?(exporting?t(...emergencyFocusExportLabel):t(...emergencyFocusRestoreLabel)):(exporting?t(...emergencyExportLabel):t(...emergencyRestoreLabel));
  const className="legacy-backup-dialog local-data-check v3-backup-dialog emergency-list-dialog";
  const content=
    <form onSubmit={event=>{event.preventDefault();void (exporting?save():restore())}}>
      <div className="v3-backup-scroll"><div className="v3-backup-body" ref={body} data-local-scroll tabIndex={0}>
        <p>{focus?t('普通完整备份失败时，可独立救出按结束日期选取的专注历史。应急档不是完整 V3，不能作为覆盖或清空凭据。未加密，请妥善保管。','If the full backup fails, rescue focus history by its end date. This unencrypted emergency file is not a full V3 backup and cannot authorize replacement or deletion.'):
          t('普通完整备份失败时，可救出一个符合条件的自定义清单及其直属文件夹。应急文件未加密，不能用于覆盖或清空原库。','If the full backup fails, rescue one eligible custom list and its parent folder. Emergency files are unencrypted and cannot authorize replacement or deletion.')}</p>
        {exporting&&focus&&<div className="emergency-focus-range">
          <label>{t('开始日期','Start date')}<input type="date" aria-label={t('开始日期','Start date')} value={first} disabled={working} onChange={e=>{setFirst(e.target.value);setResult(undefined);setError('')}}/></label>
          <label>{t('结束日期（含当天）','End date (inclusive)')}<input type="date" aria-label={t('结束日期（含当天）','End date (inclusive)')} value={last} disabled={working} onChange={e=>{setLast(e.target.value);setResult(undefined);setError('')}}/></label>
          <p className="legacy-meta">{t('当地时区','Local time zone')}：{Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
        </div>}
        {focus?<><p>{t('独立 1/1 批次，最多 31 个当地自然日、200 条索引记录、1 MiB。按结束日期选择整条记录，不拆分跨午夜记录；已删除记录计数排除。其他区间、无有效结束日期索引的记录、任务正文、日程、设置和森林账本不包含。','Self-contained 1/1 batch: up to 31 local days, 200 indexed records and 1 MiB. Whole records are selected by end date, not split at midnight. Deleted rows are counted and excluded. Other dates, unindexed rows, task content, schedules, settings and forest accounts are excluded.')}</p>
          <p>{t('恢复只新增原始标识；任务与子任务引用必须在目标库存在且身份一致。恢复的历史计入统计，但永久不再产生阳光或专注成就奖励；完整 V3 保留此标记，有损 V2 不包含这些记录。','Restore adds original IDs only. Referenced tasks and subtasks must already exist and match in the destination. Restored history counts in reports but never earns sunlight or focus achievement rewards. Full V3 preserves this flag; lossy V2 omits these records.')}</p></>:<p>{t('独立 1/1 批次，最多 50 个未完成任务、100 个未完成子任务、50 个标签、100 条关联日程和 200 条关联专注记录，合计 1 MiB。专注历史计入统计，且不再结算阳光或专注成就。支持尚无系列 ID 的首次重复任务。已有重复系列、提醒、回收站和计时关联仍会阻挡整批。','Self-contained 1/1 batch, up to 50 unfinished tasks, 100 unfinished subtasks, 50 tags, 100 linked schedules and 200 linked focus records within 1 MiB. Restored history counts in reports without granting sunlight or focus achievement rewards. The first occurrence of a repeating task without a series ID is supported. Existing series, reminders, Trash and timer links still block the entire batch.')}</p>}
        {!api.supported&&<p role="alert">{errors['rescue-unavailable']}</p>}
        {exporting?focus?null:<><div className="domain-setting"><span>{t('选择清单','Choose list')}</span><SettingsSelect fitDialog searchable={false} aria-label={t('选择清单','Choose list')} value={list} disabled={working} onChange={event=>{setList(event.target.value);setResult(undefined);setError('')}}>
          <option value="">{t('请选择','Select a list')}</option>{lists.map(row=>{
            const folder=row.emergencyFolder||folders.get(String(row.parentId));
            return <option key={row.id} value={row.id}>{folder?`${folder} / ${row.name}`:String(row.name)}</option>;
          })}</SettingsSelect></div>
          {!lists.length&&<p>{t('没有符合条件的自定义清单。','No eligible custom lists are available.')}</p>}
        </>:<>
          <p>{t('仅新增，保留原始标识；重复或冲突整批拒绝，不改当前任务、设置或阳光。建议在独立资料库恢复。','Add only, preserving original IDs. Duplicate or conflicting batches are rejected without changing current tasks, settings or sunlight. Restore in a separate data library.')}</p>
          {focus&&<p>{t('可一次选择 1–4 个独立文件（合计最多 4 MiB、800 条索引记录），只恢复所选文件中的记录，不代表完整历史。日期区间不得重叠，任一批次错误将拒绝整个选集。','Choose 1–4 independent files (up to 4 MiB and 800 indexed records in total). Only records in the selected files are restored, not a complete history. Date ranges must not overlap; any invalid batch rejects the entire selection.')}</p>}
          <button type="button" disabled={busy||working} onClick={()=>input.current?.click()}>{t('选择应急文件','Choose emergency file')}</button>
          <input ref={input} hidden type="file" multiple={focus} accept=".ftrescue,application/octet-stream" aria-label={t('应急文件','Emergency file')} onChange={event=>{const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value='';if(files.length)void inspect(files)}}/>
        </>}
        {working&&<p role="status">{t('正在读取并校验此批次…','Reading and checking this batch…')}</p>}
        {info&&<section aria-label={t('批次摘要','Batch summary')}>
          {'batches' in info?<><p>{t('选中文件','Selected files')} {info.batches.length} · {t('专注记录','Focus records')} {info.records} · {t('排除已删除','Deleted excluded')} {info.deleted}</p>
            {info.batches.map((batch,index)=><div key={index}><p data-selectable>{index+1}. {batch.first} – {batch.last} · {batch.zone}</p>
              <p>{t('专注记录','Focus records')} {batch.records} · {t('排除已删除','Deleted excluded')} {batch.deleted} · {t('任务引用','Task references')} {batch.taskRefs} · {t('子任务引用','Subtask references')} {batch.subtaskRefs}</p></div>)}
            <p>{t('已核对每档目标引用；确认时将重新检查并原子新增整个选集。','Destination references checked for each file. Confirm to recheck and add the entire selection atomically.')}</p></>:'records' in info?<><p data-selectable>{info.first} – {info.last} · {info.zone}</p>
            <p>{t('批次 1/1 · 专注记录','Batch 1/1 · Focus records')} {info.records} · {t('排除已删除','Deleted excluded')} {info.deleted}</p>
            <p>{t('任务引用','Task references')} {info.taskRefs} · {t('子任务引用','Subtask references')} {info.subtaskRefs}</p></>:
            <><p data-selectable>{info.name}</p>{info.folder&&<p data-selectable>{t('直属文件夹','Parent folder')} · {info.folder}</p>}
              <p>{t('批次 1/1 · 清单','Batch 1/1 · List')} {info.lists} · {t('任务','Tasks')} {info.tasks} · {t('子任务','Subtasks')} {info.subtasks}{info.tags!==undefined&&<> · {t('标签','Tags')} {info.tags}</>}{info.schedules!==undefined&&<> · {t('关联日程','Linked schedules')} {info.schedules}</>}{info.focusRecords!==undefined&&<> · {t('关联专注记录','Linked focus records')} {info.focusRecords}</>}</p></>}
          <p>{exporting?t('已生成 SHA-256 校验和（非认证）','SHA-256 checksum generated (not authentication)'):t('SHA-256 完整性校验通过（非认证）','SHA-256 integrity check passed (not authentication)')}</p>
        </section>}
        {result&&<p role="status">{t('已发起下载，请确认文件已保存。','Download started. Confirm the file was saved.')}</p>}
        {restored&&<p role="status">{info&&'batches' in info?t('已新增整个选集，未覆盖现有资料。','Selected batches added without replacing existing data.'):t('已新增此批次，未覆盖现有资料。','Batch added without replacing existing data.')}</p>}
        {error&&<p role="alert" className="legacy-backup-error">{errors[error]||errors.failed}</p>}
      </div></div>
      <footer><button type="button" disabled={busy} onClick={working?cancel:dismiss}>{working?text.cancel:text.close}</button>
        <button className="primary" disabled={!api.supported||working||busy||blocked||(exporting?!(focus?validRange:list):!preview||restored)}>{exporting?t('下载应急批次','Download emergency batch'):info&&'batches' in info?t('确认新增全部所选批次','Add all checked batches'):t('确认新增批次','Add checked batch')}</button></footer>
    </form>;
  return rescue?<section className={'workspace-dialog '+className+' rescue-card'} aria-label={title}>
    <header className="legacy-dialog-tile-heading"><DialogTile/><h2>{title}</h2></header>{content}
  </section>:<Dialog appTile className={className} title={title} motion={closing.motion} close={dismiss}>{content}</Dialog>;
}
