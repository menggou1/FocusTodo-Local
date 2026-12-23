export const forestSceneIds = Object.freeze(['meadow','creek-dusk','wind-carved-yardang','rainforest-valley','misty-cliffs','snowy-foothills']);
export const defaultForestScene = forestSceneIds[0];
export const forestStageModes = Object.freeze(['auto', '1', '2', '3', '4']);
export function forestBackgroundStage(level, mode) {
    return mode !== 'auto' && forestStageModes.includes(mode) ? Number(mode) : Math.floor(level / 3) + 1;
}
export const forestRules = Object.freeze({
    levels: Object.freeze([0,500,1000,1600,2400,3400,4900,7000,10100,15100,23100,36000]),
    singleLimit:480, pendingLimit:1440, makeupPrice:30, loginBase:3, loginBonusCap:7,
});
// Original PNG pixel dimensions and the scene-width percentages used by the forest.
const treeArtwork = [
    [310,348,15], [456,433,22], [456,567,22], [456,715,22], [706,853,34], [706,853,34],
    [706,853,34], [856,1032,41], [856,1106,41], [1050,1177,50], [1353,1379,66], [1767,1490,84],
];
export const forestTrees = Object.freeze(forestRules.levels.map((threshold,level)=>{
    const [sourceWidth,sourceHeight,widthPercent]=treeArtwork[level];
    return Object.freeze({level,threshold,asset:'tree-'+level,sourceWidth,sourceHeight,widthPercent});
}));

export function hasRecordedMaximumTree(state, now) {
    const price = forestRules.levels.at(-1);
    // Only the max-level purchase has a recorded balance precondition. Older
    // badge totals, current balance and earnings do not establish past levels.
    return state?.version===2 && Array.isArray(state.log) && state.log.some(entry=>
        entry?.kind==='badge' && entry.amount===-price && Number.isFinite(entry.time) &&
        entry.time>0 && entry.time<=now);
}

export const day = 86400000;
export function rewardMaturity(item) { return item.date + day; }
export function isCollectibleReward(item, now) { return rewardMaturity(item) <= now; }
export function localDay(time, offset=0) {
    const date=new Date(time);
    date.setDate(date.getDate()+offset);
    return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
export function streak(dates, end) {
    let length=0;
    for(let date=end;dates.has(date);date=localDay(new Date(date+'T12:00:00'),-1))length++;
    return length;
}
export function forestLevel(balance) {
    return forestRules.levels.filter(floor=>floor<=balance).length-1;
}
export function flightDuration(distance, grams) {
    return Math.min(1500,Math.max(350,350+distance*1.5+Math.sqrt(grams)*18));
}
