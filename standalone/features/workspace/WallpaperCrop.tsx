import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {wallpaperSourceLimit} from '../../services/wallpaper.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {CropZoom} from './SettingRange';

const clamp=(value:number)=>Math.min(1,Math.max(-1,value));
const arrows:Record<string,[number,number]>={ArrowLeft:[.1,0],ArrowRight:[-.1,0],ArrowUp:[0,.1],ArrowDown:[0,-.1]};

export function WallpaperCrop({file,close}:{file:File;close():void}) {
  const {services,text,run,busy,blocked}=useWorkspace();
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  // Match the full timer's minimum layout box and centered cover framing.
  const [ratio]=useState(()=>Math.max(1000,innerWidth)/Math.max(626,innerHeight));
  const [image,setImage]=useState<HTMLImageElement>();
  const [error,setError]=useState<'size'|'image'|'save'>();
  const [zoom,setZoom]=useState(1);
  const [position,setPosition]=useState({x:0,y:0});
  const canvas=useRef<HTMLCanvasElement>(null);
  const drag=useRef<{id:number;x:number;y:number;position:typeof position}|null>(null);

  useEffect(()=>{
    if(file.size>wallpaperSourceLimit){setError('size');return}
    const url=URL.createObjectURL(file),source=new Image();
    let live=true;
    source.src=url;
    void source.decode().then(()=>{
      if(!live)return;
      if(source.naturalWidth&&source.naturalHeight)setImage(source);
      else setError('image');
    },()=>{if(live)setError('image')});
    return()=>{live=false;URL.revokeObjectURL(url)};
  },[file]);

  const width=image?Math.max(1,Math.min(image.naturalWidth,image.naturalHeight*ratio)/zoom):0;
  const height=image?Math.max(1,Math.min(image.naturalHeight,image.naturalWidth/ratio)/zoom):0;
  const xRange=image?image.naturalWidth-width:0,yRange=image?image.naturalHeight-height:0;
  const x=xRange*(1+position.x)/2,y=yRange*(1+position.y)/2;
  useLayoutEffect(()=>{
    const preview=canvas.current,context=preview?.getContext('2d');
    if(!image||!preview||!context)return;
    context.clearRect(0,0,preview.width,preview.height);
    context.drawImage(image,x,y,width,height,0,0,preview.width,preview.height);
  },[image,x,y,width,height]);

  async function save(dismiss:()=>void) {
    setError(undefined);
    if(await run(()=>services.wallpaper.add(file,file.name,{x,y,width,height})))dismiss();
    else setError('save');
  }

  return <Dialog appTile className="legacy-backup-dialog local-data-check image-crop-dialog wallpaper-crop-dialog"
    title={t('裁剪背景','Crop background')} close={close}>{dismiss=><>
    <div className="image-crop-scroll">
      <div className="image-crop-body" data-local-scroll tabIndex={0}>
        {!image&&!error&&<p role="status">{t('正在读取图片…','Reading image…')}</p>}
        {error==='size'&&<p role="alert">{t('请选择不超过 10 MiB 的图片。','Choose an image no larger than 10 MiB.')}</p>}
        {error==='image'&&<p role="alert">{t('无法打开此背景图片。','Could not open this background image.')}</p>}
        {error==='save'&&<p>{t('无法保存背景。原图和裁剪结果需同时放入现有主题库，请重试或选择较小的图片。','Could not save the background. The original and crop must both fit in the theme library. Retry or choose a smaller image.')}</p>}
        {image&&<>
          <canvas className="avatar-crop-preview wallpaper-crop-preview" ref={canvas} width={360}
            height={Math.max(1,Math.round(360/ratio))} tabIndex={0}
            aria-label={t('背景裁剪预览，使用方向键移动图片','Background crop preview. Use arrow keys to move the image.')}
            onKeyDown={event=>{
              const delta=arrows[event.key];if(!delta||busy||blocked)return;
              event.preventDefault();
              setPosition(current=>({x:clamp(current.x+delta[0]),y:clamp(current.y+delta[1])}));
            }}
            onPointerDown={event=>{
              if(event.button!==0||busy||blocked)return;
              drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,position};
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event=>{
              const from=drag.current;if(!from||from.id!==event.pointerId)return;
              const box=event.currentTarget.getBoundingClientRect();
              setPosition({x:xRange>0?clamp(from.position.x-2*(event.clientX-from.x)*width/(box.width*xRange)):0,
                y:yRange>0?clamp(from.position.y-2*(event.clientY-from.y)*height/(box.height*yRange)):0});
            }}
            onLostPointerCapture={()=>{drag.current=null}}
          />
          <CropZoom label={t('缩放','Zoom')} value={zoom} disabled={busy||blocked} change={setZoom}/>
          <p className="avatar-crop-help">{t('拖动图片，或聚焦预览后按方向键调整位置。','Drag the image, or focus the preview and use the arrow keys.')}</p>
        </>}
      </div>
    </div>
    <footer>
      <button type="button" disabled={busy} onClick={dismiss}>{text.cancel}</button>
      <button type="button" className="primary" disabled={!image||busy||blocked}
        onClick={()=>void save(dismiss)}>{services.language.legacyText('cmm_ok')}</button>
    </footer>
  </>}</Dialog>;
}
