export type CardLayout='overview'|'stacked';
export const localAvatar = (value:string) => value.length<=4*1024*1024&&/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(value);
type Card = {
  layout:CardLayout;dark:boolean;title:string;date:string;nickname:string;avatar:string;list:string;
  metrics:readonly [label:string,value:string][];empty:string;
};

function within<T>(job:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted){void job.catch(()=>{});reject(signal.reason);return}
    const cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    void job.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  });
}

async function readAvatar(source:string,signal:AbortSignal) {
  if(!localAvatar(source))throw Error('Unsupported avatar');
  const image=new Image();
  const budget=AbortSignal.any([signal,AbortSignal.timeout(2500)]);
  return new Promise<HTMLImageElement>((resolve,reject)=>{
    const stop=()=>{image.removeAttribute('src');reject(budget.reason)};
    if(budget.aborted){stop();return}
    budget.addEventListener('abort',stop,{once:true});
    image.src=source;
    void image.decode().then(()=>resolve(image),reject).finally(()=>budget.removeEventListener('abort',stop));
  });
}

const cleanText = (value:string) => value.replace(/[\r\n\t]+/g,' ').trim();

export async function drawFocusCard(canvas:HTMLCanvasElement, card:Card, signal:AbortSignal) {
  const family=getComputedStyle(canvas).fontFamily||'sans-serif';
  // Canvas fonts use the same bundled workspace stack as the preview controls.
  if(document.fonts){
    const medium=[card.date,card.nickname,card.list,...card.metrics.map(([label])=>label),card.empty,'FocusTodo'];
    const bold=[card.title,...card.metrics.map(([,value])=>value)];
    const glyphs=(values:string[])=>values.map(value=>cleanText(value).slice(0,720)).join('')+'…';
    const fonts=Promise.all([
      document.fonts.load('500 28px '+family,glyphs(medium)),
      document.fonts.load('700 28px '+family,glyphs(bold)),
    ]);
    await within(fonts,AbortSignal.any([signal,AbortSignal.timeout(4000)]));
  }
  signal.throwIfAborted();
  const avatar=card.avatar?await readAvatar(card.avatar,signal):null;
  signal.throwIfAborted();
  const stacked=card.layout==='stacked';
  canvas.width=stacked?900:1200;
  canvas.height=stacked?960:700;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('Canvas unavailable');
  const palette=card.dark
    ? {paper:'#202126',surface:'#2e3037',text:'#f4f4f5',muted:'#c7c8ce',accent:'#ff716e'}
    : {paper:'#f7f7f9',surface:'#ffffff',text:'#26272c',muted:'#555963',accent:'#bd3437'};
  const tile=(x:number,y:number,w:number,h:number,color:string,radius:number)=>{
    ctx.fillStyle=color;
    ctx.beginPath();ctx.roundRect(x,y,w,h,radius);ctx.fill();
  };
  const text=(value:string,x:number,y:number,width:number,size:number,color:string,weight=500)=>{
    if(!value)return;
    const clean=cleanText(value);
    const characters=Array.from(clean.slice(0,720)), limit=width;
    ctx.font=weight+' '+size+'px '+family;
    ctx.fillStyle=color;ctx.textBaseline='top';
    let visible=characters.join('');
    if(visible.length<clean.length||ctx.measureText(visible).width>limit){
      let lo=0,hi=characters.length;
      while(lo<hi){
        const middle=Math.ceil((lo+hi)/2);
        if(ctx.measureText(characters.slice(0,middle).join('')+'…').width<=limit)lo=middle;
        else hi=middle-1;
      }
      visible=characters.slice(0,lo).join('')+'…';
    }
    ctx.fillText(visible,x,y);
  };
  const width=canvas.width,height=canvas.height,pad=64,content=width-2*pad;
  ctx.fillStyle=palette.paper;ctx.fillRect(0,0,width,height);
  tile(pad,58,58,8,palette.accent,4);
  text(card.title,pad,96,content-(avatar?134:0),56,palette.text,700);
  text(card.date,pad,173,content-(avatar?134:0),29,palette.muted);
  if(avatar){
    const x=width-pad-96,y=82,side=Math.min(avatar.naturalWidth,avatar.naturalHeight);
    ctx.save();ctx.beginPath();ctx.arc(x+48,y+48,48,0,Math.PI*2);ctx.clip();
    ctx.drawImage(avatar,(avatar.naturalWidth-side)/2,(avatar.naturalHeight-side)/2,side,side,x,y,96,96);ctx.restore();
  }
  text(card.nickname,pad,224,content,30,palette.text);
  text(card.list,pad,267,content,28,palette.muted);
  const span=stacked?content:Math.floor((content-44)/3);
  card.metrics.forEach(([label,value],index)=>{
    const x=stacked?pad:pad+index*(span+22), y=stacked?330+index*165:330, h=stacked?139:180;
    tile(x,y,span,h,palette.surface,18);
    text(value,x+24,y+22,span-48,stacked?45:43,palette.accent,700);
    text(label,x+24,y+(stacked?85:106),span-48,stacked?28:23,palette.muted);
  });
  text(card.empty,pad,stacked?845:565,content,28,palette.muted);
  text('FocusTodo',pad,height-65,content,24,palette.muted);
}

export function focusCardPng(canvas:HTMLCanvasElement):Promise<Blob> {
  const form=new Promise<Blob>((resolve,reject)=>canvas.toBlob(file=>{
    if(file?.size&&file.type==='image/png')resolve(file);else reject(Error('PNG encoding failed'));
  },'image/png'));
  return within(form,AbortSignal.timeout(5000));
}

export function startFocusDownload(file:Blob, name:string) {
  const url=URL.createObjectURL(file), link=document.createElement('a');
  try {
    link.href=url;
    link.download=name;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
}
