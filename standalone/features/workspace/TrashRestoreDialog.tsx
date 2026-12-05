import { useState } from 'react';
import { trashDestination } from '../../domain/task-trash.mjs';
import type { Entity } from '../../services/core.mjs';
import { useWorkspace } from './Context';
import { Dialog } from './Dialog';
import { SettingsSelect } from './SoundSettings';
import { projectName } from './model';

export function TrashRestoreDialog({task,projects,restore,close}:{task:Entity;projects:Entity[];
    restore(projectId:string):Promise<boolean>;close():void}) {
    const {text,busy,blocked}=useWorkspace();
    const [target,setTarget]=useState('');
    const lists=projects.filter(trashDestination);
    return <Dialog className="legacy-backup-dialog task-trash-restore" title={text.trashRestore} close={close}>{dismiss=>
        <form onSubmit={async event=>{
            event.preventDefault();
            if(lists.some(row=>row.id===target)&&await restore(target))close();
        }}>
            <p>{String(task.name)}</p>
            <p>{text.trashChoose}</p>
            <SettingsSelect aria-label={text.project} value={target} disabled={busy||blocked} searchable={false} fitDialog
                onChange={event=>setTarget(event.target.value)}>
                <option value="" disabled>{text.project}</option>
                {lists.map(row=><option key={row.id} value={row.id}>{projectName(row,text)}</option>)}
            </SettingsSelect>
            <footer><button type="button" onClick={dismiss} disabled={busy}>{text.cancel}</button>
                <button type="submit" className="primary" disabled={busy||blocked||!lists.some(row=>row.id===target)}>{text.trashRestore}</button>
            </footer>
        </form>
    }</Dialog>;
}
