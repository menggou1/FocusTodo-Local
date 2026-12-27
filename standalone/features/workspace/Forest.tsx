import { ForestTree } from './ForestTree';
import { ForestTreeGuide } from './ForestTreeGuide';
import { Avatar } from './Avatar';
import { SettingsSelect } from './SoundSettings';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useWorkspace } from './Context';
import { Dialog, DialogTile } from './Dialog';
import { achievementCatalog } from '../../domain/achievements.mjs';
import { defaultForestScene, forestBackgroundStage, forestLevel, forestRules, hasRecordedMaximumTree, forestSceneIds, forestStageModes, localDay, streak, flightDuration, day, rewardMaturity, isCollectibleReward, type ForestScene } from '../../domain/forest.mjs';

import sun from '../../../public/img/sun.png?inline';
import sunHand from '../../../public/img/sun-hand.png?inline';
import sunTimer from '../../../public/img/sun-timer.png?inline';

const artwork=import.meta.glob<string>('../../../public/img/{forest-badge,forest-sun-available,forest-sun-unavailable,header-portrait,rank-*,close-drawer}.png',{query:'?url',import:'default',eager:true});
const meadow=import.meta.glob<string>('../../../public/img/forest-scene-meadow-*.jpg',{query:'?url',import:'default',eager:true});
const scenes=import.meta.glob<string>('../../../public/img/forest-scene-*.webp',{query:'?url',import:'default',eager:true});
const sceneNames:Record<ForestScene,readonly [string,string]>={
 meadow:['晴空原野','Sunny meadow'],
 'creek-dusk':['林间溪暮','Woodland dusk'],
 'wind-carved-yardang':['长风雅丹','Wind-carved ridge'],
 'rainforest-valley':['雨林河谷','Rainforest valley'],
 'misty-cliffs':['雾海高崖','Misty cliffs'],
 'snowy-foothills':['雪岭山麓','Snowy foothills'],
};
const sceneArt=(id:ForestScene,stage:number)=>id===defaultForestScene?
 meadow['../../../public/img/forest-scene-meadow-'+stage+'.jpg']:
 scenes['../../../public/img/forest-scene-'+id+'-'+stage+'.webp'];
type ForestPanel='achievements'|'help'|'shop'|'log';
const image=(name:string)=>artwork['../../../public/img/'+name+'.png'];
const achievements=[['focus-1','初见专注','First focus','seconds',3600,20],['focus-10','渐入佳境','Finding focus','seconds',36000,100],['focus-100','百小时森林','Hundred-hour forest','seconds',360000,500],['task-1','第一步','First step','tasks',1,20],['task-10','行动派','Taking action','tasks',10,100],['task-50','清单征服者','Task conqueror','tasks',50,500],['days-3','三日新芽','Three-day sprout','days',3,20],['days-7','七日生长','Seven-day growth','days',7,100],['days-30','三十日树荫','Thirty-day canopy','days',30,500],['login-30','连续签到 30 天','30-day login streak','login',30,20],['login-180','连续签到 180 天','180-day login streak','login',180,100],['login-360','连续签到 360 天','360-day login streak','login',360,500]] as const;
type Reward={itemType:0|1|2|3;id:string;date:number;powerValue:number};
type Achievements={metrics:{seconds:number;tasks:number;days:number;login:number};earned:Record<string,number>;reward:number;unlocked:string[]};
const key=(item:Reward)=>[item.itemType,item.id,item.date].join(':');
const descriptions=['累计专注 1 小时','累计专注 10 小时','累计专注 100 小时','完成 1 个任务','完成 10 个任务','完成 50 个任务','在 3 个自然日留下专注记录','在 7 个自然日留下专注记录','在 30 个自然日留下专注记录'];
function generateLocations(count:number,width:number,height:number){const positions:{x:number;y:number}[]=[],maxX=width-48,maxY=Math.floor(.6*height)-78;for(let index=0;index<count;index++)for(let attempt=0;attempt<15;attempt++){const point={x:Math.floor(Math.random()*maxX),y:Math.floor(Math.random()*maxY)+Math.floor(.2*height)},available=positions.every(previous=>point.x>previous.x+48*.8||point.y>previous.y+68*.8||point.x+48<previous.x+48*.2||point.y+68<previous.y+68*.2);if(available||attempt===14){positions.push(point);break}}return positions}

// Leave the current image painted until the newly selected file is decoded.
function usePaintedBackground(url:string) {
 const [painted,setPainted]=useState(url);
 useEffect(()=>{
  if(painted===url)return;
  const next=new Image();
  let active=true;
  next.onload=()=>{
   const paint=()=>{if(active)setPainted(url)};
   if(next.decode)void next.decode().then(paint,()=>{});
   else paint();
  };
  next.src=url;
  return()=>{active=false;next.onload=null};
 },[url,painted]);
 return painted;
}

/** 1.9.3 DrawerView: underlying activity stays mounted, 10ms enter trigger,
 * 300ms transform transition, then unmount after the close transition. */
function ForestDrawer({kind,title,closeLabel,close,children}:{kind:ForestPanel;title:string;closeLabel:string;close():void;children:ReactNode}){
 const [visible,setVisible]=useState(false),closing=useRef(false),exit=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const closeButton=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),heading=useId();
 useEffect(()=>{const enter=setTimeout(()=>setVisible(true),10);return()=>{clearTimeout(enter);clearTimeout(exit.current)}},[]);
 useEffect(()=>{
  if(!visible)return;
  const button=closeButton.current;
  if(matchMedia('(max-width:730px)').matches)panel.current?.scrollIntoView({block:'nearest'});
  button?.focus({preventScroll:true});
 },[visible]);
 function dismiss(){if(closing.current)return;closing.current=true;setVisible(false);exit.current=setTimeout(close,300)}
 return <aside ref={panel} className="legacy-forest-drawer" data-visible={visible} data-drawer={kind} aria-labelledby={heading}
  onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();dismiss()}}}>
  <div className="legacy-forest-activity expanded" data-drawer={kind}>
   <header className="legacy-dialog-tile-heading">
    <DialogTile/>
    <h2 id={heading}>{title}</h2>
    <button type="button" ref={closeButton} className="legacy-forest-drawer-close" aria-label={closeLabel} onClick={dismiss}><img src={image('close-drawer')} alt=""/></button>
   </header>
   <div className="legacy-forest-scroll-container">
    <div className="legacy-forest-activity-list" data-forest-scroll={kind} role="region" aria-label={title} tabIndex={0}>
     {children}
    </div>
   </div>
  </div>
 </aside>;
}
function ForestGuidance() {
 const {services}=useWorkspace(),language=services.language;
 const t=(zh:string,en:string)=>language.locale.startsWith('zh')?zh:en;
 const {levels,singleLimit,pendingLimit,loginBase,loginBonusCap,makeupPrice}=forestRules;
 const highest=levels.length-1,medalPrice=levels[highest],hours=day/3600000;
 const realStreakRewards=achievementCatalog.filter(item=>item.metric==='login')
  .map(({target,reward})=>t(`${target} 天得 ${reward} g`,`${reward} g at ${target} days`))
  .join(t('、',', '));
 return <div className="legacy-forest-help">
    <section>
     <h3>{language.legacyText('frt_guide_rule')}</h3>
     <p>{t('树木等级按可用阳光余额计算。累计获得记录历次入账的总量，花费阳光不会减少累计。','Your available sunlight balance determines your tree level. Lifetime earned counts all sunlight credited and stays the same when you spend.')}</p>
     <dl className="forest-guide-levels" aria-label={t('等级所需余额','Balance required by level')}>
      {levels.map((threshold,level)=><div key={level}><dt>LV.{level}</dt><dd>{threshold} g</dd></div>)}
     </dl>
     <p>{t(`达到 LV.${highest} 不会自动获得奖章。可在商店花 ${medalPrice} g 购买一枚，等级按扣款后的余额重算。`,`Reaching LV.${highest} does not automatically award a medal. Buy one in the shop for ${medalPrice} g. Your remaining balance determines your level.`)}</p>
    </section>
    <section>
     <h3>{language.legacyText('frt_guide_gen_sun')}</h3>
     <p>{t(`每专注 1 分钟产生 1 g 阳光，单次最多 ${singleLimit} g。待领专注阳光合计最多 ${pendingLimit} g，包含未成熟部分。标记为不结算奖励的恢复历史仅计入统计，不再发放专注阳光或专注成就奖励。`,`One minute of focus earns 1 g of sunlight, up to ${singleLimit} g per session. The pending focus pool holds up to ${pendingLimit} g, including immature sunlight. History restored with rewards excluded counts in reports but does not earn focus sunlight or focus achievement rewards.`)}</p>
     <p>{t(`每天首次真实签到立即入账，金额为 ${loginBase} g 加当前连签天数（额外最多 ${loginBonusCap} g）。第 1 天得 ${loginBase+1} g，第 ${loginBonusCap} 天起每天得 ${loginBase+loginBonusCap} g。`,`Your first real check-in of each local day immediately credits ${loginBase} g plus 1 g per day in your streak, up to ${loginBonusCap} g extra. Day 1 earns ${loginBase+1} g. From day ${loginBonusCap} onward, you earn ${loginBase+loginBonusCap} g per day.`)}</p>
     <p>{t(`可在商店花 ${makeupPrice} g 购买一张补签卡。昨天缺签时，点击该日期并确认使用一张卡。补签接续日常连签，不补发昨天的阳光，也不计入真实连续签到成就。`,`Buy a makeup card in the shop for ${makeupPrice} g. If you missed yesterday, select its date and confirm using a card. This bridges the daily streak without paying yesterday’s reward or counting toward real check-in achievements.`)}</p>
     <p>{t(`成就首次达成时立即入账。首次真实连续签到 ${realStreakRewards}，可与当日签到奖励叠加。完成任务本身没有单独的阳光奖励。`,`Achievements credit sunlight immediately, once per achievement. Uninterrupted real check-ins earn ${realStreakRewards}, each in addition to the daily check-in reward. Completing a task itself does not grant a separate sunlight reward.`)}</p>
    </section>
    <section>
     <h3>{language.legacyText('frt_guide_get_sun')}</h3>
     <div className="legacy-forest-guide-row">
      <img src={image('forest-sun-unavailable')} alt=""/>
      <p>{t(`专注阳光在专注结束 ${hours} 小时后成熟。未成熟时可查看剩余时间。`,`Focus sunlight matures ${hours} hours after the session ends. The timer shows how long remains.`)}</p>
     </div>
     <div className="legacy-forest-guide-row">
      <img src={image('forest-sun-available')} alt=""/>
      <p>{t('成熟后可点单个阳光或「一键收取」手动领取。图中的时间仅作示意，成熟阳光不会过期。','Once mature, collect sunlight manually by clicking a sun or choosing Collect all. The time printed in the illustration is for reference. Mature sunlight does not expire.')}</p>
     </div>
    </section>
 </div>;
}

function MakeupCardIcon() {
 return <svg className="forest-item-art" viewBox="0 0 32 32" aria-hidden="true">
  <rect x="4" y="6" width="24" height="22" rx="5" fill="#d7e9ff" stroke="#287eb9" strokeWidth="2"/>
  <path d="M4 12h24M10 5v4m12-4v4" fill="none" stroke="#287eb9" strokeWidth="2" strokeLinecap="round"/>
  <path d="m11 20 3 3 7-7" fill="none" stroke="#226139" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
 </svg>;
}

function ForestCheckIn({calendar,now,choose}:{calendar:Record<string,string>;now:number;choose(date:string):void}) {
 const {services}=useWorkspace(),locale=services.language.locale,t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
 const today=localDay(now),yesterday=localDay(now,-1),first=new Date(localDay(now,-29)+'T12:00:00');
 const start=-29-(first.getDay()+6)%7,end=(7-new Date(today+'T12:00:00').getDay())%7;
 const fullDate=new Intl.DateTimeFormat(locale,{dateStyle:'full'}),weekday=new Intl.DateTimeFormat(locale,{weekday:'short'});
 const labels={real:t('真实签到','Checked in'),makeup:t('补签','Makeup'),legacy:t('旧版登录记录','Legacy login'),
  missing:t('缺签','Missed'),future:t('未来日期','Future date')};
 const legend=['real','makeup','missing','future'] as const;
 const title=t('连续签到','Check-in streak');
 return <section className="forest-check-in" aria-label={title}>
  <header className="forest-check-in-heading">
   <h3>{title} · {streak(new Set(Object.keys(calendar)),today)} {t('天','days')}</h3>
   <div className="forest-check-in-week" aria-hidden="true">
    {Array.from({length:7},(_,index)=><span key={index}>{weekday.format(new Date(2024,0,1+index))}</span>)}
   </div>
  </header>
  <ul className="forest-check-in-grid">
   {Array.from({length:end-start+1},(_,index)=>{
    const date=localDay(now,start+index),state=(calendar[date]||(date>today?'future':'missing')) as keyof typeof labels;
    const label=fullDate.format(new Date(date+'T12:00:00'))+' · '+labels[state];
    const eligible=date===yesterday&&state==='missing';
    return <li key={date} data-date={date} data-status={state}>
     {eligible?<button type="button" aria-label={label+' · '+t('可补签','Makeup available')} title={label} onClick={()=>choose(date)}>{Number(date.slice(-2))}</button>
      :<time dateTime={date} title={label} aria-current={date===today?'date':undefined}>
       <span aria-hidden="true">{Number(date.slice(-2))}</span><span className="workspace-sr">{label}</span>
      </time>}
    </li>;
   })}
  </ul>
  <div className="forest-check-in-legend">
   {legend.map(state=><span key={state} data-status={state}>{labels[state]}</span>)}
  </div>
 </section>;
}

export function Forest() {
 const {services,text,run,busy,blocked}=useWorkspace(),t=(zh:string,en:string)=>services.language.locale.startsWith('zh')?zh:en;
 const profile=useSyncExternalStore(services.settings.subscribeProfile,services.settings.profile);
 const {forestScene,forestStage}=useSyncExternalStore(services.settings.subscribe,services.settings.getSnapshot);
 const snapshot=useSyncExternalStore(services.business.subscribe,services.business.getSnapshot);
 useSyncExternalStore(services.forest.subscribe,services.forest.getSnapshot);
 const [rewards,setRewards]=useState<Reward[]|null>(null),[earned,setEarned]=useState<Achievements|null>(null),[version,setVersion]=useState(0),[show,setShow]=useState<ForestPanel|null>(null),[error,setError]=useState(false),[flying,setFlying]=useState<Reward[]>([]),[tip,setTip]=useState('');
 const locations=useRef(new Map<string,{x:number;y:number}>()),tree=useRef<HTMLImageElement>(null),sunLayer=useRef<HTMLDivElement>(null),tipTimer=useRef<ReturnType<typeof setTimeout>|null>(null),mounted=useRef(true);
 const collecting=useRef(false),flightVisible=useRef<Reward[]|null>(null),animations=useRef(new Set<Animation>());
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;if(tipTimer.current)clearTimeout(tipTimer.current);for(const animation of animations.current)animation.cancel();animations.current.clear()}},[]);
 useEffect(()=>{let live=true;const refresh=async()=>{try{await services.forest.dailyLaunch();const [items,data]=await Promise.all([services.forest.rewards(),services.forest.syncAchievements()]);if(live){setRewards(items);setEarned(data);setError(false)}}catch{if(live)setError(true)}};void refresh();const timer=setInterval(()=>{void refresh()},30000);return()=>{live=false;clearInterval(timer)}},[services,snapshot,version]);
 const [menu,setMenu]=useState<'settings'|'more'|null>(null);
 const moreButton=useRef<HTMLButtonElement>(null);
 const focusMore=useRef(false);
 useEffect(()=>{if(!show&&focusMore.current){focusMore.current=false;moreButton.current?.focus()}},[show]);
 const [makeupDate,setMakeupDate]=useState(''),[makeupUnavailable,setMakeupUnavailable]=useState(false);
 const state=services.forest.read(),balance=Number((state.fields as Record<string,string>).Sunlight)||0,badges=Number(state.badges)||0,cards=Number(state.makeupCards)||0;
 const [shown,setShown]=useState(balance),[gain,setGain]=useState({sequence:0,amount:0});
 const frame=useRef(0),fade=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>()=>{cancelAnimationFrame(frame.current);clearTimeout(fade.current)},[]);
 useEffect(()=>{if(!gain.amount){setShown(balance)}},[balance,gain]);
 function animateGain(amount:number,total:number){
  cancelAnimationFrame(frame.current);clearTimeout(fade.current);setGain(previous=>({sequence:previous.sequence+1,amount}));
  const start=performance.now(),from=total-amount;
  function tick(time:number){const fraction=matchMedia('(prefers-reduced-motion: reduce)').matches?1:Math.min(1,(time-start)/750);
   setShown(Math.round(from+(total-from)*fraction));
   if(fraction<1)frame.current=requestAnimationFrame(tick);else fade.current=setTimeout(()=>setGain(previous=>({...previous,amount:0})),700);
  }
  tick(start);
 }
 const accountLevel=forestLevel(balance);
 const thresholds=forestRules.levels,level=forestLevel(shown),lower=thresholds[level],upper=thresholds[level+1],progress=upper?(shown-lower)/(upper-lower):1;
 const stage=forestBackgroundStage(accountLevel,forestStage);
 const paintedScene=usePaintedBackground(sceneArt(forestScene,stage));
 const panels:Record<ForestPanel,string>={
  shop:t('商店','Shop'),log:t('阳光日志','Sunlight log'),achievements:t('成就','Achievements'),help:t('专注森林攻略','Forest guide'),
 };
 const settingsTitle=t('森林设置','Forest settings'),moreTitle=t('更多','More');
 const calendar=(state.calendar||{}) as Record<string,string>;
 const log=(state.log||[]) as {kind:string;time:number;amount:number}[];
 const [,tick]=useState(0),now=Date.now();
 // The committed rewards are available before the background or reconciliation finishes.
 const unclaimed=Array.isArray(state.pending)?state.pending as Reward[]:[],available=unclaimed.filter(item=>isCollectibleReward(item,now));
 let occupied=0,readyFocus=0,nextFocus=Infinity,nextReward=Infinity;
 for(const item of unclaimed){
  const maturity=rewardMaturity(item);
  if(maturity>now)nextReward=Math.min(nextReward,maturity);
  if(item.itemType!==0)continue;
  occupied+=item.powerValue;
  if(isCollectibleReward(item,now))readyFocus+=item.powerValue;else nextFocus=Math.min(nextFocus,maturity);
 }
 useEffect(()=>{
  const refreshTime=()=>tick(value=>value+1);
  const timer=setTimeout(refreshTime,Math.min(30000,Math.max(1,nextReward-Date.now())));
  window.addEventListener('focus',refreshTime);
  window.addEventListener('pageshow',refreshTime);
  document.addEventListener('visibilitychange',refreshTime);
  return()=>{clearTimeout(timer);window.removeEventListener('focus',refreshTime);window.removeEventListener('pageshow',refreshTime);document.removeEventListener('visibilitychange',refreshTime)};
 },[nextReward,now]);
 const [filter,setFilter]=useState<'all'|'income'|'expense'>('all');
 const entries=log.filter(entry=>filter==='all'||(filter==='income'?entry.amount>0:entry.amount<0));

 const events:Record<string,string>={login:t('签到奖励','Check-in reward'),collect:t('手动收取','Collected'),badge:t('购买奖章','Medal purchase'),makeup:t('补签卡','Makeup card')};
 async function buyMedal(){await run(()=>services.forest.purchase('badge'));setVersion(v=>v+1)}
 async function confirmMakeup(){
  await run(async()=>{
   const result=await services.forest.redeemMakeup(makeupDate);
   if(result==='redeemed')setMakeupDate('');
   else if(result==='unavailable')setMakeupUnavailable(true);
  });
 }
 const suns=flightVisible.current||[...unclaimed,...flying.filter(item=>!unclaimed.some(row=>key(row)===key(item)))].slice(-100);
 const missing=suns.filter(item=>!locations.current.has(key(item)));if(missing.length){const generated=generateLocations(suns.length,380,447);for(const item of missing)locations.current.set(key(item),generated[suns.findIndex(row=>key(row)===key(item))])}
 async function collect(items:Reward[]) {
  if(collecting.current||busy||blocked||!items.length)return;
  collecting.current=true;flightVisible.current=suns;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches,flights:Animation[]=[],finished:Promise<unknown>[]=[],committed=new Set<string>();
  const persistence=run(async()=>{
   const result=await services.forest.collectAll(items);
   if(!mounted.current||!result.amount)return;
   const pending=services.forest.read().pending as Reward[];
   for(const item of items)if(!pending.some(row=>key(row)===key(item)))committed.add(key(item));
   setRewards(pending);animateGain(result.amount,result.totalPoints);
  });
  // Start in the click task, before React's busy/persistence renders. The
  // original left/top path is expressed as its identical translation, so the
  // compositor can keep moving while storage and React use the main thread.
  const layer=sunLayer.current,width=layer?.offsetWidth||380,height=layer?.offsetHeight||447;
  try{if(!reduced&&layer){const started=document.timeline.currentTime;for(const item of items){const element=Array.from(layer.querySelectorAll<HTMLElement>('[data-reward]')).find(node=>node.dataset.reward===key(item));if(!element)continue;const dx=width/2-24-element.offsetLeft,dy=.84*height-34-element.offsetTop;
   const flight=element.animate([{transform:'translate(0px,0px) scale(1)',opacity:1},{transform:`translate(${dx}px,${dy}px) scale(.2)`,opacity:0}],{duration:flightDuration(Math.hypot(dx,dy),item.powerValue),easing:'ease-in-out',fill:'forwards'});
   if(typeof started==='number')flight.startTime=started;flights.push(flight);finished.push(flight.finished.catch(()=>{}));animations.current.add(flight);
  }}}catch{/* Flight effects are optional on older browsers. */}
  setFlying(items);
  try{
   await persistence;
   await Promise.all(finished);
  }finally{
   // Keep the forwards fill until React removes committed nodes. Failed
   // rewards are restored; closing the forest never cancels persistence.
   for(const flight of flights){const target=(flight.effect as KeyframeEffect).target as HTMLElement|null;if(target&&committed.has(target.dataset.reward||''))target.style.visibility='hidden'}
   flightVisible.current=null;collecting.current=false;
   if(mounted.current){setFlying([]);setVersion(v=>v+1);if(committed.size&&!reduced){const pulse=tree.current?.animate([{transform:'translateX(-50%) scale(1)'},{transform:'translateX(-50%) scale(1.07)'},{transform:'translateX(-50%) scale(1)'}],{duration:800,easing:'ease-in-out'});if(pulse){animations.current.add(pulse);void pulse.finished.catch(()=>{}).finally(()=>animations.current.delete(pulse))}}}
   // Committed nodes stay hidden even if removal spans multiple frames.
   // Release filled animations on the next frame; failed rewards can retry.
   requestAnimationFrame(()=>{for(const flight of flights){flight.cancel();animations.current.delete(flight)}});
  }
 }
 function explainMaturity(item:Reward){const remaining=(rewardMaturity(item)-Date.now())/3600000,hours=Math.max(0,Math.floor(remaining)),minutes=Math.max(0,Math.floor(60*(remaining-hours)));setTip(services.language.legacyText('frt_sun_tip',hours,minutes));if(tipTimer.current)clearTimeout(tipTimer.current);tipTimer.current=setTimeout(()=>setTip(''),2500)}
 const titles=['frt_pomo','frt_task','frt_login','frt_login_continue'].map(name=>services.language.legacyText(name,''));
 return <section className="legacy-forest" data-testid="forest-page">
 <div className="domain-forest-scene" data-scene={forestScene} data-stage={stage} style={{backgroundImage:`url("${paintedScene}")`}}>
  <div className="legacy-forest-user"><div>
   <div className="legacy-forest-level-top"><strong>LV.{level}</strong>{badges>0&&<span className="legacy-forest-badges"><img src={image('forest-badge')} alt=""/>{badges}</span>}{gain.amount>0&&<small key={gain.sequence} className="forest-gain">+{gain.amount} g</small>}</div>
   <div className="legacy-forest-exp" role="progressbar" aria-label={t('当前等级进度','Current level progress')}
 aria-valuemin={0} aria-valuemax={upper?upper-lower:1} aria-valuenow={upper?shown-lower:1}>
 <i style={{width:progress*100+'%'}}/><span>{upper?shown-lower:shown}g{upper?' / '+(upper-lower)+'g':''}</span>
 </div>
   <small className="forest-next-level">{upper?t('距下一级','To next level')+' '+(upper-shown)+' g':t('最高等级','Maximum level')}</small></div><Avatar src={profile.avatar} alt=""/></div>
  <ForestTree ref={tree} scene level={level} alt={'LV.'+level}/>
  <div ref={sunLayer} className="domain-suns">{suns.map(item=>{const ready=isCollectibleReward(item,now),remaining=rewardMaturity(item)-now,hours=Math.max(0,Math.floor(remaining/3600000)),minutes=Math.max(0,Math.floor(remaining/60000)%60),point=locations.current.get(key(item))!,collecting=flying.some(row=>key(row)===key(item));return <button key={key(item)} className={'legacy-forest-sun'+(collecting?' collecting':'')} data-reward={key(item)} data-mature={ready} aria-busy={collecting} style={{left:`calc((100% - 48px) * ${point.x/332})`,top:`calc((100% - 68px) * ${point.y/379})`}} disabled={busy||blocked||collecting} title={titles[item.itemType]} aria-label={titles[item.itemType]+' '+item.powerValue+' g'} onClick={()=>{if(ready)void collect([item]);else explainMaturity(item)}}><span><img src={sun} alt=""/><strong>{item.powerValue}g</strong></span><small><img src={ready?sunHand:sunTimer} alt=""/>{ready?t('收取','Collect'):hours+':'+String(minutes).padStart(2,'0')}</small></button>})}</div>
  {tip&&<div className="legacy-forest-tip" role="status">{tip}</div>}
  <div className="legacy-forest-actions">
   <button type="button" aria-label={settingsTitle} title={settingsTitle} onClick={()=>setMenu('settings')}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"><path d="M10 3h4l.6 2.4 1.5.9 2.4-.7 2 3.5-1.8 1.8v2.2l1.8 1.8-2 3.5-2.4-.7-1.5.9-.6 2.4h-4l-.6-2.4-1.5-.9-2.4.7-2-3.5 1.8-1.8v-2.2L3.5 9.1l2-3.5 2.4.7 1.5-.9L10 3Z"/><circle cx="12" cy="12" r="3"/></svg></button>
   <button data-forest-action="collect" disabled={busy||blocked||flying.length>0||!available.length} aria-label={t('一键收取','Collect all')+(rewards&&!error?' ('+available.reduce((n,r)=>n+r.powerValue,0)+' g)':'')} title={t('一键收取','Collect all')} onClick={()=>{void collect(available)}}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6c0 4-2.5 7-6 7h-1c-2 0-3.3-.9-4.5-2.5L4 14a1.6 1.6 0 0 1 2.4-2.1L8 13Z"/></svg></button>
   <button type="button" ref={moreButton} aria-label={moreTitle} title={moreTitle} onClick={()=>setMenu('more')}><svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
  </div>
 </div>
 <aside className="legacy-forest-activity" inert={!!show}>
 <section className="forest-inventory" aria-label={t('背包','Backpack')}>
  <h3>{t('背包','Backpack')}</h3>
  <div><img className="forest-item-art" src={image('forest-badge')} alt=""/>{t('奖章','Medals')} <strong>{badges}</strong></div>
  <div><MakeupCardIcon/>{t('补签卡','Makeup cards')} <strong>{cards}</strong></div>
 </section>
 <div className="legacy-forest-scroll-container">
 <div className="legacy-forest-activity-list forest-home-scroll" data-forest-scroll="home">
 <section className="forest-capacity" aria-label={t('待领专注阳光','Pending focus sunlight')}>
 {error?<p role="alert">{t('无法读取待领阳光，将自动重试。','Could not read pending sunlight. The app will retry automatically.')}</p>:rewards===null?<p>{t('正在读取待领阳光…','Loading pending sunlight…')}</p>:<>
 <strong>{t('待领专注阳光','Pending focus sunlight')} · {occupied} / {forestRules.pendingLimit} g</strong>
 <p>{t('可领','Ready')} {readyFocus} g · {t('未成熟','Maturing')} {occupied-readyFocus} g</p>
 {Number.isFinite(nextFocus)&&<p>{t('下一笔专注阳光可领时间','Next focus sunlight ready')} · <time dateTime={new Date(nextFocus).toISOString()}>{new Date(nextFocus).toLocaleString(services.language.locale)}</time></p>}
 {occupied===forestRules.pendingLimit&&<p>{readyFocus?t('已满，领取成熟的专注阳光可腾出空间。','Full. Collect mature focus sunlight to free space.'):t('已满，专注阳光成熟并领取后可腾出空间。','Full. Space opens when you collect mature focus sunlight.')}</p>}
 </>}</section>
 <ForestCheckIn calendar={calendar} now={now} choose={date=>{setMakeupUnavailable(false);setMakeupDate(date)}}/>
 </div></div></aside>
 {show&&<ForestDrawer key={show} kind={show} title={show==='help'?services.language.legacyText('frt_guide_title'):panels[show]} closeLabel={text.close} close={()=>{focusMore.current=true;setShow(null)}}>
 {show==='shop'?<div className="forest-shop">
  <p>{t('可用阳光','Available sunlight')} · {balance} g</p>
  <div className="forest-shop-items">
   <button type="button" aria-label={t('购买奖章','Buy medal')+' · '+thresholds[thresholds.length-1]+' g'}
    disabled={busy||blocked||balance<thresholds[thresholds.length-1]} onClick={()=>void buyMedal()}>
    <img className="forest-item-art" src={image('forest-badge')} alt=""/><span>{t('购买奖章','Buy medal')}</span><small>{thresholds[thresholds.length-1]} g</small>
   </button>
   <button type="button" aria-label={t('购买补签卡','Buy makeup card')+' · '+forestRules.makeupPrice+' g'}
    disabled={busy||blocked||state.version!==2||balance<forestRules.makeupPrice} onClick={()=>void run(services.forest.buyMakeupCard)}>
    <MakeupCardIcon/><span>{t('购买补签卡','Buy makeup card')}</span><small>{forestRules.makeupPrice} g</small>
   </button>
  </div>
 </div>:show==='log'?<><p>{t('可用','Available')} {balance} g · {t('累计获得','Lifetime earned')} {Number(state.lifetime)} g</p><nav className="forest-tools" aria-label={t('账目筛选','Filter transactions')}>{(['all','income','expense'] as const).map((value,i)=><button key={value} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{[t('全部','All'),t('收入','Income'),t('支出','Expenses')][i]}</button>)}</nav>
 {entries.length===0&&<p>{filter==='income'?t('暂无收入记录','No income yet'):filter==='expense'?t('暂无支出记录','No expenses yet'):t('暂无账目记录','No transactions yet')}</p>}
 {entries.slice().reverse().map((entry,i)=><div className="legacy-forest-activity-row" key={i}><div><strong>{events[entry.kind]||t('成就','Achievement')+' '+entry.kind}</strong><time>{new Date(entry.time).toLocaleString()}</time></div><span>{entry.amount>0?'+':''}{entry.amount} g</span></div>)}</>:show==='achievements'?<>{earned&&achievements.map(([id,zh,en,metric,target,reward],index)=><div key={id} className="domain-achievement" data-achievement={id} data-earned={!!earned.earned[id]}><img src={image('rank-'+['bronze','silver','gold'][index%3])} alt={earned.earned[id]?t('已完成','Completed'):t('未完成','Incomplete')}/><div><strong>{t(zh,en)}</strong><small>{metric==='login'?t('真实连续签到','Consecutive real check-ins'):services.language.text(descriptions[index]) as string} · {Math.min(target/(metric==='seconds'?3600:1),Math.floor(earned.metrics[metric]/(metric==='seconds'?3600:1)))}/{metric==='seconds'?target/3600:target}</small></div><span>+{reward}g</span></div>)}</>:<ForestGuidance/>}
 </ForestDrawer>}
 {makeupDate&&<Dialog className="legacy-backup-dialog forest-makeup-dialog" appTile title={t('确认补签','Confirm makeup')} close={()=>setMakeupDate('')}>{dismiss=>
  <form onSubmit={event=>{event.preventDefault();if(!busy&&!blocked&&cards>0&&!makeupUnavailable)void confirmMakeup()}}>
   <p><time dateTime={makeupDate}>{new Intl.DateTimeFormat(services.language.locale,{dateStyle:'long'}).format(new Date(makeupDate+'T12:00:00'))}</time></p>
   {cards>0&&<>
    <p>{t('使用一张补签卡接续昨天的签到。','Use one makeup card to fill yesterday’s missed check-in.')}</p>
    <p role="status">{makeupUnavailable?t('该日期已无法补签。','That date can no longer be made up.'):
     t('剩余补签卡','Makeup cards available')+' · '+cards}</p>
   </>}
   <footer>
    <button type="button" disabled={busy} onClick={dismiss}>{text.cancel}</button>
    {cards>0&&<button type="submit" className="primary" disabled={busy||blocked||makeupUnavailable}>{t('使用补签卡','Use makeup card')}</button>}
   </footer>
   {cards===0&&<div className="legacy-forest-tip" role="status">{t('没有补签卡。','You have no makeup cards.')}</div>}
  </form>
 }</Dialog>}
 {menu==='settings'&&<Dialog appTile className="legacy-backup-dialog local-data-check forest-settings" title={settingsTitle} close={()=>setMenu(null)}>{dismiss=><>
  <div className="forest-settings-scroll">
   <div className="forest-settings-body" data-local-scroll tabIndex={0}>
    <label className="forest-scene-choice"><span>{t('底图阶段','Background stage')}</span>
     <SettingsSelect searchable={false} selectedMark fitDialog aria-label={t('底图阶段','Background stage')} value={forestStage} disabled={blocked} aria-disabled={busy||undefined} onChange={event=>{
      const mode=forestStageModes.find(value=>value===event.currentTarget.value);
      if(mode)void run(()=>services.settings.set('forestStage',mode));
     }}>
      {forestStageModes.map(mode=><option key={mode} value={mode}>{mode==='auto'?t('随等级变化','Follow level'):t('第 '+mode+' 阶段','Stage '+mode)}</option>)}
     </SettingsSelect>
    </label>
    <section aria-label={t('森林背景','Forest background')}>
     <h3>{t('森林背景','Forest background')}</h3>
     <div className="forest-scene-cards">
      {forestSceneIds.map(id=><button key={id} type="button" data-forest-scene-option={id} aria-pressed={id===forestScene}
       disabled={blocked} aria-disabled={busy||undefined} onClick={()=>{if(id!==forestScene)void run(()=>services.settings.set('forestScene',id))}}>
       <img src={sceneArt(id,1)} alt="" loading="lazy"/><span>{t(...sceneNames[id])}</span>
      </button>)}
     </div>
    </section>
    <ForestTreeGuide current={accountLevel} verifiedMaximum={hasRecordedMaximumTree(state,now)}/>
   </div>
  </div>
  <footer><button type="button" onClick={dismiss}>{text.close}</button></footer>
 </>}</Dialog>}
 {menu==='more'&&<Dialog appTile className="legacy-backup-dialog local-data-check forest-more" title={moreTitle} close={()=>setMenu(null)}>{dismiss=><>
  <div className="forest-more-items">
   {(['shop','log','achievements','help'] as const).map(panel=><button key={panel} type="button" onClick={()=>{setMenu(null);setShow(panel)}}>{panel==='achievements'?<img src={image('forest-badge')} alt=""/>:
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
     <path d={panel==='shop'?'M4 9h16l-2 12H6L4 9Zm4 0 4-6 4 6M3 9h18':
      panel==='log'?'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4':
      'M12 5v15M12 5C8 2 4 3 2 4v14c3-1 6-1 10 2 4-3 7-3 10-2V4c-2-1-6-2-10 1Z'}/>
    </svg>}{panels[panel]}</button>)}
  </div>
  <footer><button type="button" onClick={dismiss}>{text.close}</button></footer>
 </>}</Dialog>}
 </section>;
}
