import { useEffect, useState } from 'react';
import type { CoreServices, Entity } from '../../services/core.mjs';
import { useWorkspace } from './Context';
import { Dialog } from './Dialog';
import { projectName } from './model';
import { TrashRestoreList } from './TrashRestoreDialog';

type Review = Awaited<ReturnType<CoreServices['business']['prepareTrashRestore']>>;

export function TrashBatchRestoreDialog({selection,close}:{selection:readonly Entity[];close(restored?:number):void}) {
    const {services,text,queue,busy,blocked}=useWorkspace();
    const zh=services.language.locale.startsWith('zh');
    const [review,setReview]=useState<Review|null>(null);
    const [attempt,setAttempt]=useState(0),[failure,setFailure]=useState('');
    const [target,setTarget]=useState(''),[acceptExcluded,setAcceptExcluded]=useState(false);
    const [pending,setPending]=useState(false);
    useEffect(()=>{
        let live=true;
        services.business.prepareTrashRestore(selection.map(task=>task.id)).then(value=>{
            if(live)setReview(value);
        },()=>{
            if(live)setFailure(text.trashBatchReadFailed);
        });
        return()=>{live=false};
    },[services,selection,attempt,text.trashBatchReadFailed]);
    const fallback=review?.destinations.find(list=>list.id===target);
    const entries=review?.entries??[];
    const ready=entries.filter(entry=>!entry.reason);
    const excluded=entries.length-ready.length;
    const unavailable=busy||blocked||pending;
    const canSubmit=!!review&&!unavailable&&ready.length>0&&(!review.needsDestination||!!fallback)&&(!excluded||acceptExcluded);
    const retry=()=>{
        setFailure('');
        setTarget('');
        setAcceptExcluded(false);
        setAttempt(value=>value+1);
    };
    const reasons={gone:text.trashBatchGone,legacy:text.trashBatchLegacy,unsupported:text.trashBatchUnsupported,
      'list-owned':services.language.locale.startsWith('zh')?'请在已删除清单及分类中恢复所属清单。':'Restore its list under Deleted lists and categories.'};
    return <Dialog title={text.trashBatchRestore} className="legacy-backup-dialog task-trash-restore task-trash-batch"
        close={()=>{if(!pending)close()}}>{dismiss=>
        <form onSubmit={async event=>{
            event.preventDefault();
            if(!review||!canSubmit)return;
            setPending(true);
            let problem=text.trashBatchFailed;
            const saved=await queue(async()=>{
                try{await review.confirm(target,acceptExcluded)}
                catch(error){
                    if((error as {code?:string}).code==='conflict')problem=text.trashBatchChanged;
                    throw error;
                }
            });
            if(saved)close(ready.length);
            else{
                setReview(null);
                setFailure(problem);
                setPending(false);
            }
        }}>
            <p>{text.trashBatchSelected.replace('{count}',String(selection.length))}</p>
            {failure?<p role="status">{failure}</p>:!review?<p role="status">{text.trashBatchPending}</p>:<>
                {review.needsDestination&&<>
                    <p>{review.destinations.length?text.trashBatchChoose:text.trashNoLists}</p>
                    <TrashRestoreList lists={review.destinations} value={target} disabled={unavailable||!review.destinations.length}
                        onChange={id=>{setTarget(id);setAcceptExcluded(false)}}/>
                </>}
                <p role="status">{[
                    text.trashBatchReady.replace('{count}',String(ready.filter(row=>row.original||fallback).length)),
                    text.trashBatchExcluded.replace('{count}',String(excluded)),
                ].join(' · ')}</p>
                <ul className="task-trash-batch-entries">
                    {entries.map((entry,index)=>{
                        const list=entry.original??fallback;
                        return <li key={entry.id}>
                            <span>{entry.name||String(selection[index].name||text.empty)}</span>
                            <small>{entry.reason?reasons[entry.reason]:list?projectName(list,text):text.trashMissingList}</small>
                        </li>;
                    })}
                </ul>
                {!!review.focusRewards.length&&<ul className="task-trash-batch-entries">
                    {review.focusRewards.map(row=><li key={row.id}>
                        <span>{new Date(row.endDate).toLocaleString(services.language.locale)}</span>
                        <small>{zh?`恢复阳光 ${row.restored} g／放弃 ${row.forfeited} g`:`Restore ${row.restored} g / forfeit ${row.forfeited} g sunlight`}</small>
                    </li>)}
                </ul>}
                {excluded>0&&ready.length>0&&<label className="workspace-check">
                    <input type="checkbox" checked={acceptExcluded} disabled={unavailable||!!review.needsDestination&&!fallback}
                        onChange={event=>setAcceptExcluded(event.target.checked)}/>
                    {text.trashBatchConfirmExcluded}
                </label>}
            </>}
            <footer>
                <button type="button" onClick={dismiss} disabled={busy||pending}>{text.cancel}</button>
                {failure?<button type="button" className="primary" onClick={retry} disabled={unavailable}>{text.trashBatchRetry}</button>:
                    <button type="submit" className="primary" disabled={!canSubmit}>{text.trashBatchRestore}</button>}
            </footer>
        </form>
    }</Dialog>;
}
