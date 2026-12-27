import {useMemo,useState} from 'react';
import {isRecycledSubtask,subtaskTrashAvailability} from '../../domain/subtask-trash.mjs';
import type {BusinessSnapshot} from '../../services/core.mjs';
import {confirmInApp} from '../../services/confirmation';
import {useWorkspace} from './Context';

export function SubtaskTrash({snapshot}:{snapshot:BusinessSnapshot}){
    const {services,run,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [selected,setSelected]=useState<Set<string>>(new Set());
    const rows=useMemo(()=>snapshot.subtasks.filter(isRecycledSubtask).sort((a,b)=>Number(b.subtaskTrash.deletedAt)-Number(a.subtaskTrash.deletedAt)||a.id.localeCompare(b.id)),[snapshot.subtasks]);
    const availability=useMemo(()=>rows.length?subtaskTrashAvailability(snapshot):null,[rows,snapshot]);
    if(!availability)return null;
    const selection=rows.filter(row=>selected.has(row.id)),stale=selection.length!==selected.size;
    const {canRestore,canPurge}=availability;
    const unavailable=busy||blocked||stale||!selection.length||selection.length>2000;
    async function act(purge:boolean){
        const title=purge?t('永久删除子任务','Permanently delete subtasks'):t('恢复子任务','Restore subtasks');
        const message=purge?t(`永久删除选中的 ${selection.length} 个子任务？此操作不可撤销。`,`Permanently delete ${selection.length} selected subtasks? This cannot be undone.`):
            t('将选中的子任务恢复至原父任务。','Restore the selected subtasks to their original parent tasks.');
        if(!await confirmInApp(title,message,title))return;
        if(await run(()=>services.business.command({type:purge?'purgeSubtasks':'restoreSubtasks',rows:selection})))setSelected(new Set());
    }
    return <section className="workspace-task-group" aria-label={t('已删除子任务','Deleted subtasks')}>
        <h2>{t('已删除子任务','Deleted subtasks')} · {rows.length}</h2>
        <div className="trash-selection-bar">
            <button type="button" disabled={busy||blocked} onClick={()=>setSelected(selection.length===rows.length?new Set():new Set(rows.map(row=>row.id)))}>{selection.length===rows.length?t('取消全选','Deselect all'):t('全选子任务','Select all subtasks')}</button>
            <button type="button" disabled={unavailable||selection.some(row=>!canRestore(row))} onClick={()=>void act(false)}>{t('恢复选中子任务','Restore selected subtasks')}</button>
            <button type="button" disabled={unavailable||selection.some(row=>!canPurge(row))} onClick={()=>void act(true)}>{t('永久删除选中子任务','Permanently delete selected subtasks')}</button>
            {stale&&<span role="status">{t('选中项已变化，请重新选择。','The selection changed. Select subtasks again.')}</span>}
            {selection.length>2000&&<span role="status">{t('单次最多处理 2000 个子任务。','Select at most 2000 subtasks per operation.')}</span>}
        </div>
        <ul className="workspace-tasks">{rows.map(row=>{
            const parent=snapshot.tasks.find(task=>task.id===row.taskId),name=row.name||t('子任务','Subtask');
            return <li className="workspace-task" key={row.id}>
                <input type="checkbox" aria-label={name} checked={selected.has(row.id)} disabled={busy||blocked} onChange={event=>{
                    const next=new Set(selected);if(event.target.checked)next.add(row.id);else next.delete(row.id);setSelected(next);
                }}/>
                <div className="workspace-task-body"><span>{name}</span>
                    <p className="legacy-meta">{parent?.name||t('原父任务不可用','Original parent task unavailable')}</p>
                    {!canRestore(row)&&<p className="legacy-meta">{t('请先恢复原父任务，并核对关联。','Restore the original parent and check its links first.')}</p>}
                    {!canPurge(row)&&<p className="legacy-meta">{t('关联或历史字段需核对，暂不能永久删除。','Links or historical fields require review before permanent deletion.')}</p>}
                </div>
            </li>;
        })}</ul>
    </section>;
}
