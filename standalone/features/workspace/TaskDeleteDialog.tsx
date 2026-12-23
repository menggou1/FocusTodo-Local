import {useEffect,useRef,useState} from 'react';
import type {CoreServices,Entity} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {ConfirmDialog} from './ConfirmDialog';

type Review=Awaited<ReturnType<CoreServices['business']['prepareTaskDeletion']>>;

export function TaskDeleteDialog({task,close,afterDelete}:{task:Entity;close():void;afterDelete?():void}){
 const {services,text,queue,busy,blocked}=useWorkspace();
 const [review,setReview]=useState<Review|null>(null),[failure,setFailure]=useState(''),[attempt,setAttempt]=useState(0);
 const [pending,setPending]=useState(false),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const [preserveHistory,setPreserveHistory]=useState(false);
 const zh=services.language.locale.startsWith('zh');
 useEffect(()=>{
  let live=true;
  services.business.prepareTaskDeletion(task.id).then(result=>{if(live)setReview(result)},()=>{
   if(live)setFailure(text.taskDeleteReadFailed);
  });
  return()=>{live=false};
 },[services,task.id,text.taskDeleteReadFailed,attempt]);
 useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current)},[]);
 const remove=(current=false)=>{
  if(pending||!review)return;
  setPending(true);
  setFailure('');
  timer.current=setTimeout(()=>{
   void queue(async()=>{
    try { await review.confirm(current?'current':undefined,preserveHistory); }
    catch(error){
     if((error as {code?:string}).code==='conflict'){
      setReview(null);
      setFailure(text.taskDeleteChanged);
     }else setFailure(text.failed);
     throw error;
    }
   }).then(saved=>{if(saved){close();afterDelete?.()}else setPending(false)});
  },matchMedia('(prefers-reduced-motion: reduce)').matches?0:400);
 };
 const repeating=review?.repeating;
 const title=services.language.legacyText('tsk_del_title',String(review?.name??task.name));
 const message=review?.trashing?<><span className={repeating?'task-delete-repeat-trash':undefined}>{text.taskDeleteTrash}</span>
  {review.history&&<><br/><label><input type="checkbox" checked={preserveHistory} disabled={pending||busy}
    onChange={event=>setPreserveHistory(event.target.checked)}/>{zh?'保留关联专注记录':'Keep linked focus records'}</label></>}
  {repeating&&<span className="task-delete-repeat-detail">{services.language.legacyText('tsk_del_repeat_prompt')}</span>}</>:
  review?<><span className="task-delete-legacy-warning">{text.taskDeleteLegacy}</span>
   {repeating&&<span className="task-delete-repeat-detail">{services.language.legacyText('tsk_del_repeat_prompt')}</span>}</>:
  failure?'':text.taskDeleteChecking;
 const retry=()=>{setFailure('');setAttempt(value=>value+1)};
 return <ConfirmDialog motion={pending?'legacy-window-exit':undefined}
  canClose={!pending&&!busy} className={repeating?'repeat':''} title={title} message={message}
  extra={failure?<p role="alert">{failure}</p>:undefined}
  close={()=>{if(!pending&&!busy)close()}}>{dismiss=>repeating?
   <><button disabled={busy||blocked||pending} onClick={()=>remove(true)}>{services.language.legacyText('tsk_del_current')}</button>
   <button disabled={busy||blocked||pending} onClick={()=>remove()}>{services.language.legacyText('tsk_del_repeat')}</button>
   <button className="primary" disabled={busy||pending} onClick={dismiss}>{text.cancel}</button></>:
   <><button disabled={busy||pending} onClick={dismiss}>{text.cancel}</button>
   {review?<button className="primary" disabled={busy||blocked||pending} onClick={()=>remove()}>{review.trashing?text.trashMove:text.remove}</button>:
    failure?<button className="primary" disabled={busy||blocked||pending} onClick={retry}>{text.taskDeleteReview}</button>:null}</>}
 </ConfirmDialog>;
}
