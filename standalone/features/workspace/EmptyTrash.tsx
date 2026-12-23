import {useEffect,useState} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import {ConfirmDialog} from './ConfirmDialog';
import {useWorkspace} from './Context';

type Review=Awaited<ReturnType<CoreServices['business']['prepareEmptyTrash']>>;

export function EmptyTrash(){
    const {services,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [open,setOpen]=useState(false),[cleared,setCleared]=useState(0);
    return <>
        <button type="button" disabled={busy||blocked} onClick={()=>{setCleared(0);setOpen(true)}}>{t('清空回收站','Empty Trash')}</button>
        {cleared>0&&<span role="status">{t(`已永久删除 ${cleared} 项。`,`${cleared} items permanently deleted.`)}</span>}
        {open&&<EmptyTrashDialog close={count=>{setCleared(count);setOpen(false)}}/>}
    </>;
}

function EmptyTrashDialog({close}:{close(count:number):void}){
    const {services,text,run,busy,blocked}=useWorkspace();
    const business=services.business;
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [review,setReview]=useState<Review|null>(),[attempt,setAttempt]=useState(0),[changed,setChanged]=useState(false);
    useEffect(()=>{
        let live=true;
        void business.prepareEmptyTrash().then(result=>{if(live)setReview(result)},()=>{if(live)setReview(null)});
        return()=>{live=false};
    },[business,attempt]);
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
    return <ConfirmDialog title={t('清空回收站','Empty Trash')} close={()=>close(0)} canClose={!busy} message={<>
        {review===undefined?t('正在核对所有回收站项目…','Checking all items in Trash…'):review===null?t('无法核对回收站。','Trash could not be checked.'): <>
            {t('任务','Tasks')} {review.counts.tasks} · {t('子任务','Subtasks')} {review.counts.subtasks} · {t('日程','Schedules')} {review.counts.schedules}<br/>
            {t('专注记录','Focus records')} {review.counts.focus} · {t('清单','Lists')} {review.counts.lists}<br/>
            {review.reason?reasons[review.reason]:t('将永久删除全部回收项目，仅保留防止旧编辑写回所需的 ID。此操作不可撤销。','All items in Trash will be permanently deleted. ID fences prevent stale edits. This cannot be undone.')}
            {!review.reason&&review.forfeitedSunlight>0&&<><br/>{t(`将永久放弃 ${review.forfeitedSunlight} g 暂停阳光。`,`${review.forfeitedSunlight} g of paused sunlight will be permanently forfeited.`)}</>}
            {!review.reason&&review.detachedRecords>0&&<><br/>{t(`保留 ${review.detachedRecords} 条专注或日程记录及其时间，并解除与回收项目的关联。`,`Keep ${review.detachedRecords} focus or schedule records and their times, and remove their links to the deleted items.`)}</>}
            {review.reason&&review.reason!=='empty'&&<><br/>{t('清空须一次处理全部项目，本次会保留回收站中的所有项目。','Empty Trash requires every item to qualify. All items will stay in Trash.')}</>}
        </>}
    </>} extra={changed?<p role="alert">{t('清空未提交，已重新核对当前资料。','Emptying did not commit. Review the current items before retrying.')}</p>:undefined}>{dismiss=><>
        <button type="button" disabled={busy} onClick={dismiss}>{text.cancel}</button>
        {review===null&&<button type="button" disabled={busy||blocked} onClick={retry}>{text.taskDeleteReview}</button>}
        <button type="button" className="primary" disabled={!review?.confirm||busy||blocked} onClick={()=>void confirm()}>{t('确认永久清空','Permanently empty Trash')}</button>
    </>}</ConfirmDialog>;
}
