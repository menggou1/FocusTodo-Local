import {useState} from 'react';
import {isRecycledProject} from '../../domain/project-trash.mjs';
import type {CoreServices,Entity} from '../../services/core.mjs';
import {ConfirmDialog} from './ConfirmDialog';
import {EmptyTrashDialog} from './EmptyTrash';
import {useWorkspace} from './Context';

type Review=Awaited<ReturnType<CoreServices['business']['prepareProjectTrashRestore']>>;

export function ProjectTrash({projects}:{projects:readonly Entity[]}){
    const {services,run,busy,blocked,text}=useWorkspace();
    const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
    const restoreLabel=t('恢复','Restore');
    const [review,setReview]=useState<Review|null>(null),[checking,setChecking]=useState(false),[error,setError]=useState('');
    const [purge,setPurge]=useState<{tasks:string[];lists:string[]}|null>(null);
    const rows=projects.filter(isRecycledProject).sort((a,b)=>Number(b.projectTrash.deletedAt)-Number(a.projectTrash.deletedAt)||a.id.localeCompare(b.id));
    if(!rows.length)return null;
    async function prepare(id:string){
        setChecking(true);setError('');
        try{setReview(await services.business.prepareProjectTrashRestore(id))}
        catch{setError(t('清单或关联记录无法核验。','The list or its related records could not be verified.'))}
        finally{setChecking(false)}
    }
    async function restore(){
        if(!review||busy||blocked)return;
        if(!await run(()=>review.confirm()))setError(t('清单或阳光额度已变化，请重新预览。','The list or sunlight allocation changed. Open a new preview.'));
        setReview(null);
    }
    const restored=review?.focusRewards.reduce((sum,item)=>sum+item.restored,0)??0;
    const forfeited=review?.focusRewards.reduce((sum,item)=>sum+item.forfeited,0)??0;
    return <section className="workspace-task-group" aria-label={t('已删除清单及分类','Deleted lists and categories')}>
        <h2>{t('已删除清单及分类','Deleted lists and categories')} · {rows.length}</h2>
        {error&&<p role="alert">{error}</p>}
        <ul className="workspace-tasks">{rows.map(row=><li className="workspace-task" key={row.id}>
            <span className="workspace-task-body">{String(row.name)}</span>
            <button type="button" disabled={busy||blocked||checking} onClick={()=>void prepare(row.id)}>{restoreLabel}</button>
            <button type="button" disabled={busy||blocked||checking} onClick={()=>setPurge({tasks:[],lists:[row.id]})}>{t('检查永久删除','Review permanent deletion')}</button>
        </li>)}</ul>
        {purge&&<EmptyTrashDialog selection={purge} close={()=>setPurge(null)}/>}
        {review&&<ConfirmDialog title={t('恢复清单及关联项','Restore list and related items')} close={()=>setReview(null)} canClose={!busy}
            message={<>{review.name}<br/>{t(`恢复 ${review.tasks} 个任务和 ${review.edges} 项关联。`,`Restore ${review.tasks} tasks and ${review.edges} links.`)}
                {review.relocated&&<><br/>{t('原文件夹不可用，将恢复到根目录。','The original folder is unavailable. Restore at the root.')}</>}
                {!!review.focusRewards.length&&<><br/>{t(`恢复阳光 ${restored} g，永久放弃 ${forfeited} g。`,`Restore ${restored} g sunlight and permanently forfeit ${forfeited} g.`)}</>}
            </>}>{dismiss=><>
                <button type="button" disabled={busy} onClick={dismiss}>{text.cancel}</button>
                <button type="button" className="primary" disabled={busy||blocked} onClick={()=>void restore()}>{restoreLabel}</button>
            </>}</ConfirmDialog>}
    </section>;
}
