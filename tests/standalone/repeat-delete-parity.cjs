const {assert,metrics}=require('./ui-restore-helpers.cjs');

const oldSelectors={
    root:'[class*=MultiActionsDialog-root]',
    title:'[class*=MultiActionsDialog-title]',
    icon:'[class*=MultiActionsDialog-icon] img',
    detail:'[class*=MultiActionsDialog-detail]',
    current:'[class*=MultiActionsDialog-action-]:has(+ [class*=MultiActionsDialog-action-])',
    following:'[class*=MultiActionsDialog-action-] + [class*=MultiActionsDialog-action-]',
    cancel:'[class*=MultiActionsDialog-cancel]',
};
const root='.legacy-task-delete.repeat';
const currentSelectors={
    root,
    title:root+' strong',
    icon:root+' .legacy-delete-content img',
    detail:root+' .task-delete-repeat-detail',
    current:root+' footer button:first-child',
    following:root+' footer button:nth-child(2)',
    cancel:root+' footer button:last-child',
    notice:root+' .task-delete-repeat-trash',
};
const near=(actual,expected,label)=>assert(Math.abs(actual-expected)<=1,label+': '+actual+' / '+expected);
const exact=(actual,expected,fields,label)=>fields.forEach(field=>assert.equal(actual[field],expected[field],label+' '+field));
const normalize=text=>text.trim().replace(/\s+/g,' ');

async function seedRepeatDialog(page,id) {
    await page.evaluate(async id=>{
        const db=await FocusLocalData.open();
        await FocusLocalData.transaction(db,['Task','Pomodoro'],'readwrite',tx=>{
            const tasks=tx.objectStore('Task'),query=tasks.get('reports-task-4');
            query.onsuccess=()=>tasks.put({...query.result,rCycle:1,rId:id});
            tx.objectStore('Pomodoro').delete('reports-record-4');
        });
    },id);
}

async function clickRepeatDelete(page,locale) {
    // The menu is visible before its entry transform finishes. Wait for
    // the open state and real transition so the pointer targets the final row.
    const menu=page.locator('.legacy-context-menu.is-open');
    await menu.evaluate(async element=>{
        element.getBoundingClientRect();
        await Promise.all(element.getAnimations().map(animation=>animation.finished));
    });
    await menu.getByRole('menuitem',{name:locale.startsWith('zh')?'删除任务':'Delete Task',exact:true}).click();
}

async function repeatDeleteParity(pair,locale) {
    const notice=pair.new.locator(currentSelectors.notice);
    await notice.waitFor();
    assert.equal(await pair.new.locator('.task-delete-legacy-warning').count(),0);
    const expected=await metrics(pair.old,oldSelectors);
    const actual=await metrics(pair.new,currentSelectors);
    const wording=locale.startsWith('zh')
        ? '此任务及当前子任务将移入回收站，可以从回收站恢复。'
        : 'This task and its current subtasks will move to Trash. You can restore them there.';
    assert.equal(await notice.innerText(),wording);
    for(const name of ['current','following','cancel']){
        assert.equal(normalize(await pair.new.locator(currentSelectors[name]).innerText()),
            normalize(await pair.old.locator(oldSelectors[name]).innerText()),name+' label');
    }
    assert.equal(normalize(await pair.new.locator(currentSelectors.detail).innerText()),
        normalize(await pair.old.locator(oldSelectors.detail).innerText()));
    const {width,height}=pair.new.viewportSize();
    for(const [name,box] of Object.entries(actual)){
        assert(box,name+' is rendered');
        assert(box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height,name+' fits the viewport');
    }
    const lines=await notice.evaluate(el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        const box=el.getBoundingClientRect(),textRects=[...range.getClientRects()];
        return { count:new Set(textRects.map(rect=>rect.top)).size,
            contained:textRects.every(rect=>rect.left>=box.left-1&&rect.right<=box.right+1&&rect.top>=box.top-1&&rect.bottom<=box.bottom+1) };
    });
    assert(lines.count>=1&&lines.contained,'notice fully fits its wrapped text');
    const extra=actual.notice.height;
    near(extra,lines.count*parseFloat(actual.notice.lineHeight),'notice block height');
    exact(actual.notice,actual.detail,['font','fontSize','lineHeight','color'],'notice typography');
    assert.equal(actual.notice.fontSize,'12px');
    near(actual.notice.x,expected.detail.x,'notice column x');
    near(actual.notice.width,expected.detail.width,'notice column width');
    near(actual.notice.y-actual.root.y,expected.detail.y-expected.root.y,'notice starts at the original prompt position');
    near(actual.detail.y,actual.notice.y+extra,'original prompt immediately follows the notice');
    near(actual.detail.x,expected.detail.x,'original prompt column x');
    near(actual.detail.width,expected.detail.width,'original prompt column width');

    const compareShell=(page,added)=>{
        near(page.root.x,expected.root.x,'dialog x');
        near(page.root.width,expected.root.width,'dialog width');
        near(page.root.height,expected.root.height+added,'dialog height');
        near(page.root.y,expected.root.y-added/2,'centered dialog y');
        exact(page.root,expected.root,['font','background','borderRadius','color','padding'],'dialog');
        for(const name of ['title','icon','current','following','cancel']){
            const beforePrompt=name==='title'||name==='icon',base=expected[name],result=page[name];
            near(result.x,base.x,name+' x');
            near(result.y-page.root.y,base.y-expected.root.y+(beforePrompt?0:added),name+' relative y');
            near(result.height,base.height,name+' height');
            if(name!=='title')near(result.width,base.width,name+' width');
            if(name!=='icon')exact(result,base,['font','color','background','borderRadius'],name);
        }
    };
    compareShell(actual,extra);
    // Control: remove only the additional notice from layout in the test.
    // Actual UI geometry and copy above are checked with the notice present.
    await notice.evaluate(el=>{el.style.display='none'});
    let withoutWarning;
    try {
        withoutWarning=await metrics(pair.new,currentSelectors);
        assert.equal(withoutWarning.notice,null);
        compareShell(withoutWarning,0);
        near(withoutWarning.detail.height,actual.detail.height,'original prompt height');
    } finally {await notice.evaluate(el=>el.style.removeProperty('display'))}
    assert(await notice.isVisible());
    return {label:'repeating task deletion',actual,expected,withoutWarning,noticeLines:lines.count};
}

module.exports={seedRepeatDialog,clickRepeatDelete,repeatDeleteParity};
