import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {avatarSourceLimit,avatarSourceType} from '../../services/avatar-source.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {CropZoom} from './SettingRange';

type Position={x:number;y:number};
type Source={image:ImageBitmap;original:Uint8Array};
const center={x:0,y:0};
const clamp=(value:number)=>Math.min(1,Math.max(-1,value));
const cropSide=(image:ImageBitmap,zoom:number)=>Math.max(1,Math.min(image.width,image.height)/zoom);

function draw(canvas:HTMLCanvasElement, image:ImageBitmap, zoom:number, position:Position) {
  const side=cropSide(image,zoom);
  const context=canvas.getContext('2d');
  if(!context)throw new Error('Canvas unavailable');
  context.clearRect(0,0,canvas.width,canvas.height);
  context.drawImage(image,(image.width-side)*(position.x+1)/2,(image.height-side)*(position.y+1)/2,
    side,side,0,0,canvas.width,canvas.height);
}

export function AvatarCrop({file,close}:{file:File;close():void}) {
  const {services,text,run,busy,blocked}=useWorkspace();
  const t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
  const [source,setSource]=useState<Source>();
  const [error,setError]=useState<'size'|'image'|'save'>();
  const [position,setPosition]=useState(center);
  const [zoom,setZoom]=useState(1);
  const canvas=useRef<HTMLCanvasElement>(null);
  const drag=useRef<{id:number;x:number;y:number;position:Position}|null>(null);

  useEffect(()=>{
    if(file.size>avatarSourceLimit){setError('size');return}
    let live=true, bitmap:ImageBitmap|undefined;
    async function load(){
      const original=new Uint8Array(await file.arrayBuffer());
      if(!live)return;
      const type=avatarSourceType(original);
      if(!type)throw new Error('Unsupported avatar image');
      const image=await createImageBitmap(new Blob([original],{type}));
      if(!live){image.close();return}
      bitmap=image;
      setSource({image,original});
    }
    void load().catch(()=>{if(live)setError('image')});
    return()=>{live=false;bitmap?.close()};
  },[file]);

  useLayoutEffect(()=>{
    if(!source||!canvas.current)return;
    try { draw(canvas.current,source.image,zoom,position); }
    catch { setError('image'); }
  },[source,zoom,position]);

  async function save(dismiss:()=>void) {
    if(!source)return;
    setError(undefined);
    if(await run(async()=>{
      const output=document.createElement('canvas');
      // Preview can magnify the crop, but saved pixels fit within the selected source square.
      output.width=output.height=Math.min(64,Math.floor(cropSide(source.image,zoom)));
      draw(output,source.image,zoom,position);
      await services.settings.saveProfile('avatar',output.toDataURL('image/png'),source.original);
    }))dismiss();
    else setError('save');
  }

  return <Dialog appTile className="legacy-backup-dialog local-data-check image-crop-dialog avatar-crop-dialog"
    title={t('裁剪头像','Crop avatar')} close={close}>{dismiss=><>
    <div className="image-crop-scroll">
      <div className="image-crop-body" data-local-scroll tabIndex={0}>
        {!source&&!error&&<p role="status">{t('正在读取图片…','Reading image…')}</p>}
        {error==='size'&&<p role="alert">{t('请选择不超过 2 MiB 的图片。','Choose an image no larger than 2 MiB.')}</p>}
        {error==='image'&&<p role="alert">{t('无法打开图片。请选择有效的 PNG、JPEG 或 GIF。','Could not open the image. Choose a valid PNG, JPEG or GIF.')}</p>}
        {error==='save'&&<p>{t('无法保存头像。可重试，或取消以保留当前头像。','Could not save the avatar. Retry, or cancel to keep the current avatar.')}</p>}
        {source&&error!=='image'&&<>
          <canvas ref={canvas} width={192} height={192} className="avatar-crop-preview" tabIndex={0}
            aria-label={t('头像裁剪预览，使用方向键移动图片','Avatar crop preview. Use arrow keys to move the image.')}
            onKeyDown={event=>{
              const delta:Record<string,Position>={ArrowLeft:{x:0.1,y:0},ArrowRight:{x:-0.1,y:0},ArrowUp:{x:0,y:0.1},ArrowDown:{x:0,y:-0.1}};
              const move=delta[event.key];
              if(!move||busy||blocked)return;
              event.preventDefault();
              setPosition(current=>({x:clamp(current.x+move.x),y:clamp(current.y+move.y)}));
            }}
            onPointerDown={event=>{
              if(event.button!==0||busy||blocked)return;
              drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,position};
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event=>{
              const from=drag.current;
              if(!from||from.id!==event.pointerId)return;
              const side=cropSide(source.image,zoom);
              const scale=2*side/event.currentTarget.getBoundingClientRect().width;
              const shift=(offset:number,delta:number,extent:number)=>extent>side?clamp(offset-delta*scale/(extent-side)):0;
              setPosition({x:shift(from.position.x,event.clientX-from.x,source.image.width),
                y:shift(from.position.y,event.clientY-from.y,source.image.height)});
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
      <button type="button" className="primary" disabled={!source||error==='image'||busy||blocked}
        onClick={()=>void save(dismiss)}>{services.language.legacyText('cmm_ok')}</button>
    </footer>
  </>}</Dialog>;
}
