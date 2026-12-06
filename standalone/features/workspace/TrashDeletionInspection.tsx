import {useEffect, useState, useSyncExternalStore} from 'react';
import type {CoreServices, Entity} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

type Review = Awaited<ReturnType<CoreServices['business']['inspectTrashDeletion']>>;
type Snapshot = ReturnType<CoreServices['business']['getSnapshot']>;

export function TrashDeletionInspection({task,close}:{task:Entity;close():void}) {
    const {services,text}=useWorkspace();
    const business=services.business;
    const snapshot=useSyncExternalStore(business.subscribe,business.getSnapshot);
    const [attempt,setAttempt]=useState(0);
    const [checked,setChecked]=useState<{snapshot:Snapshot;result:Review|'gone'|'failed'}>();
    useEffect(()=>{
        let live=true;
        void business.inspectTrashDeletion(task.id).then(result=>{
            if(live)setChecked({snapshot,result});
        },error=>{
            if(live)setChecked({snapshot,result:error?.code==='conflict'?'gone':'failed'});
        });
        return()=>{live=false};
    },[business,task.id,snapshot,attempt]);
    const state=checked?.snapshot===snapshot?checked.result:null;
    const rows: [string,number|string][] = state&&typeof state==='object'?[
        [text.trashInspectMembers,state.groupChildren??text.trashInspectUnverified],
        [text.trashInspectOlder,state.olderChildren],
        [text.trashInspectFocus,state.focus],
        [text.trashInspectSchedules,state.schedules],
        [text.trashInspectTimers,state.timers],
        [text.trashInspectRepeat,state.repeating?text.trashInspectYes:text.trashInspectNo],
    ]:[];
    return <Dialog className="legacy-backup-dialog local-data-check" title={text.trashInspectDeletion} close={close}>{dismiss=>
        <form onSubmit={event=>event.preventDefault()}>
            <p className="trash-inspection-name">{state&&typeof state==='object'?state.name:task.name}</p>
            <p><strong>{text.trashInspectReadOnly}</strong></p>
            {rows.length?<table className="legacy-backup-analysis">
                <caption>{text.trashInspectTitle}</caption>
                <tbody>{rows.map(([label,value])=><tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
            </table>:<p role="status">{state==='gone'?text.trashInspectMissing:state==='failed'?text.trashInspectFailed:text.trashInspectPending}</p>}
            <p>{text.trashInspectScope}</p>
            <p>{text.trashInspectFence}</p>
            <p>{text.trashInspectBackup}</p>
            <footer>
                {state==='failed'&&<button type="button" onClick={()=>{setChecked(undefined);setAttempt(value=>value+1)}}>{text.taskDeleteReview}</button>}
                <button type="button" onClick={dismiss}>{text.close}</button>
            </footer>
        </form>
    }</Dialog>;
}
