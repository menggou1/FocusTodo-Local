import { FocusReportExport, type ExportKind } from './FocusReportExport';
import { completionStacks, focusStacks } from '../../domain/reports.mjs';
import { Activity, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Entity } from '../../services/core.mjs';
import { useWorkspace } from './Context';
import { range, shift, stampFormatter, type Period } from './Dates';
import { RecordEditor, type RecordAnchor } from './RecordEditor';
import { dateInput, number, projectName } from './model';
import { LegacyIcon, legacyAsset } from './LegacyIcon';
import { TimerTaskPomodoros } from './TimerWidgets';
import { durationParts, formatClock, formatTaskDate, formatMonth, formatMinutesDuration, formatSecondsDuration } from '../../domain/display.mjs';
import { ScrollWheel } from './ScrollWheel';
import { PageOverlay } from './Dialog';
const emptyArtwork=import.meta.glob<string>('../../../public/img/rpt_no_data.png',{eager:true,query:'?url',import:'default'});
function EmptyData(){const{services}=useWorkspace();return <div className="legacy-report-empty"><img src={emptyArtwork['../../../public/img/rpt_no_data.png']} alt=""/><p>{services.language.legacyText('rpt_no_data')}</p></div>}
function Duration({seconds,summary=false}:{seconds:number;summary?:boolean}){
 const{services,text}=useWorkspace();
 const{hours,minutes}=summary ? {hours:Math.floor(seconds/3600),minutes:Math.round(seconds%3600/60)} : durationParts(seconds/60);
 return <>{hours>0&&<><strong>{hours}</strong><small>{summary?services.language.legacyText('cmm_local_hour',''):services.language.locale.startsWith('zh')?'小时':'h'}</small></>}
 {(minutes>0||hours===0)&&<><strong>{minutes}</strong><small>{summary?services.language.legacyText('cmm_local_minute',''):services.language.locale.startsWith('zh')?text.minutes:'m'}</small></>}</>;
}
function PeriodTabs({value,onChange,label}:{value:Period;onChange(value:Period):void;label:string}){const{services}=useWorkspace();return <div className="legacy-period-tabs" role="group" aria-label={label+' options'}>{(['day','week','month','year'] as const).map((item,i)=><button key={item} aria-pressed={value===item} onClick={()=>onChange(item)}>{services.language.legacyText(['rpt_daily','rpt_weekly','rpt_monthly','rpt_yearly'][i])}</button>)}<select className="workspace-sr" aria-label={label} value={value} onChange={e=>onChange(e.target.value as Period)}>{['day','week','month','year'].map(item=><option key={item}>{item}</option>)}</select></div>}
function PeriodDate({date,period,onChange,label}:{date:number;period:Period;onChange(value:number):void;label:string}){const{services}=useWorkspace(),bounds=range(date,period),formatted=period==='year'?String(new Date(date).getFullYear()):period==='month'?formatMonth(date,services.language.locale):period==='week'?formatTaskDate(bounds.start,services.language.locale)+'-'+formatTaskDate(bounds.end-1,services.language.locale):formatTaskDate(date,services.language.locale);return <div className="legacy-report-date"><button aria-label={label+' previous'} onClick={()=>onChange(shift(date,-1,period))}>‹</button><label><span>{formatted}</span><input type="date" aria-label={label} value={dateInput(date)} onChange={e=>{if(e.target.value)onChange(+new Date(e.target.value+'T12:00'))}}/></label><button aria-label={label+' next'} disabled={range(date,period).start>=range(Date.now(),period).start} onClick={()=>onChange(shift(date,1,period))}>›</button></div>}


const historyReturnWindow = 30_000;

export function History({active,openTask}:{active:boolean;openTask(id:string):void}) {
 const [retained,setRetained]=useState(active);
 const [editor,setEditor]=useState<{row?:Entity}|null>(null);
 // Remember the visit before mounting rows, avoiding a second cold render.
 if(active&&!retained)setRetained(true);
 useEffect(()=>{
  if(active)return;
  setEditor(null);
  if(!retained)return;
  const expire=setTimeout(()=>setRetained(false),historyReturnWindow);
  return()=>clearTimeout(expire);
 },[active,retained]);
 if(!active&&!retained)return null;
 return <>
  <Activity mode={active?'visible':'hidden'}>
   <HistoryRows openTask={openTask} edit={setEditor}/>
  </Activity>
  {active&&editor&&<RecordEditor kind="record" row={editor.row} close={()=>setEditor(null)}/>}
 </>;
}

function HistoryRows({openTask,edit}:{openTask(id:string):void;edit(value:{row?:Entity}):void}) {
 const{services,text,run,busy,blocked}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
 const snapshot=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot);
 const records=services.business.history({start:0,end:Number.MAX_SAFE_INTEGER}),tasks=snapshot.tasks.filter(row=>row.state!==-1&&row.isFinished);
 const rows=[...tasks.map(row=>({kind:'task',at:number(row.finishedDate),row})),...records.map(row=>({kind:'record',at:number(row.endDate),row}))];
 const byDay=new Map<string,typeof rows>();
 for(const item of rows){
  const day=dateInput(item.at);
  const group=byDay.get(day);
  if(group)group.push(item);
  else byDay.set(day,[item]);
 }
 const days=[...byDay.entries()].sort(([a],[b])=>a<b?1:a>b?-1:0);
 return <section data-testid="history-page" className="legacy-history"><button className="legacy-history-add" aria-label={t('手动补记','Add focus record')} title={t('手动补记','Add focus record')} onClick={()=>edit({})}><LegacyIcon name="add-pomodoro"/></button>{!rows.length?<p className="legacy-history-empty">{t('无记录','No records')}</p>:days.map(([day,group])=><section className="legacy-history-day" key={day}><h2>{formatTaskDate(+new Date(day+'T12:00'),services.language.locale)}</h2>{group.sort((a,b)=>a.at-b.at).map(({kind,row,at})=>kind==='record'?<div className="domain-history-row" key={row.id} data-record-id={row.id} onClick={()=>edit({row})}><span className="legacy-history-pomo"/><button className="legacy-history-record-title"><span>{snapshot.subtasks.find(child=>child.id===row.subtaskId)?.name||snapshot.tasks.find(task=>task.id===row.taskId)?.name||text.noTask}</span><small>{formatSecondsDuration(number(row.interval),services.language.locale)}</small></button><small className="legacy-history-record-time"><span>{formatClock(at-number(row.interval)*1000)}</span><i/><span>{formatClock(at)}</span></small></div>:<div className="workspace-task legacy-history-task" data-testid="task-row" key={row.id} onClick={()=>openTask(row.id)}><input type="checkbox" aria-label={text.undo+': '+row.name} checked disabled={busy||blocked} style={{backgroundImage:`url(${legacyAsset('task_done_no_priority')})`}} onClick={e=>e.stopPropagation()} onChange={()=>{void run(()=>services.business.command({type:'uncompleteTask',id:row.id,expected:row}))}}/><div className="legacy-history-task-content"><button className="workspace-task-name" data-finished>{row.name}</button><TimerTaskPomodoros task={row} state="initial"/></div><small>{formatClock(at)}</small></div>)}</section>)}</section>;
}

function useReportProgress() {
 const [progress,setProgress]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches?1:0);
 useEffect(()=>{if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;let frame=0;const start=performance.now(),tick=(now:number)=>{const t=Math.min(1,(now-start)/220);setProgress(1-Math.pow(1-t,3));if(t<1)frame=requestAnimationFrame(tick)};frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame)},[]);
 return progress;
}
function ReportStats({totals,counts}:{totals:{time:number;count:number}[];counts:number[]}){
 const{services}=useWorkspace(),progress=useReportProgress();
 const [hovered,setHovered]=useState('');
 return <div className="domain-stats">
   {['total','week','today'].map((period,i)=>{
     const showingCount=hovered===period, {time,count}=totals[i];
     const pomodoros=String(Number(count.toFixed(1)));
     return <div className="legacy-report-stat" key={period}
       onMouseEnter={()=>setHovered(period)} onMouseLeave={()=>setHovered('')}>
       <div>{services.language.legacyText((showingCount?'rpt_pomo_':'rpt_time_')+period)}</div>
       <p aria-label={showingCount?pomodoros:undefined}>{showingCount?<strong>{pomodoros}</strong>:<Duration summary seconds={time*progress}/>}</p>
     </div>;
   })}
   {['total','week','today'].map((period,i)=><div className="legacy-report-stat" key={'tasks-'+period}>
     <div>{services.language.legacyText('rpt_tsk_'+period)}</div>
     <p aria-label={String(counts[i])}><strong>{Math.round(counts[i]*progress)}</strong></p>
   </div>)}
 </div>;
}
export function Reports({openTask,close}:{openTask(id:string):void;close():void}) {
 const{services,text,run,busy,blocked}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
 const snapshot=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot);
 const[period,setPeriod]=useState<Period>('day'),[date,setDate]=useState(Date.now()),[focusMode,setFocusMode]=useState<'tasks'|'projects'|'tags'>('tasks'),[modeMenu,setModeMenu]=useState(false),[distributionPeriod,setDistributionPeriod]=useState<Period>('day'),[distributionDate,setDistributionDate]=useState(Date.now()),[goalMonth,setGoalMonth]=useState(Date.now()),[goalInput,setGoalInput]=useState<number|null>(null),[goalAnchor,setGoalAnchor]=useState<RecordAnchor|null>(null),[version,setVersion]=useState(0),[editor,setEditor]=useState<Entity|null>(null);void version;
 const [exportKind,setExportKind]=useState<ExportKind|null>(null);
 const [exportMenu,setExportMenu]=useState(false);
 const exportRoot=useRef<HTMLDivElement>(null),exportButton=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
   if(!exportMenu)return;
   exportRoot.current?.querySelector<HTMLButtonElement>('.focus-report-menu button')?.focus();
   const outside=(event:PointerEvent)=>{if(!exportRoot.current?.contains(event.target as Node))setExportMenu(false)};
   document.addEventListener('pointerdown',outside);
   return()=>document.removeEventListener('pointerdown',outside);
 },[exportMenu]);
 const actions=<div ref={exportRoot} className="focus-report-actions"
   onMouseDown={event=>event.preventDefault()}
   onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setExportMenu(false)}}
   onKeyDown={event=>{
     if(event.key==='Escape'&&exportMenu){
       event.preventDefault();
       exportButton.current?.focus();
       setExportMenu(false);
     }
   }}>
   <button ref={exportButton} type="button" aria-expanded={exportMenu} onClick={()=>setExportMenu(open=>!open)}>
     {t('导出','Export')}<span aria-hidden="true"/>
   </button>
   {exportMenu&&<div className="focus-report-menu">{([
     ['card',t('专注纪念卡片','Focus keepsake card')],
     ['csv',t('导出专注统计 CSV','Export focus statistics CSV')],
     ['json',t('导出专注记录 JSON','Export focus records JSON')],
   ] as const).map(([kind,label])=><button key={kind} type="button" onClick={()=>{
     exportButton.current?.focus({preventScroll:true});
     setExportMenu(false);
     setExportKind(kind);
   }}>{label}</button>)}</div>}
 </div>;
 const now=Date.now(),today=range(now),week=range(now,'week'),selected=range(date,period),month=range(goalMonth,'month');
 const totals=[services.business.report(0,now+1),services.business.report(week.start,week.end),services.business.report(today.start,today.end)];
 const counts=[snapshot.tasks.filter(row=>row.state!==-1&&row.isFinished).length,...[week,today].map(p=>snapshot.tasks.filter(row=>row.state!==-1&&row.isFinished&&number(row.finishedDate)>=p.start&&number(row.finishedDate)<p.end).length)];
 const modeRef=useRef<HTMLDivElement>(null);useEffect(()=>{const close=(e:Event)=>{if(e.target===document||(e.target as Element)?.matches?.('.legacy-report-overlay>.domain-overlay-body'))setModeMenu(false)};document.addEventListener('scroll',close,true);return()=>document.removeEventListener('scroll',close,true)},[]);useEffect(()=>{if(!modeMenu)return;const close=(e:PointerEvent)=>{if(!modeRef.current?.contains(e.target as Node))setModeMenu(false)};const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setModeMenu(false)}};document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape,true);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape,true)}},[modeMenu]);
 const report=services.business.report(selected.start,selected.end);
 const focusRows=useMemo(()=>{
  const values:Record<string,number>={},repeats=new Map<string,{id:string;created:number}>();
  for(const[id,seconds]of Object.entries(report.byTask)){
   const task=snapshot.tasks.find(row=>row.id===id);
   if(focusMode==='tags'){for(const tag of String(task?.tags||'').split(',').filter(Boolean))if(snapshot.projects.some(row=>row.id===tag&&row.type===3000&&row.state===0))values[tag]=(values[tag]||0)+seconds}
   else if(focusMode==='tasks'){
    let key=task?.id||'null';
    if(task?.rId){const old=repeats.get(String(task.rId));if(old){key=number(task.creationDate)>old.created?task.id:old.id;if(key!==old.id){values[key]=values[old.id]||0;delete values[old.id]}}repeats.set(String(task.rId),{id:key,created:Math.max(old?.created||0,number(task.creationDate))})}
    values[key]=(values[key]||0)+seconds;
   }
  }
  return Object.entries(focusMode==='projects'?report.byProject:values).filter(([,seconds])=>Math.round(seconds/60)>0).sort((a,b)=>b[1]-a[1]);
 },[report,snapshot,focusMode]);
 const focusRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{const ctx=document.createElement('canvas').getContext('2d'),element=focusRef.current;if(!ctx||!element)return;ctx.font='12px '+getComputedStyle(element).fontFamily;const width=Math.ceil(Math.max(0,...focusRows.map(([,seconds])=>ctx.measureText(formatMinutesDuration(seconds/60,services.language.locale)).width))+2);element.style.setProperty('--report-duration-width',width+'px')},[focusRows,services.language.locale]);
 const goals=services.settings.goals(),goalAt=(at:number)=>{const goal=goals.filter(row=>row.time<range(at).end).at(-1);return goal?.type==='TIME'?goal.value:0};
 const goalDays=useMemo(()=>{const days:{at:number;seconds:number;goal:number}[]=[];for(let day=month.start;day<month.end;day=shift(day,1,'day'))days.push({at:day,seconds:services.business.report(day,shift(day,1,'day')).time,goal:goalAt(day)});return days},[snapshot,month.start,version]);
 const focused=goalDays.filter(day=>Math.round(day.seconds/60)>0&&day.goal>0),achieved=focused.filter(day=>day.goal>0&&day.seconds>=day.goal*60),attainment=Math.round(focused.reduce((n,day)=>n+Math.min(1,day.seconds/Math.max(1,day.goal*60)),0)/Math.max(1,focused.length)*100);
 const firstGoalDay=range(month.start,'week').start,calendarDays=Array.from({length:42},(_,i)=>shift(firstGoalDay,i,'day'));
 const distributionRange=range(distributionDate,distributionPeriod),distributionReport=services.business.report(distributionRange.start,distributionRange.end),distribution=Object.entries(distributionReport.byProject).filter(([,seconds])=>Math.round(seconds/60)>0).sort((a,b)=>b[1]-a[1]);
 const color=(id:string)=>{const project=snapshot.projects.find(row=>row.id===id);return project?.color?'#'+String(project.color).replace('#',''):'#AEBDC3'};
 const name=(id:string,task=false)=>id==='null'?services.language.legacyText(task?'pomo_without_task':'rpt_no_project'):task?snapshot.tasks.find(row=>row.id===id)?.name||text.noTask:snapshot.projects.find(row=>row.id===id)?projectName(snapshot.projects.find(row=>row.id===id)!,text):text.none;
 return <PageOverlay full title={text.reports} close={close} actions={actions}><section className="domain-reports legacy-reports" data-testid="reports-page" aria-busy="false"><ReportStats totals={totals} counts={counts}/>

 <div className="domain-report-grid"><ReviewTimeline edit={setEditor}/>
 <section className="domain-card legacy-focus-time"><header><h2>{services.language.legacyText('rpt_focus_time')}</h2><div className="legacy-focus-mode" ref={modeRef}><button aria-haspopup="menu" aria-expanded={modeMenu} onClick={()=>setModeMenu(!modeMenu)}>{focusMode==='tasks'?services.language.legacyText('rpt_focus_time_show_task'):focusMode==='projects'?services.language.legacyText('rpt_focus_time_show_project'):services.language.legacyText('rpt_focus_time_show_tag')}</button>{modeMenu&&<div className="legacy-focus-menu" role="menu" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setModeMenu(false)}}}>{(['tasks','projects','tags'] as const).map((mode,i)=><button key={mode} role="menuitem" onClick={()=>{setFocusMode(mode);setModeMenu(false)}}>{[services.language.legacyText('rpt_focus_time_show_task'),services.language.legacyText('rpt_focus_time_show_project'),services.language.legacyText('rpt_focus_time_show_tag')][i]}</button>)}</div>}</div></header><p className="legacy-report-detail">{services.language.legacyText('rpt_focus_time_desc',formatMinutesDuration(focusRows.reduce((n,row)=>n+Math.round(row[1]/60),0),services.language.locale))}<output className="workspace-sr" data-testid="report-total">{Math.round(report.time/60*100)/100}</output></p><PeriodTabs value={period} onChange={value=>{setPeriod(value);setDate(Date.now())}} label={t('报表周期','Report period')}/><PeriodDate date={date} period={period} onChange={setDate} label={t('报表日期','Report date')}/>{!focusRows.length?<EmptyData/>:<div className="legacy-focus-items" ref={focusRef}>{focusRows.map(([id,seconds])=><div key={id}><button onClick={()=>{if(focusMode==='tasks'&&id!=='null')openTask(id)}}>{focusMode==='tags'?'#'+name(id):name(id,focusMode==='tasks')}</button><div><i style={{width:`calc((100% - var(--report-duration-width, 48px) - 8px) * ${seconds/Math.max(1,...focusRows.map(row=>row[1]))})`,background:color(focusMode==='tasks'?String(snapshot.tasks.find(task=>task.id===id)?.projectId||''):id)}}/><span>{formatMinutesDuration(seconds/60,services.language.locale)}</span></div></div>)}</div>}</section>
 <section className="domain-card legacy-project-chart"><header><h2>{services.language.legacyText('rpt_project_time')}</h2><div className="legacy-project-period"><PeriodTabs value={distributionPeriod} onChange={value=>{setDistributionPeriod(value);setDistributionDate(Date.now())}} label={t('分布周期','Distribution period')}/><PeriodDate date={distributionDate} period={distributionPeriod} onChange={setDistributionDate} label={t('分布日期','Distribution date')}/></div></header>{!distribution.length?<EmptyData/>:<ProjectDistribution rows={distribution} color={color} name={id=>name(id)}/>}</section>
 <section className="domain-card legacy-goals"><header><h2>{services.language.legacyText('rpt_goal')}</h2><button onClick={e=>{const rect=e.currentTarget.getBoundingClientRect();setGoalAnchor({x:rect.x,y:rect.y,width:rect.width,height:rect.height});setGoalInput(goalAt(now))}}>{services.language.legacyText('rpt_goal_target',goalAt(now)/60)}</button></header><p className="legacy-report-detail">{services.language.legacyText('rpt_goal_desc',focused.length,achieved.length,attainment)}</p><PeriodDate date={goalMonth} period="month" onChange={setGoalMonth} label={t('目标月份','Goal month')}/><div className="legacy-goal-weekdays">{Array.from({length:7},(_,i)=><span key={i}>{new Date(2026,10,2+i).toLocaleDateString(services.language.locale,{weekday:'narrow'})}</span>)}</div><div className="domain-goal-grid">{calendarDays.map(day=>{const value=goalDays.find(item=>item.at===day),ratio=value&&value.goal>0?Math.min(1,value.seconds/(value.goal*60)):0;return <button key={day} data-today={day===today.start||undefined} data-other-month={new Date(day).getMonth()!==new Date(goalMonth).getMonth()||undefined} title={Math.round((value?.seconds||0)/60)+' / '+(value?.goal||0)+' '+text.minutes} onClick={()=>{setDate(day);setPeriod('day')}}>{ratio>0&&<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" fill="none" stroke="#f5f5f5" strokeWidth="3"/><circle cx="18" cy="18" r="16" fill="none" stroke="#ff5155" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${ratio*100.53} 100.53`} transform="rotate(-90 18 18)"/></svg>}<span>{new Date(day).getDate()}</span></button>})}</div></section></div>
 <div className="legacy-report-bars"><ReportBar kind="focus"/><ReportBar kind="tasks"/></div>
 {goalInput!==null&&goalAnchor&&<GoalPopover value={goalInput} anchor={goalAnchor} change={setGoalInput} cancel={()=>setGoalInput(null)} confirm={async()=>{if(await run(()=>services.settings.setGoal(goalInput))){setVersion(value=>value+1);setGoalInput(null)}}} disabled={busy||blocked}/>}{editor&&<RecordEditor kind="record" row={editor} close={()=>setEditor(null)}/>}
 {exportKind&&<FocusReportExport kind={exportKind} snapshot={snapshot} date={date} close={()=>setExportKind(null)}/>}</section></PageOverlay>;
}

function ProjectDistribution({rows,color,name}:{rows:[string,number][];color(id:string):string;name(id:string):string}){
 const{services}=useWorkspace(),items=rows.map(([id,seconds])=>({id,minutes:Math.round(seconds/60)})),total=items.reduce((n,item)=>n+item.minutes,0),small=items.filter(item=>Math.round(item.minutes/total*100)<5),large=items.filter(item=>!small.includes(item));
 const slices=small.length>1?[...large,{id:'other',minutes:small.reduce((n,item)=>n+item.minutes,0)}]:items,rotated=slices.length?[...slices.slice(1),slices[0]]:[];
 const measure=useMemo(()=>document.createElement('canvas').getContext('2d'),[]);if(measure)measure.font="12px Helvetica,Tahoma,Arial,'Microsoft YaHei',sans-serif";
 const fit=(label:string)=>{if(!measure||measure.measureText(label).width<=(420-8)/4.4-3)return label;let text=label;while(text.length&&measure.measureText(text+'…').width>(420-8)/4.4-3)text=text.slice(0,-1);return text+'…'};
 const cx=210,cy=190,r=(420-8)/4.4,inner=r*.7,point=(radius:number,angle:number)=>[cx+radius*Math.cos(angle),cy+radius*Math.sin(angle)],title=(id:string)=>id==='other'?services.language.legacyText('rpt_other_project'):name(id),fill=(id:string)=>id==='other'?'#AEBDC3':color(id);let angle=-Math.PI/2;
 return <div className="legacy-doughnut-layout"><div className="legacy-doughnut-chart"><svg className="legacy-doughnut" width="420" height="380" viewBox="0 0 420 380" role="img" aria-label={services.language.locale.startsWith('zh')?'清单时间分布图':'Project duration chart'}>{rotated.map(item=>{const start=angle,end=angle+item.minutes/total*Math.PI*2,mid=(start+end)/2;angle=end;const outerStart=point(r,start),outerEnd=point(r,end),innerStart=point(inner,start),innerEnd=point(inner,end),first=point(r*1.05,mid),bend=point(r*1.2,mid),right=Math.abs(mid)<Math.PI/2,last=[bend[0]+(right?r:-r),bend[1]],tx=last[0]+(right?-3:3),label=title(item.id),path=`M${outerStart} A${r},${r} 0 ${end-start>Math.PI?1:0} 1 ${outerEnd} L${innerEnd} A${inner},${inner} 0 ${end-start>Math.PI?1:0} 0 ${innerStart} Z`;return <g key={item.id} className="legacy-doughnut-slice" data-project={item.id} fill={fill(item.id)}>{rotated.length===1?<circle cx={cx} cy={cy} r={(r+inner)/2} fill="none" stroke={fill(item.id)} strokeWidth={r-inner}/>:<path d={path} stroke="var(--workspace-panel)" strokeWidth="1"/>}<path d={`M${first} L${bend} L${last}`} fill="none" stroke={fill(item.id)} strokeWidth="1"/><circle cx={last[0]} cy={last[1]} r="3"/><text x={tx} y={last[1]-5} textAnchor={right?'end':'start'}>{formatMinutesDuration(item.minutes,services.language.locale)}</text><text x={tx} y={last[1]+13} textAnchor={right?'end':'start'}>{fit(label)}</text></g>})}</svg><div className="legacy-doughnut-total"><Duration seconds={total*60}/></div></div><div className="legacy-doughnut-legend">{items.map(item=><div className="domain-distribution" key={item.id}><strong><i style={{background:color(item.id)}}/>{name(item.id)}</strong><small>{formatMinutesDuration(item.minutes,services.language.locale)} • {Math.round(item.minutes/total*100)}%</small></div>)}</div></div>;
}

const chartFont="12px Helvetica,Tahoma,Arial,'Microsoft YaHei','微软雅黑',SimSun,Heiti,sans-serif";
function chartContext(canvas:HTMLCanvasElement,height:number){const width=canvas.clientWidth,dpr=devicePixelRatio||1;canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);const ctx=canvas.getContext('2d');if(!ctx)return null;ctx.scale(dpr,dpr);ctx.font=chartFont;return {ctx,width,height};}
function ReviewTimeline({edit}:{edit(row:Entity):void}){
 const{services,text}=useWorkspace(),snapshot=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot),zh=services.language.locale.startsWith('zh'),head=useRef<HTMLCanvasElement>(null),body=useRef<HTMLCanvasElement>(null);
 const revealStart=useRef<number|null>(null);
 const today=range(Date.now()).start,locale=services.language.locale;
 const records=useMemo(()=>snapshot.records.filter(row=>row.state!==-1&&number(row.interval)>0),[snapshot.records]);
 const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 const recordControls=useMemo(()=>{
  const format=stampFormatter(locale,timeZone);
  return records.map(record=>{
   const label=format.format(number(record.endDate));
   return <button key={record.id} className="workspace-sr" aria-label={label} onClick={()=>edit(record)}>{label}</button>;
  });
 },[records,locale,timeZone,edit]);
 const {rows,contentHeight}=useMemo(()=>{
  const first=records.reduce((earliest,row)=>Math.min(earliest,number(row.endDate)-number(row.interval)*1000),today);
  const days=Math.min(1096,Math.max(15,Math.round((today-range(first).start)/86400000)+1));
  const rows:{day:number;end:number;y:number;month:boolean;label:string}[]=[];
  const dateFormat=new Intl.DateTimeFormat(locale,{month:'short',day:'numeric'});
  const monthFormat=new Intl.DateTimeFormat(locale,{year:'numeric',month:'long'});
  let contentHeight=0,end=shift(today,1,'day');
  for(let i=0;i<days;i++){
   const day=shift(today,-i,'day');
   if(i&&new Date(day).getMonth()!==new Date(end).getMonth()){
    rows.push({day,end,y:contentHeight,month:true,label:monthFormat.format(day)});contentHeight+=30;
   }
   rows.push({day,end,y:contentHeight,month:false,label:i===0?text.today:i===1?(zh?'昨天':'Yesterday'):dateFormat.format(day)});
   contentHeight+=20;end=day;
  }
  return {rows,contentHeight};
 },[records,today,locale,text.today,zh]);
 const byDay=useMemo(()=>{
  const tasks=new Map(snapshot.tasks.map(task=>[task.id,task.projectId]));
  const colors=new Map(snapshot.projects.map(project=>[project.id,project.color?'#'+String(project.color).replace('#',''):'#AEBDC3']));
  const oldest=rows.at(-1)!.day,last=rows[0].end;
  const days=new Map<number,{record:Entity;start:number;end:number;color:string}[]>();
  for(const record of records){
   const start=Math.max(oldest,number(record.endDate)-number(record.interval)*1000),end=Math.min(last,number(record.endDate));
   const color=colors.get(String(tasks.get(String(record.taskId))))||'#AEBDC3';
   for(let day=range(start).start;day<end;day=shift(day,1,'day')){
    const entries=days.get(day)||[];
    entries.push({record,start,end,color});days.set(day,entries);
   }
  }
  return days;
 },[records,rows,snapshot.tasks,snapshot.projects]);
 const theme=document.documentElement.dataset.theme;
 useLayoutEffect(()=>{
  const header=head.current!,canvas=body.current!;
  const started=revealStart.current??=performance.now(),animate=!matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stopped=false,frame=0,width=0,dpr=0,left=0,paintedFrom=Infinity,context:CanvasRenderingContext2D|null=null;
  const drawRecords=()=>{
   const ctx=context;
   if(!ctx||stopped)return;
   const progress=animate?Math.min(1,(performance.now()-started)/180):1,from=(1-progress)*292;
   for(const row of rows){
    if(row.month||row.y<from||row.y>=paintedFrom)continue;
    for(const entry of byDay.get(row.day)||[]){
     const start=Math.max(row.day,entry.start),end=Math.min(row.end,entry.end),dayLength=row.end-row.day;
     if(end<=start)continue;
     ctx.fillStyle=entry.color;
     ctx.fillRect(left+(start-row.day)/dayLength*(width-left),row.y+.5,(end-start)/dayLength*(width-left),18);
    }
   }
   paintedFrom=from;canvas.dataset.reveal=String(progress);
   if(progress<1)frame=requestAnimationFrame(drawRecords);
  };
  const rebuild=(fontsChanged=false)=>{
   if(stopped||!fontsChanged&&width===canvas.clientWidth&&dpr===devicePixelRatio)return;
   const heading=chartContext(header,20),drawing=chartContext(canvas,contentHeight);
   if(!heading||!drawing)return;
   const {ctx}=drawing,css=getComputedStyle(canvas),muted=css.getPropertyValue('--workspace-muted');
   width=drawing.width;dpr=devicePixelRatio;context=ctx;paintedFrom=Infinity;
   left=Math.max(...rows.filter(row=>!row.month).map(row=>ctx.measureText(row.label).width))+4;
   const chartWidth=width-left;
   ctx.strokeStyle=css.getPropertyValue('--workspace-line');ctx.lineWidth=1;ctx.beginPath();
   let monthStart=0;
   for(const [i,row] of rows.entries()){
    const bottom=row.y+(row.month?30:20);
    ctx.moveTo(left,bottom-.5);ctx.lineTo(width,bottom-.5);
    if(row.month||i===rows.length-1){
     const end=row.month?row.y:bottom;
     for(let slot=1;slot<12;slot++){const x=Math.ceil(left+chartWidth*slot/12)-.5;ctx.moveTo(x,monthStart);ctx.lineTo(x,end)}
     monthStart=bottom;
    }
   }
   ctx.moveTo(left,0);ctx.lineTo(left,contentHeight);ctx.moveTo(width,0);ctx.lineTo(width,contentHeight);ctx.stroke();
   ctx.fillStyle=muted;
   for(const row of rows){
    ctx.textAlign=row.month?'center':'left';
    ctx.fillText(row.label,row.month?left+chartWidth/2:0,row.y+(row.month?20:15));
   }
   const hc=heading.ctx;hc.fillStyle=muted;
   for(let i=0;i<12;i++){hc.textAlign=i===0?'left':'center';hc.fillText(i*2+':00',left+i*chartWidth/12,12)}
   header.dataset.chartLeft=String(left);canvas.dataset.chartLeft=String(left);canvas.dataset.recordCount=String(records.length);
   cancelAnimationFrame(frame);drawRecords();
  };
  rebuild();
  const fontsPending=document.fonts.status==='loading';
  if(fontsPending)void document.fonts.ready.then(()=>rebuild(true));
  const observer=new ResizeObserver(()=>rebuild());
  observer.observe(header);window.addEventListener('resize',resize);
  function resize(){rebuild()}
  return()=>{stopped=true;cancelAnimationFrame(frame);observer.disconnect();window.removeEventListener('resize',resize)};
 },[rows,byDay,records,contentHeight,theme]);
 const title=zh?'番茄记录时间轴':'Pomodoro records timeline';
 return <section className="domain-card legacy-review-chart"><h2>{services.language.legacyText('rpt_review')}</h2>
  <div className="legacy-review-hours"><canvas ref={head} aria-hidden="true"/></div>
  <div className="legacy-review-viewport"><div className="legacy-review-scroll" data-local-scroll tabIndex={0} role="region" aria-label={title}>
   <canvas ref={body} style={{height:contentHeight}} role="img" aria-label={title} onClick={e=>{
    const rect=e.currentTarget.getBoundingClientRect(),y=e.clientY-rect.top,x=e.clientX-rect.left,left=Number(e.currentTarget.dataset.chartLeft);
    const row=rows.find(row=>!row.month&&y>=row.y&&y<row.y+20);
    if(!row||x<left)return;
    const at=row.day+(x-left)/(rect.width-left)*(row.end-row.day);
    const hit=byDay.get(row.day)?.find(entry=>entry.start<=at&&at<=entry.end);
    if(hit)edit(hit.record);
   }}/>
   {recordControls}
  </div></div>
 </section>;
}
function paintFocusColumn(ctx:CanvasRenderingContext2D,segments:{id:string;seconds:number}[],x:number,bottom:number,scale:number,color:(id:string)=>string){
 const dpr=devicePixelRatio||1;
 let edge=Math.round(bottom*dpr);
 const total=segments.reduce((sum,segment)=>sum+segment.seconds,0);
 const end=Math.round((bottom-total*scale)*dpr);
 const minimum=edge-end>=segments.length?1:0;
 for(const [index,segment] of segments.entries()){
  bottom-=segment.seconds*scale;
  const remaining=segments.length-index-1;
  const top=Math.max(end+remaining*minimum,Math.min(edge-minimum,Math.round(bottom*dpr))),rows=edge-top;
  edge=top;
  if(rows<=0)continue;
  // A divider may only consume unused pixels within a segment. Sharing the
  // snapped boundary keeps neighboring colors from drawing over short slices.
  const gap=Math.min(rows-1,Math.round((index===0?1:2)*dpr));
  const height=(rows-gap)/dpr;
  ctx.fillStyle=color(segment.id);
  if(index===segments.length-1&&height>=4){
   ctx.beginPath();ctx.roundRect(x,top/dpr,15,height,[2,2,0,0]);ctx.fill();
  }else ctx.fillRect(x,top/dpr,15,height);
 }
}

function ReportBar({kind}:{kind:'focus'|'tasks'}){
 const{services}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en,[period,setPeriod]=useState<Period>('day'),[date,setDate]=useState(Date.now()),canvas=useRef<HTMLCanvasElement>(null),[hover,setHover]=useState(-1),snapshot=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot);
 const current=range(date,period),start=shift(current.start,-14,period);
 const buckets=useMemo(()=>Array.from({length:15},(_,i)=>{const from=shift(start,i,period);return {start:from,end:shift(from,1,period)}}),[start,period]);
 const focus=useMemo(()=>kind==='focus'?buckets.map(row=>services.business.report(row.start,row.end)):[],[kind,buckets,snapshot,services]);
 const focusSegments=useMemo(()=>focusStacks(snapshot.tasks,snapshot.projects,focus),[snapshot,focus]);
 const completion=useMemo(()=>kind==='tasks'?completionStacks(snapshot.tasks,snapshot.projects,buckets):[],[kind,snapshot,buckets]);
 const values=buckets.map((_,i)=>kind==='focus'?Math.round(focus[i].time/36)/100:completion[i].reduce((n,item)=>n+item.value,0)),minutes=focus.map(row=>row.time/60),max=Math.max(0,...values),top=max?Math.ceil(max/(max<=80?4:20))*(max<=80?4:20):4;
 const display=(i:number)=>kind==='focus'?formatMinutesDuration(minutes[i],services.language.locale):values[i]+t('个',' tasks'),label=(at:number)=>period==='year'?String(new Date(at).getFullYear()):period==='month'?formatMonth(at,services.language.locale):period==='week'?formatTaskDate(at,services.language.locale)+'-'+formatTaskDate(shift(at,1,'week')-1,services.language.locale):formatTaskDate(at,services.language.locale);
 useEffect(()=>{if(!canvas.current)return;let stopped=false;const draw=()=>{if(stopped||!canvas.current)return;const drawing=chartContext(canvas.current,300);if(!drawing)return;const{ctx,width,height}=drawing,css=getComputedStyle(canvas.current),muted=css.getPropertyValue('--workspace-muted'),line=css.getPropertyValue('--workspace-line'),left=Math.max(...[top,top/2,top/4,top*.75,0].map(n=>ctx.measureText(String(n)).width))+8,y=52,w=width-left,h=height-72;
  ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillStyle=muted;for(let i=0;i<5;i++)ctx.fillText(String(top-top*i/4),0,y+h*i/4,left);ctx.textBaseline='top';ctx.fillText(label(buckets[0].start),left,y+h+8);if(period!=='week'){ctx.textAlign='center';ctx.fillText(label(buckets[7].start),left+w/2,y+h+8)}ctx.textAlign='right';ctx.fillText(label(buckets[14].start),width,y+h+8);ctx.lineWidth=1;ctx.strokeStyle=line;ctx.beginPath();for(let i=0;i<5;i++){ctx.moveTo(left,y+h*i/4-.5);ctx.lineTo(width,y+h*i/4-.5)}ctx.stroke();
  const colors=new Map(snapshot.projects.map(project=>[project.id,project.color?'#'+String(project.color).replace('#',''):'#d2dfe0']));
  for(let i=0;i<15;i++){
   const x=Math.round(left+(w-15)/14*i);
   let bottom=y+h;
   if(kind==='focus'){
    paintFocusColumn(ctx,[...focusSegments[i]].reverse(),x,bottom,h/(top*3600),id=>colors.get(id)||'#d2dfe0');
    continue;
   }
   const entries=[...completion[i]].reverse();
   for(let j=0;j<entries.length;j++){
    const item=entries[j],bh=item.value/top*h;
    bottom-=bh;ctx.fillStyle=colors.get(item.id)||'#d2dfe0';
    ctx.beginPath();ctx.roundRect(x,bottom,15,Math.max(1,bh-(j===0?2:3)),j===entries.length-1?[2,2,0,0]:0);
    ctx.strokeStyle=ctx.fillStyle;ctx.stroke();ctx.fill();
   }
  }
  if(hover>=0){const x=left+(w-15)/14*hover+7.5,value=display(hover),dateText=label(buckets[hover].start);ctx.strokeStyle='#fd5553';ctx.beginPath();ctx.moveTo(x,y+h-1);ctx.lineTo(x,y-8);ctx.stroke();ctx.font='14px Helvetica,Arial,sans-serif';const tooltipWidth=Math.max(ctx.measureText(value).width,ctx.measureText(dateText).width)+16,tx=Math.min(width-tooltipWidth,Math.max(left,x-tooltipWidth/2));ctx.fillStyle='#fd5553';ctx.beginPath();ctx.roundRect(tx,0,tooltipWidth,44,6);ctx.fill();ctx.fillStyle='#fff';ctx.textAlign='center';ctx.textBaseline='top';ctx.fillText(value,tx+tooltipWidth/2,7);ctx.font='10px Helvetica,Arial,sans-serif';ctx.fillText(dateText,tx+tooltipWidth/2,27)}
  canvas.current.dataset.chartLeft=String(left);canvas.current.dataset.series=JSON.stringify(values);canvas.current.dataset.axisMax=String(top);
 };draw();void document.fonts.ready.then(draw);const observer=new ResizeObserver(draw);observer.observe(canvas.current);return()=>{stopped=true;observer.disconnect()};},[snapshot,period,date,hover,services.language.locale]);
 return <section className="domain-card legacy-bar-chart"><header><h2>{services.language.legacyText(kind==='focus'?'rpt_pomo_chart':'rpt_tsk_chart')}</h2><PeriodTabs value={period} onChange={value=>{setPeriod(value);setDate(Date.now())}} label={kind==='focus'?t('时长图周期','Focus chart period'):t('任务图周期','Task chart period')}/><div><button aria-label={t('上一期','Previous period')} onClick={()=>setDate(shift(date,-15,period))}>‹</button><button aria-label={t('下一期','Next period')} disabled={range(date,period).start>=range(Date.now(),period).start} onClick={()=>setDate(shift(date,15,period))}>›</button></div></header><p className="legacy-report-detail">{t('最高: ','Highest: ')}{kind==='focus'?formatMinutesDuration(Math.max(0,...minutes),services.language.locale):max+t(' 个',' tasks')}　　{t('平均: ','Average: ')}{kind==='focus'?formatMinutesDuration(minutes.reduce((n,v)=>n+v,0)/15,services.language.locale):Math.round(values.reduce((n,v)=>n+v,0)/15*10)/10+t(' 个',' tasks')}</p><canvas ref={canvas} className="legacy-bar-canvas" role="img" aria-label={kind==='focus'?t('专注时长图','Focus duration chart'):t('完成任务图','Completed tasks chart')} onMouseMove={e=>{const r=e.currentTarget.getBoundingClientRect(),x=e.clientX-r.left,left=Number(e.currentTarget.dataset.chartLeft),index=Math.round((x-left)/(r.width-left-15)*14);if(index>=0&&index<15&&x>=left+Math.round((r.width-left-15)/14*index)&&x<=left+Math.round((r.width-left-15)/14*index)+15)setHover(index)}} onMouseLeave={()=>setHover(-1)}/></section>
}

function GoalPopover({value,anchor,change,cancel,confirm,disabled}:{value:number;anchor:RecordAnchor;change(value:number):void;cancel():void;confirm():Promise<void>;disabled:boolean}){
 const{services}=useWorkspace(),ref=useRef<HTMLDivElement>(null),latest=useRef({cancel,disabled});latest.current={cancel,disabled};
 useEffect(()=>{const dismiss=()=>{if(!latest.current.disabled)latest.current.cancel()},outside=(event:PointerEvent)=>{if(!ref.current?.contains(event.target as Node))dismiss()},scroll=(event:Event)=>{if(event.target===document||(event.target as Element)?.matches?.('.legacy-report-overlay>.domain-overlay-body'))dismiss()},escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismiss()}};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true);document.addEventListener('scroll',scroll,true);window.addEventListener('resize',dismiss);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);document.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',dismiss)}},[]);
 useLayoutEffect(()=>{
  const element=ref.current;
  if(!element)return;
  const {width,height}=element.getBoundingClientRect(),below=anchor.y+anchor.height+10;
  const above=below+height>innerHeight-4;
  element.toggleAttribute('data-above',above);
  element.style.left=Math.max(4,Math.min(innerWidth-width-4,anchor.x+anchor.width/2-width/2))+'px';
  element.style.top=Math.max(4,Math.min(innerHeight-height-4,above?anchor.y-height-10:below))+'px';
 },[anchor]);
 return <div ref={ref} className="legacy-goal-popover" role="dialog" aria-label={services.language.legacyText('rpt_goal')}><h3>{services.language.legacyText('rpt_goal')}</h3><ScrollWheel value={Math.round(value/60)} min={0} max={24} label={services.language.legacyText('rpt_goal')} change={n=>{if(!disabled)change(n*60)}} format={n=>services.language.legacyText('cmm_local_hour',n)}/><footer><button type="button" disabled={disabled} onClick={cancel}>{services.language.legacyText('cmm_cancel')}</button><button type="button" className="primary" disabled={disabled} onClick={()=>{void confirm()}}>{services.language.legacyText('cmm_ok')}</button></footer></div>;
}
