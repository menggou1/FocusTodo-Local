import {useEffect, useState, useSyncExternalStore} from 'react';
import type {CoreServices, Entity} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ConfirmDialog} from './ConfirmDialog';
import {EmptyTrashDialog} from './EmptyTrash';
import {projectName} from './model';

type Review = Awaited<ReturnType<CoreServices['business']['preparePermanentDeletion']>>;
type Snapshot = ReturnType<CoreServices['business']['getSnapshot']>;

export function TrashDeletionInspection({task,close}:{task:Entity;close():void}) {
    const {services,text,run,busy,blocked}=useWorkspace();
    const business=services.business;
    const snapshot=useSyncExternalStore(business.subscribe,business.getSnapshot);
    const [attempt,setAttempt]=useState(0),[failure,setFailure]=useState('');
    const [checked,setChecked]=useState<{snapshot:Snapshot;result:Review|'gone'|'failed'}>();
    const [armed,setArmed]=useState<Review|null>(null),[writing,setWriting]=useState(false);
    const [linkedSelection,setLinkedSelection]=useState<{tasks:string[];lists:string[]}|null>(null);
    useEffect(()=>{
        let live=true;
        void business.preparePermanentDeletion(task.id).then(result=>{
            if(live)setChecked({snapshot,result});
        },error=>{
            if(live)setChecked({snapshot,result:error?.code==='conflict'?'gone':'failed'});
        });
        return()=>{live=false};
    },[business,task.id,snapshot,attempt]);
    const state=checked?.snapshot===snapshot?checked.result:null;
    const review=state&&typeof state==='object'?state:null;
    const confirming=armed!==null&&(armed===review||writing);
    // A refreshed snapshot invalidates even a previously opened final confirmation.
    useEffect(()=>{if(!writing&&armed&&armed!==review){setArmed(null);setFailure(text.trashPermanentChanged)}},[armed,review,writing,text.trashPermanentChanged]);
    const retry=()=>{setChecked(undefined);setArmed(null);setAttempt(value=>value+1)};
    const submit=async()=>{
        if(!confirming||!armed?.confirm||writing||busy||blocked)return;
        setWriting(true);setFailure('');
        const ok=await run(async()=>{
            try{await armed.confirm!()}
            catch(error){
                setFailure((error as {code?:string}).code==='conflict'?text.trashPermanentChanged:text.trashPermanentFailed);
                throw error;
            }
        });
        setWriting(false);setArmed(null);
        if(ok)close();else retry();
    };
    const rows: [string,number|string][] = review?[
        [text.trashPermanentList,review.originalList?projectName(review.originalList,text)+(review.originalList.state===0?'':' · '+text.trashMissingList):text.trashMissingList],
        [text.trashInspectMembers,review.groupChildren??text.trashInspectUnverified],
        [text.trashInspectOlder,review.olderChildren],
        [text.trashInspectFocus,review.focus],
        [text.trashInspectSchedules,review.schedules],
        [text.trashInspectTimers,review.timers],
        [text.trashInspectRepeat,review.repeating?text.trashInspectYes:text.trashInspectNo],
        [text.trashPermanentReward,review.pendingSunlight===null?text.trashInspectUnverified:review.pendingSunlight+' g'],
    ]:[];
    const reason=review?.reason?{
        relations:text.trashPermanentBlockedRelations,unsupported:text.trashPermanentBlockedUnsupported,
        'unverified-rewards':text.trashPermanentUnknownRewards,'pending-rewards':text.trashPermanentBlockedRewards,
    }[review.reason]:null;
    return <>
      <Dialog appTile className="legacy-backup-dialog local-data-check v3-backup-dialog" title={text.trashInspectDeletion} close={()=>{if(!writing)close()}}>{dismiss=>
        <form onSubmit={event=>event.preventDefault()}>
          <div className="v3-backup-scroll"><div className="v3-backup-body" data-local-scroll tabIndex={0}>
            <p className="trash-inspection-name">{review?.name??task.name}</p>
            {review?.confirm&&<p><strong>{text.trashPermanentIsolation}</strong></p>}
            {review&&!review.confirm&&<p><strong>{text.trashInspectReadOnly}</strong></p>}
            {rows.length?<table className="legacy-backup-analysis">
                <caption>{text.trashInspectTitle}</caption>
                <tbody>{rows.map(([label,value])=><tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
            </table>:<p role="status">{state==='gone'?text.trashInspectMissing:state==='failed'?text.trashInspectFailed:text.trashInspectPending}</p>}
            {review?.confirm?<><p>{text.trashPermanentScope}</p><p>{text.trashPermanentNoRewards}</p></>:<>
                {reason&&<p role="status">{reason}</p>}
                <p>{text.trashInspectScope}</p>
            </>}
            <p>{text.trashInspectFence}</p>
            <p>{text.trashInspectBackup}</p>
            {failure&&<p role="alert">{failure}</p>}
          </div></div>
            <footer>
                {state==='failed'&&<button type="button" onClick={retry}>{text.taskDeleteReview}</button>}
                <button type="button" disabled={writing} onClick={dismiss}>{text.close}</button>
                {review?.confirm&&<button type="button" className="primary" disabled={busy||blocked||writing} onClick={()=>{setFailure('');setArmed(review)}}>{text.trashPermanent}</button>}
                {review&&!review.confirm&&review.reason==='relations'&&<button type="button" disabled={busy||blocked||writing} onClick={()=>setLinkedSelection({tasks:[task.id],lists:[]})}>{services.language.locale.startsWith('zh')?'检查关联删除组':'Review linked deletion group'}</button>}
            </footer>
        </form>
      }</Dialog>
      {linkedSelection&&<EmptyTrashDialog selection={linkedSelection} close={count=>{setLinkedSelection(null);if(count)close()}}/>}
      {confirming&&<ConfirmDialog title={text.trashPermanentTitle} message={<>{armed?.name}<br/>{text.trashInspectMembers}: {armed?.groupChildren}<br/>{text.trashPermanentReward}: {armed?.pendingSunlight} g<br/>{text.trashPermanentScope}<br/>{text.trashPermanentNoRewards}</>}
        close={()=>setArmed(null)} canClose={!writing&&!busy}>{dismiss=><>
          <button type="button" disabled={writing||busy} onClick={dismiss}>{text.cancel}</button>
          <button type="button" className="primary" disabled={writing||busy||blocked} onClick={()=>void submit()}>{text.trashPermanentConfirm}</button>
        </>}</ConfirmDialog>}
    </>;
}
