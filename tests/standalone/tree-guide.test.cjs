const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

test('every forest level has its original distinct tree, size and balance threshold',async()=>{
    const {forestTrees,forestLevel}=await import('../../standalone/domain/forest.mjs');
    const widths=[15,22,22,22,34,34,34,41,41,50,66,84];
    const dimensions=[[310,348],[456,433],[456,567],[456,715],[706,853],[706,853],
        [706,853],[856,1032],[856,1106],[1050,1177],[1353,1379],[1767,1490]];
    const thresholds=[0,500,1000,1600,2400,3400,4900,7000,10100,15100,23100,36000];
    assert.deepEqual(forestTrees.map(entry=>entry.widthPercent),widths);
    assert.deepEqual(forestTrees.map(entry=>entry.threshold),thresholds);
    const hashes=new Set();
    for(const {level,asset,threshold,sourceWidth,sourceHeight} of forestTrees){
        assert.equal(forestLevel(threshold),level);
        if(level>0)assert.equal(forestLevel(threshold-1),level-1);
        assert.equal(asset,'tree-'+level);
        const bytes=fs.readFileSync(path.join(__dirname,'../../public/img',asset+'.png'));
        assert.deepEqual([sourceWidth,sourceHeight],dimensions[level]);
        assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[sourceWidth,sourceHeight]);
        hashes.add(crypto.createHash('sha256').update(bytes).digest('hex'));
    }
    assert.equal(hashes.size,12);
});

test('historical maximum requires a valid current-rule medal purchase event',async()=>{
    const {hasRecordedMaximumTree}=await import('../../standalone/domain/forest.mjs');
    const now=10000;
    const state={version:2,fields:{Sunlight:'36000'},lifetime:1e7,badges:4,log:[]};
    assert.equal(hasRecordedMaximumTree(state,now),false);
    for(const row of [{kind:'collect',amount:36000,time:100},
        {kind:'badge',amount:-329900,time:100},{kind:'badge',amount:-36000,time:now+1},
        {kind:'badge',amount:-36000,time:0},{kind:'badge',amount:-36000,time:'100'},null]){
        assert.equal(hasRecordedMaximumTree({...state,log:[row]},now),false);
    }
    const receipt={kind:'badge',amount:-36000,time:999};
    assert.equal(hasRecordedMaximumTree({...state,version:1,log:[receipt]},now),false);
    assert.equal(hasRecordedMaximumTree({...state,log:[receipt]},now),true);
});
