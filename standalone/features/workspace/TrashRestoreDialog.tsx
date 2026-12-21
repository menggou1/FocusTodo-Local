import { useState } from 'react';
import { trashDestination } from '../../domain/task-trash.mjs';
import type { Entity } from '../../services/core.mjs';
import { useWorkspace } from './Context';
import { Dialog } from './Dialog';
import { SettingsSelect } from './SoundSettings';
import { projectName } from './model';

export function TrashRestoreDialog({task,projects,restore,close}:{task:Entity;projects:Entity[];
    restore(projectId:string):Promise<boolean>;close(restored?:boolean):void}) {
    const {text,busy,blocked}=useWorkspace();
    const [target,setTarget]=useState('');
    const lists=projects.filter(trashDestination);
    const validTarget=lists.some(row=>row.id===target);
    const unavailable=busy||blocked||!lists.length;
    return <Dialog className="legacy-backup-dialog task-trash-restore" title={text.trashRestore} close={close}>{dismiss=>
        <form onSubmit={async event=>{
            event.preventDefault();
            if(!unavailable&&validTarget&&await restore(target))close(true);
        }}>
            <p>{String(task.name)}</p>
            <p role="status">{!lists.length?text.trashNoLists:target&&!validTarget?text.trashTargetUnavailable:text.trashChoose}</p>
            <TrashRestoreList lists={lists} value={validTarget?target:''} disabled={unavailable} onChange={setTarget}/>
            <footer><button type="button" onClick={dismiss} disabled={busy}>{text.cancel}</button>
                <button type="submit" className="primary" disabled={unavailable||!validTarget}>{text.trashRestore}</button>
            </footer>
        </form>
    }</Dialog>;
}

export function TrashRestoreList({lists,value,disabled,onChange}:{lists:readonly Entity[];value:string;disabled:boolean;onChange(value:string):void}) {
    const {text}=useWorkspace();
    return <SettingsSelect aria-label={text.project} value={value} disabled={disabled} searchable={false} fitDialog closeOnOptionsChange
        onChange={event=>onChange(event.target.value)}>
        <option value="" disabled>{text.project}</option>
        {lists.map(row=><option key={row.id} value={row.id}>{projectName(row,text)}</option>)}
    </SettingsSelect>;
}
