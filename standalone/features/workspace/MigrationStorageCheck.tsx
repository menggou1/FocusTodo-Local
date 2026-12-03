import {useEffect,useState} from 'react';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

type Estimate =
  | {state:'pending'|'unavailable'|'failed'}
  | {state:'reported';usage:number|null;quota:number|null};

const bytes = (value?:number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function MigrationStorageCheck({close}:{close():void}) {
  const {services,text}=useWorkspace();
  const locale=services.language.locale;
  const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const [images]=useState(()=>services.inspectStoredImages());
  const [estimate,setEstimate]=useState<Estimate>({state:'pending'});

  useEffect(()=>{
    let live=true;
    async function read() {
      try {
        const storage=navigator.storage;
        if(typeof storage?.estimate!=='function')return {state:'unavailable'} as const;
        const reported=await storage.estimate();
        return {state:'reported',usage:bytes(reported.usage),quota:bytes(reported.quota)} as const;
      } catch { return {state:'failed'} as const; }
    }
    void read().then(result=>{if(live)setEstimate(result)});
    return()=>{live=false};
  },[]);

  const number=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const display=(value:number|null)=>{
    if(value===null)return t('未知','Unknown');
    if(value>=1e9)return number.format(value/1e9)+' GB';
    if(value>=1e6)return number.format(value/1e6)+' MB';
    if(value>=1e3)return number.format(value/1e3)+' kB';
    return number.format(value)+' B';
  };
  const usage=estimate.state==='reported'?estimate.usage:null;
  const quota=estimate.state==='reported'?estimate.quota:null;
  const available=usage!==null&&quota!==null?Math.max(0,quota-usage):null;
  const knownImageBytes=(images.avatar??0)+(images.wallpapers??0);
  const low=available!==null&&(available===0||available<knownImageBytes);

  const table=(caption:string,rows:[string,number|null][])=>(
    <table className="legacy-backup-analysis">
      <caption>{caption}</caption>
      <tbody>{rows.map(([label,value])=><tr key={label}><th scope="row">{label}</th><td>{display(value)}</td></tr>)}</tbody>
    </table>
  );

  return <Dialog className="legacy-backup-dialog local-data-check migration-storage-check" title={t('迁移前空间预检','Migration storage check')} close={close}>{dismiss=><>
    <div className="migration-storage-scroll" tabIndex={0} aria-label={t('空间预检结果','Storage check results')} role="region">
      {table(t('本地图片数据','Local image data'),[
        [t('头像','Avatar'),images.avatar],
        [t('壁纸与缩略图','Wallpapers and thumbnails'),images.wallpapers],
      ])}
      <p>{t('仅统计本地保存的头像、壁纸与缩略图的编码文本。','Measures the encoded text of locally saved avatars, wallpapers and thumbnails only.')}</p>
      {table(t('浏览器同源存储估算','Browser storage estimate for this origin'),[
        [t('已用','Usage'),usage],
        [t('配额','Quota'),quota],
        [t('估算剩余','Estimated remaining'),available],
      ])}
      {estimate.state==='pending'&&<p role="status">{t('正在读取浏览器存储估算…','Reading browser storage estimate…')}</p>}
      {estimate.state==='unavailable'&&<p role="status">{t('此浏览器环境未提供存储估算。','Storage estimates are unavailable in this browser context.')}</p>}
      {estimate.state==='failed'&&<p role="status">{t('无法读取浏览器存储估算。','Could not read the browser storage estimate.')}</p>}
      {estimate.state==='reported'&&available===null&&<p role="status">{t('浏览器未返回完整的估算。','The browser returned an incomplete storage estimate.')}</p>}
      <p>{t('估算只涉及当前同源的浏览器配额，无法测量磁盘可用空间。','This estimate covers browser quota for the current origin. Disk free space is unknown.')}</p>
      {low&&<p role="alert">{available===0
        ? t('浏览器估算已无剩余配额。','The browser estimates there is no remaining quota.')
        : t('估算剩余空间小于已测得的图片数据量。','The estimated remaining quota is below the measured image data size.')}</p>}
      <p>{t('迁移前请先保存旧版备份。迁移是否安全仍未知，包括旧标签页是否打开及写入能否隔离。','Save a backup from the old version before migration. Migration readiness remains unknown, including older tabs and whether writes can be isolated.')}</p>
    </div>
    <footer><button type="button" onClick={dismiss}>{text.close}</button></footer>
  </>}</Dialog>;
}
