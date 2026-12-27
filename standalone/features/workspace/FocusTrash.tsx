import {useState,useSyncExternalStore} from 'react';
import {isRecycledFocus,isGroupedFocus,readFocusTrashLedger,focusTrashReason,focusEntitlementReview} from '../../domain/focus-trash.mjs';
import type {BusinessSnapshot,Entity} from '../../services/core.mjs';
import {confirmInApp} from '../../services/confirmation';
import {useWorkspace} from './Context';
import {formatMinutesDuration} from './TaskGroups';

export function FocusTrash({snapshot}:{snapshot:BusinessSnapshot}){
    const {services,run,busy,blocked}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const [selected,setSelected]=useState<Set<string>>(new Set());
    const raw=useSyncExternalStore(services.forest.subscribe,services.forest.getSnapshot);
    const rows=snapshot.records.filter(isRecycledFocus).filter(row=>!isGroupedFocus(row)).sort((a,b)=>Number(b.focusTrash.deletedAt)-Number(a.focusTrash.deletedAt)||a.id.localeCompare(b.id));
    if(!rows.length)return null;
    const ledger=readFocusTrashLedger(raw),selection=rows.filter(row=>selected.has(row.id));
    const stale=selection.length!==selected.size;
    const name=(row:Entity)=>snapshot.subtasks.find(child=>child.id===row.subtaskId)?.name||
        snapshot.tasks.find(task=>task.id===row.taskId)?.name||t('专注记录','Focus record');
    const reasons={ledger:t('此记录仍需可持久核验的阳光账本，暂保留。','This record is retained until reward settlement can be verified durably.'),parents:t('关联项缺失，请先恢复关联项。','Restore unavailable linked items first.'),
        pending:t('尚有待领取的阳光。','Sunlight is still pending.'),timer:t('该记录属于当前计时会话。','This record belongs to the current timer session.'),
        unknown:t('未知字段需核对。','Unknown fields require review.'),invalid:t('回收标记无效。','Invalid trash marker.')};
    const reason=(row:Entity,purge:boolean)=>focusTrashReason(row,snapshot,ledger,purge);
    async function act(purge:boolean){
        if(!ledger)return;
        const rewardReview=focusEntitlementReview(selection,ledger,purge);
        const title=purge?t('永久删除专注记录','Permanently delete focus records'):t('恢复专注记录','Restore focus records');
        let message=purge?t(`永久删除选中的 ${selection.length} 条专注记录？此操作不可撤销。`,`Permanently delete ${selection.length} selected focus records? This cannot be undone.`):
            t('恢复所选专注记录及其原时间和关联。','Restore the selected focus records with their original times and links.');
        if(rewardReview.length){
            const restored=rewardReview.reduce((sum,row)=>sum+row.restored,0),forfeited=rewardReview.reduce((sum,row)=>sum+row.forfeited,0);
            message+=' '+t(`恢复阳光 ${restored} g，永久放弃 ${forfeited} g。`,`Restore ${restored} g sunlight, permanently forfeit ${forfeited} g.`);
            for(const entry of rewardReview){
                const row=selection.find(item=>item.id===entry.id)!;
                message+='\n'+new Date(Number(row.endDate)).toLocaleString(services.language.locale)+' · '+t(`恢复 ${entry.restored} g／放弃 ${entry.forfeited} g`,`Restore ${entry.restored} g / forfeit ${entry.forfeited} g`);
            }
        }
        if(!await confirmInApp(title,message,title))return;
        if(await run(()=>services.business.command({type:purge?'purgeFocusRecords':'restoreFocusRecords',rows:selection,rewardReview})))setSelected(new Set());
    }
    return <section className="workspace-task-group" aria-label={t('已删除专注记录','Deleted focus records')}>
        <h2>{t('已删除专注记录','Deleted focus records')} · {rows.length}</h2>
        <div className="trash-selection-bar">
            <button type="button" disabled={busy||blocked} onClick={()=>setSelected(selection.length===rows.length?new Set():new Set(rows.map(row=>row.id)))}>{selection.length===rows.length?t('取消全选','Deselect all'):t('全选专注记录','Select all focus records')}</button>
            <button type="button" disabled={busy||blocked||stale||!selection.length||selection.length>2000||selection.some(row=>reason(row,false)!==null)} onClick={()=>void act(false)}>{t('恢复选中专注记录','Restore selected focus records')}</button>
            <button type="button" disabled={busy||blocked||stale||!selection.length||selection.length>2000||selection.some(row=>reason(row,true)!==null)} onClick={()=>void act(true)}>{t('永久删除选中专注记录','Permanently delete selected focus records')}</button>
            {stale&&<span role="status">{t('选中项已变化，请重新选择。','The selection changed. Select focus records again.')}</span>}
            {selection.length>2000&&<span role="status">{t('单次最多处理 2000 条记录。','Select at most 2000 records per operation.')}</span>}
        </div>
        <ul className="workspace-tasks">{rows.map(row=>{
            const restore=reason(row,false),purge=reason(row,true);
            return <li className="workspace-task" key={row.id}>
                <input type="checkbox" aria-label={name(row)} checked={selected.has(row.id)} disabled={busy||blocked} onChange={event=>{
                    const next=new Set(selected);if(event.target.checked)next.add(row.id);else next.delete(row.id);setSelected(next);
                }}/>
                <div className="workspace-task-body"><span>{name(row)}</span>
                    <p className="legacy-meta">{new Date(Number(row.endDate)).toLocaleString(services.language.locale)} · {formatMinutesDuration(Number(row.interval)/60,services.language.locale)}</p>
                    {restore&&<p className="legacy-meta">{reasons[restore as keyof typeof reasons]}</p>}
                    {purge&&purge!==restore&&<p className="legacy-meta">{reasons[purge as keyof typeof reasons]}</p>}
                </div>
            </li>;
        })}</ul>
    </section>;
}
