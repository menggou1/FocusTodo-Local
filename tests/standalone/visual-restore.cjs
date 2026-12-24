const {forestUI}=require('./forest-ui.cjs');
/* Compare the fixed 1.9.4 archive with the current isolated build. */
const {paired,copyFixture,metrics,assert,fs,path,root}=require('./ui-restore-helpers.cjs');
const {execFileSync}=require('node:child_process');
const output=path.resolve(process.env.FOCUS_ACCEPTANCE_DIR||'dist/acceptance/ui-restore');
const cases=[],diagnostic=process.argv.includes('--diagnostic');
// Product review E28, approved 2026-12-24. Match the complete observed
// property/value pair in the four original locale/theme combinations.
function approvedDifference(key,difference){
 const match=/^(zh-CN|en)-(light|dark)-(picker-repeat|notifications|forest)$/.exec(key);
 if(!match)return false;
 const expected=match[3]==='picker-repeat'?{name:'popup',property:'y',old:396,new:377}:
  match[3]==='notifications'?{name:'popover',property:'color',old:'rgb(51, 51, 51)',new:match[2]==='dark'?'rgb(232, 232, 235)':'rgb(82, 82, 82)'}:
   {name:'scene',property:'background',old:'rgba(0, 0, 0, 0)',new:'rgb(181, 218, 250)'};
 return Object.entries(expected).every(([field,value])=>difference[field]===value);
}
const commonOld={header:'[class*=HomeHeader-root]',sidebar:'[class*=ProjectRegion-root]',search:'[class*=SearchItem-searchContainer]',summary:'[class*=StatisticsRegion-root]',task:'[class*=TaskItem-table]',details:'[class*=TaskDetailRegion-content]'};
// The React wrappers own spacing/scrolling; compare the visible surfaces with
// the corresponding legacy content containers and keep the same thresholds.
const commonNew={header:'.workspace-header',sidebar:'.workspace-sidebar',search:'.workspace-search-box',summary:'.workspace-summary',task:'.workspace-task',details:'.workspace-details-content'};
async function capture(pair,key,oldSelectors={},newSelectors={}){
 await pair.old.mouse.move(0,0);await pair.new.mouse.move(0,0);await pair.old.waitForTimeout(350);await pair.new.evaluate(()=>document.fonts.ready);
 const old=await metrics(pair.old,oldSelectors),next=await metrics(pair.new,newSelectors),differences=[];
 for(const name of Object.keys(old)){if(!old[name]||!next[name]){if(old[name]!==next[name])differences.push({name,property:'presence',old:!!old[name],new:!!next[name]});continue}for(const property of ['x','y','width','height'])if(Math.abs(old[name][property]-next[name][property])>1)differences.push({name,property,old:old[name][property],new:next[name][property]});for(const property of ['color','background','fontSize','fontWeight'])if(old[name][property]!==next[name][property])differences.push({name,property,old:old[name][property],new:next[name][property]})}
 await pair.old.screenshot({path:path.join(output,key+'-old.png'),animations:'disabled'});await pair.new.screenshot({path:path.join(output,key+'-new.png'),animations:'disabled'});
 cases.push({key,old,next,differences,passed:!differences.length});fs.writeFileSync(path.join(output,'metrics.json'),JSON.stringify({baseline:pair.baseline,method:'Fixed 1.9.4 runtime against the isolated React build. Separate temporary browser contexts and origins, copied synthetic IDB/settings, fixed 2026-11-08 12:00 Asia/Shanghai, DPR1, 100% zoom, external network blocked.',cases},null,2));
 console.log(key+': '+differences.length+' style/geometry differences');
}
(async()=>{fs.mkdirSync(output,{recursive:true});for(const locale of process.env.FOCUS_VISUAL_LOCALES?.split(',')||['zh-CN','en'])for(const dark of process.env.FOCUS_VISUAL_THEMES?.split(',').map(v=>v==='dark')||[false,true]){
 const pair=await paired({locale,dark}),prefix=locale+'-'+(dark?'dark':'light');
 try{
 const input=pair.old.getByPlaceholder(locale==='en'?/Add a task/:/添加一个任务/);await input.fill('Audit sample');await input.press('Enter');await pair.old.getByText('Audit sample',{exact:true}).first().waitFor();await pair.old.evaluate(()=>FocusLocalData.forestSet('LaunchReward',JSON.stringify([{date:Date.now(),count:1,isGotDailyLoginReward:false,isGotContinueLoginReward:false}])));await copyFixture(pair);
 await capture(pair,prefix+'-tasks',commonOld,commonNew);
 await pair.old.getByText('Audit sample',{exact:true}).first().click();await pair.new.getByRole('button',{name:'Audit sample',exact:true}).click();await capture(pair,prefix+'-detail',commonOld,commonNew);

 const pickers=[
  ['priority','[class*=TitleItem-priority]','.legacy-priority-picker>summary','.legacy-detail-priority-options'],
  ['pomodoro','[class*=PomodoroItem-root]','.legacy-detail-pomodoro>summary','.legacy-pomodoro-popover'],
  ['deadline','[class*=DeadlineItem-root]','.legacy-detail-deadline>summary','.legacy-date-popover:has(.legacy-date-picker:not(.reminder))'],
  ['project','[class*=ProjectItem-root-37]','summary:has(img[src*="/detail-project-"])','.legacy-project-options'],
  ['reminder','[class*=ReminderItem-root]','summary:has(img[src*="/detail-reminder-"])','.legacy-date-popover:has(.legacy-date-picker.reminder)'],
  ['repeat','[class*=RepetitionItem-root]','summary:has(img[src*="/detail-repetition-"])','.legacy-repeat-popover'],
  ['tags','[class*=TagAdd-root]','.legacy-detail-tags>summary','.legacy-tags-popover'],
 ];
 for(const [name,oldSelector,newSelector,surface] of pickers){
  const oldPopup='.popover:not([style*="display: none"])',newPopup='.workspace-picker-surface:not(.is-closing)>'+surface;
  await pair.old.locator(oldSelector).click();
  await pair.new.locator('.workspace-details '+newSelector).click();
  await pair.old.locator(oldPopup).waitFor();
  await pair.new.locator(newPopup).waitFor();
  await capture(pair,prefix+'-picker-'+name,{popup:oldPopup},{popup:newPopup});
  await pair.old.keyboard.press('Escape');
  await pair.new.keyboard.press('Escape');
  await pair.old.locator(oldPopup).waitFor({state:'hidden'});
  await pair.new.locator(newPopup).waitFor({state:'hidden'});
 }
 await pair.old.locator('[class*=BottomBar-close]').click();await pair.new.locator('.legacy-detail-bottom').getByRole('button',{name:locale==='en'?'Close':'关闭',exact:true}).click();
 await pair.old.locator('[class*=HomeHeader-notification]').click();await pair.new.locator('[data-view=notifications]').click();await capture(pair,prefix+'-notifications',{popover:'#notification-popover'},{popover:'.legacy-notification-popover'});await pair.old.locator('[class*=HomeHeader-notification]').click();await pair.new.locator('[data-view=notifications]').click();
 await pair.old.locator('img[src="img/header-setting.png"]').click();await pair.new.locator('[data-view=settings]').click();
 for(const [zh,en,tab]of [['番茄钟','Pomodoro','pomodoro'],['通用','General','general'],['外观','Appearance','appearance'],['账号','Account','account'],['关于','About','about'],['清单管理','Projects','projects']]){
  await pair.old.locator('[class*=Settings-menuName]').filter({hasText:locale==='en'?en:zh}).click();await pair.new.locator('.legacy-settings>nav>button').filter({hasText:locale==='en'?en:zh}).click();await capture(pair,prefix+'-settings-'+tab,{modal:'[class*=Settings-animation]',nav:'[class*=Settings-navigation]',content:'[class*=Settings-content]'},{modal:'.domain-overlay:has(.legacy-settings)',nav:'.legacy-settings>nav',content:'.legacy-settings-content'});
 }
 await pair.old.locator('[class^=Settings-root] img[src="img/setting-close.png"]').click();await pair.new.getByTestId('close-page').click();
 await pair.old.locator('[class*=HomeHeader-forest]').click();await pair.new.locator('[data-view=forest]').click();await capture(pair,prefix+'-forest',{modal:'[class*=Forest-container]',scene:'[class*=ForestSection-forestSection]',activity:'[class*=ActivitySection-activitySection]'},{modal:'.domain-overlay:has(.legacy-forest)',scene:'.domain-forest-scene',activity:'.legacy-forest-activity'});
 await pair.old.getByRole('button',{name:locale==='en'?'Achievements':'成就',exact:true}).click();await forestUI(pair.new,locale!=='en').drawer(locale==='en'?'Achievements':'成就');await capture(pair,prefix+'-achievements');await pair.old.locator('[class*=Forest-closeBtn]').click();await pair.new.getByTestId('close-page').click();
 await pair.old.getByText(locale==='en'?'Schedule':'日程',{exact:true}).first().click();await pair.new.getByRole('button',{name:locale==='en'?'Schedule':'日程',exact:true}).click();
 for(const mode of ['day','week','month']){await pair.old.locator('.focus-schedule-view').selectOption(mode);await pair.new.getByLabel(locale==='en'?'Schedule view':'日程视图').selectOption(mode);await capture(pair,prefix+'-calendar-'+mode,{body:'[class*=CalendarView-body]'},{body:'.legacy-calendar-body'})}
 await pair.old.getByText(locale==='en'?'Completed':'已完成',{exact:true}).first().click();await pair.new.getByRole('button',{name:locale==='en'?'Completed':'已完成',exact:true}).click();await capture(pair,prefix+'-history');
 await pair.old.locator('[class*=HomeHeader-report]').click();await pair.new.locator('[data-view=reports]').click();await capture(pair,prefix+'-reports',{modal:'[class*=Report-animation]',content:'[class*=Report-width]'},{modal:'.domain-overlay:has(.domain-reports)',content:'.domain-reports'});await pair.old.locator('[class*=Report-close]').click();await pair.new.getByTestId('close-page').click();
 await pair.old.locator('[class*=FloatTimer-root]').hover();await pair.old.locator('.FloatTimer-zoomup-3tTgo').click();await pair.new.getByTestId('timer-floating').hover();await pair.new.getByRole('button',{name:locale==='en'?'Expand timer':'展开计时器',exact:true}).click();await capture(pair,prefix+'-timer',{clock:'[class*=FullscreenTimer-dial]',group:'[class*=FullscreenTimer-clock-]'},{clock:'.legacy-timer-dial',group:'.legacy-timer-clock-group'});await pair.old.locator('[class*=FullscreenTimer-zoomdown]').click();await pair.new.getByTestId('timer-expanded').getByRole('button',{name:locale==='en'?'Close':'关闭',exact:true}).click();
 // Compare the legacy canvas on a standard list. Narrow Completed has its
 // own side-by-side acceptance because it now deliberately fits the viewport.
 await pair.old.getByText(locale==='en'?'Today':'今天',{exact:true}).first().click();await pair.new.getByRole('button',{name:locale==='en'?'Today':'今天',exact:true}).click();
 for(const width of [1000,768,375]){await pair.old.setViewportSize({width,height:900});await pair.new.setViewportSize({width,height:900});await capture(pair,prefix+'-'+width,commonOld,commonNew);assert.equal(await pair.new.evaluate(()=>document.documentElement.scrollWidth),await pair.old.evaluate(()=>document.documentElement.scrollWidth),'Narrow canvas must reproduce original scroll behavior')}
 for(const h of pair.handles){assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[])}
 }finally{await pair.close()}
 }
 execFileSync('python',[path.join(root,'tests/standalone/visual-diff.py'),output],{stdio:'inherit'});
 const decisions=cases.flatMap(row=>row.differences.map(difference=>({key:row.key,...difference,approved:approvedDifference(row.key,difference)})));
 const summary={pairs:cases.length,strictDifferences:decisions.length,approvedDifferences:decisions.filter(row=>row.approved).length,
  unapprovedDifferences:decisions.filter(row=>!row.approved).length,decisions};
 fs.writeFileSync(path.join(output,'reviewed-differences.json'),JSON.stringify(summary,null,2));
 if(process.argv.includes('--approved'))assert.equal(summary.unapprovedDifferences,0,'Unapproved visual regressions; inspect reviewed-differences.json');
 else if(!diagnostic)assert(!cases.some(row=>!row.passed),'Legacy visual geometry/style gate failed; inspect metrics.json');
})().catch(error=>{console.error(error.stack);process.exitCode=1});
