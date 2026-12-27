import {useEffect,useState,useSyncExternalStore} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import {ConfirmDialog} from './ConfirmDialog';
import {Dialog} from './Dialog';
import {permanentTaskFence} from '../../domain/task-trash.mjs';
import {isProjectFence,isRecycledProject} from '../../domain/project-trash.mjs';
import {useWorkspace} from './Context';

type Review=Awaited<ReturnType<CoreServices['business']['prepareEmptyTrash']>>;
type Selection={tasks:string[];lists:string[]};

export function EmptyTrash({selectingTasks,onCleared}:{selectingTasks:boolean;onCleared():void}){
    const {services,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [open,setOpen]=useState(false),[selecting,setSelecting]=useState(false),[cleared,setCleared]=useState(0);
    return <>
        <button type="button" disabled={busy||blocked} onClick={()=>{setCleared(0);setOpen(true)}}>{t('清空回收站','Empty Trash')}</button>
        {!selectingTasks&&<button type="button" disabled={busy||blocked} onClick={()=>{setCleared(0);setSelecting(true)}}>{t('分组选中永久删除','Permanently delete selected groups')}</button>}
        {cleared>0&&<span role="status">{t(`已永久删除 ${cleared} 项。`,`${cleared} items permanently deleted.`)}</span>}
        {open&&<EmptyTrashDialog close={count=>{setCleared(count);setOpen(false);if(count)onCleared()}}/>}
        {selecting&&<SelectGroups close={count=>{setCleared(count);setSelecting(false)}}/>}
    </>;
}

function SelectGroups({close}:{close(count:number):void}){
    const {services,text,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const business=services.business,snapshot=useSyncExternalStore(business.subscribe,business.getSnapshot);
    const [tasks,setTasks]=useState<string[]>([]),[lists,setLists]=useState<string[]>([]);
    const [selection,setSelection]=useState<Selection|null>(null);
    const owned=new Map(snapshot.projects.filter(isRecycledProject).flatMap(row=>row.projectTrash.tasks.map(task=>[task.id,String(row.name??row.id)] as const)));
    const sections=[
        {title:t('任务','Tasks'),rows:snapshot.tasks.filter(row=>row.state===-1&&!permanentTaskFence(row)),selected:tasks,set:setTasks},
        {title:t('清单及分类','Lists and categories'),rows:snapshot.projects.filter(row=>row.state===-1&&!isProjectFence(row)&&Number(row.type)<4000),selected:lists,set:setLists},
    ];
    const count=tasks.length+lists.length,title=t('分组选中永久删除','Permanently delete selected groups');
    return <>
        <Dialog appTile title={title} className="legacy-backup-dialog local-data-check v3-backup-dialog" close={()=>close(0)}>{dismiss=><form onSubmit={event=>event.preventDefault()}>
            <div className="v3-backup-scroll"><div className="v3-backup-body" data-local-scroll tabIndex={0}>
                <p>{t('每次选择至多 50 组。清单包含其已核实的任务组。超限时可先选部分清单成员，再删除清单。','Select up to 50 groups at a time. Lists include their verified task groups. If the limit is exceeded, select some list members first and delete the list later.')}</p>
                <p role="status">{t(`已选择 ${count} 组。`,`Selected ${count} groups.`)}</p>
                {sections.map(section=><fieldset key={section.title}><legend>{section.title}</legend>{section.rows.map(row=><div key={row.id}><label>
                    <input type="checkbox" checked={section.selected.includes(row.id)} disabled={count>=50&&!section.selected.includes(row.id)} onChange={event=>section.set(previous=>event.target.checked?[...previous,row.id]:previous.filter(id=>id!==row.id))}/>{String(row.name??row.id)}{section.selected===tasks&&owned.has(row.id)?' · '+owned.get(row.id):''}
                </label></div>)}</fieldset>)}
            </div></div>
            <footer><button type="button" onClick={dismiss}>{text.cancel}</button><button type="button" className="primary" disabled={!count||busy||blocked} onClick={()=>setSelection({tasks:[...tasks],lists:[...lists]})}>{t('检查所选组','Review selected groups')}</button></footer>
        </form>}</Dialog>
        {selection&&<EmptyTrashDialog selection={selection} close={removed=>{setSelection(null);if(removed)close(removed)}}/>}
    </>;
}

export function EmptyTrashDialog({close,selection}:{close(count:number):void;selection?:Selection}){
    const {services,text,run,busy,blocked}=useWorkspace();
    const business=services.business;
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [review,setReview]=useState<Review|null>(),[attempt,setAttempt]=useState(0),[changed,setChanged]=useState(false);
    useEffect(()=>{
        let live=true;
        void business.prepareEmptyTrash(selection).then(result=>{if(live)setReview(result)},()=>{if(live)setReview(null)});
        return()=>{live=false};
    },[business,attempt,selection]);
    const retry=()=>{setReview(undefined);setAttempt(value=>value+1)};
    async function confirm(){
        if(!review?.confirm||busy||blocked)return;
        const result=await run(()=>review.confirm!());
        if(result)close(review.total);
        else{setChanged(true);retry()}
    }
    const reasons={
        empty:t('没有可清空的回收站项目。','Trash is empty.'),
        limit:t('项目超过一次事务的处理上限。','Trash exceeds the limit for a single transaction.'),
        gone:t('部分项目已变更，请重新检查。','Some items changed. Review Trash again.'),
        legacy:t('存在缺少回收标记的旧记录，无法安全清空。','Older records lack verified trash markers. Trash cannot be emptied safely.'),
        relations:review?.counts.lists?t('部分清单或其关联尚无法安全处理。','Some lists or their links cannot be handled safely.'):
            t('部分项目的关联关系或计时状态尚不能安全处理。请在回收站查看相应项目的恢复或永久删除条件。','Some items have links or timer state that cannot be handled safely. Review the restore or permanent deletion conditions on those items in Trash.'),
        unsupported:t('存在尚不能永久删除的项目或字段。','Trash contains items or fields that cannot be permanently deleted.'),
        'unverified-rewards':t('部分项目的阳光结算状态尚未核实。','Reward settlement could not be verified for every item.'),
        'pending-rewards':t('仍有与回收项目关联的待领阳光。','Sunlight is still pending for items in Trash.'),
    };
    return <ConfirmDialog title={selection?t('确认永久删除所选组','Confirm permanent deletion of selected groups'):t('清空回收站','Empty Trash')} close={()=>close(0)} canClose={!busy} message={<>
        {review===undefined?t('正在核对所有回收站项目…','Checking all items in Trash…'):review===null?t('无法核对回收站。','Trash could not be checked.'): <>
            {!!review.names.length&&<><span style={{display:'block',maxHeight:'6em',overflow:'auto',overflowWrap:'anywhere'}} tabIndex={0}>{review.names.join(' · ')}</span><br/></>}
            {t('任务','Tasks')} {review.counts.tasks} · {t('子任务','Subtasks')} {review.counts.subtasks} · {t('日程','Schedules')} {review.counts.schedules}<br/>
            {t('专注记录','Focus records')} {review.counts.focus} · {t('清单','Lists')} {review.counts.lists}<br/>
            {review.reason?reasons[review.reason]:selection?t('将永久删除所选组及已核实的成员，仅保留永久 ID 防护。此操作不可撤销。','Selected groups and their verified members will be permanently deleted. ID fences remain. This cannot be undone.'):t('将永久删除全部回收项目，仅保留防止旧编辑写回所需的 ID。此操作不可撤销。','All items in Trash will be permanently deleted. ID fences prevent stale edits. This cannot be undone.')}
            {!review.reason&&review.forfeitedSunlight>0&&<><br/>{t(`将永久放弃 ${review.forfeitedSunlight} g 暂停阳光。`,`${review.forfeitedSunlight} g of paused sunlight will be permanently forfeited.`)}</>}
            {!review.reason&&review.detachedRecords>0&&<><br/>{t(`保留 ${review.detachedRecords} 条专注或日程记录及其时间，并解除与回收项目的关联。`,`Keep ${review.detachedRecords} focus or schedule records and their times, and remove their links to the deleted items.`)}</>}
            {!review.reason&&review.updatedLists>0&&<><br/>{t(`保留 ${review.updatedLists} 个回收清单并从其删除组移除已选任务。`,`Keep ${review.updatedLists} recycled lists and remove the selected tasks from their deletion groups.`)}</>}
            {review.reason&&review.reason!=='empty'&&<><br/>{selection?t('本批未删除任何项目，请返回调整选择。','No items will be deleted in this batch. Return to adjust the selection.'):t('清空须一次处理全部项目，本次会保留回收站中的所有项目。','Empty Trash requires every item to qualify. All items will stay in Trash.')}</>}
        </>}
    </>} extra={changed?<p role="alert">{t('清空未提交，已重新核对当前资料。','Emptying did not commit. Review the current items before retrying.')}</p>:undefined}>{dismiss=><>
        <button type="button" disabled={busy} onClick={dismiss}>{text.cancel}</button>
        {review===null&&<button type="button" disabled={busy||blocked} onClick={retry}>{text.taskDeleteReview}</button>}
        <button type="button" className="primary" disabled={!review?.confirm||busy||blocked} onClick={()=>void confirm()}>{selection?t('永久删除','Permanently delete'):t('确认永久清空','Permanently empty Trash')}</button>
    </>}</ConfirmDialog>;
}
