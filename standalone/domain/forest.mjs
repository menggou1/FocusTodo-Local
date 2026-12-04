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
export const day = 86400000;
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
