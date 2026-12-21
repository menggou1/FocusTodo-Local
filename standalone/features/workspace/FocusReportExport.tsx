import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import type {BusinessSnapshot} from '../../services/core.mjs';
import {focusExportRange,focusExportRecords,focusExportStats,focusStatsCsv,localDateKey} from '../../domain/focus-exports.mjs';
import {localAvatar,drawFocusCard,focusCardPng,startFocusDownload,type CardLayout} from './FocusCardCanvas';
import {SettingsSelect} from './SoundSettings';
import {Dialog} from './Dialog';
import {useWorkspace} from './Context';
import {projectName} from './model';

type Mode='year'|'month'|'custom';
export type ExportKind='card'|'csv'|'json';

export function FocusReportExport({kind,snapshot,date,close}:{kind:ExportKind;snapshot:BusinessSnapshot;date:number;close:()=>void}) {
  const {services,text}=useWorkspace(), locale=services.language.locale;
  const zh=locale.startsWith('zh'), t=useCallback((cn:string,en:string)=>zh?cn:en,[zh]);
  const anchor=new Date(date);
  const [mode,setMode]=useState<Mode>('month'),[year,setYear]=useState(String(anchor.getFullYear()));
  const [month,setMonth]=useState(anchor.getMonth()+1),[first,setFirst]=useState(localDateKey(date)),[last,setLast]=useState(localDateKey(date));
  const [list,setList]=useState('all'),[layout,setLayout]=useState<CardLayout>('overview');
  const [privacy,setPrivacy]=useState({nickname:false,avatar:false,list:false,date:false});
  const [download,setDownload]=useState<'idle'|'working'|'failed'|'started'>('idle');
  const [ready,setReady]=useState<{artwork:CardArtwork;error:boolean}>();
  const canvas=useRef<HTMLCanvasElement>(null), alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
  const prefs=useSyncExternalStore(services.settings.subscribe,services.settings.getSnapshot);
  const profile=useSyncExternalStore(services.settings.subscribeProfile,services.settings.profile);
  const dark=prefs.isDarkMode??matchMedia('(prefers-color-scheme: dark)').matches;
  const lists=snapshot.projects.filter(row=>row.state!==-1&&(row.type===1000||row.type===7005));
  const project=lists.find(row=>'list:'+row.id===list), allLists=t('所有清单','All lists');
  const listName=project?projectName(project,text):allLists;
  const range=useMemo(()=>focusExportRange({mode,year,month,first,last}),[mode,year,month,first,last]);
  const stats=useMemo(()=>kind!=='json'&&range&&(list==='all'||project)?focusExportStats(snapshot.records,snapshot.tasks,range,project?.id):null,
    [kind,snapshot,range,project,list]);
  const records=useMemo(()=>kind==='json'&&range&&(list==='all'||project)?focusExportRecords(snapshot.records,snapshot.tasks,range,project?.id):null,
    [kind,snapshot,range,project,list]);
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const title=kind==='card'?t('专注纪念卡片','Focus keepsake card'):
    kind==='csv'?t('导出专注统计 CSV','Export focus statistics CSV'):t('导出专注记录 JSON','Export focus records JSON');
  const valid=kind==='json'?records!==null:stats!==null;
  const noData=kind==='json'?records?.length===0:!!stats&&!stats.days.length;
  const interval=range?localDateKey(range.start)+' – '+localDateKey(range.end-1):'';
  const duration=stats?new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(stats.seconds)+' '+t('秒','s'):'';
  const equivalents=stats?(stats.unknownEquivalents?'—':new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(stats.equivalents)):'';
  const completed=stats?new Intl.NumberFormat(locale).format(stats.completed):'';
  const focusLabel=t('专注时长','Focus time'),pomoLabel=t('番茄当量','Pomodoro equivalents'),completedLabel=t('已完成任务','Completed tasks');
  const privateName=privacy.nickname?profile.name:'', avatar=privacy.avatar?profile.avatar:'';
  const cardDate=privacy.date?interval:'', cardList=privacy.list?listName:'';
  const artwork=useMemo<CardArtwork>(()=>({
    layout,dark,title,date:cardDate,avatar,nickname:privateName,list:cardList,
    metrics:[[focusLabel,duration],[pomoLabel,equivalents],[completedLabel,completed]],
    empty:noData?t('该区间没有记录','No records for this period'):'',
  }),[layout,dark,title,cardDate,avatar,privateName,cardList,focusLabel,duration,pomoLabel,equivalents,completedLabel,completed,noData,t]);
  useEffect(()=>{
    if(kind!=='card'||!valid||!canvas.current)return;
    const job=new AbortController();
    void drawFocusCard(canvas.current,artwork,job.signal).then(()=>{
      if(!job.signal.aborted)setReady({artwork,error:false});
    },()=>{
      if(!job.signal.aborted)setReady({artwork,error:true});
    });
    return()=>job.abort();
  },[kind,valid,artwork]);
  const readyPng=ready?.artwork===artwork&&!ready.error;
  const working=download==='working';
  async function save() {
    if(!valid||working||kind==='card'&&(!readyPng||!canvas.current))return;
    setDownload('working');
    try {
      const output=kind==='card'?await focusCardPng(canvas.current!):
        kind==='json'?new Blob([JSON.stringify(records)],{type:'application/json;charset=utf-8'}):
        new Blob([focusStatsCsv(stats!,zone,listName)],{type:'text/csv;charset=utf-8'});
      if(!alive.current)return;
      startFocusDownload(output,kind==='card'?'FocusTodo-focus-card.png':
        kind==='json'?'FocusTodo-focus-records.json':'FocusTodo-focus-statistics.csv');
      setDownload('started');
    } catch {if(alive.current)setDownload('failed')}
  }
  const months=Array.from({length:12},(_,n)=>new Intl.DateTimeFormat(locale,{month:'long'}).format(new Date(2020,n,1)));
  return <Dialog appTile className="legacy-backup-dialog local-data-check focus-export-dialog" title={title} close={close}>{dismiss=><>
    <div className="focus-export-scroll" tabIndex={0} role="region" aria-label={t('导出设置与预览','Export settings and preview')}
      onChange={()=>{if(!working)setDownload('idle')}}>
      <div className="focus-export-fields">
        <label>{t('日期范围','Period')}<SettingsSelect searchable={false} fitDialog value={mode} disabled={working} onChange={e=>setMode(e.target.value as Mode)}>
          <option value="year">{t('年度','Year')}</option><option value="month">{t('月份','Month')}</option><option value="custom">{t('自选区间','Custom range')}</option>
        </SettingsSelect></label>
        {mode==='custom'?<>
          <label>{t('开始日期','Start date')}<input type="date" value={first} disabled={working} onChange={e=>setFirst(e.target.value)}/></label>
          <label>{t('结束日期（含当天）','End date (inclusive)')}<input type="date" value={last} disabled={working} onChange={e=>setLast(e.target.value)}/></label>
        </>:<>
          <label>{t('年份','Year')}<input type="number" min="1" max="9999" inputMode="numeric" value={year} disabled={working} onChange={e=>setYear(e.target.value)}/></label>
          {mode==='month'&&<label>{t('月份','Month')}<SettingsSelect searchable={false} fitDialog value={month} disabled={working} onChange={e=>setMonth(Number(e.target.value))}>
            {months.map((name,n)=><option key={n} value={n+1}>{name}</option>)}
          </SettingsSelect></label>}
        </>}
        <label>{t('清单筛选','List filter')}<SettingsSelect fitDialog value={list} disabled={working} onChange={e=>setList(e.target.value)}>
          <option value="all">{allLists}</option>
          {list!=='all'&&!project&&<option value={list} disabled>{t('清单已不可用','List unavailable')}</option>}
          {lists.map(row=><option key={row.id} value={'list:'+row.id}>{projectName(row,text)}</option>)}
        </SettingsSelect></label>
        {kind==='card'&&<label>{t('版式','Layout')}<SettingsSelect searchable={false} fitDialog value={layout} disabled={working} onChange={e=>setLayout(e.target.value as CardLayout)}>
          <option value="overview">{t('横向概览','Landscape')}</option><option value="stacked">{t('纵向摘要','Portrait')}</option>
        </SettingsSelect></label>}
      </div>
      {!range&&<p role="alert">{t('请选择有效的日期范围。','Choose a valid date range.')}</p>}
      {range&&!valid&&<p role="alert">{t('所选清单已不可用，请重新选择。','The selected list is unavailable. Choose another list.')}</p>}
      {kind==='card'?<>
        <fieldset className="focus-export-privacy" disabled={working}>
          <legend>{t('卡片上显示','Show on card')}</legend>
          {([
            ['nickname',t('昵称','Nickname'),!profile.name],
            ['avatar',t('头像','Avatar'),!localAvatar(profile.avatar)],
            ['list',t('清单名称','List name'),false],
            ['date',t('日期','Dates'),false],
          ] as const).map(([key,label,unavailable])=><label key={key}>
            <input type="checkbox" checked={privacy[key]} disabled={unavailable} onChange={e=>setPrivacy({...privacy,[key]:e.target.checked})}/>{label}</label>)}
          <label><input type="checkbox" disabled checked={false}/>{t('森林画面','Forest image')}</label>
        </fieldset>
        <p>{t('历史记录不含可还原的森林画面。','Historical records do not contain a recoverable forest image.')}</p>
        {valid&&<figure className="focus-card-preview">
          <canvas ref={canvas} role="img" aria-label={t('卡片预览','Card preview')+' · '+focusLabel+' '+duration+' · '+pomoLabel+' '+equivalents+' · '+completedLabel+' '+completed}
            hidden={!readyPng}/>
          {!readyPng&&<p role={ready?.artwork===artwork&&ready.error?'alert':'status'}>{ready?.artwork===artwork&&ready.error
            ?t('无法渲染卡片。请隐藏头像或关闭后重试。','Could not render the card. Try hiding the avatar or reopen the preview.')
            :t('正在渲染卡片…','Rendering card…')}</p>}
          {readyPng&&noData&&<figcaption className="workspace-sr">{artwork.empty}</figcaption>}
        </figure>}
      </>:kind==='json'?<>
        <p>{t('UTF-8 JSON 数组，与 V1 备份的 indexedDB.Pomodoro 部分一致，保留原始记录字段和类型。此文件仅供分析，不能恢复应用数据。','UTF-8 JSON array matching the V1 backup indexedDB.Pomodoro section, with original record fields and types. This file is for analysis and cannot restore app data.')}</p>
        {records&&<dl className="focus-export-totals"><div><dt>{t('专注记录数','Focus records')}</dt><dd>{records.length}</dd></div></dl>}
        {noData&&<p role="status">{t('该区间没有专注记录。下载文件为一个空数组。','No focus records for this period. The download is an empty array.')}</p>}
      </>:<>
        <p>{t('UTF-8 统计表，专注时长以秒为单位。CSV 仅供分析，不能恢复应用数据。','UTF-8 statistics, with focus time in seconds. A CSV is for analysis and cannot restore app data.')}</p>
        {valid&&<dl className="focus-export-totals"><div><dt>{focusLabel}</dt><dd>{duration}</dd></div>
          <div><dt>{pomoLabel}</dt><dd>{equivalents}</dd></div><div><dt>{completedLabel}</dt><dd>{completed}</dd></div></dl>}
        {noData&&<p role="status">{t('该区间没有记录。下载文件仅含表头。','No records for this period. The download contains headers only.')}</p>}
      </>}
      <p>{kind==='json'?
        t('按浏览器本地日期（含起止日）筛选。有实际时长重叠的未删除专注记录完整导出，即使跨越所选区间或午夜。','Dates are inclusive in the browser time zone. Undeleted focus records with time overlapping the range are exported in full, even across the range boundary or midnight.'):
        t('按浏览器本地日期（含起止日）统计，跨日时长按实际经过的时间分配。','Dates are inclusive in the browser time zone. Focus time crossing midnight is split by elapsed time.')} {zone}</p>
      <p>{kind==='json'?t('清单归属以任务现有清单为准。','List attribution follows the task’s current list.'):
        t('清单归属以任务现有清单为准。完成数来自仍标记为完成且有完成日期的任务。','List attribution follows the task’s current list. Completions count tasks still marked complete with a completion date.')}</p>
      {stats?.unknownEquivalents&&<p>{t('部分记录缺少有效的番茄时长，相关当量留空。','Some records lack a valid Pomodoro duration. Affected equivalents are left blank.')}</p>}
      {download==='failed'&&<p role="alert">{t('无法生成或发起下载，请重试。','Could not create or start the download. Please retry.')}</p>}
      {download==='started'&&<p role="status">{t('已发起下载，请在浏览器中确认保存。','Download started. Check your browser to confirm it was saved.')}</p>}
    </div>
    <footer><button type="button" onClick={dismiss}>{text.close}</button>
      <button className="primary" type="button" disabled={working||!valid||kind==='card'&&!readyPng} onClick={()=>void save()}>
        {kind==='card'?t('下载 PNG','Download PNG'):kind==='json'?t('下载 JSON','Download JSON'):t('下载 CSV','Download CSV')}
      </button>
    </footer>
  </>}</Dialog>;
}
type CardArtwork=Parameters<typeof drawFocusCard>[1];
