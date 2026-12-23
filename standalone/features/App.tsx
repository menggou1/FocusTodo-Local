import { TrashDeletionInspection } from './workspace/TrashDeletionInspection';
import { TrashBatchDeletionDialog } from './workspace/TrashBatchDeletionDialog';
import { ScheduleTrash } from './workspace/ScheduleTrash';
import {isRecycledSchedule} from '../domain/schedule-trash.mjs';
import {FocusTrash} from './workspace/FocusTrash';
import {ProjectTrash} from './workspace/ProjectTrash';
import {isRecycledProject} from '../domain/project-trash.mjs';
import {isRecycledFocus} from '../domain/focus-trash.mjs';
import {SubtaskTrash} from './workspace/SubtaskTrash';
import {EmptyTrash} from './workspace/EmptyTrash';
import {isRecycledSubtask} from '../domain/subtask-trash.mjs';
import { trashDestination, trashProjectId, trashProjectType, validTrashMarker } from '../domain/task-trash.mjs';
import { TrashRestoreDialog } from './workspace/TrashRestoreDialog';
import { TrashBatchRestoreDialog } from './workspace/TrashBatchRestoreDialog';
import { Avatar } from './workspace/Avatar';
import { isCollectibleReward, rewardMaturity } from '../domain/forest.mjs';
import { durationParts } from '../domain/display.mjs';
import { folderProjects } from '../domain/project-order.mjs';
import { useTaskCompletion } from './workspace/useTaskCompletion';
import { useRowDrag } from './workspace/useRowDrag';
import { useRowMotion, type DragHandoff } from './workspace/useRowMotion';
import { taskMoveOrders } from '../domain/task-order.mjs';
import { sidebarTaskDropKind } from '../domain/task-edits.mjs';
import { ProfileMenu } from './workspace/ProfileMenu';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { ApplicationServices } from '../app/contracts';
import type { Entity } from '../services/core.mjs';
import { workspaceText } from '../shared/workspace';
import { WorkspaceProvider, useWorkspace } from './workspace/Context';
import { Sidebar, type SidebarView } from './workspace/Sidebar';
import { TaskDetails } from './workspace/TaskDetails';
import { ProjectIcon } from './workspace/ProjectIcon';
import { LegacyIcon } from './workspace/LegacyIcon';
import { QuickEstimate } from './workspace/QuickEstimate';
import { PickerField } from './workspace/PickerField';
import { DatePicker, deadlineIcon } from './workspace/Pickers';
import { TaskName } from './workspace/TaskName';
import { TaskDeleteDialog } from './workspace/TaskDeleteDialog';
import { TaskContextMenu } from './workspace/TaskContextMenu';
import { completedTaskGroups, formatMinutesDuration, formatTaskDate, taskGroups } from './workspace/TaskGroups';
import { Timer } from './workspace/Timer';
import { Calendar } from './workspace/Calendar';
import { History, Reports } from './workspace/Reports';
import { Forest } from './workspace/Forest';
import { Settings, preloadThemes } from './workspace/Settings';
import { Updates } from './workspace/Updates';
import { PageOverlay } from './workspace/Dialog';
import { LegacyScrollbars } from './workspace/LegacyScrollbars';
import { AppInteractions } from './workspace/AppInteractions';
import { dateInput, expected, number, ordered, projectName, timestamp } from './workspace/model';
import '../styles/app.css';

type View = SidebarView;
type TaskMove = { from: string; to: string; after: boolean; rows: Entity[]; orders: Map<string, number> };
type TaskDrag = { row: Entity; rows: Entity[]; sortGroup: string | null; viewKey: string };
const searchGrouping = { id: 'id-task-search', type: 7002, orderingRule: 0 };
function TaskSummaryItem({ value, label }: { value: ReactNode; label: string }) {
  return <div className="workspace-summary-item">
    <div className="workspace-summary-value">{value}</div>
    <div className="workspace-summary-title">{label}</div>
  </div>;
}
export function App({ services, storageReady = true }: { services: ApplicationServices; storageReady?: boolean }) {
  const preferences = useSyncExternalStore(services.settings.subscribe, services.settings.getSnapshot);
  const text = workspaceText(services.language.locale);
  useEffect(()=>{
    if(document.readyState==='complete')preloadThemes();
    else window.addEventListener('load',preloadThemes,{once:true});
    return()=>window.removeEventListener('load',preloadThemes);
  },[]);
  useEffect(() => {
    document.documentElement.lang = services.language.locale;
    document.title = (services.language.locale==='zh-CN'?'专注清单':'FocusTodo ')+services.release.metadata.version;
  }, [services, preferences.language, text.preview]);
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { const theme=(preferences.isDarkMode ?? media.matches) ? 'dark' : 'light'; if(document.documentElement.dataset.theme!==theme)document.documentElement.dataset.theme=theme; };
    apply(); media.addEventListener('change', apply); return () => media.removeEventListener('change', apply);
  }, [preferences.isDarkMode]);
  return <WorkspaceProvider services={services} text={text}><AppInteractions/><Workspace storageReady={storageReady} /></WorkspaceProvider>;
}

function Workspace({storageReady}:{storageReady:boolean}) {
  const { services, text, run, queue, report, busy, blocked } = useWorkspace();
  const profile = useSyncExternalStore(services.settings.subscribeProfile, services.settings.profile);
  const snapshot = useSyncExternalStore(services.business.subscribe, services.business.getSnapshot);
  const session = useSyncExternalStore(services.timer.subscribe, services.timer.getSnapshot);
  const preferences = useSyncExternalStore(services.settings.subscribe, services.settings.getSnapshot);
  const forestSnapshot = useSyncExternalStore(services.forest.subscribe, services.forest.getSnapshot);
  const [deletingTask,setDeletingTask]=useState<Entity|null>(null);
  const [restoringTask,setRestoringTask]=useState<Entity|null>(null);
  const [inspectingTrashTask,setInspectingTrashTask]=useState<Entity|null>(null);
  const [trashSelection,setTrashSelection]=useState<ReadonlySet<string>|null>(null);
  const [trashBatch,setTrashBatch]=useState<readonly Entity[]|null>(null);
  const [purgeBatch,setPurgeBatch]=useState<readonly string[]|null>(null);
  const [purgedCount,setPurgedCount]=useState(0);
  const purgeReviewButton=useRef<HTMLButtonElement>(null);
  const [restoredCount,setRestoredCount]=useState(0);
  const batchFocus=useRef<'review'|'heading'|null>(null);
  const batchReviewButton=useRef<HTMLButtonElement>(null);
  const restoreFocus=useRef<{id:string;restored:boolean}|null>(null);
  const [timerOpen,setTimerOpen]=useState(false),[forestReward,setForestReward]=useState(0);
  const [overlay,setOverlay]=useState<'settings'|'reports'|'forest'|null>(null),[settingsTab,setSettingsTab]=useState('pomodoro');
  useEffect(()=>{
    if(!storageReady)return;
    // The badge reflects committed rewards. Check-in and achievement processing
    // reconcile records under the maintenance lock before publishing the ledger.
    let timer: ReturnType<typeof setTimeout>;
    function refreshReward(){
      clearTimeout(timer);
      try{
        const pending=services.forest.read().pending;
        const now=Date.now();
        const items=Array.isArray(pending)?pending:[];
        setForestReward(items.filter(item=>isCollectibleReward(item,now)).reduce((sum,item)=>sum+number(item.powerValue),0));
        const next=items.reduce((time,item)=>isCollectibleReward(item,now)?time:Math.min(time,rewardMaturity(item)),Infinity);
        // Recheck wall time after sleep or a clock adjustment, and at the next maturity.
        if(items.length)timer=setTimeout(refreshReward,Math.min(30000,Math.max(1,next-Date.now())));
      }catch(error){setForestReward(0);report(error)}
    }
    refreshReward();
    window.addEventListener('focus',refreshReward);
    window.addEventListener('pageshow',refreshReward);
    document.addEventListener('visibilitychange',refreshReward);
    return()=>{clearTimeout(timer);window.removeEventListener('focus',refreshReward);window.removeEventListener('pageshow',refreshReward);document.removeEventListener('visibilitychange',refreshReward)};
  },[services,forestSnapshot,report,storageReady]);
  const [quickEstimate,setQuickEstimate]=useState(0),[quickProjectId,setQuickProjectId]=useState(''),[profileMenu,setProfileMenu]=useState(false);
  const [view, setView] = useState<View>({ kind: 'project', id: 'id-deadline-today' });
  const completionScope = view.kind === 'project' ? view.id : view.kind;
  const [query, setQuery] = useState(''), [name, setName] = useState(''), [selected, select] = useState('');
  const [searchReset, setSearchReset] = useState({ value: '' });
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchOrigin = useRef<View | null>(null);
  function cancelPendingSearch() {
    if (searchTimer.current !== null) clearTimeout(searchTimer.current);
    searchTimer.current = null;
  }
  useEffect(() => cancelPendingSearch, []);
  const dragViewKey = view.kind === 'search' ? 'search:' + query : completionScope;
  const [showCompleted, setShowCompleted] = useState(preferences.showFinishedTasksInToday);
  const [taskMenu, setTaskMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const taskMenuReturn = useRef<HTMLElement | null>(null);
  const [resizeWidth, setResizeWidth] = useState<number | null>(null);
  const resizeStart = useRef<{x: number; width: number} | null>(null);
  const [mobileNav, setMobileNav] = useState(false), [dragId, setDragId] = useState(''), [sortOpen, setSortOpen] = useState(false);
  const [historyTaskDetails, setHistoryTaskDetails] = useState(false);
  const [dragSource, setDragSource] = useState<TaskDrag | null>(null);
  const [sidebarTarget, setSidebarTarget] = useState('');
  const [blockedGroup, setBlockedGroup] = useState('');
  const sidebarDropPending = useRef(false);
  const [taskMove, setTaskMove] = useState<TaskMove | null>(null);
  const [committingMoves, setCommittingMoves] = useState<TaskMove[]>([]);
  const taskMoveRef = useRef<TaskMove | null>(null);
  const taskScroll = useRef<HTMLDivElement>(null);
  const captureTaskMotion = useRowMotion(taskScroll, '[data-task-motion-id]', 'data-task-motion-id');
  const completion = useTaskCompletion(scope => {
    if (scope === completionScope) captureTaskMotion('');
  });
  const currentDragView = useRef(dragViewKey);
  currentDragView.current = dragViewKey;
  const heading = useRef<HTMLHeadingElement>(null);
  const workspaceContent = useRef<HTMLElement>(null);
  useEffect(()=>{
    if(restoringTask||inspectingTrashTask||!restoreFocus.current)return;
    const {id,restored}=restoreFocus.current;
    restoreFocus.current=null;
    const row=restored?null:taskScroll.current?.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(id)}"] .workspace-task-name`
    );
    (row??heading.current)?.focus();
  },[restoringTask,inspectingTrashTask]);
  useEffect(()=>{
    if(trashBatch||!batchFocus.current)return;
    const destination=batchFocus.current==='review'&&!batchReviewButton.current?.disabled?batchReviewButton.current:heading.current;
    batchFocus.current=null;
    (destination??heading.current)?.focus();
  },[trashBatch,trashSelection]);
  const purgeFocus=useRef(false);
  useEffect(()=>{
    if(purgeBatch||!purgeFocus.current)return;
    purgeFocus.current=false;
    const button=purgeReviewButton.current;
    (button&&!button.disabled?button:heading.current)?.focus();
  },[purgeBatch,trashSelection]);
  const focusHeading = useRef(false);
  useEffect(()=>{if(!sortOpen)return;const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();setSortOpen(false)}};document.addEventListener('keydown',onKey);return()=>document.removeEventListener('keydown',onKey)},[sortOpen]);
  const timerReturn=useRef<{view:View;selected:string}>({view:{kind:'project',id:'id-deadline-today'},selected:''});
  const quickInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!storageReady)return;
    let checked='',pending=false,live=true;
    async function checkDay(){
      const date=new Date().toDateString();
      if(!live||document.hidden||pending||date===checked)return;
      pending=true;
      try{await services.forest.dailyLaunch();await services.forest.syncAchievements();checked=date}catch(error){report(error)}finally{pending=false}
    }
    void checkDay();const interval=setInterval(checkDay,30000);
    document.addEventListener('visibilitychange',checkDay);
    return()=>{live=false;clearInterval(interval);document.removeEventListener('visibilitychange',checkDay)};
  },[services,storageReady]);
  const achievementKey=snapshot.tasks.filter(row=>row.state!==-1&&row.isFinished).length+'|'+snapshot.records.map(row=>[row.id,row.state,row.endDate,row.interval].join(':')).join(',');
  useEffect(()=>{if(!storageReady)return;const timer=setTimeout(()=>{void services.forest.syncAchievements().catch(report)},100);return()=>clearTimeout(timer)},[services,achievementKey,storageReady]);
  useEffect(() => {
    if (focusHeading.current && !mobileNav) {
      focusHeading.current = false;
      if (historyTaskDetails && !heading.current?.getClientRects().length) workspaceContent.current?.focus();
      else heading.current?.focus();
    }
  }, [view, mobileNav, historyTaskDetails]);
  const projects = snapshot.projects.filter(row => row.state !== -1);
  const fallback = projects.find(row => row.type === 7005);
  const project = view.kind === 'project' ? projects.find(row => row.id === view.id && row.state === 0) || fallback : undefined;
  const trashView = project?.id === trashProjectId && project.type === trashProjectType;
  useEffect(()=>{
    if(!trashView){setTrashSelection(null);setRestoredCount(0);setPurgedCount(0)}
  },[trashView]);
  const menuTask = taskMenu && snapshot.tasks.find(row => row.id === taskMenu.id && row.state === (trashView ? -1 : 0));
  useEffect(()=>{if(taskMenu&&!menuTask)setTaskMenu(null)},[taskMenu,menuTask]);
  const isTasks = view.kind === 'search' || view.kind === 'project' && ![7001].includes(number(project?.type));
  const completedView = project?.type === 7003;
  const title = project ? projectName(project, text) : view.kind === 'search' ? services.language.legacyText('tsk_search_result') : text[view.kind];
  const searching = view.kind === 'search';
  const searchResults = searching ? services.business.search(query) : null;
  useLayoutEffect(() => {
    if (searching && taskScroll.current) taskScroll.current.scrollTop = 0;
  }, [searching]);
  const selectedTask = (searchResults ?? snapshot.tasks).find(row => row.id === selected && row.state === 0);
  useLayoutEffect(() => {
    if (searching && selected && !selectedTask) select('');
  }, [searching, selected, selectedTask]);
  const active = searchResults ?? (project?.type === 3000 ? ordered(snapshot.tasks.filter(row => row.state === 0 && !row.isFinished && String(row.tags).split(',').includes(project.id))) : project && isTasks
    ? ordered(services.business.tasksInView({ id: completedView ? '' : project.id, type: completedView ? 7000 : number(project.type) }, !!completedView)) : []);
  const trashRows = trashView ? [...active] : [];
  const listTrashMembers=useMemo(()=>new Set(snapshot.projects.filter(isRecycledProject)
    .flatMap(row=>row.projectTrash.tasks.map(task=>task.id))),[snapshot.projects]);
  const allDeletedItems=useMemo(()=>snapshot.schedules.filter(isRecycledSchedule).length+
    snapshot.records.filter(isRecycledFocus).length+snapshot.subtasks.filter(isRecycledSubtask).length+snapshot.projects.filter(isRecycledProject).length,[snapshot]);
  const deletedItemCount=trashView?allDeletedItems:0;
  const selectedTrashRows=trashSelection?trashRows.filter(task=>trashSelection.has(task.id)):[];
  const toggleTrashSelection=(id:string)=>setTrashSelection(previous=>{
    const selection=new Set(previous);
    if(selection.has(id))selection.delete(id);else selection.add(id);
    return selection;
  });
  const completionRange=(type:number)=>{const lower=new Date();lower.setHours(0,0,0,0);const upper=new Date();if(type===4007){lower.setDate(lower.getDate()-(lower.getDay()+6)%7);upper.setTime(+lower);upper.setDate(upper.getDate()+7)}else upper.setDate(upper.getDate()+1);return [+lower,+upper]};
  const completedInRange=(type:number)=>{const [lower,upper]=completionRange(type);return snapshot.tasks.filter(row=>row.state===0&&row.isFinished&&number(row.finishedDate)>=lower&&number(row.finishedDate)<upper).slice().sort((a,b)=>number(b.finishedDate)-number(a.finishedDate)||a.id.localeCompare(b.id))};
  const completedTasks = project?.type === 3000 ? ordered(snapshot.tasks.filter(row => row.state === 0 && row.isFinished && String(row.tags).split(',').includes(project.id))) : project && !completedView && isTasks ? [4000,4007].includes(number(project.type)) ? completedInRange(number(project.type)) : ordered(services.business.tasksInView({ id: project.id, type: number(project.type) }, true)) : [];
  const summaryPresetOnly = [4001,4002,4003,4004,4006].includes(number(project?.type));
  const completedSection = !trashView && !!project && view.kind==='project' && ![4001,4002,4003,4006,7001,7003].includes(number(project.type));
  const duration=(seconds:number)=>{const {hours,minutes}=durationParts(seconds/60),zh=services.language.locale.startsWith('zh');const parts=hours>0?(minutes>0?[[hours,zh?'小时':'h'],[minutes,zh?'分钟':'m']]:[[hours,zh?'小时':'h']]):[[minutes,zh?'分钟':'m']];return <>{parts.flatMap(([value,unit])=>[<span key={'n'+unit} className="workspace-summary-number">{value}</span>,<span key={'u'+unit} className="workspace-summary-unit">{unit}</span>])}</>};
  const visibleActive = completion.retain(active, completionScope, 'active');
  const finished = showCompleted ? completion.retain(completedTasks, completionScope, 'completed') : [];
  const completedCount = completedView ? active.filter(row => row.isFinished).length : completedTasks.length;
  const actualPomodorosByTask = useMemo(() => {
    const byTask = new Map<unknown, number>();
    for (const row of snapshot.records) {
      if (row.state === -1) continue;
      const count = Math.min(number(row.interval) / (number(row.pomodoroInterval) || preferences.workInterval), 1);
      byTask.set(row.taskId, (byTask.get(row.taskId) ?? 0) + count);
    }
    return byTask;
  }, [snapshot.records, preferences.workInterval]);
  const actualPomodoros = (task: Entity) => actualPomodorosByTask.get(task.id) ?? 0;
  const remaining=(task:Entity)=>Math.max(0,number(task.estimatePomoNum)-actualPomodoros(task))*(number(task.pomodoroInterval)||preferences.workInterval);
  const navTasks=(row:Entity):readonly Entity[]=>row.type===3000?services.business.getSnapshot().tasks.filter(task=>task.state===0&&!task.isFinished&&String(task.tags||'').split(',').includes(row.id)):services.business.tasksInView({id:row.id,type:number(row.type)});
  const sidebarSummary=(row:Entity)=>{const tasks=navTasks(row);return {count:tasks.length+(row.type===trashProjectType?allDeletedItems:0),minutes:Math.round(tasks.reduce((total,task)=>total+remaining(task),0)/60)}};
  const estimatedSeconds = searching ? 0 : active.filter(row => !row.isFinished).reduce((total, row) => total + remaining(row), 0);
  let spentSeconds = 0;
  if ([4000, 4007].includes(number(project?.type))) {
    const [lower, upper] = completionRange(number(project?.type));
    spentSeconds = services.business.report(lower, upper).time;
  } else if (!searching && !summaryPresetOnly) {
    const taskIds = new Set([...active, ...completedTasks].map(row => row.id));
    spentSeconds = snapshot.records.filter(row => row.state !== -1 && taskIds.has(String(row.taskId))).reduce((total, row) => total + number(row.interval), 0);
  }
  const composerType = number(project?.type);
  const composerTargetsCurrentList = [1000,7005].includes(composerType);
  const composerUsesPresetDeadline = [4000,4001,4002,4003,4004,4006,4007].includes(composerType);
  const composerFolder = composerType === 2000 ? project : undefined;
  const composerLists: readonly Entity[] = composerFolder
    ? [...(fallback ? [fallback] : []), ...folderProjects(projects, composerFolder.id)]
    : projects.filter(row => [1000, 7005].includes(number(row.type)) && row.state === 0);
  const quickProject = composerTargetsCurrentList ? project : composerLists.find(row => row.id === quickProjectId) || fallback;
  useLayoutEffect(() => {
    if (composerFolder && quickProjectId && quickProject?.id !== quickProjectId) setQuickProjectId('');
  }, [composerFolder, quickProject, quickProjectId]);
  const quickDeadline = dateInput(preferences.defaultDeadline);
  function dismissQuickPicker() {
    quickInput.current?.form?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(picker=>{picker.open=false});
    quickInput.current?.focus();
  }
  const customOrder = composerTargetsCurrentList && project?.orderingRule === 3;
  const folderOrder = composerType === 2000 && number(project?.orderingRule) === 0;
  function changeView(next: View) {
    setView(next);
    setSortOpen(false);
    setShowCompleted(next.kind === 'project' && next.id === 'id-deadline-today' && preferences.showFinishedTasksInToday);
  }
  function navigate(next: View, focus = true) {
    cancelPendingSearch();
    if (next.kind !== 'search') setSearchReset({ value: next.kind === 'project' ? '' : query });
    if (next.kind === 'settings' || next.kind === 'reports' || next.kind === 'forest') {
      setSettingsTab('pomodoro');
      setOverlay(next.kind);
      return;
    }
    setOverlay(null);
    if (next.kind === 'timer') {
      timerReturn.current = { view, selected };
      setTimerOpen(true);
      return;
    }
    if (next.kind === 'project') {
      searchOrigin.current = null;
      setQuery('');
    }
    setTimerOpen(false);
    focusHeading.current = focus;
    changeView(next);
    if (next.kind !== view.kind || next.kind === 'project' && view.kind === 'project' && next.id !== view.id) {
      setQuickProjectId('');
      setQuickEstimate(0);
    }
    select('');
    setHistoryTaskDetails(false);
    setMobileNav(false);
  }
  function searchInput(value: string, immediate: boolean) {
    cancelPendingSearch();
    const keyword = value.trim();
    function commit() {
      searchTimer.current = null;
      if (!keyword) {
        if (searching) navigate(searchOrigin.current ?? { kind: 'project', id: 'id-deadline-today' }, false);
        return;
      }
      if (!searching) {
        searchOrigin.current = view;
        navigate({ kind: 'search' }, false);
      }
      setQuery(keyword);
    }
    if (immediate) commit();
    else searchTimer.current = setTimeout(commit, 300);
  }
  function openTask(id:string) { navigate({kind:'project',id:'id-task-tasks'});select(id); }
  function openHistoryTask(id:string) {
    openTask(id);
    setHistoryTaskDetails(true);
  }
  async function startTask(id:string,child?:string) { if(await run(()=>id?services.startForTask(id,child):services.timer.command({type:'switchTask',taskId:'',subtaskId:'',mode:preferences.isCountdown?'countdown':'countup',config:services.settings.timerConfig(),expectedSession:services.timer.getSnapshot()?.sessionId})))navigate({kind:'timer'}); }
  function projectTaskMove(rows: Entity[], move: TaskMove | null) {
    if (!move || !rows.some(row => row.id === move.from)) return rows;
    return ordered(rows.map(row => move.orders.has(row.id) ? { ...row, order: move.orders.get(row.id) } : row));
  }

  function requestTaskMove(rows: Entity[], from: string, to: string, after: boolean): TaskMove {
    const orders = new Map(taskMoveOrders(rows, from, to, after).map(({ id, order }) => [id, order]));
    return { rows, from, to, after, orders };
  }

  async function commitTaskMove(move: TaskMove) {
    setCommittingMoves(current => [...current, move]);
    const saved = await queue(() => services.business.command({ type: 'reorderTasks', from: move.from, to: move.to, after: move.after, snapshot: move.rows }));
    if (!saved) captureTaskMotion('task:'+move.from);
    setCommittingMoves(current => current.filter(item => item !== move));
  }

  function clearTaskDrag() {
    taskMoveRef.current = null;
    setTaskMove(null);
    setDragSource(null);
    setSidebarTarget('');
    setBlockedGroup('');
  }

  function releaseTask(row: Entity, handoff: DragHandoff) {
    captureTaskMotion('task:'+row.id, handoff);
    setDragId('');
    clearTaskDrag();
  }

  function canDropTask(task: Entity, project: Entity) {
    if (task.state === -1) return !listTrashMembers.has(task.id)&&validTrashMarker(task.trash) && task.trash.version!==4 && trashDestination(project);
    return task.state === 0 && (project.state===0&&project.id===trashProjectId&&project.type===trashProjectType || !!sidebarTaskDropKind(project));
  }

  function sidebarDropTarget(hit: Element | null, task: Entity) {
    const item = hit?.closest<HTMLElement>('.workspace-sidebar .sidebar-item');
    const project = projects.find(row => row.id === item?.dataset.projectId);
    return !blocked && item && project && canDropTask(task,project) ? { item, project } : null;
  }

  const moveToTrash=(task:Entity)=>queue(()=>services.business.command({type:'trashTask',id:task.id,expected:task}));
  const restoreTask=(task:Entity,projectId?:string)=>queue(()=>services.business.command({type:'restoreTask',id:task.id,projectId,expected:task}));
  function restoreFromMenu(task: Entity) {
    if(validTrashMarker(task.trash)&&task.trash.version===4)setTrashBatch([task]);
    else if (trashDestination(projects.find(row=>row.id===task.projectId))) void restoreTask(task);
    else setRestoringTask(task);
  }

  function closeRestoreDialog(task:Entity,restored=false) {
    restoreFocus.current={id:task.id,restored};
    setRestoringTask(null);
  }

  async function dropTask(source: Entity, destination: Entity, target: DOMRect, handoff: DragHandoff) {
    sidebarDropPending.current = true;
    // Discard any workspace reorder projection before the distinct sidebar write.
    captureTaskMotion('');
    clearTaskDrag();
    try {
      const saved = source.state===-1 ? await restoreTask(source,destination.id) :
        destination.id===trashProjectId ? await moveToTrash(source) :
        await queue(() => services.business.command(
          { type: 'dropTaskOnSidebar', id: source.id, projectId: destination.id, expected: source },
          () => { if (currentDragView.current === dragViewKey) captureTaskMotion(''); }
        ));
      if (currentDragView.current !== dragViewKey) {
        handoff.remove();
        setDragId('');
        return;
      }
      const inView = view.kind === 'search' ? services.business.search(query) : project ? navTasks(project) : [];
      if (saved && !inView.some(row => row.id === source.id)) {
        handoff.exitToward(target);
        setDragId('');
      } else releaseTask(source, handoff);
    } finally {
      sidebarDropPending.current = false;
    }
  }

  const pointerTaskDrag = useRowDrag<TaskDrag>({
    start(source) { setDragSource(source); setDragId(source.row.id); },
    move(source, x, y, preview) {
      const currentView = source.viewKey === dragViewKey;
      const point = document.elementFromPoint(x, y);
      const target = currentView ? sidebarDropTarget(point,source.row) : null;
      preview.toggleAttribute('data-sidebar-target', !!target);
      if (!currentView) { clearTaskDrag(); return; }
      setSidebarTarget(target?.project.id || '');
      const group = point?.closest<HTMLElement>('.workspace-task-group');
      const otherList = folderOrder && source.sortGroup !== null && group?.dataset.sortGroup && group.dataset.sortGroup !== source.sortGroup;
      setBlockedGroup(otherList ? group.dataset.sortGroup! : '');
      if (otherList && taskMoveRef.current) {
        captureTaskMotion('task:'+source.row.id);
        taskMoveRef.current = null;
        setTaskMove(null);
      }
      if (source.sortGroup === null || group?.dataset.sortGroup !== source.sortGroup) return;
      const hit = point?.closest<HTMLElement>('.workspace-tasks > [data-task-id]');
      const current = projectTaskMove(source.rows, taskMoveRef.current);
      const from = current.findIndex(row => row.id === source.row.id), to = current.findIndex(row => row.id === hit?.dataset.taskId);
      if (!hit || from < 0 || to < 0 || from === to) return;
      const rect = hit.getBoundingClientRect(), after = from < to;
      // Pointer coordinates can be rounded while row geometry is fractional.
      const middle = Math.round(rect.top + rect.height / 2), pointer = Math.round(y);
      if (after ? pointer < middle : pointer > middle) return;
      const next = requestTaskMove(source.rows, source.row.id, current[to].id, after);
      captureTaskMotion('task:'+source.row.id);
      taskMoveRef.current = next;
      setTaskMove(next);
    },
    end(source, x, y, handoff) {
      if (source.viewKey !== dragViewKey) { releaseTask(source.row, handoff); return; }
      const hit = document.elementFromPoint(x, y), target = sidebarDropTarget(hit,source.row);
      if (target) {
        void dropTask(source.row, target.project, target.item.getBoundingClientRect(), handoff);
        return;
      }
      const next = taskMoveRef.current;
      const group = hit?.closest('.workspace-tasks')?.closest<HTMLElement>('.workspace-task-group');
      const commit = !!(next?.orders.size && source.sortGroup !== null && group?.dataset.sortGroup === source.sortGroup);
      releaseTask(source.row, handoff);
      if (commit && next) void commitTaskMove(next);
    },
    cancel(source, handoff) { releaseTask(source.row, handoff); },
  });
  function closeTaskMenu() {
    setTaskMenu(null);
    const target = taskMenuReturn.current;
    taskMenuReturn.current = null;
    requestAnimationFrame(() => { if (target?.isConnected) target.focus(); });
  }
  function openTaskMenu(task: Entity, event: ReactMouseEvent<HTMLLIElement>) {
    if ((!trashView&&task.isFinished) || (event.target as Element).closest('.domain-inline-subtasks')) return;
    event.preventDefault(); event.stopPropagation();
    const row = event.currentTarget;
    const name = row.querySelector<HTMLElement>('.workspace-task-name');
    const active = document.activeElement;
    taskMenuReturn.current = active instanceof HTMLElement && row.contains(active) && active !== document.body ? active : name;
    setTaskMenu({ id: task.id, x: event.clientX, y: event.clientY });
  }
  function openTaskMenuFromKeyboard(task: Entity, event: ReactKeyboardEvent<HTMLLIElement>) {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const target = event.target as Element, name = target.closest<HTMLElement>('.workspace-task-name');
    if (!name) return;
    event.preventDefault(); event.stopPropagation();
    const rect = name.getBoundingClientRect();
    taskMenuReturn.current = name;
    setTaskMenu({ id: task.id, x: rect.left + 8, y: rect.bottom + 4 });
  }
  const sortOptions=(row:Entity)=>{
    const type=number(row.type),zh=services.language.locale.startsWith('zh');
    const overdueVisible=projects.some(item=>item.type===4006&&item.state===0);
    const order:[number,string][]=[1000,7005].includes(type)?[[1,zh?'按到期日排序':'Sort by due date'],[2,zh?'按任务优先级排序':'Sort by task priority'],[3,zh?'自定义排序':'Custom']]:
      type===4000?(overdueVisible?[[0,zh?'按清单排序':'Sort by project'],[2,zh?'按任务优先级排序':'Sort by task priority']]:[[0,zh?'按清单排序':'Sort by project'],[1,zh?'按到期日排序':'Sort by due date'],[2,zh?'按任务优先级排序':'Sort by task priority']]):
      [4001,4003].includes(type)?[[0,zh?'按清单排序':'Sort by project'],[2,zh?'按任务优先级排序':'Sort by task priority']]:
      [5001,5002,5003].includes(type)?[[0,zh?'按清单排序':'Sort by project'],[1,zh?'按到期日排序':'Sort by due date']]:
      [[0,zh?'按清单排序':'Sort by project'],[1,zh?'按到期日排序':'Sort by due date'],[2,zh?'按任务优先级排序':'Sort by task priority']];
    return order.map(([value,label])=>({value,label}));
  };
  function closeTaskDetails() {
    select('');
    setHistoryTaskDetails(false);
  }
  function blankClick(event: ReactMouseEvent<HTMLElement>) {
    if (!selectedTask || !isTasks) return;
    const target = event.target as Element;
    if (target.closest('[data-app-interaction-root], .workspace-task, .workspace-add-task, .workspace-details, .workspace-sort, button, input, select, textarea, a, label, summary, details')) return;
    closeTaskDetails();
  }
  const canDrag = !blocked && !sidebarDropPending.current && (!busy || committingMoves.length > 0);
  const taskRow = (task: Entity, rows: Entity[], section = 'active', sortGroup: string | null = null) => {
    const { finished: checked, spinning, pending } = completion.visual(task, completionScope);
    const origin=trashView?projects.find(row=>row.id===task.projectId):undefined;
    const rowDrag=canDrag&&!pending&&(trashView?validTrashMarker(task.trash):!checked);
    const sortBlocked = dragSource && (section !== 'active' || sortGroup === null || sortGroup !== dragSource.sortGroup);
    return <li key={task.id} className="workspace-task" data-testid="task-row" data-task-id={task.id} data-task-motion-id={'task:'+task.id} data-priority={number(task.priority)} data-selected={selected === task.id || undefined} data-dragging={dragId === task.id || undefined} data-sort-blocked={sortBlocked || undefined}
    onPointerDown={rowDrag?event=>pointerTaskDrag(event,{row:task,rows,sortGroup,viewKey:dragViewKey},'task'):undefined}
    onContextMenu={event => openTaskMenu(task, event)}
    onKeyDown={event => openTaskMenuFromKeyboard(task, event)}
    onClick={event => {
      if(trashView)return;
      // Legacy TaskItem selected from the row itself and stopped propagation
      // so the workspace did not handle the same click again. Complete/start
      // stopped propagation before the row; name/tags/date/pomodoros bubbled
      // to the row. New independent controls keep their own action and must
      // not select as a side effect.
      const target = event.target as Element;
      if (target.closest('.workspace-task-name')) {
        // TaskName owns the select call; keep the click inside the row once.
        event.stopPropagation();
        return;
      }
      if (target.closest('.domain-inline-subtasks, input, button, a, select, textarea, label')) return;
      event.stopPropagation();
      select(task.id);
    }}
    >
    {(!trashView||validTrashMarker(task.trash))&&<button type="button" className="workspace-handle" aria-label={(sortGroup === null ? text.dragTask : text.reorder) + ': ' + task.name} aria-disabled={!rowDrag} disabled={trashView?!validTrashMarker(task.trash):blocked || checked || pending}
      onKeyDown={event => {
        if (sortGroup === null || !canDrag || dragSource || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const down = event.key === 'ArrowDown';
        const target = rows[rows.findIndex(row => row.id === task.id) + (down ? 1 : -1)];
        if (target) {
          const move = requestTaskMove(rows, task.id, target.id, down);
          captureTaskMotion('task:'+task.id);
          void commitTaskMove(move);
        }
      }}>⠿</button>}
    {!trashView&&<><input type="checkbox" data-repeat={number(task.rCycle)>0&&!checked||undefined} data-completion-spin={spinning||undefined}
      aria-label={(checked ? text.undo : text.complete) + ': ' + task.name} checked={checked} disabled={blocked || pending || spinning}
      onChange={() => completion.toggle(task, completionScope, section, rows)} />
    <button type="button" className="workspace-task-start" aria-label={text.focusTask + ': ' + task.name} disabled={busy || blocked || checked} onClick={async () => { if (await run(() => services.startForTask(task.id))) navigate({ kind: 'timer' }); }}><LegacyIcon name={checked?'task-start-disabled':session?.taskId===task.id&&session.state==='work'?'task-pomo-running':'task-start'}/></button></>}
    {trashView&&trashSelection&&<input type="checkbox" className="trash-task-select"
      aria-label={text.trashSelectTask+': '+String(task.name||text.empty)} checked={trashSelection.has(task.id)}
      onChange={()=>toggleTrashSelection(task.id)}/>}
    {trashView?<div className="legacy-task-name-pomodoros">
      <button type="button" className="workspace-task-name trash-task-name" onClick={event=>{
        const node=event.currentTarget,bounds=node.getBoundingClientRect();
        taskMenuReturn.current=node;setTaskMenu({id:task.id,x:bounds.left,y:bounds.bottom});
      }}>{String(task.name||text.empty)}</button>
      <small className="trash-task-origin">{validTrashMarker(task.trash)
        ? (trashDestination(origin)?projectName(origin,text):text.trashMissingList)
          +' · '+new Date(task.trash.deletedAt).toLocaleString(services.language.locale,{dateStyle:'short',timeStyle:'short'})
        : text.trashLegacy}</small>
    </div>:<><div className="legacy-task-name-pomodoros"><div className="legacy-task-name-line"><TaskName task={task} finished={checked} selected={selected===task.id} select={()=>select(task.id)}/><span className="legacy-task-tags">{projects.filter(tag=>tag.type===3000&&String(task.tags||'').split(',').includes(tag.id)).map(tag=><button key={tag.id} type="button" style={{color:'#'+String(tag.color||'fd5553').replace('#','')}} onClick={()=>select(task.id)}>#{tag.name}</button>)}</span></div>{(number(task.estimatePomoNum)>0||actualPomodoros(task)>0)&&<div className="workspace-task-pomos">{number(task.estimatePomoNum)<=5&&actualPomodoros(task)<=number(task.estimatePomoNum)?Array.from({length:Math.max(number(task.estimatePomoNum),Math.ceil(actualPomodoros(task)))},(_,i)=><LegacyIcon key={i} name={i<actualPomodoros(task)?'task-pomo-actual':'task-pomo-estimate'}/>):<><LegacyIcon name="task-pomo-actual"/><span>{Number(actualPomodoros(task).toFixed(1))}</span>{number(task.estimatePomoNum)>0&&<><i>/</i><LegacyIcon name="task-pomo-estimate"/><small>{number(task.estimatePomoNum)}</small></>}</>}</div>}</div>
    {!!number(task.reminderDate)&&<span className="workspace-task-status workspace-task-reminder" data-expired={number(task.reminderDate)<Date.now()||undefined} role="img" aria-label={text.reminder}/>}
    {snapshot.subtasks.some(child=>child.taskId===task.id&&child.state===0)&&<span className="workspace-task-status workspace-task-subtask" role="img" aria-label={text.subtasks}/>}
    {!!task.remark&&<span className="workspace-task-status workspace-task-subtask-remark" role="img" aria-label={text.remark}/>}
    {number(task.deadline)>0&&<span className="workspace-task-date" data-overdue={number(task.deadline)<new Date().setHours(0,0,0,0)||undefined}>{formatTaskDate(number(task.deadline), services.language.locale)}</span>}</>}
  </li>;
  };
  return <div className="workspace-shell" data-testid="app-shell" data-completed-compact={completedView || (historyTaskDetails && !!selectedTask) || undefined}>
    <LegacyScrollbars />
    <a className="prototype-skip" href="#workspace-content">{text.skip}</a>
    <header className="workspace-header">
      <button type="button" className="workspace-mobile-toggle" aria-label={text.lists} title={text.lists} aria-controls="workspace-lists" aria-expanded={mobileNav} onClick={() => setMobileNav(value => !value)}>☰</button>
      <div className="workspace-profile-container"><button className="workspace-profile" aria-label={services.language.locale.startsWith('zh')?'本地资料':'Local profile'} aria-expanded={profileMenu} onContextMenu={event=>{event.preventDefault();setProfileMenu(!profileMenu)}} onClick={()=>setProfileMenu(!profileMenu)}><Avatar className="workspace-avatar" src={profile.avatar} alt=""/><span>{profile.name}</span><LegacyIcon className="workspace-profile-arrow" name="user-dropdown"/></button>{profileMenu&&<ProfileMenu close={()=>setProfileMenu(false)} account={()=>{setProfileMenu(false);setSettingsTab('account');setOverlay('settings')}}/>}</div>
      <nav aria-label={text.navigation}>{(['forest','reports'] as const).filter(item=>item!=='forest'||preferences.forestEnabled).map(item=><button key={item} title={text[item]} aria-label={text[item]} data-view={item} aria-current={overlay===item?'page':undefined} onClick={()=>navigate({kind:item})}><LegacyIcon name={item==='forest'?'header-forest':'header-report'}/>{item==='forest'&&!blocked&&forestReward>0&&<small className="legacy-forest-header-count">{forestReward}</small>}</button>)}<Updates openTask={openTask}/><button title={text.settings} aria-label={text.settings} data-view="settings" aria-current={overlay==='settings'?'page':undefined} onClick={()=>navigate({kind:'settings'})}><LegacyIcon name="header-setting"/></button></nav>
    </header>
    <div className={'workspace-layout' + (selectedTask && isTasks ? ' has-details' : '')} data-trash={trashView||undefined}>
      <Sidebar projects={projects} view={view} navigate={navigate} searchInput={searchInput} searchReset={searchReset}
        cancelPendingSearch={cancelPendingSearch} summary={sidebarSummary}
        width={resizeWidth ?? preferences.projectRegionWidth} mobileNav={mobileNav}
        taskDropAllowed={row=>!!dragSource&&!blocked&&canDropTask(dragSource.row,row)} taskDropTarget={sidebarTarget} />
      <div className="workspace-resize" role="separator" aria-label={text.sidebarWidth} aria-orientation="vertical" aria-valuemin={180} aria-valuemax={380} aria-valuenow={resizeWidth ?? preferences.projectRegionWidth} tabIndex={0}
        onPointerDown={event => { if (busy || blocked) return; resizeStart.current = { x: event.clientX, width: preferences.projectRegionWidth }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { if (resizeStart.current) setResizeWidth(Math.min(380, Math.max(180, resizeStart.current.width + event.clientX - resizeStart.current.x))); }}
        onPointerUp={event => { if (!resizeStart.current) return; const value = Math.min(380, Math.max(180, resizeStart.current.width + event.clientX - resizeStart.current.x)); resizeStart.current = null; setResizeWidth(null); void run(() => services.settings.set('projectRegionWidth', value)); }}
        onPointerCancel={() => { resizeStart.current = null; setResizeWidth(null); }}
        onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); void run(() => services.settings.set('projectRegionWidth', preferences.projectRegionWidth + (event.key === 'ArrowLeft' ? -10 : 10))); } }} />
      <main ref={workspaceContent} id="workspace-content" className={'workspace-content'+(project?.type===7001?' calendar-content':'')} tabIndex={-1} onClick={blankClick}>
        {isTasks ? <div className="workspace-task-scroll" ref={taskScroll}>
        <div className="workspace-view-heading"><h1 ref={heading} tabIndex={-1}>{title}</h1>{project && !completedView && !trashView && <div className="workspace-sort">
            <button type="button" className="workspace-sort-trigger" aria-label={text.sort} aria-haspopup="menu" aria-expanded={sortOpen} disabled={busy || blocked} onClick={()=>setSortOpen(!sortOpen)}><span className="workspace-sr">{text.sort}</span></button>
            {sortOpen&&<><button type="button" className="workspace-sort-mask" aria-label={text.close} tabIndex={-1} onClick={()=>setSortOpen(false)} />
              <div className="legacy-sort-menu" role="menu" aria-label={text.sort}>{sortOptions(project).map(option=><button key={option.value} type="button" role="menuitemradio" aria-checked={number(project.orderingRule)===option.value} onClick={()=>{setSortOpen(false);void run(()=>services.business.command({type:'updateProject',id:project.id,changes:{orderingRule:option.value},expected:expected(project,['orderingRule'])}))}}><span>{option.label}</span>{number(project.orderingRule)===option.value&&<i className="legacy-sort-check" />}</button>)}</div>
            </>}
          </div>}</div>
          {!searching && !completedView && <div className="workspace-summary" data-trash-summary={trashView||undefined}>
            {trashView ? <TaskSummaryItem value={<span className="workspace-summary-number" data-testid="trash-total">{trashRows.length+deletedItemCount}</span>} label={deletedItemCount?(services.language.locale.startsWith('zh')?'回收站项目':'Items in Trash'):text.trashTotal}/> : <>
              <TaskSummaryItem value={duration(estimatedSeconds)} label={text.estimatedTime}/>
              <TaskSummaryItem value={<span className="workspace-summary-number">{active.filter(row => !row.isFinished).length}</span>} label={services.language.locale.startsWith('zh')?'待完成任务':'Tasks to be Completed'}/>
              {!summaryPresetOnly&&<>
                <TaskSummaryItem value={duration(spentSeconds)} label={text.elapsedTime}/>
                <TaskSummaryItem value={<span className="workspace-summary-number" data-testid="completed-total">{completedCount}</span>} label={services.language.locale.startsWith('zh')?'已完成任务':'Completed Tasks'}/>
              </>}
            </>}
          </div>}
          {!completedView && !trashView && view.kind !== 'search' && <form key={project?.id} className="workspace-add-task" data-empty={!visibleActive.length&&!finished.length} onSubmit={async event => {
            event.preventDefault();
            const title = name.trim();
            if (!title) return;
            const now = new Date(), type = number(project?.type);
            let deadline = preferences.defaultDeadline;
            if ([4000,4001,4002,4004,4006,4007].includes(type)) {
              const offset = type===4001 ? 1 : type===4006 ? -1 : type===4007 ? (7-now.getDay())%7 : [4002,4004].includes(type) ? 7 : 0;
              now.setDate(now.getDate() + offset);
              deadline = now.setHours(23,59,59,999);
            }
            if (type === 4003) deadline = 0;
            const peers = snapshot.tasks.filter(row => row.state === 0 && !row.isFinished);
            const order = preferences.newTaskOnTop ? Math.min(0, ...peers.map(row => number(row.order))) - 10000 : Math.max(0, ...peers.map(row => number(row.order))) + 10000;
            if (await run(() => services.business.command({ type: 'addTask', folderId: composerFolder?.id, values: { name: title, projectId: quickProject?.id||fallback?.id||'',
              deadline, order, estimatePomoNum:quickEstimate, tags: type === 3000 ? project?.id : '', priority: [5001, 5002, 5003].includes(type) ? type - 5000 : 0 } }))) setName('');
          }}>
            <button type="submit" className="workspace-plus" aria-label={text.createTask} disabled={busy || blocked}/>
            <input ref={quickInput} aria-label={text.addTask} placeholder={services.language.legacyText('tsk_new_placeholder',quickProject?projectName(quickProject,text):text.tasks)} value={name} maxLength={1000} required disabled={busy || blocked} onChange={event => setName(event.target.value)}/>
            <div className="workspace-quick-pomos" aria-label={text.estimate+' shortcuts'}>{quickEstimate<=5?Array.from({length:5},(_,i)=><button type="button" key={i} className="workspace-quick-pomo" aria-label={text.estimate+': '+(i+1)} aria-pressed={quickEstimate>=i+1} onMouseDown={event=>event.preventDefault()} onClick={()=>setQuickEstimate(quickEstimate===i+1?0:i+1)}/>):<span className="workspace-quick-pomo-many" aria-live="polite"><i aria-hidden="true"/><em>{quickEstimate}</em></span>}<QuickEstimate value={quickEstimate} change={setQuickEstimate} label={text.estimate} focusInput={()=>quickInput.current?.focus()}/></div>
            <span className="workspace-quick-separator" aria-hidden="true"/>
            {!composerTargetsCurrentList&&<PickerField className="workspace-quick-project-picker" restoreFocusOnEscape gap={5}>
              <summary className="workspace-quick-project" aria-label={text.project+'…'}><ProjectIcon type={number(quickProject?.type)||7005} color={String(quickProject?.color||'')}/></summary>
              <div className="legacy-detail-popover legacy-project-options">
                {composerLists.map(row=><button key={row.id} type="button" role="option" aria-selected={quickProject?.id===row.id} onClick={()=>{setQuickProjectId(row.id);dismissQuickPicker()}}><ProjectIcon type={number(row.type)} color={String(row.color||'')}/><span>{projectName(row,text)}</span>{quickProject?.id===row.id&&<i aria-hidden="true"/>}</button>)}
              </div>
            </PickerField>}
            {!composerUsesPresetDeadline&&<PickerField className="workspace-quick-deadline-picker" restoreFocusOnEscape resetOnOpen gap={10}>
              <summary aria-label={text.deadline+'…'} title={quickDeadline||text.deadline}><ProjectIcon type={deadlineIcon(quickDeadline)}/></summary>
              <div className="legacy-detail-popover legacy-date-popover"><DatePicker value={quickDeadline} quickCreate calendar cancel={dismissQuickPicker} confirm={async value=>{
                await run(()=>services.settings.set('defaultDeadline',timestamp(value,true)));
                dismissQuickPicker();
              }}/></div>
            </PickerField>}
          </form>}
          {trashView&&<div className="trash-selection-bar">
            {(trashRows.length>0||trashSelection)&&<button type="button" onClick={()=>{
              setRestoredCount(0);setPurgedCount(0);setTrashSelection(trashSelection?null:new Set());
            }}>{trashSelection?text.cancel:text.trashSelect}</button>}
            {!trashSelection&&<EmptyTrash/>}
            {trashSelection?<>
              <span role="status">{text.trashBatchSelected.replace('{count}',String(selectedTrashRows.length))}</span>
              <button type="button" ref={batchReviewButton} disabled={!selectedTrashRows.length||busy||blocked}
                onClick={()=>setTrashBatch(selectedTrashRows)}>{text.trashReview}</button>
              <button type="button" ref={purgeReviewButton} disabled={!trashSelection.size||trashSelection.size>50||busy||blocked}
                onClick={()=>setPurgeBatch([...trashSelection])}>{text.trashBatchPermanent}</button>
              {trashSelection.size!==selectedTrashRows.length&&<span role="status">{text.trashBatchGone}</span>}
              {trashSelection.size>50&&<span role="status">{text.trashBatchPermanentLimit}</span>}
            </>:purgedCount>0?<span role="status">{text.trashBatchPermanentDone.replace('{count}',String(purgedCount))}</span>:restoredCount>0&&<span role="status">{text.trashBatchDone.replace('{count}',String(restoredCount))}</span>}
          </div>}
          {trashView?<ul className="workspace-tasks" aria-label={title}>{trashRows.map(task=>taskRow(task,trashRows))}</ul>:!completedView && taskGroups(visibleActive, searching ? searchGrouping : project, projects, text, services.language.locale).map(group => {
            const sortGroup = customOrder || (folderOrder && composerLists.some(list => list.id === group.id)) ? group.id : null;
            const rows = sortGroup !== null ? committingMoves.reduce(projectTaskMove, group.rows) : group.rows;
            const displayed = projectTaskMove(rows, sortGroup !== null ? taskMove : null);
            return <section key={group.id} className="workspace-task-group" data-sort-group={sortGroup ?? undefined}>
              {group.title && group.rows.length > 0 && <h2 data-task-motion-id={'active-heading:'+group.id}>{group.title}<span>  •  {formatMinutesDuration(group.rows.reduce((n,t)=>n+remaining(t),0)/60, services.language.locale)}</span></h2>}
              <ul className="workspace-tasks" aria-label={group.title || title}>{displayed.map(task => taskRow(task, rows, 'active', sortGroup))}</ul>
              {blockedGroup && blockedGroup === sortGroup && <div className="workspace-sort-hint" role="status">{text.sidebarTaskMove}</div>}
            </section>;
          })}
          {trashView&&<SubtaskTrash snapshot={snapshot}/>}
          {trashView&&<ScheduleTrash snapshot={snapshot}/>}
          {trashView&&<FocusTrash snapshot={snapshot}/>}
          {trashView&&<ProjectTrash projects={snapshot.projects}/>}
          {!completedView&&!visibleActive.length&&!finished.length&&!deletedItemCount&&<div className="workspace-empty" data-search={view.kind==='search'||undefined}><div className="workspace-empty-art" aria-hidden="true"/><div className="workspace-empty-title">{trashView?text.trashEmpty:services.language.legacyText(view.kind==='search'?'tsk_no_search_result':'pomo_no_task')}</div>{!trashView&&view.kind!=='search'&&<div className="workspace-empty-desc">{services.language.legacyText('tsk_empty_tip')}</div>}</div>}
          {completedSection && <div className="workspace-completed-section"><button className="workspace-completed-toggle" data-task-motion-id="completed-toggle" aria-expanded={showCompleted} onClick={() => setShowCompleted(value => !value)}>{showCompleted ? text.hideCompleted : text.showCompleted}</button>
            {completedTaskGroups(finished,services.language.locale).map(group=><section className="workspace-task-group" key={group.id}><h2 data-task-motion-id={'completed-heading:'+group.id}>{group.title}</h2><ul className="workspace-tasks" aria-label={text.completed+': '+group.title}>{group.rows.map(task=>taskRow(task,group.rows,'completed'))}</ul></section>)}</div>}
          {(completedView||project?.id==='id-deadline-today')&&<History active={completedView} openTask={openHistoryTask}/>}
        </div> : view.kind === 'settings' ? <Settings/> : view.kind==='reports'?<Reports openTask={openTask}/>:view.kind==='forest'?<Forest/>:project?.type===7001?<Calendar startTask={(id,child)=>{void startTask(id,child)}} openTask={openTask}/>:null}
              {selectedTask && isTasks && <TaskDetails key={selectedTask.id} task={selectedTask} projects={projects} subtasks={snapshot.subtasks} close={closeTaskDetails} onStart={() => navigate({ kind: 'timer' })} />}
      </main>
      
    </div>
        <Timer expanded={timerOpen} openExpanded={() => navigate({ kind: 'timer' })} closeExpanded={()=>{setTimerOpen(false);focusHeading.current=true;changeView({...timerReturn.current.view});select(timerReturn.current.selected)}} />
    {trashBatch&&<TrashBatchRestoreDialog selection={trashBatch} close={count=>{
      batchFocus.current=count?'heading':'review';
      if(count){setTrashSelection(null);setRestoredCount(count)}
      setTrashBatch(null);
    }}/>}
    {purgeBatch&&<TrashBatchDeletionDialog selection={purgeBatch}
      selectionActive={!!trashView&&trashSelection?.size===purgeBatch.length&&purgeBatch.every(id=>trashSelection.has(id))}
      close={count=>{
        purgeFocus.current=true;
        if(count){setTrashSelection(null);setRestoredCount(0);setPurgedCount(count)}
        setPurgeBatch(null);
      }}/>}
    {restoringTask&&<TrashRestoreDialog task={restoringTask} projects={projects} restore={id=>restoreTask(restoringTask,id)} close={restored=>closeRestoreDialog(restoringTask,restored)}/>}
    {inspectingTrashTask&&<TrashDeletionInspection task={inspectingTrashTask} close={()=>{
      restoreFocus.current={id:inspectingTrashTask.id,restored:false};
      setInspectingTrashTask(null);
    }}/>}
    {taskMenu && menuTask && <TaskContextMenu remove={setDeletingTask} restore={trashView?restoreFromMenu:undefined} inspectDeletion={trashView?setInspectingTrashTask:undefined} listOwned={listTrashMembers.has(menuTask.id)} key={menuTask.id} task={menuTask} x={taskMenu.x} y={taskMenu.y} close={closeTaskMenu} />}
  {deletingTask&&<TaskDeleteDialog task={deletingTask} close={()=>{setDeletingTask(null)}}/>}
  {overlay&&<PageOverlay title={overlay==='forest'?(services.language.locale.startsWith('zh')?'专注森林':'Focus forest'):text[overlay]} full={overlay==='reports'} close={()=>setOverlay(null)}>{overlay==='settings'?<Settings initialTab={settingsTab}/>:overlay==='reports'?<Reports openTask={openTask}/>:<Forest/>}</PageOverlay>}
  </div>;
}
