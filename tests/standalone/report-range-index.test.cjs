const {test}=require('node:test');
const assert=require('node:assert/strict');

test('snapshot range index preserves legacy aggregation and record order across boundaries',async()=>{
    const {aggregateRecords,createSnapshotReporter}=await import('../../standalone/domain/reports.mjs');
    const start=Date.parse('2026-11-01T00:00:00-04:00'),end=Date.parse('2026-11-02T00:00:00-05:00');
    const row=(taskId,endDate,interval,pomodoroInterval=1500)=>({taskId,endDate,interval,pomodoroInterval,state:0});
    const records=Array.from({length:2400},(_,i)=>row('far',start+86400000*(2-(i%90)),1200));
    records.splice(1,0,row('first',end+6000,60),row('second',start+1000,0.35),
        row('first',start+5500,1.23),row('second',start,60),row('third',end+28800000,28801),
        row('third',end+28800000-1,28800),{...row('unknown',start+3000,120),pomodoroInterval:undefined},
        {...row('deleted',start+3200,60),state:-1},{...row('invalid',NaN,60)});
    const tasks=[{id:'first',projectId:'B'},{id:'second',projectId:'A'},{id:'third',projectId:'B'}];
    const indexed=createSnapshotReporter(records,tasks);
    for(const [from,to] of [[start,end],[start,start+10000],[end,end+10000],[0,end],[end+1e10,end+2e10],
        [start-60*86400000,end+86400000],[start+700,end-700]]){
        const actual=indexed(from,to),expected=aggregateRecords(records,from,to,tasks);
        assert.deepEqual(actual,expected);
        assert.deepEqual(Object.keys(actual.byTask),Object.keys(expected.byTask));
        assert.deepEqual(Object.keys(actual.byProject),Object.keys(expected.byProject));
    }
    assert.throws(()=>indexed(start,start),/Invalid report range/);
    const moved=tasks.map(task=>task.id==='first'?{...task,projectId:'moved'}:task);
    const newRecords=records.map(record=>record.taskId==='second'?{...record,state:-1}:record);
    const refreshed=createSnapshotReporter(newRecords,moved)(start,end);
    assert.deepEqual(refreshed,aggregateRecords(newRecords,start,end,moved));
    assert('moved' in refreshed.byProject);
    assert.equal(Object.hasOwn(refreshed.byTask,'second'),false);
});

test('a repeated narrow range does not read unrelated row timestamps again',async()=>{
    const {createSnapshotReporter}=await import('../../standalone/domain/reports.mjs');
    let timestampReads=0;
    const records=Array.from({length:2048},(_,i)=>({get endDate(){timestampReads++;return (i+1)*86400000;},
        interval:60,pomodoroInterval:60,state:0}));
    const report=createSnapshotReporter(records,[]);
    assert.equal(report(86400000-60000,86400000).time,60);
    timestampReads=0;
    assert.equal(report(86400000*1000-60000,86400000*1000).time,60);
    assert(timestampReads>0&&timestampReads<8);
});
