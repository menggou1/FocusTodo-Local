import { invariant } from './errors.mjs';
import { achievementCatalog, achievementMetrics } from '../domain/achievements.mjs';
import { forestRules as rules, day, localDay, streak, isCollectibleReward } from '../domain/forest.mjs';
import { readLegacyJson } from './legacy-json-keys.mjs';
import { isRecycledFocus } from '../domain/focus-trash.mjs';
export const forestStorageKey='FocusTodo.forestState';
export const forestLedgerId='forest-ledger';
export const forestLegacyFields=Object.freeze(['Sunlight','LaunchReward','DailyTaskReward','PomodoroReward','TaskReward']);
const key=forestStorageKey,fields=forestLegacyFields;
export function forestFromSettings(settings){
    if(Object.hasOwn(settings,key))return settings[key];
    return JSON.stringify({version:1,fields:Object.fromEntries(fields.map(field=>[field,settings[field]??(field==='Sunlight'?'0':'[]')])),day:'',awarded:0});
}
function balance(value){
    invariant(typeof value==='string'&&value.trim()&&Number.isSafeInteger(Number(value))&&Number(value)>=0,'Invalid sunlight balance');
    return Number(value);
}
const rows=state=>JSON.parse(state||'[]');
export function readForestState(raw,strict=false){
    invariant(typeof raw==='string','Forest ledger unavailable');
    const state=strict?readLegacyJson(raw,{strict:true}).data:JSON.parse(raw);
    invariant([1,2].includes(state.version)&&state.fields&&Number.isFinite(state.awarded)&&state.awarded>=0,'Invalid forest state');
    balance(state.fields.Sunlight);
    return state;
}
export function reconcileForest(state,time,records){
    const migrating=state.version===1;
    const validLegacyDate=date=>Number.isFinite(date)&&date<=time&&time-date<2*day;
    if(migrating){
        const total=balance(state.fields.Sunlight);
        Object.assign(state,{version:2,baseline:time,lifetime:total,badges:Math.floor(total/329900),focus:{},pending:[],calendar:{},log:[]});
        state.fields.Sunlight=String(total%329900);
        const taskClaims=new Set(rows(state.fields.TaskReward).map(row=>row.id));
        for(const row of records.Task)if(row.state!==-1&&row.isFinished&&validLegacyDate(row.finishedDate)&&!taskClaims.has(row.id))
            state.pending.push({itemType:1,id:row.id,date:row.finishedDate,powerValue:5});
        for(const row of rows(state.fields.LaunchReward)){
            if(!Number.isFinite(row.date)||row.date>time)continue;
            state.calendar[localDay(row.date)]='legacy';
            if(!validLegacyDate(row.date))continue;
            if(!row.isGotDailyLoginReward)state.pending.push({itemType:2,id:'',date:row.date,powerValue:30});
            if(!row.isGotContinueLoginReward)state.pending.push({itemType:3,id:'',date:row.date,powerValue:6*Math.min(row.count,80)});
        }
    }
    const claimed=migrating?new Set(rows(state.fields.PomodoroReward).map(row=>row.id)):new Set();
    let room=rules.pendingLimit-state.pending.reduce((n,r)=>n+(r.itemType===0?r.powerValue:0),0);
    for(const row of records.Pomodoro.sort((a,b)=>a.endDate-b.endDate||(a.id<b.id?-1:a.id>b.id?1:0))){
        const id='id:'+row.id;
        if(row.emergencyHistory===true||Object.hasOwn(state.focus,id)||row.state===-1||!(row.interval>0)||!Number.isFinite(row.endDate))continue;
        if(!migrating&&row.endDate>time)continue;
        const excluded=migrating&&!validLegacyDate(row.endDate);
        const grams=excluded||claimed.has(row.id)?0:Math.min(room,rules.singleLimit,Math.max(1,Math.floor(row.interval/60)));
        state.focus[id]=grams;
        room-=grams;
        if(grams)state.pending.push({itemType:0,id:row.id,date:row.endDate,powerValue:grams});
    }
}
export function pauseFocusReward(state,row){
    const key='id:'+row.id,pending=state.pending.filter(item=>item.itemType===0&&item.id===row.id);
    invariant(pending.length<=1,'Ambiguous focus reward','trash-unavailable');
    if(pending.length){
        const item=pending[0];
        invariant(state.focus[key]===item.powerValue&&!Object.hasOwn(state.focusPaid||{},key),'Invalid pending focus reward','trash-unavailable');
        state.pending=state.pending.filter(entry=>entry!==item);
        return {kind:'paused',date:item.date,powerValue:item.powerValue};
    }
    if(Object.hasOwn(state.focusPaid||{},key))return {kind:'paid'};
    if(Object.hasOwn(state.focus,key)&&state.focus[key]===0)return {kind:'excluded'};
    // A historical or as-yet-unallocated source has no provable unpaid
    // allocation. Preserve the deduplication identity without inventing one.
    if(!Object.hasOwn(state.focus,key))state.focus[key]=0;
    return {kind:'unknown'};
}

export function migrateRecycledFocus(raw,records,time){
    const older=records.Pomodoro.filter(row=>isRecycledFocus(row)&&row.focusTrash.version===1&&row.emergencyHistory!==true);
    if(!older.length)return {raw,changed:[],records:records.Pomodoro};
    const state=readForestState(raw,true);
    if(state.version===1)reconcileForest(state,time,{Task:records.Task,Pomodoro:[...records.Pomodoro]});
    const changed=older.map(row=>({...row,focusTrash:{...row.focusTrash,version:3,entitlement:pauseFocusReward(state,row)}}));
    const byId=new Map(changed.map(row=>[row.id,row]));
    return {raw:JSON.stringify(state),changed,records:records.Pomodoro.map(row=>byId.get(row.id)??row)};
}
export function createForestService({ data, now }) {
    const observers=new Set();
    const read=()=>readForestState(data.getForestSnapshot());
    function post(state,kind,amount,time){
        const next=balance(state.fields.Sunlight)+amount;
        invariant(Number.isSafeInteger(next)&&next>=0&&Number.isSafeInteger(state.lifetime+Math.max(amount,0)),'Invalid sunlight balance');
        state.fields.Sunlight=String(next);
        state.lifetime+=Math.max(amount,0);
        state.log.push({kind,amount,time});
    }
    function changeLedger(action,withRecords=false){
        return data.mutateForestLedger(withRecords,(raw,records)=>{
            const state=readForestState(raw,true),before=JSON.stringify(state);
            const value=action(state,now(),records);
            const after=JSON.stringify(state);
            return {raw:after===before?raw:after,value};
        });
    }
    function update(action){
        return changeLedger((state,time,records)=>{
            reconcileForest(state,time,records);
            return action(state,time,records);
        },true);
    }
    function checkin(state,time){
        const today=localDay(time);
        if(state.calendar[today])return;
        state.calendar[today]='real';
        const count=streak(new Set(Object.keys(state.calendar)),today);
        post(state,'login',rules.loginBase+Math.min(count,rules.loginBonusCap),time);
    }
    function collectAll(items){
        return update((state,time)=>{
            const keys=new Set(items.map(item=>JSON.stringify([item.itemType,item.id,item.date])));
            let amount=0;
            state.pending=state.pending.filter(item=>{
                if(!isCollectibleReward(item,time)||!keys.has(JSON.stringify([item.itemType,item.id,item.date])))return true;
                if(item.itemType===0){
                    state.focusPaid??={};
                    const id='id:'+item.id;
                    invariant(!Object.hasOwn(state.focusPaid,id),'Focus reward has already been paid');
                    state.focusPaid[id]=item.powerValue;
                }
                amount+=item.powerValue;
                return false;
            });
            if(amount)post(state,'collect',amount,time);
            return {collected:amount>0,amount,totalPoints:Number(state.fields.Sunlight)};
        });
    }
    return Object.freeze({
        read, dailyLaunch:()=>update(checkin),
        rewards:()=>update(state=>state.pending),
        get(field){invariant(fields.includes(field),'Invalid forest field');const value=read().fields[field];return field==='Sunlight'?Number(value)||0:value||'[]'},
        set:(field,value)=>update(state=>{invariant(fields.includes(field)&&field!=='Sunlight','Invalid forest field');state.fields[field]=String(value)}),
        collectAll,collect:item=>collectAll([item]),
        getSnapshot:data.getForestSnapshot,
        subscribe(listener){observers.add(listener);return()=>observers.delete(listener)},
        notifyChanged(){for(const listener of observers)listener()},
        purchase:kind=>update((state,time)=>{
            invariant(kind==='badge','Invalid purchase');
            const price=rules.levels.at(-1);
            if(Number(state.fields.Sunlight)<price)return false;
            post(state,'badge',-price,time);
            state.badges++;
            return true;
        }),
        buyMakeupCard:()=>changeLedger((state,time)=>{
            const count=state.makeupCards===undefined?0:state.makeupCards;
            if(state.version!==2||Number(state.fields.Sunlight)<rules.makeupPrice)return false;
            invariant(Number.isSafeInteger(count)&&count>=0&&Number.isSafeInteger(count+1),'Invalid makeup card inventory');
            post(state,'makeup',-rules.makeupPrice,time);
            state.makeupCards=count+1;
            return true;
        }),
        redeemMakeup:date=>changeLedger((state,time)=>{
            if(state.version!==2||date!==localDay(time,-1)||Object.hasOwn(state.calendar,date))return 'unavailable';
            const count=state.makeupCards===undefined?0:state.makeupCards;
            invariant(Number.isSafeInteger(count)&&count>=0,'Invalid makeup card inventory');
            if(count===0)return 'no-card';
            state.makeupCards=count-1;
            state.calendar[date]='makeup';
            return 'redeemed';
        }),
        syncAchievements:()=>update((state,time,records)=>{
            const metrics=achievementMetrics(records),earned=state.achievements||{};
            const real=new Set(Object.keys(state.calendar).filter(date=>state.calendar[date]==='real'));
            metrics.login=0;
            for(const date of real)if(!real.has(localDay(new Date(date+'T12:00:00'),1)))metrics.login=Math.max(metrics.login,streak(real,date));
            const unlocked=[];let reward=0;
            for(const a of achievementCatalog)if(!Object.hasOwn(earned,a.id)&&metrics[a.metric]>=a.target){
                earned[a.id]=time;unlocked.push(a.id);reward+=a.reward;post(state,a.id,a.reward,time);
            }
            state.achievements=earned;
            return {metrics,earned,reward,unlocked};
        }),
    });
}
