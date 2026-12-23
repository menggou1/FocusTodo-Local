const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs');
const { createApplication, rows, seed, seedForest, MemoryStorage } = require('./core-helpers.cjs');
const { localData } = require('../helpers/local-data.cjs');
const { legacyOracle } = require('./legacy-oracle.cjs');
const clone = value => JSON.parse(JSON.stringify(value));

async function pair(t) {
    const h = await createApplication(); t.after(h.dispose);
    const old = await localData();
    const oracle = legacyOracle({ db: await old.data.open(), storage: old.storage, now: () => h.clock.value, uuid: () => crypto.randomUUID() });
    return { ...h, oracle, old };
}
test('projects/tasks/subtasks CRUD, completion, search and tombstones match legacy managers', async t => {
    const { app, oracle, old } = await pair(t);
    const project = { id: 'list', name: 'Synthetic list', future: 'preserve' };
    assert.deepEqual(await app.business.command({ type: 'addProject', values: project }), clone(await oracle.projects().addProject(project)));
    const task = { id: 'task', name: 'Synthetic task', projectId: 'list', remark: 'A note', priority: 3, tags: '', future: { x: 1 } };
    assert.deepEqual(await app.business.command({ type: 'addTask', values: task }), clone(await oracle.tasks().addTask(task)));
    const subtask = { id: 'child', name: 'Needle child', taskId: 'task', order: 20000 };
    assert.deepEqual(await app.business.command({ type: 'addSubtask', values: subtask }), clone(await oracle.subtasks().addSubtask(subtask)));
    assert.deepEqual(await app.business.command({ type: 'updateTask', id: 'task', changes: { remark: 'Updated note' } }), clone(await oracle.tasks().updateTaskInfo('task', { remark: 'Updated note' })));
    assert.deepEqual(app.business.search('needle'), clone(await oracle.tasks().searchTasksByKeyword('needle')));
    assert.deepEqual(app.business.search('NOTE'), clone(await oracle.tasks().searchTasksByKeyword('NOTE')));
    assert.deepEqual(await app.business.command({ type: 'toggleSubtask', id: 'child' }), clone(await oracle.subtasks().switchSubtaskFinishedState('child')));
    assert.deepEqual(await app.business.command({ type: 'completeTask', id: 'task' }), clone(await oracle.tasks().completeTask('task')));
    assert.deepEqual(await app.business.command({ type: 'uncompleteTask', id: 'task' }), clone(await oracle.tasks().uncompleteTask('task')));
    await app.business.command({ type: 'removeTask', id: 'task' }); await oracle.tasks().deleteTask('task');
    const legacy = await old.data.snapshot();
    for (const [field, table] of [['tasks','Task'],['subtasks','Subtask'],['records','Pomodoro']]) assert.deepEqual(clone(app.business.getSnapshot()[field]), clone(legacy.indexedDB[table]));
});
test('search indexes active related rows and invalidates normalized results on refresh', async t => {
    const { app, dispose } = await createApplication();
    t.after(dispose);
    await seed(app.repository, 'Project', [
        { id: 'search-tag', type: 3000, state: 0, name: 'Keyword' },
        { id: 'hidden-tag', type: 3000, state: 1, name: 'Keyword' },
    ]);
    await seed(app.repository, 'Task', [
        { id: 'child-match', name: 'Finished task', state: 0, isFinished: true, projectId: 'missing' },
        { id: 'excluded', name: 'Hidden relations', state: 0, tags: 'hidden-tag' },
        { id: 'tag-match', name: 'Detached task', state: 0, tags: 'missing, search-tag ' },
        { id: 'deleted', name: 'Keyword', state: -1 },
    ]);
    await seed(app.repository, 'Subtask', [
        { id: 'one', taskId: 'child-match', state: 0, name: '中文 Keyword' },
        { id: 'two', taskId: 'child-match', state: 0, name: 'Keyword again' },
        { id: 'removed', taskId: 'excluded', state: -1, name: 'Keyword' },
    ]);
    await app.business.refresh();
    const result = app.business.search(' Keyword ');
    assert.deepEqual(result.map(row => row.id), ['child-match', 'tag-match']);
    assert.strictEqual(app.business.search('KEYWORD'), result);
    assert.deepEqual(app.business.search('中文').map(row => row.id), ['child-match']);
    assert.deepEqual(app.business.search('unpublished'), []);

    await app.business.command({ type: 'updateSubtask', id: 'one', changes: { name: 'Unpublished text' } });
    await app.business.command({ type: 'updateProject', id: 'search-tag', changes: { name: 'Renamed label' } });
    assert.deepEqual(app.business.search('中文'), []);
    assert.deepEqual(app.business.search('keyword').map(row => row.id), ['child-match']);
    assert.deepEqual(app.business.search('unpublished').map(row => row.id), ['child-match']);
    assert.deepEqual(app.business.search('renamed label').map(row => row.id), ['tag-match']);
});
test('recurrence matches old calendar arithmetic through leap days, month clamp, weekdays and catch-up', async t => {
    const h = await pair(t), { nextRepetitionDate } = await import('../../standalone/domain/recurrence.mjs');
    for (const zone of ['Asia/Shanghai','America/New_York']) {
        const previous = process.env.TZ; process.env.TZ = zone;
        try {
            for (const date of [new Date(2024,1,29,23,59,59,999),new Date(2026,0,31,23,59,59,999),new Date(2026,9,31,23,59,59,999)]) {
                for (const [rUnit,rValue] of [['days',''],['weeks','0,2,5'],['months',''],['years','']]) for (const rCycle of [1,2,4]) {
                    const task = { rCycle, rUnit, rValue, rFirstDeadline: date.getTime() }; let value = date.getTime();
                    for (let count = 0; count < 8; count++) { assert.equal(nextRepetitionDate(task,value), h.oracle.tasks().getNextRepetitionDate(task,value), zone + ' ' + rUnit); value = nextRepetitionDate(task,value); }
                }
            }
        } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
    }
    const task = { id: 'repeat', name: 'Repeating task', projectId: 'id-task-tasks', rCycle: 1, rUnit: 'days',
        rFirstDeadline: h.clock.value - 86400000, deadline: h.clock.value - 86400000, reminderDate: h.clock.value - 86400000 + 3600000 };
    await h.app.business.command({ type: 'addTask', values: task }); await h.oracle.tasks().addTask(task);
    await h.app.business.command({ type: 'addSubtask', values: { id:'repeat-child',taskId:'repeat',name:'Repeat child',order:0 } });
    await h.oracle.subtasks().addSubtask({ id:'repeat-child',taskId:'repeat',name:'Repeat child',order:0 });
    const result = await h.app.business.command({ type:'completeTask',id:'repeat' }), expected = clone(await h.oracle.tasks().completeTask('repeat'));
    const normalize = value => ({ finishedTask: value.finishedTask, newTask: { ...value.newTask,id:'generated',rId:'generated' } });
    assert.deepEqual(normalize(result), normalize(expected));
    assert.equal(h.app.business.getSnapshot().subtasks.filter(row=>row.taskId===result.newTask.id).length,1);
    await assert.rejects(h.app.business.command({type:'completeTask',id:'repeat'}), error=>error.code==='conflict');
});
test('history/report total, fractions, task/project aggregation and local day boundaries match legacy', async t => {
    const h = await pair(t), start=h.clock.value, end=start+86400000;
    const task={id:'task',name:'Report task',projectId:'id-task-tasks'};
    await h.app.business.command({type:'addTask',values:task}); await h.oracle.tasks().addTask(task);
    for(const [id,endDate,interval,taskId] of [['cross',start+1200000,1800,'task'],['later',start+4800000,600,''],['deleted',start+6000000,900,'task']]){
        const record={id,endDate,interval,pomodoroInterval:1500,taskId,subtaskId:'',state:id==='deleted'?-1:0};
        await seed(h.app.repository,'Pomodoro',[record]); await h.old.data.putPomodoro(record);
    }
    await h.app.business.refresh();
    const actual=h.app.business.report(start,end), legacy=clone(await h.oracle.records().fetchPomodoroTimeAndNum(start,end));
    assert.equal(actual.time,legacy.time); assert.equal(actual.count,legacy.count);
    assert.deepEqual(actual.byTask,clone(await h.oracle.records().fetchTimeAccumulatedByTask(start,end)));
    assert.deepEqual(actual.byProject,clone(await h.oracle.records().fetchTimeAccumulatedByProject(start,end)));
    const {calendarRange}=await import('../../standalone/domain/reports.mjs');
    const previous=process.env.TZ; process.env.TZ='America/New_York';
    try {const day=calendarRange(new Date(2026,10,1,12).getTime());assert.equal(day.end-day.start,25*3600000);}
    finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
    await assert.rejects(h.app.business.command({type:'addRecord',values:{interval:0,pomodoroInterval:1500}}));
});
test('settings defaults, values and clamps match old getters and failed writes retain snapshots', async t => {
    const h = await pair(t), {preferenceDefinitions}=await import('../../standalone/services/preferences.mjs');
    const widgetLegacy=h.oracle.module(299).default.shared;
    const oldValue=field=>field==='widgetOrder'?clone(widgetLegacy.allWidgets).map(Number):field==='visibleWidgets'?clone(widgetLegacy.widgets).map(Number):field==='widgetExpanded'?widgetLegacy.expanded:h.oracle.settings()[field];
    assert.equal(h.app.settings.getSnapshot().forestScene,'meadow');
    assert.equal(h.app.settings.getSnapshot().forestStage,'auto');
    for(const [field,[key]] of Object.entries(preferenceDefinitions)){
        if(['language','externalNetwork','forestScene','forestStage'].includes(field))continue;
        assert.deepEqual(h.app.settings.getSnapshot()[field], oldValue(field),field);
        if(['widgetOrder','visibleWidgets','widgetExpanded'].includes(field))for(const value of field==='widgetExpanded'?['true','false','']:['2,0,1','1','']){h.storage.setItem(key,value);h.old.storage.setItem(key,value);h.app.settings.refresh();assert.deepEqual(h.app.settings.getSnapshot()[field],oldValue(field),field+' '+value)}
        if(['workInterval','shortBreakInterval','longBreakInterval','longBreakPomodoros','ringtoneVolume','whiteNoiseVolume','projectRegionWidth'].includes(field)){
            for(const value of ['1','900','-5','0','100000']){
                h.storage.setItem(key,value);h.old.storage.setItem(key,value);h.app.settings.refresh();
                assert.deepEqual(h.app.settings.getSnapshot()[field],h.oracle.settings()[field],field+' '+value);
            }
        }
    }
    h.physicalStorage.fault=(method,key)=>{if(method==='set'&&key.endsWith('.WorkInterval'))throw new Error('quota')};
    const before=h.app.settings.getSnapshot();await assert.rejects(h.app.settings.set('workInterval',900),/quota/);assert.strictEqual(h.app.settings.getSnapshot(),before);
    h.physicalStorage.fault=()=>{};await h.app.settings.saveProfile('name','合成用户');assert.equal(h.app.settings.profile().name,'合成用户');
    await assert.rejects(h.app.settings.saveProfile('avatar','https://example.invalid/picture'));
});
test('language fallback and release reads agree with old adapters without resetting storage', async t => {
    const h=await createApplication();t.after(h.dispose);
    const catalog=require('../../standalone/shared/catalog.json');
    for(const language of ['en','zh-CN']){
        await h.app.language.setPreference(language);
        const window={FocusLocaleCatalog:catalog},context=vm.createContext({window,localStorage:{getItem:()=>language},navigator:{languages:[language]},document:{documentElement:{}},btoa:value=>Buffer.from(value).toString('base64'),unescape,encodeURIComponent});
        vm.runInContext(fs.readFileSync(require('../helpers/legacy-runtime.cjs').file('src/js/local-i18n.js'),'utf8'),context);
        for(const text of ['本地用户','专注完成','Untranslated user task','未知内容'])assert.equal(h.app.language.text(text),window.FocusI18n.text(text));
        for(const key of ['app_name','missing-key'])assert.equal(h.app.language.lookup(key),window.FocusI18n.lookupLegacy(key));
    }
    const current=h.app.release.metadata.version,old=h.app.release.metadata.updates.at(-1).version;
    assert.equal(h.app.release.hasUnread(),true);await h.app.release.markRead(old);assert.equal(h.app.release.hasUnread(),true);
    await h.app.release.markRead(current);assert.equal(h.app.release.hasUnread(),false);
    assert.equal(h.app.release.identify('7.1.1-local.1.9.3').kind,'legacy-local');assert.equal(h.app.release.identify('2.0.0').kind,'independent');
    assert.equal(h.app.release.identify('2.0.0-beta'),null);
    const {releaseMetadata}=await import('../../standalone/domain/release.mjs'),config=clone(require('../../release.json'));
    config.localVersion='2.0.0';config.updates.unshift({version:'2.0.0',date:config.date});const generated=releaseMetadata(config);assert.equal(generated.version,'2.0.0');
    assert(Object.isFrozen(generated.updates));assert(Object.isFrozen(generated.updates[0]));config.updates[0].version='discard';assert.equal(generated.updates[0].version,'2.0.0');
});
test('task detach and history commit atomically, stale edits and duplicate IDs cannot partially complete commands', async t => {
    const h=await createApplication();t.after(h.dispose);
    await h.app.business.command({type:'addTask',values:{id:'focus',name:'Focus',projectId:'id-task-tasks',pomodoroInterval:60}});
    await h.app.startForTask('focus','','countup');h.clock.value+=90000;
    await h.app.business.command({type:'removeTask',id:'focus',preserveHistory:true});await h.app.timer.refresh();
    assert.equal(h.app.timer.getSnapshot().state,'initial');assert.equal(h.app.timer.getSnapshot().taskId,'');
    assert.equal((await rows(h.app.repository,'Pomodoro')).reduce((n,row)=>n+row.interval,0),90);
    await assert.rejects(h.app.startForTask('focus'),error=>error.code==='conflict');
    await assert.rejects(h.app.business.command({type:'addProject',values:{id:'id-task-tasks',name:'duplicate'}}),{name:'ConstraintError'});
    const row=h.app.business.getSnapshot().projects.find(row=>row.id==='id-task-tasks');
    await assert.rejects(h.app.business.command({type:'updateProject',id:row.id,changes:{name:'discard'},expected:{order:row.order+1}}),error=>error.code==='conflict');
    assert.notEqual(h.app.business.getSnapshot().projects.find(item=>item.id===row.id).name,'discard');
});

test('a task cannot be completed or deleted when detaching first discovers an interrupted timer', async t => {
    const h = await createApplication({ application: { setTimeout() {}, clearTimeout() {} } });
    t.after(h.dispose);
    await h.app.business.command({ type: 'addTask', values: { id: 'focus', name: 'Focus', pomodoroInterval: 1500 } });
    await h.app.business.command({ type: 'addSubtask', values: { id: 'child', taskId: 'focus', name: 'Child' } });
    await h.app.startForTask('focus', 'child', 'countup');
    const session = await h.app.repository.session();
    const tasks = await rows(h.data, 'Task'), subtasks = await rows(h.data, 'Subtask');
    h.clock.value += h.core.GAP_MS + 1000;
    for (const input of [
        { type: 'completeTask', id: 'focus' },
        { type: 'removeTask', id: 'focus', preserveHistory: true },
        { type: 'batch', commands: [
            { type: 'updateTask', id: 'focus', changes: { name: 'Uncommitted' } },
            { type: 'removeSubtask', id: 'child' },
        ] },
    ]) {
        await assert.rejects(h.app.business.command(input), { code: 'conflict' });
        assert.deepEqual(await rows(h.data, 'Task'), tasks);
        assert.deepEqual(await rows(h.data, 'Subtask'), subtasks);
        assert.deepEqual(await h.app.repository.session(), session);
        assert.deepEqual(await rows(h.data, 'Pomodoro'), []);
    }
    await h.app.timer.command({ type: 'tick', expectedSession: session.sessionId });
    assert.equal((await h.app.repository.session()).state, 'recovery');
    await h.app.timer.command({ type: 'resolve', cutoff: session.cursorAt + 60000, continue: false });
    await h.app.business.command({ type: 'removeTask', id: 'focus', preserveHistory: true });
    const detached = await h.app.repository.session();
    assert.equal(detached.taskId, '');
    assert.equal(detached.subtaskId, '');
    assert.equal((await rows(h.data, 'Task'))[0].state, -1);
    assert.equal((await rows(h.data, 'Subtask'))[0].state, -1);
    assert.deepEqual((await rows(h.data, 'Pomodoro')).map(row => [row.interval, row.taskId, row.subtaskId]), [[60, 'focus', 'child']]);
});

test('daily goals persist separate local dates and replace only the current date', async t => {
    const previous = process.env.TZ;
    process.env.TZ = 'America/New_York';
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
    const early = Date.parse('2026-11-01T00:15:00-04:00');
    const late = Date.parse('2026-11-01T23:45:00-05:00');
    const nextDay = Date.parse('2026-11-02T07:00:00-05:00');
    const clock = { value: early };
    const h = await createApplication({ clock });
    t.after(h.dispose);
    await h.app.settings.setGoal(180);
    clock.value = late;
    await h.app.settings.setGoal(120);
    clock.value = nextDay;
    await h.app.settings.setGoal(60);
    clock.value += 3600000;
    await h.app.settings.setGoal(90);
    assert.deepEqual(JSON.parse(h.storage.getItem('Goals')).map(row => [row.time, row.value]), [[late, 120], [clock.value, 90]]);
});

test('preset task queries, calendar layout and record progress match legacy rules',async t=>{
    const h=await pair(t),date=new Date(h.clock.value);date.setHours(0,0,0,0);const start=date.getTime();
    for(const [id,deadline,priority]of [['none',0,0],['old',start-1,3],['today',start+3600000,2],['tomorrow',start+90000000,1]]){
        const values={id,name:id,deadline,priority,projectId:'id-task-tasks'};await h.app.business.command({type:'addTask',values});await h.oracle.tasks().addTask(values);
    }
    for(const type of [1000,7005,7000,4000,4001,4002,4003,4004,4006,4007,5001,5002,5003]){
        const view={id:'id-task-tasks',type};assert.deepEqual(clone(h.app.business.tasksInView(view)),clone(await h.oracle.tasks().fetchTasksOfProject(view)),String(type));
    }
    const oldCalendar=require(require('../helpers/legacy-runtime.cjs').file('src/js/local-calendar.js'));
    const events=[{id:'a',start:start-60000,end:start+30000},{id:'b',start:start+60000,end:start+120000},{id:'c',start:start+120000,end:start+3600000}];
    assert.deepEqual(h.app.calendar.layoutEvents(events,start,start+86400000,1),oldCalendar.layoutEvents(events,start,start+86400000,1));
    assert.equal(h.app.calendar.deadlineInSevenDays(start),oldCalendar.deadlineInSevenDays(start));
    await h.app.business.command({type:'addRecord',values:{id:'history',endDate:start+3600000,interval:30,pomodoroInterval:60,taskId:'today'}});
    assert.deepEqual(h.app.business.progress('today'),[0.5]);assert.equal(h.app.business.history({taskId:'today'}).length,1);assert.equal(h.app.calendar.events(start,start+86400000).length,1);
    assert.equal(h.app.business.buckets(start,start+86400000,'day')[0].time,30);
});
test('project visibility/folders/reordering and schedule/record edits preserve unrelated fields',async t=>{
    const h=await pair(t);
    for(const values of [{id:'folder',name:'Folder',type:2000,order:1},{id:'a',name:'A',parentId:'folder',order:2},{id:'b',name:'B',order:3}]){
        await h.app.business.command({type:'addProject',values});await h.oracle.projects().addProject(values);
    }
    await h.app.business.command({type:'addTask',values:{id:'task',name:'Task',projectId:'a'}});await h.oracle.tasks().addTask({id:'task',name:'Task',projectId:'a'});
    await h.app.business.command({type:'setProjectHidden',id:'a',hidden:true});await h.oracle.projects().hideProject('a');
    assert.equal(h.app.business.getSnapshot().tasks[0].state,1);
    await h.app.business.command({type:'setProjectHidden',id:'a',hidden:false});await h.oracle.projects().showProject('a');
    assert.deepEqual(clone(h.app.business.getSnapshot().tasks),clone((await h.old.data.snapshot()).indexedDB.Task));
    await h.app.business.command({type:'removeProject',id:'folder'});await h.oracle.projects().deleteProject(await h.oracle.projects().fetchProjectById('folder'));
    assert.equal(h.app.business.getSnapshot().projects.find(row=>row.id==='a').parentId,'');
    await h.app.business.command({type:'addProject',values:{id:'tag',name:'Tag',type:3000,order:4}});
    await h.app.business.command({type:'addTask',values:{id:'tagtask',name:'Tagged',projectId:'a',tags:'tag,keep'}});
    await h.app.business.command({type:'removeProject',id:'tag'});
    assert.equal(h.app.business.getSnapshot().tasks.find(row=>row.id==='tagtask').tags,'keep');
    await h.app.business.command({type:'updateProject',id:'a',changes:{name:'Updated',future:'preserve'}});await h.oracle.projects().updateProjectInfo('a',{name:'Updated',future:'preserve'});
    const snapshot=[{id:'a',order:2},{id:'b',order:3}];await h.app.business.command({type:'reorderProjects',snapshot,from:'a',to:'b'});
    assert.equal(h.app.business.getSnapshot().projects.find(row=>row.id==='a').order,3);
    await assert.rejects(h.app.business.command({type:'reorderProjects',snapshot,from:'a',to:'b'}),error=>error.code==='conflict');
    await h.app.business.command({type:'restoreProjectOrder'});
    const schedule={id:'plan',taskId:'task',endDate:h.clock.value+600000,interval:600};
    await h.app.business.command({type:'addSchedule',values:schedule});
    await h.app.business.command({type:'updateSchedule',id:'plan',changes:{endDate:schedule.endDate+60000},expected:schedule});
    await assert.rejects(h.app.business.command({type:'removeSchedule',id:'plan',expected:schedule}),error=>error.code==='conflict');
    await h.app.business.command({type:'removeSchedule',id:'plan'});assert.equal(h.app.business.getSnapshot().schedules[0].state,-1);
    await h.app.business.command({type:'addRecord',values:{id:'record',endDate:h.clock.value,interval:60,pomodoroInterval:1500}});
    await h.app.business.command({type:'updateRecord',id:'record',changes:{interval:90}});await h.app.business.command({type:'removeRecord',id:'record'});
    assert.equal(h.app.business.getSnapshot().records[0].state,-1);
    await h.app.business.command({type:'addSubtask',values:{id:'child',taskId:'task',name:'Child'}});await h.app.business.command({type:'updateSubtask',id:'child',changes:{name:'Edited'}});await h.app.business.command({type:'removeSubtask',id:'child'});
    assert.equal(h.app.business.getSnapshot().subtasks[0].state,-1);
});
test('forest migrates balances, clips pending once and posts actual collectible grams atomically',async t=>{
    let failForest=false;
    const storage=new MemoryStorage();storage.setItem('FocusTodoStandalone.data.Sunlight','700000');
    const h=await createApplication({storage,application:{fault(point){if(failForest&&point==='forest-ledger-commit')throw Error('quota')}}});t.after(h.dispose);
    const forest=h.app.forest,now=h.clock.value,day=86400000;
    const focus=(id,age,seconds)=>({id,interval:seconds,endDate:now-age,state:0});
    await seed(h.app.repository,'Pomodoro',[focus('expired',2*day,240),focus('small',day+1,59),...['a','b','c','d'].map(id=>focus(id,day,99999)),focus('fresh',1,120)]);
    const pending=await forest.rewards(),s=forest.read();
    assert.equal(s.lifetime,700000);assert.equal(s.badges,2);assert.equal(forest.get('Sunlight'),40200);
    assert.deepEqual(pending.map(row=>row.powerValue),[1,480,480,479]);assert.equal(s.focus['id:d'],0);assert.equal(s.focus['id:expired'],0);
    await forest.purchase('badge');assert.equal(forest.get('Sunlight'),4200);assert.equal(forest.read().badges,3);assert.equal(forest.read().lifetime,700000);
    h.clock.value+=3*day;
    const before=forest.read();failForest=true;
    await assert.rejects(forest.collectAll(pending),/quota/);assert.deepEqual(forest.read(),before);
    failForest=false;assert.equal((await forest.collectAll(pending)).amount,1440);
    assert.equal((await forest.collectAll(pending)).amount,0);assert.deepEqual(await forest.rewards(),[]);
    await seed(h.app.repository,'Pomodoro',[focus('new',-3*day,119)]);
    const [immature]=await forest.rewards();assert.equal(immature.powerValue,1);
    h.clock.value+=day-1;assert.equal((await forest.collect(immature)).amount,0);
    h.clock.value++;assert.equal((await forest.collect(immature)).amount,1);
});
test('invalid legacy sunlight and ambiguous ledger JSON block writes without discarding the original balance',async t=>{
    const key='FocusTodoStandalone.data.FocusTodo.forestState';
    for(const raw of ['NaN','','Infinity','-1','1.5']){
        const storage=new MemoryStorage();storage.setItem('FocusTodoStandalone.data.Sunlight',raw);
        await assert.rejects(createApplication({storage}),{code:'v3-content'});
        assert.equal(storage.getItem('FocusTodoStandalone.data.Sunlight'),raw);
        assert.equal(storage.getItem(key),null);
    }
    const ambiguous='{"version":1,"awarded":0,"fields":{"Sunlight":"10","Sunlight":"20"}}';
    const storage=new MemoryStorage();storage.setItem(key,ambiguous);
    await assert.rejects(createApplication({storage}));
    assert.equal(storage.getItem(key),ambiguous);
    storage.setItem(key,JSON.stringify({version:1,awarded:0,fields:{Sunlight:'700000'}}));
    storage.setItem('FocusTodoStandalone.data.Sunlight','1.5');
    const h=await createApplication({storage});t.after(h.dispose);const forest=h.app.forest;
    await forest.rewards();
    assert.equal(forest.read().lifetime,700000);
    assert.equal(forest.get('Sunlight'),40200);
    assert.equal(h.storage.getItem('Sunlight'),'1.5');
});
test('forest authority cutover is atomic, keeps the legacy source and ignores subsequent legacy writes',async t=>{
    const {IDBFactory}=require('fake-indexeddb'),indexedDB=new IDBFactory();
    const storage=new MemoryStorage(),prefix='FocusTodoStandalone.data.',key=prefix+'FocusTodo.forestState';
    const source=JSON.stringify({version:2,awarded:0,fields:{Sunlight:'1234'},baseline:1794096000000,
        lifetime:2234,badges:3,focus:{'id:paid':60,'id:pending':30},pending:[{itemType:0,id:'pending',date:1794009600000,powerValue:30}],
        calendar:{},log:[]});
    storage.setItem(key,source);storage.setItem(prefix+'Sunlight','invalid-shadow');
    const fail={storage,indexedDB,capabilities:{fault(point){if(point==='forest-cutover')throw Error('cutover interrupted')}}};
    await assert.rejects(createApplication(fail),/cutover interrupted/);
    const db=await new Promise((resolve,reject)=>{const open=indexedDB.open('FocusTodoStandalone.PomodoroDB6');open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
    const meta=await new Promise((resolve,reject)=>{const request=db.transaction('LocalMeta').objectStore('LocalMeta').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
    db.close();
    assert(!meta.some(row=>['forest-ledger','forest-ledger-source','client-protocol'].includes(row.id)));
    assert.equal(storage.getItem(key),source);
    const h=await createApplication({storage,indexedDB});t.after(h.dispose);
    const records=await rows(h.data,'LocalMeta');
    assert.equal(records.find(row=>row.id==='forest-ledger').raw,source);
    assert.deepEqual(records.find(row=>row.id==='forest-ledger-source').settings,{Sunlight:'invalid-shadow','FocusTodo.forestState':source});
    assert.equal(records.find(row=>row.id==='client-protocol').protocol,2);
    storage.setItem(key,JSON.stringify({version:1,awarded:0,fields:{Sunlight:'999999'}}));
    await h.app.repository.refreshForestLedger();
    assert.equal(h.app.forest.get('Sunlight'),1234);
    assert.equal((await h.data.snapshotForInspection()).localStorage['FocusTodo.forestState'],source);
    const peer=await createApplication({storage,indexedDB,clock:h.clock});t.after(peer.dispose);
    const pending=await peer.app.forest.rewards();
    assert.equal((await peer.app.forest.collectAll(pending)).amount,30);
    await h.app.repository.refreshForestLedger();
    assert.equal(h.app.forest.get('Sunlight'),1264);
    assert.equal(h.app.forest.read().lifetime,2264);
    assert.equal(h.app.forest.read().badges,3);
    assert.equal((await h.app.forest.collectAll(pending)).amount,0);
    const v3=await h.app.backupV3.export();
    const target=await createApplication();t.after(target.dispose);
    await (await target.app.backupV3.prepareRestore(v3)).restore();
    assert.deepEqual(target.app.forest.read(),h.app.forest.read());
});
test('real dates are unique across tabs and rollback, makeup cannot earn a real streak achievement',async t=>{
    const storage=new MemoryStorage();storage.setItem('FocusTodoStandalone.data.Sunlight','100');
    let failForest=false;const application={fault(point){if(failForest&&point==='forest-ledger-commit')throw Error('quota')}};
    const h=await createApplication({storage,application});t.after(h.dispose);
    const other=await createApplication({storage:h.physicalStorage,indexedDB:h.indexedDB,clock:h.clock,application});t.after(other.dispose);
    const forest=h.app.forest,day=86400000,start=h.clock.value;
    await Promise.all([forest.dailyLaunch(),other.app.forest.dailyLaunch()]);assert.equal(forest.get('Sunlight'),104);
    const {localDay}=await import('../../standalone/domain/forest.mjs');
    h.clock.value+=2*day;await forest.dailyLaunch();
    const missed=localDay(h.clock.value,-1);
    assert.equal(forest.read().makeupCards,undefined);
    assert.equal(await forest.redeemMakeup(missed),'no-card');
    const original=forest.read();
    assert.deepEqual(await Promise.all([forest.buyMakeupCard(),other.app.forest.buyMakeupCard()]),[true,true]);
    await h.app.repository.refreshForestLedger();
    let current=forest.read();
    assert.equal(current.makeupCards,2);
    assert.equal(forest.get('Sunlight'),original.fields.Sunlight-60);
    assert.deepEqual(current.calendar,original.calendar);
    assert.deepEqual(current.pending,original.pending);
    assert.equal(current.lifetime,original.lifetime);
    assert.deepEqual(current.log.slice(-2).map(({kind,amount})=>[kind,amount]),[['makeup',-30],['makeup',-30]]);
    const expense=current.log;
    failForest=true;
    await assert.rejects(forest.buyMakeupCard(),/quota/);
    await assert.rejects(forest.redeemMakeup(missed),/quota/);
    assert.deepEqual(forest.read(),current);
    failForest=false;
    const both=await Promise.all([forest.redeemMakeup(missed),other.app.forest.redeemMakeup(missed)]);
    await h.app.repository.refreshForestLedger();
    assert.deepEqual(both.sort(),['redeemed','unavailable']);
    current=forest.read();
    assert.equal(current.calendar[missed],'makeup');
    assert.equal(current.makeupCards,1);
    assert.deepEqual(current.log,expense);
    assert.equal(await forest.redeemMakeup(localDay(h.clock.value)),'unavailable');
    const yesterday=missed;
    h.clock.value+=day;
    assert.equal(await forest.redeemMakeup(yesterday),'unavailable');
    assert.deepEqual(forest.read(),current);
    h.clock.value-=day;
    const before=forest.read();h.clock.value=start;await forest.dailyLaunch();assert.deepEqual(forest.read(),before);
    for(let i=3;i<=361;i++){
        h.clock.value=start+i*day;await forest.dailyLaunch();
        if(i===3)assert.equal(forest.read().log.at(-1).amount,7);
        if(i===30)assert.equal((await forest.syncAchievements()).metrics.login,29);
    }
    const result=await forest.syncAchievements();assert.equal(result.metrics.login,360);assert.deepEqual(result.unlocked,['login-30','login-180','login-360']);assert.equal((await forest.syncAchievements()).reward,0);
});

test('old login and task entitlements retain maturity without funding a real streak or taking focus capacity',async t=>{
    const h=await createApplication();t.after(h.dispose);
    h.clock.value=new Date(2026,10,8,0,0,0,0).getTime();
    const forest=h.app.forest,day=86400000,now=h.clock.value;
    const rewards=JSON.stringify([
        {date:now-2*day,count:99},{date:now-day,count:80,isGotDailyLoginReward:true},
        {date:now-1,count:81,isGotContinueLoginReward:true}
    ]);
    await seedForest(h.app.repository,h.storage,JSON.stringify({version:1,awarded:0,fields:{Sunlight:'0',LaunchReward:rewards,TaskReward:JSON.stringify([{id:'claimed'}])}}));
    await seed(h.app.repository,'Task',['valid','claimed','expired'].map(id=>({id,isFinished:true,state:0,finishedDate:now-(id==='expired'?2:1)*day})));
    const pending=await forest.rewards();assert.deepEqual(pending.map(x=>x.powerValue),[5,480,30]);
    assert.equal((await forest.collectAll(pending)).amount,485);
    await forest.dailyLaunch();assert.equal((await forest.syncAchievements()).metrics.login,1);
    h.clock.value+=day;assert.equal((await forest.collectAll(pending)).amount,30);
    assert.equal((await forest.collectAll(pending)).amount,0);
});

test('migration freezes the half-open legacy reward window and defers new future focus',async t=>{
    const h=await createApplication();t.after(h.dispose);
    const forest=h.app.forest,now=h.clock.value,day=86400000;
    const ends={future:now+day,now,inside:now-2*day+1,expired:now-2*day};
    const records=Object.entries(ends).map(([id,endDate])=>({id,endDate,interval:id==='future'?28800:60,state:0}));
    await seed(h.app.repository,'Pomodoro',records);
    await seed(h.app.repository,'Task',records.map(r=>({...r,isFinished:true,finishedDate:r.endDate})));
    await seedForest(h.app.repository,h.storage,JSON.stringify({version:1,awarded:0,fields:{
        Sunlight:'0',LaunchReward:JSON.stringify(records.map(r=>({date:r.endDate,count:1})))
    }}));
    const pending=await forest.rewards();
    assert.deepEqual([...new Set(pending.map(r=>r.date))].sort(),[ends.inside,now].sort());
    assert.equal(pending.length,8);assert.equal(forest.read().focus['id:future'],0);
    assert.equal(forest.read().focus['id:expired'],0);
    await seed(h.app.repository,'Pomodoro',[{id:'later',endDate:now+day,interval:120,state:0}]);
    await forest.rewards();assert.equal(Object.hasOwn(forest.read().focus,'id:later'),false);
    h.clock.value+=day;const later=(await forest.rewards()).find(r=>r.id==='later');
    assert.equal(later.powerValue,2);assert.equal((await forest.collect(later)).amount,0);
    h.clock.value+=day;assert.equal((await forest.collectAll(await forest.rewards())).amount,86);
    assert.deepEqual(await forest.rewards(),[]);assert.equal(forest.read().focus['id:future'],0);
});
