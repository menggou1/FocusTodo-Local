import {useEffect,useRef,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

export const clearImageStageLabel = ['清除暂存图片','Clear staged images'] as const;

export function ClearImageStage({close}:{close:()=>void}) {
  const {services,text}=useWorkspace();
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [state,setState]=useState<'confirm'|'pending'|'cleared'|'empty'|'failed'>('confirm');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);

  function clear() {
    if(current.current)return;
    const controller=new AbortController();
    current.current=controller;
    setState('pending');
    void services.clearImageStage(controller.signal).then(result=>{
      if(!controller.signal.aborted)setState(result);
    },()=>{
      if(!controller.signal.aborted)setState('failed');
    }).finally(()=>{current.current=null});
  }

  const canClear=state==='confirm'||state==='failed';
  return <Dialog className="legacy-backup-dialog local-data-check clear-image-stage" title={t(...clearImageStageLabel)} close={close}>{dismiss=><>
    <p>{t('只清除这个浏览器中的图片暂存副本及保留的隔离候选。原头像、壁纸、任务及已下载的备份会保留。','This clears only the staging copy and retained isolated candidate in this browser. Existing avatars, wallpapers, tasks and downloaded backups are kept.')}</p>
    {state==='pending'&&<p role="status">{t('正在清除暂存副本…','Clearing the staged copy…')}</p>}
    {state==='cleared'&&<p role="status">{t('已清除暂存图片。','Staged images cleared.')}</p>}
    {state==='empty'&&<p role="status">{t('没有暂存图片需要清除。','There are no staged images to clear.')}</p>}
    {state==='failed'&&<p role="alert">{t('无法确认暂存已清除。请关闭正在操作的其他标签页，或在数据维护结束后重试。','Could not confirm that the staged copy was cleared. Close other tabs using storage or retry after maintenance.')}</p>}
    <footer>
      <button type="button" onClick={dismiss}>{canClear?text.cancel:text.close}</button>
      {canClear&&<button type="button" className="danger" onClick={clear}>{t('确认清除暂存','Confirm clearing staged images')}</button>}
    </footer>
  </>}</Dialog>;
}
