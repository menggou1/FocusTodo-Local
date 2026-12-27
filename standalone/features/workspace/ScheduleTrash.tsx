import {useState} from 'react';
import {isRecycledSchedule,scheduleRestoreAvailable,schedulePurgeAvailable} from '../../domain/schedule-trash.mjs';
import type {BusinessSnapshot,Entity} from '../../services/core.mjs';
import {confirmInApp} from '../../services/confirmation';
import {useWorkspace} from './Context';
import {formatMinutesDuration} from './TaskGroups';

export function ScheduleTrash({snapshot}:{snapshot:BusinessSnapshot}){
    const {services,run,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [selected,setSelected]=useState<Set<string>>(new Set());
    const rows=snapshot.schedules.filter(isRecycledSchedule).sort((a,b)=>Number(b.scheduleTrash.deletedAt)-Number(a.scheduleTrash.deletedAt)||a.id.localeCompare(b.id));
    const selection=rows.filter(row=>selected.has(row.id));
    const stale=selection.length!==selected.size;
    if(!rows.length)return null;
    const name=(row:Entity)=>snapshot.tasks.find(task=>task.id===row.taskId)?.name||
        String(row.name||t('日程','Schedule'));
    const available=(row:Entity)=>scheduleRestoreAvailable(row,snapshot);
    async function act(items:readonly Entity[],purge:boolean){
        const title=purge?t('永久删除日程','Permanently delete schedules'):t('恢复日程','Restore schedules');
        const message=purge?t(`永久删除所选 ${items.length} 条日程？此操作不可撤销。`,`Permanently delete ${items.length} selected schedules? This cannot be undone.`):
            t(`恢复所选 ${items.length} 条日程及其原时间与关联？`,`Restore ${items.length} selected schedules with their original times and links?`);
        if(!await confirmInApp(title,message,title))return;
        if(await run(()=>services.business.command({type:purge?'purgeSchedules':'restoreSchedules',rows:items})))setSelected(new Set());
    }
    return <section className="workspace-task-group" aria-label={t('已删除日程','Deleted schedules')}>
        <h2>{t('已删除日程','Deleted schedules')} · {rows.length}</h2>
        <div className="trash-selection-bar">
            <button type="button" disabled={busy||blocked} onClick={()=>setSelected(selection.length===rows.length?new Set():new Set(rows.map(row=>row.id)))}>{selection.length===rows.length?t('取消全选','Deselect all'):t('全选日程','Select all schedules')}</button>
            <button type="button" disabled={busy||blocked||stale||!selection.length||selection.some(row=>!available(row))} onClick={()=>void act(selection,false)}>{t('恢复选中日程','Restore selected schedules')}</button>
            <button type="button" disabled={busy||blocked||stale||!selection.length||selection.some(row=>!schedulePurgeAvailable(row))} onClick={()=>void act(selection,true)}>{t('永久删除选中日程','Permanently delete selected schedules')}</button>
            {stale&&<span role="status">{t('选中项已变化，请重新选择。','The selection changed. Select schedules again.')}</span>}
        </div>
        <ul className="workspace-tasks">{rows.map(row=><li className="workspace-task" key={row.id}>
            <input type="checkbox" aria-label={name(row)} checked={selected.has(row.id)} disabled={busy||blocked} onChange={event=>{
                const next=new Set(selected);if(event.target.checked)next.add(row.id);else next.delete(row.id);setSelected(next);
            }}/>
            <div className="workspace-task-body">
                <span>{name(row)}</span>
                <p className="legacy-meta">{new Date(Number(row.endDate)).toLocaleString(services.language.locale)} · {formatMinutesDuration(Number(row.interval)/60,services.language.locale)}</p>
                {!available(row)&&<p className="legacy-meta">{t('关联任务、子任务或清单缺失。先恢复关联项。','A linked task, subtask or list is unavailable. Restore the linked item first.')}</p>}
                {!schedulePurgeAvailable(row)&&<p className="legacy-meta">{t('未知字段需核对，暂不能永久删除。','Unknown fields require review before permanent deletion.')}</p>}
            </div>
        </li>)}</ul>
    </section>;
}
