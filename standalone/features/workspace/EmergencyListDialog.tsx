import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {Entity,EmergencyListSummary,CoreServices} from '../../services/core.mjs';
import {Dialog,useWindowClose} from './Dialog';
import {SettingsSelect} from './SoundSettings';
import {useWorkspace} from './Context';

export const emergencyExportLabel=['应急导出清单','Emergency list export'] as const;
export const emergencyRestoreLabel=['恢复应急清单','Restore emergency list'] as const;

export function EmergencyListDialog({mode,projects,close}:{mode:'export'|'restore';projects:readonly Entity[];close():void}) {
  const {services,text,run,busy,blocked}=useWorkspace(), api=services.emergencyList;
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const closing=useWindowClose(close), live=useRef(true), revision=useRef(0), job=useRef<AbortController|null>(null);
  const [list,setList]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [result,setResult]=useState<EmergencyListSummary>(),[preview,setPreview]=useState<Awaited<ReturnType<CoreServices['emergencyList']['prepare']>>>();
  const [restored,setRestored]=useState(false);
  const lists=projects.filter(row=>row.type===1000&&row.state===0&&row.parentId===''&&row.isDefault===false);
  const exporting=mode==='export', input=useRef<HTMLInputElement>(null),body=useRef<HTMLDivElement>(null);
  useEffect(()=>{live.current=true;return()=>{live.current=false;revision.current++;job.current?.abort()}},[]);
  // Reveal the result in the one internal scroll surface; keep the tile
  // heading and footer fixed even when the message extends a narrow dialog.
  useLayoutEffect(()=>{if((result||preview||restored||error)&&body.current)body.current.scrollTop=body.current.scrollHeight},[result,preview,restored,error]);
  function cancel(){revision.current++;job.current?.abort();setWorking(false);setError('')}
  function dismiss(){if(busy)return;live.current=false;revision.current++;job.current?.abort();closing.close()}
  const errors:Record<string,string>={
    'rescue-scope':t('清单或记录不在本次支持范围内。未生成或写入部分数据，请尝试其他清单。','The list or a record is outside the supported scope. No partial batch was exported or written. Try another list.'),
    'rescue-empty':t('该清单没有可恢复的任务。','This list has no recoverable tasks.'),
    'rescue-size':t('超过 1 MiB、50 个任务或 100 个子任务的应急批次上限。','The emergency batch exceeds 1 MiB, 50 tasks or 100 subtasks.'),
    'rescue-format':t('不是受支持的应急清单文件。','This is not a supported emergency list file.'),
    'rescue-incomplete':t('批次或记录数不完整；本版只接受独立的 1/1 批次。','Batch or record counts are incomplete. This version accepts only self-contained 1/1 batches.'),
    'rescue-checksum':t('校验和不匹配，文件可能损坏。未写入数据。','Checksum mismatch. The file may be damaged. No data was written.'),
    'rescue-duplicate':t('此批次的全部原始记录已存在，未重复写入。','All original records in this batch already exist. Nothing was added twice.'),
    'rescue-conflict':t('目标存在相同标识或关联冲突，整批未写入。请在独立资料库恢复。','The destination contains conflicting IDs or references. Nothing was written. Restore in a separate data library.'),
    'rescue-links':t('存在专注、日程或计时关联，当前应急范围不支持；整批未处理。','Focus, schedule or timer links are present and outside this emergency scope. The entire batch was rejected.'),
    'rescue-unavailable':t('当前环境无法计算完整性校验。','Integrity checks are unavailable in this context.'),
    failed:exporting?t('操作未完成，未确认的下载不算保存。请检查数据维护状态或重试。','The operation did not complete. An unconfirmed download is not a saved file. Check data maintenance or retry.'):
      t('无法读取文件或写入目标资料库。请检查本地维护状态和存储容量后重试；不会部分添加。','Could not read the file or write to the destination library. Check local maintenance and storage availability, then retry. No partial batch is added.'),
  };
  function failure(value:unknown){setError((value as {code?:string})?.code||'failed')}
  async function save(){
    if(working||!lists.some(row=>row.id===list)||!api.supported)return;
    const key=++revision.current,controller=new AbortController();job.current=controller;setWorking(true);setError('');setResult(undefined);
    try {
      const output=await api.exportList(list,controller.signal);
      if(!live.current||revision.current!==key)return;
      const url=URL.createObjectURL(output.file),link=document.createElement('a');
      try {link.href=url;link.download='FocusTodo-emergency-list-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ftrescue';document.body.append(link);link.click()}
      finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
      setResult(output.summary);
    }catch(value){if(live.current&&revision.current===key)failure(value)}
    finally{if(live.current&&revision.current===key)setWorking(false)}
  }
  async function inspect(file:File){
    job.current?.abort();const key=++revision.current,controller=new AbortController();job.current=controller;setWorking(true);setError('');setPreview(undefined);setRestored(false);
    try{const candidate=await api.prepare(file,controller.signal);if(live.current&&revision.current===key)setPreview(candidate)}
    catch(value){if(live.current&&revision.current===key)failure(value)}
    finally{if(live.current&&revision.current===key)setWorking(false)}
  }
  async function restore(){
    if(!preview||restored||busy||blocked)return;
    setError('');
    const success=await run(async()=>{try{await preview.restore()}catch(value){failure(value);throw value}});
    if(success&&live.current)setRestored(true);
  }
  const info=exporting?result:preview?.summary;
  return <Dialog appTile className="legacy-backup-dialog local-data-check v3-backup-dialog emergency-list-dialog" title={exporting?t(...emergencyExportLabel):t(...emergencyRestoreLabel)} motion={closing.motion} close={dismiss}>
    <form onSubmit={event=>{event.preventDefault();void (exporting?save():restore())}}>
      <div className="v3-backup-scroll"><div className="v3-backup-body" ref={body} data-local-scroll tabIndex={0}>
        <p>{t('普通完整备份失败时，可单独救出一个符合条件的根级自定义清单。应急文件不是完整 V3，不能用于覆盖或清空原库。未加密，请妥善保管。','If the full backup fails, rescue one eligible root custom list. An emergency file is not a complete V3 backup and cannot authorize replacement or deletion. It is unencrypted; keep it safe.')}</p>
        <p>{t('每个文件是独立的 1/1 批次，最多 50 个未完成普通任务、100 个未完成子任务，1 MiB。整批必须无标签、重复、提醒、回收站、专注、日程或计时关联；不含其他清单、历史、设置、图片和阳光。无法完整救出该清单则拒绝整批，不静默省略记录。','Each file is a self-contained 1/1 batch: at most 50 unfinished ordinary tasks, 100 unfinished subtasks, and 1 MiB. No tags, repetition, reminders, Trash, focus, schedule or timer links. Other lists, history, settings, images and sunlight are excluded. An unsupported list is rejected as a whole, not silently shortened.')}</p>
        {!api.supported&&<p role="alert">{errors['rescue-unavailable']}</p>}
        {exporting?<><div className="domain-setting"><span>{t('选择清单','Choose list')}</span><SettingsSelect fitDialog searchable={false} aria-label={t('选择清单','Choose list')} value={list} disabled={working} onChange={event=>{setList(event.target.value);setResult(undefined);setError('')}}>
          <option value="">{t('请选择','Select a list')}</option>{lists.map(row=><option key={row.id} value={row.id}>{String(row.name)}</option>)}</SettingsSelect></div>
          {!lists.length&&<p>{t('没有可选择的根级自定义清单。','No eligible root custom lists are available.')}</p>}
        </>:<>
          <p>{t('仅新增，保留原始标识；重复或冲突整批拒绝，不改当前任务、设置或阳光。建议在独立资料库恢复。','Add only, preserving original IDs. Duplicate or conflicting batches are rejected without changing current tasks, settings or sunlight. Restore in a separate data library.')}</p>
          <button type="button" disabled={busy||working} onClick={()=>input.current?.click()}>{t('选择应急文件','Choose emergency file')}</button>
          <input ref={input} hidden type="file" accept=".ftrescue,application/octet-stream" aria-label={t('应急文件','Emergency file')} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void inspect(file)}}/>
        </>}
        {working&&<p role="status">{t('正在读取并校验此批次…','Reading and checking this batch…')}</p>}
        {info&&<section aria-label={t('批次摘要','Batch summary')}>
          <p data-selectable>{info.name}</p><p>{t('批次 1/1 · 清单','Batch 1/1 · List')} {info.lists} · {t('任务','Tasks')} {info.tasks} · {t('子任务','Subtasks')} {info.subtasks}</p>
          <p>{exporting?t('已生成 SHA-256 校验和（非认证）','SHA-256 checksum generated (not authentication)'):t('SHA-256 完整性校验通过（非认证）','SHA-256 integrity check passed (not authentication)')}</p>
        </section>}
        {result&&<p role="status">{t('已发起下载，请确认文件已保存。','Download started. Confirm the file was saved.')}</p>}
        {restored&&<p role="status">{t('已新增此批次，未覆盖现有资料。','Batch added without replacing existing data.')}</p>}
        {error&&<p role="alert" className="legacy-backup-error">{errors[error]||errors.failed}</p>}
      </div></div>
      <footer><button type="button" disabled={busy} onClick={working?cancel:dismiss}>{working?text.cancel:text.close}</button>
        <button className="primary" disabled={!api.supported||working||busy||blocked||(exporting?!list:!preview||restored)}>{exporting?t('下载应急批次','Download emergency batch'):t('确认新增批次','Add checked batch')}</button></footer>
    </form>
  </Dialog>;
}
