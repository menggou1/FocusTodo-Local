import {useEffect,useState,useSyncExternalStore} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ConfirmDialog} from './ConfirmDialog';
import {EmptyTrashDialog} from './EmptyTrash';
import {projectName} from './model';

type Review=Awaited<ReturnType<CoreServices['business']['preparePermanentBatchDeletion']>>;
type Snapshot=ReturnType<CoreServices['business']['getSnapshot']>;

export function TrashBatchDeletionDialog({selection,selectionActive,close}:{selection:readonly string[];selectionActive:boolean;close(count:number):void}){
    const {services,text,run,busy,blocked}=useWorkspace(),business=services.business;
    const snapshot=useSyncExternalStore(business.subscribe,business.getSnapshot);
    const [attempt,setAttempt]=useState(0),[failure,setFailure]=useState('');
    const [checked,setChecked]=useState<{snapshot:Snapshot;review:Review|null}>();
    const [armed,setArmed]=useState<Review|null>(null),[writing,setWriting]=useState(false);
    const [linkedSelection,setLinkedSelection]=useState<{tasks:string[];lists:string[]}|null>(null);
    useEffect(()=>{
        if(!selectionActive)return;
        let live=true;
        void business.preparePermanentBatchDeletion(selection).then(review=>{
            if(live)setChecked({snapshot,review});
        },()=>{if(live)setChecked({snapshot,review:null})});
        return()=>{live=false};
    },[business,selection,selectionActive,snapshot,attempt]);
    const current=selectionActive&&checked?.snapshot===snapshot;
    const review=current?checked.review:null;
    const confirming=armed!==null&&(writing||armed===review);
    useEffect(()=>{
        if(!writing&&armed&&armed!==review){setArmed(null);setFailure(text.trashPermanentChanged)}
    },[armed,review,writing,text.trashPermanentChanged]);
    const retry=()=>{setChecked(undefined);setArmed(null);setAttempt(n=>n+1)};
    async function submit(){
        if(!selectionActive||!confirming||!armed?.confirm||writing||busy||blocked)return;
        setWriting(true);setFailure('');
        const ok=await run(async()=>{
            try{await armed.confirm!()}
            catch(error){setFailure((error as {code?:string}).code==='conflict'?text.trashPermanentChanged:text.trashPermanentFailed);throw error}
        });
        setWriting(false);setArmed(null);
        if(ok)close(selection.length);else retry();
    }
    const reasons={gone:text.trashBatchGone,legacy:text.trashBatchLegacy,relations:text.trashPermanentBlockedRelations,unsupported:text.trashPermanentBlockedUnsupported,
        'unverified-rewards':text.trashPermanentUnknownRewards,'pending-rewards':text.trashPermanentBlockedRewards};
    const selected=text.trashBatchSelected.replace('{count}',String(selection.length));
    return <>
      <Dialog appTile title={text.trashBatchPermanentTitle} className="legacy-backup-dialog local-data-check v3-backup-dialog task-trash-permanent-batch" close={()=>{if(!writing)close(0)}}>{dismiss=>
        <form onSubmit={event=>event.preventDefault()}>
          <div className="v3-backup-scroll"><div className="v3-backup-body" data-local-scroll tabIndex={0}>
            <p><strong>{text.trashPermanentIsolation}</strong></p>
            <p>{selected}</p>
            <p>{text.trashBatchPermanentScope}</p>
            {!selectionActive?<p role="alert">{text.trashPermanentChanged}</p>:!review?<p role="status">{current?text.trashInspectFailed:text.trashInspectPending}</p>:<>
              {review.overLimit&&<p role="alert">{text.trashBatchPermanentLimit}</p>}
              {!review.confirm&&<p><strong>{text.trashInspectReadOnly}</strong></p>}
              <table className="legacy-backup-analysis"><caption>{text.trashInspectTitle}</caption><tbody>
                {review.entries.map(entry=><tr key={entry.id}>
                  <th scope="row">{entry.name||entry.id}<br/>{entry.originalList?projectName(entry.originalList,text)+(entry.originalList.state===0?'':' · '+text.trashMissingList):text.trashMissingList}</th>
                  <td>{text.trashInspectMembers}: {entry.groupChildren??text.trashInspectUnverified}<br/>
                    {text.trashPermanentReward}: {entry.pendingSunlight===null?text.trashInspectUnverified:entry.pendingSunlight+' g'}<br/>
                    {entry.reason?reasons[entry.reason]:text.trashBatchPermanentReady}</td>
                </tr>)}
              </tbody></table>
              {review.confirm&&<p>{text.trashPermanentScope}</p>}
            </>}
            <p>{text.trashPermanentNoRewards}</p>
            <p>{text.trashInspectFence}</p><p>{text.trashInspectBackup}</p>
            {failure&&<p role="alert">{failure}</p>}
          </div></div>
          <footer>
            {selectionActive&&current&&!review&&<button type="button" onClick={retry}>{text.taskDeleteReview}</button>}
            <button type="button" disabled={writing} onClick={dismiss}>{text.close}</button>
            {review?.confirm&&<button type="button" className="primary" disabled={writing||busy||blocked} onClick={()=>{setFailure('');setArmed(review)}}>{text.trashPermanent}</button>}
            {review&&!review.confirm&&!review.overLimit&&review.entries.some(entry=>entry.reason==='relations')&&<button type="button" disabled={writing||busy||blocked} onClick={()=>setLinkedSelection({tasks:[...selection],lists:[]})}>{services.language.locale.startsWith('zh')?'检查关联删除组':'Review linked deletion groups'}</button>}
          </footer>
        </form>
      }</Dialog>
      {linkedSelection&&<EmptyTrashDialog selection={linkedSelection} close={count=>{setLinkedSelection(null);if(count)close(selection.length)}}/>}
      {confirming&&<ConfirmDialog title={text.trashPermanentTitle} message={<>{selected}<br/>{text.trashInspectMembers}: {armed?.children}<br/>{text.trashPermanentReward}: 0 g<br/>{text.trashPermanentScope}<br/>{text.trashBatchPermanentScope}</>}
        close={()=>setArmed(null)} canClose={!writing&&!busy}>{dismiss=><>
          <button type="button" disabled={writing||busy} onClick={dismiss}>{text.cancel}</button>
          <button type="button" className="primary" disabled={writing||busy||blocked||!selectionActive} onClick={()=>void submit()}>{text.trashPermanentConfirm}</button>
        </>}</ConfirmDialog>}
    </>;
}
