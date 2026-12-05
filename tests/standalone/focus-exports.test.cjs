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
