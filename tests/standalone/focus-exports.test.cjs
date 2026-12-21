const assert=require('node:assert/strict');
const {test}=require('node:test');
process.env.TZ='America/New_York';
const start=(first,last)=>({mode:'custom',year:'',month:1,first,last});
const row=(id,taskId,when,interval,pomodoroInterval=1800,state=0)=>({id,taskId,endDate:Date.parse(when),interval,pomodoroInterval,state});

test('local ranges include the last calendar date and follow daylight changes',async()=>{
    const {focusExportRange}=await import('../../standalone/domain/focus-exports.mjs');
    const spring=focusExportRange(start('2026-03-08','2026-03-08'));
    const fall=focusExportRange(start('2026-11-01','2026-11-01'));
    assert.equal(spring.end-spring.start,23*3600000);
    assert.equal(fall.end-fall.start,25*3600000);
    assert.equal(focusExportRange(start('2026-02-30','2026-03-02')),null);
    assert.equal(focusExportRange(start('2026-03-02','2026-03-01')),null);
    const leap=focusExportRange({mode:'month',year:'2024',month:2,first:'',last:''});
    assert.equal(leap.end-leap.start,29*86400000);
});

test('daily output adds up to the report overlap and capped Pomodoro equivalents',async()=>{
    const {focusExportRange,focusExportStats}=await import('../../standalone/domain/focus-exports.mjs');
    const {aggregateRecords}=await import('../../standalone/domain/reports.mjs');
    const range=focusExportRange(start('2026-03-07','2026-03-08'));
    const records=[
        row('cross','task','2026-03-08T00:20:00-05:00',2400),
        row('spring','task','2026-03-08T03:30:00-04:00',3600),
        row('edge','task','2026-03-09T00:20:00-04:00',1200),
        row('deleted','task','2026-03-08T05:00:00-04:00',500,1800,-1),
        row('other','other','2026-03-08T05:30:00-04:00',500),
    ];
    const tasks=[
        {id:'task',projectId:'chosen',isFinished:true,finishedDate:Date.parse('2026-03-08T05:00:00-04:00')},
        {id:'other',projectId:'other'},
        {id:'tombstone',projectId:'chosen',isFinished:true,state:-1,finishedDate:Date.parse('2026-03-08T05:00:00-04:00')},
    ];
    const selected=focusExportStats(records,tasks,range,'chosen');
    const old=aggregateRecords(records.filter(item=>item.taskId==='task'),range.start,range.end,tasks);
    assert.equal(selected.seconds,old.time);
    assert.equal(selected.equivalents,old.count);
    assert.equal(selected.days.reduce((n,day)=>n+day.seconds,0),selected.seconds);
    assert(Math.abs(selected.days.reduce((n,day)=>n+day.equivalents,0)-selected.equivalents)<1e-9);
    assert.equal(selected.completed,1);
    assert.deepEqual(selected.days.map(day=>day.seconds),[1200,4800]);
    const unknown=focusExportStats([row('old','task','2026-03-08T08:00:00-04:00',60,0)],tasks,range);
    assert.equal(unknown.unknownEquivalents,true);
    assert.equal(unknown.seconds,60);
});

test('CSV does not interpret formula-like labels and escapes embedded quotes and line breaks',async()=>{
    const {focusExportRange,focusExportStats,focusStatsCsv}=await import('../../standalone/domain/focus-exports.mjs');
    const range=focusExportRange(start('2026-03-08','2026-03-08'));
    const stats=focusExportStats([row('x','task','2026-03-08T08:00:00-04:00',60,1)],[],range);
    for(const hostile of ['=1+2',' +1','\rfoo','\t@run','　＝1','\u200b-HYPERLINK']){
        assert(focusStatsCsv(stats,'America/New_York',hostile).includes('"\''+hostile+'"'));
    }
    const csv=focusStatsCsv(stats,'America/New_York','清单, "quoted"\nnext');
    assert(csv.startsWith('\ufeff'));
    assert(csv.includes('"清单, ""quoted""\nnext"'));
    assert.equal(focusStatsCsv(focusExportStats([],[],range),'UTC','All').split('\r\n').length,2);
});

test('JSON selects whole V1 rows with positive local overlap and current list attribution',async()=>{
    const {focusExportRange,focusExportRecords,focusExportStats}=await import('../../standalone/domain/focus-exports.mjs');
    const {createBackupCodec}=await import('../../standalone/services/backup-codec.mjs');
    const range=focusExportRange(start('2026-03-08','2026-03-08'));
    const records=[
        row('end-start','a','2026-03-08T00:00:00-05:00',1200),
        {...row('left','a','2026-03-08T00:10:00-05:00',1200),
            projectId:'other',name:'原始\n记录',sync:0,isManual:false,subtaskId:'',creationDate:1234},
        row('right','a','2026-03-09T00:10:00-04:00',1200),
        row('start-end','a','2026-03-09T00:20:00-04:00',1200),
        row('deleted','a','2026-03-08T06:00:00-04:00',60,1800,-1),
        row('other','b','2026-03-08T06:00:00-04:00',60),
        row('unassigned','','2026-03-08T06:00:00-04:00',60),
    ];
    const tasks=[{id:'a',projectId:'chosen'},{id:'b',projectId:'other'}];
    const selected=focusExportRecords(records,tasks,range,'chosen');
    assert.deepEqual(selected,[records[1],records[2]]);
    assert.equal(selected[0],records[1]);
    assert.equal(focusExportStats(records,tasks,range,'chosen').seconds,1200);
    assert.equal(selected.reduce((seconds,item)=>seconds+item.interval,0),2400);
    assert.deepEqual(focusExportRecords(records,tasks,range),[records[1],records[2],records[5],records[6]]);
    assert.deepEqual(focusExportRecords(records,tasks,range,'empty'),[]);
    const v1=await createBackupCodec().encode({
        meta:{app:'FocusTodo',exportVersion:1,dbVersion:2},localStorage:{},indexedDB:{Pomodoro:records},
    },{format:'json'});
    const reference=JSON.parse(Buffer.from(v1.bytes).toString('utf8')).indexedDB.Pomodoro;
    assert.equal(JSON.stringify(selected),JSON.stringify(reference.filter(item=>['left','right'].includes(item.id))));
});


test('long export resolves a calendar boundary once per distinct local date, not per record or completion',async()=>{
    const {focusExportRange,focusExportStats,focusStatsCsv}=await import('../../standalone/domain/focus-exports.mjs');
    const range=focusExportRange(start('2026-03-07','2026-03-09'));
    const records=[];
    // Alternate dates to exercise the date cache rather than merely adjacent rows.
    for(let i=0;i<3000;i++)records.push(row('p'+i,'task', ['2026-03-07T12:00:00-05:00','2026-03-08T12:00:00-04:00','2026-03-09T12:00:00-04:00'][i%3],60,120));
    const tasks=Array.from({length:30},(_,i)=>({id:'t'+i,projectId:'chosen',state:0,isFinished:true,finishedDate:records[i].endDate}));
    const native=Date.prototype.setHours;let calls=0;
    Date.prototype.setHours=function(...args){calls++;return native.apply(this,args)};
    let result;
    try{result=focusExportStats(records,tasks,range)}finally{Date.prototype.setHours=native}
    assert.equal(calls,3);assert.equal(result.seconds,180000);assert.equal(result.equivalents,1500);assert.equal(result.completed,30);
    assert.deepEqual(result.days.map(({seconds,equivalents,completed})=>({seconds,equivalents,completed})),Array.from({length:3},()=>({seconds:60000,equivalents:500,completed:10})));
    assert.equal(result.days[1].end-result.days[1].start,23*3600000);
    assert.equal(focusStatsCsv(result,'America/New_York','All').trim().split('\r\n').length,4);
});

test('midnight DST offset change preserves the original start-keyed export buckets even when legacy day boundaries overlap',async()=>{
    const {focusExportRange,focusExportStats}=await import('../../standalone/domain/focus-exports.mjs');
    const zone=process.env.TZ;process.env.TZ='America/Sao_Paulo';
    try{
        const range=focusExportRange(start('2018-11-03','2018-11-05'));
        const rows=[row('cross','task','2018-11-05T00:30:00-02:00',3600),row('next','task','2018-11-05T00:45:00-02:00',1800)];
        // Exact result of parent 4e1ba46; do not change the established boundary
        // allocation contract while optimizing date lookup.
        assert.deepEqual(focusExportStats(rows,[],range),{seconds:5400,equivalents:2,unknownEquivalents:false,completed:0,days:[
            {start:1541300400000,end:1541386800000,seconds:3600,equivalents:1,unknownEquivalents:false,completed:0},
            {start:1541383200000,end:1541469600000,seconds:1800,equivalents:1,unknownEquivalents:false,completed:0}
        ]});
    }finally{process.env.TZ=zone}
});
