import {useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {forestTrees} from '../../domain/forest.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {ForestTree} from './ForestTree';

export function ForestTreeGuide({initial,current,verifiedMaximum,close}:{
  initial:number|null;current:number;verifiedMaximum:boolean;close:()=>void;
}) {
  const {services,text}=useWorkspace();
  const locale=services.language.locale,t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const [selected,setSelected]=useState(initial),[enlarged,setEnlarged]=useState(false);
  const last=forestTrees.length-1;
  const currentLabel=t('当前等级','Current level'),title=t('树木图鉴','Tree guide');
  const scroller=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null);
  const gridPosition=useRef<number|null>(null),returnLevel=useRef<number|null>(initial);
  const number=new Intl.NumberFormat(locale);
  const tree=selected===null?null:forestTrees[selected];
  const detail=tree!==null;
  const history=(level:number)=>level===last&&verifiedMaximum;
  const threshold=(level:number)=>number.format(forestTrees[level].threshold)+' g';

  useLayoutEffect(()=>{
    const region=scroller.current;
    if(detail) {
      if(region)region.scrollTop=0;
      if(gridPosition.current!==null)heading.current?.focus({preventScroll:true});
    } else if(region&&returnLevel.current!==null) {
      const button=region.querySelector<HTMLButtonElement>('[data-guide-level="'+returnLevel.current+'"]');
      if(gridPosition.current!==null)region.scrollTop=gridPosition.current;
      button?.focus();
    }
  },[detail]);

  function openLevel(level:number) {
    gridPosition.current=scroller.current?.scrollTop??0;
    returnLevel.current=level;
    setSelected(level);
  }
  function back() {
    setEnlarged(false);
    setSelected(null);
  }
  const itemState=(level:number)=>level===current?currentLabel:history(level)
    ? t('曾达到','Previously reached') : t('历史未知','History unknown');

  return <Dialog className="legacy-backup-dialog local-data-check forest-tree-guide" title={title} close={close}>
    {dismiss=><>
      <div className="forest-tree-guide-scroll" ref={scroller}>
        {tree===null||selected===null?<>
          <p>{currentLabel} · <strong>LV.{current}</strong></p>
          <ul className="forest-tree-guide-grid" aria-label={t('全部树木等级','All tree levels')}>
            {forestTrees.map(({level})=><li key={level}>
              <button type="button" onClick={()=>openLevel(level)} data-guide-level={level}
                aria-current={level===current?'true':undefined}>
                <span className="forest-tree-guide-tile"><ForestTree level={level} lazy/></span>
                <strong>LV.{level}</strong><span>{threshold(level)}</span><small>{itemState(level)}</small>
              </button>
            </li>)}
          </ul>
        </>:<>
          <div className="forest-tree-guide-detail-head">
            <h3 tabIndex={-1} ref={heading} aria-live="polite">LV.{selected}</h3>
            <span>{itemState(selected)}</span>
          </div>
          <p>{t('等级门槛','Level threshold')} · <strong>{threshold(selected)}</strong></p>
          {history(selected)?<p>{t('已有该最高等级的奖章购买记录。','A medal purchase records reaching the maximum level.')}</p>:
            selected===current&&<p>{t('过往到达记录未知。','Past attainment is unknown.')}</p>}
          <div className="forest-tree-guide-controls">
            <button type="button" aria-disabled={selected===0} onClick={()=>{if(selected>0)setSelected(selected-1)}}>
              {t('上一级','Previous level')}
            </button>
            <button type="button" aria-pressed={enlarged} onClick={()=>setEnlarged(!enlarged)}>
              {enlarged?t('还原预览','Reset preview size'):t('放大预览','Enlarge preview')}
            </button>
            <button type="button" aria-disabled={selected===last} onClick={()=>{if(selected<last)setSelected(selected+1)}}>
              {t('下一级','Next level')}
            </button>
          </div>
          <div className="forest-tree-guide-stage" data-enlarged={enlarged||undefined}
            style={{'--tree-preview-zoom':Math.min(
              94/tree.widthPercent,
              80*447/380*tree.sourceWidth/(tree.widthPercent*tree.sourceHeight)
            )} as CSSProperties}>
            <ForestTree level={selected} alt={t('原始树木 LV.','Original tree LV.')+selected}/>
          </div>
        </>}
      </div>
      <footer>
        {detail&&<button type="button" onClick={back}>{t('返回图鉴','Back to guide')}</button>}
        <button type="button" onClick={dismiss}>{text.close}</button>
      </footer>
    </>}
  </Dialog>;
}
