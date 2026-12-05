import type {Ref} from 'react';
import {forestTrees} from '../../domain/forest.mjs';

const artwork=import.meta.glob<string>('../../../public/img/tree-*.png',{query:'?url',import:'default',eager:true});

export function ForestTree({level,scene=false,alt='',lazy=false,ref}:{level:number;scene?:boolean;alt?:string;lazy?:boolean;ref?:Ref<HTMLImageElement>}) {
  const tree=forestTrees[level];
  return <img ref={ref} className={'forest-tree-art'+(scene?' domain-tree':'')} data-tree-level={level}
    src={artwork['../../../public/img/'+tree.asset+'.png']} alt={alt} draggable={false}
    width={tree.sourceWidth} height={tree.sourceHeight} loading={lazy?'lazy':undefined} style={{width:tree.widthPercent+'%'}}/>;
}
