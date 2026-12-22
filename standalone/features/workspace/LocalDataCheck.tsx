import {useEffect,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

export function LocalDataCheck({close}:{close():void}){
  const {services,text}=useWorkspace();
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [snapshot,setSnapshot]=useState<Awaited<ReturnType<typeof services.inspectLocalRecords>>>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    services.inspectLocalRecords().then(result=>{if(live)setSnapshot(result)},reason=>{
      if(live)setError(reason instanceof Error?reason.message:String(reason));
    });
    return()=>{live=false};
  },[services]);
  const labels={Project:t('清单、文件夹、标签及系统视图','Lists, folders, tags and system views'),Task:t('任务','Tasks'),Subtask:t('子任务','Subtasks'),Schedule:t('日程','Schedules'),Pomodoro:t('专注记录','Focus records')};
  return <Dialog className="legacy-backup-dialog local-data-check" title={t('数据检查','Data check')} close={close}>{dismiss=><>
    {error?<p role="alert">{t('无法读取本地记录。','Could not read local records.')} {error}</p>:snapshot?<><p>IndexedDB · {t('数据库版本','Database version')} {snapshot.schema}</p>
      <table className="legacy-backup-analysis"><caption>{t('存储记录数（含软删除记录）','Stored rows (including soft-deleted rows)')}</caption>
        <tbody>{(Object.keys(labels) as (keyof typeof labels)[]).map(key=><tr key={key}><th scope="row">{labels[key]}</th><td>{snapshot.counts[key]}</td></tr>)}</tbody>
      </table></>:<p role="status">{t('正在读取本地记录…','Reading local records…')}</p>}
    <p>{t('此检查统计业务记录数。剩余容量、资源完整性与旧客户端活动需要单独核验。','This check counts business records. Available capacity, resource integrity and older client activity require separate verification.')}</p>
    <footer><button type="button" onClick={dismiss}>{text.close}</button></footer>
  </>}</Dialog>;
}
