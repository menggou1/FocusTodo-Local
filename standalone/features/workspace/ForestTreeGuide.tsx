import {forestTrees} from '../../domain/forest.mjs';
import {useWorkspace} from './Context';
import {ForestTree} from './ForestTree';

export function ForestTreeGuide({current,verifiedMaximum}:{current:number;verifiedMaximum:boolean}) {
  const {services}=useWorkspace();
  const locale=services.language.locale,t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
  const format=new Intl.NumberFormat(locale);
  const title=t('树木图鉴','Tree guide');

  return <section aria-label={title} className="forest-tree-guide">
    <h3>{title}</h3>
    <ul className="forest-tree-guide-grid">
      {forestTrees.map(({level,threshold})=><li key={level} data-guide-level={level}
        aria-current={level===current?'true':undefined}>
        <span className="forest-tree-guide-tile"><ForestTree level={level} lazy/></span>
        <strong>LV.{level}</strong><span>{format.format(threshold)} g</span>
        <small>{level===current?t('当前等级','Current level'):verifiedMaximum&&level===forestTrees.length-1
          ?t('曾达到','Previously reached'):t('历史未知','History unknown')}</small>
      </li>)}
    </ul>
  </section>;
}
