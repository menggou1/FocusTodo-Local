import {useEffect,useRef,useState} from 'react';
import type {CoreServices} from '../../services/core.mjs';
import type {WallpaperExport} from '../../services/emergency-reader.mjs';
import {Dialog,DialogTile} from './Dialog';
import {useWorkspace} from './Context';

export const wallpaperExportLabel=['应急导出壁纸','Emergency wallpaper export'] as const;
export const wallpaperRestoreLabel=['恢复应急壁纸','Restore emergency wallpaper'] as const;
type Target=CoreServices['emergencyWallpaper'];
type Preview=Awaited<ReturnType<Target['prepare']>>;

export function EmergencyWallpaperDialog({close}:{close():void}){
    const {services,run,busy,blocked}=useWorkspace();
    const locale=services.language.locale,title=wallpaperRestoreLabel[locale.startsWith('zh')?0:1];
    return <Dialog appTile className="legacy-backup-dialog v3-backup-dialog" title={title} close={close}>
        {dismiss=><WallpaperRescueForm locale={locale} target={services.emergencyWallpaper} close={dismiss}
            run={run} blocked={busy||blocked}/>}
    </Dialog>;
}

export function WallpaperRescueExport({source,locale,close}:{source:WallpaperExport;locale:string;close():void}){
    const title=wallpaperExportLabel[locale.startsWith('zh')?0:1];
    return <section className="workspace-dialog legacy-backup-dialog v3-backup-dialog rescue-card" aria-label={title}>
        <header className="legacy-dialog-tile-heading"><DialogTile/><h2>{title}</h2></header>
        <WallpaperRescueForm locale={locale} source={source} close={close}/>
    </section>;
}

function WallpaperRescueForm({source,target,locale,close,run,blocked=false}:{
    source?:WallpaperExport;target?:Target;locale:string;close():void;blocked?:boolean;
    run?:(action:()=>Promise<unknown>)=>Promise<boolean>;
}){
    const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
    const filePicker=useRef<HTMLInputElement>(null),job=useRef<AbortController|null>(null);
    const [themes,setThemes]=useState<{id:string;name:string}[]>([]),[id,setId]=useState(''),[field,setField]=useState('dataUrl');
    const [preview,setPreview]=useState<Preview>(),[working,setWorking]=useState(false);
    const [error,setError]=useState(''),[status,setStatus]=useState('');
    const supported=source?.supported??target?.supported;
    const failed=t('无法核验或保存所选壁纸。','The selected wallpaper could not be verified or saved.');
    const report=(value:unknown)=>{
        const code=(value as {code?:string})?.code;
        setError(code==='rescue-empty'?t('没有此图片版本。','This image variant is absent.'):
            code==='rescue-size'?t('文件或目标壁纸库超过支持的大小。','The file or destination library exceeds its supported size.'):
            code==='rescue-checksum'?t('文件校验和不匹配。','The file checksum does not match.'):failed);
    };
    useEffect(()=>{
        if(!source?.supported)return;
        const controller=new AbortController();
        source.discover(controller.signal).then(choices=>{
            if(controller.signal.aborted)return;
            setThemes(choices);setId(choices[0]?.id??'');
        },()=>{if(!controller.signal.aborted)setError(failed)});
        return ()=>controller.abort();
    },[source,failed]);
    useEffect(()=>{
        const stop=()=>job.current?.abort();
        addEventListener('pagehide',stop);
        return ()=>{removeEventListener('pagehide',stop);stop()};
    },[]);
    async function check(file?:File){
        job.current?.abort();
        const controller=new AbortController();job.current=controller;
        setWorking(true);setStatus('');setError('');setPreview(undefined);
        try{
            if(source){
                const result=await source.download(id,field,controller.signal);
                controller.signal.throwIfAborted();
                const url=URL.createObjectURL(result.file),link=document.createElement('a');
                try{
                    link.href=url;link.download='FocusTodo-wallpaper-'+id+'-'+(field||'complete')+'.'+result.extension;
                    document.body.append(link);link.click();
                }finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
                setStatus(t('已发起下载，请确认文件已保存。','Download started. Confirm the file was saved.'));
            }else if(target&&file){
                const candidate=await target.prepare(file,controller.signal);
                controller.signal.throwIfAborted();setPreview(candidate);
            }
        }catch(value){if(!controller.signal.aborted)report(value)}
        finally{if(!controller.signal.aborted)setWorking(false)}
    }
    async function restore(){
        if(!preview||!run||blocked)return;
        setError('');
        if(await run(()=>preview.restore())){
            setPreview(undefined);setStatus(t('壁纸副本已添加到外观设置。','A wallpaper copy was added to Appearance.'));
        }else {setPreview(undefined);setError(failed)}
    }
    return <form onSubmit={event=>{event.preventDefault();void(source?check():restore())}}>
        <div className="v3-backup-scroll"><div className="v3-backup-body" data-local-scroll tabIndex={0}>
            {source?<><p>{t('单独保存显示图、原图或缩略图。完整自定义壁纸批次可在独立资料库恢复。',
                'Save the display image, original or thumbnail independently. Restore a complete custom wallpaper batch in a separate library.')}</p>
                <label>{t('壁纸','Wallpaper')} <select aria-label={t('壁纸','Wallpaper')} value={id} disabled={working||!themes.length}
                    onChange={event=>{setId(event.target.value);setField('dataUrl');setError('');setStatus('')}}>
                    {themes.map(theme=><option key={theme.id} value={theme.id}>{theme.name||theme.id}</option>)}</select></label>
                <label>{t('保存内容','Save')} <select aria-label={t('保存内容','Save')} value={field} disabled={working||!id} onChange={event=>setField(event.target.value)}>
                    <option value="dataUrl">{t('显示图','Display image')}</option>
                    <option value="originalDataUrl">{t('原图','Original image')}</option>
                    <option value="thumbnail">{t('缩略图','Thumbnail')}</option>
                    {id.startsWith('custom_')&&<option value="">{t('完整自定义壁纸','Complete custom wallpaper')}</option>}</select></label>
            </>:<><p>{t('选择完整自定义壁纸应急文件。确认后添加副本，当前主题保持不变。',
                'Choose a complete custom wallpaper rescue file. Confirmation adds a copy and keeps the current theme.')}</p>
                <button type="button" disabled={blocked||working||!supported} onClick={()=>filePicker.current?.click()}>{t('选择应急文件','Choose emergency file')}</button>
                <input ref={filePicker} hidden type="file" accept=".ftrescue,application/octet-stream" onChange={event=>{
                    const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void check(file);
                }}/>
                {preview&&<section aria-label={t('批次摘要','Batch summary')}>
                    <p>{preview.summary.name}</p>
                    <p>{preview.summary.original&&t('含原图','Original included')} {preview.summary.thumbnail&&t('含缩略图','Thumbnail included')}</p>
                </section>}
            </>}
            {working&&<p role="status">{t('正在校验图片…','Checking images…')}</p>}
            {status&&<p role="status">{status}</p>}
            {error&&<p role="alert">{error}</p>}
        </div></div>
        <footer><button type="button" disabled={blocked} onClick={()=>{
            if(working){job.current?.abort();setWorking(false)}else close();
        }}>{working?t('取消','Cancel'):t('关闭','Close')}</button>
            <button className="primary" disabled={!supported||working||blocked||(source?!id:!preview)}>
                {source?t('下载','Download'):t('添加壁纸副本','Add wallpaper copy')}
            </button>
        </footer>
    </form>;
}
