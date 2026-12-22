import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {presetFields,presetLimit,presetNameLimit,type PresetCategory,type PresetValue,type SettingPreset} from '../../services/preset-model.mjs';
import type {CoreServices} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';
import {SettingsSelect} from './SoundSettings';

export const presetLabel=['设置预设','Setting presets'] as const;
const categories=Object.keys(presetFields) as PresetCategory[];
type Intent={kind:'create'}|{kind:'rename'|'copy'|'remove';preset:SettingPreset;activeId:string|null};
type Review=Awaited<ReturnType<CoreServices['presets']['prepareApply']>>;
const labels:Record<string,readonly [string,string]>={
  workInterval:['专注时长','Focus duration'],shortBreakInterval:['短休息时长','Short break duration'],
  longBreakInterval:['长休息时长','Long break duration'],longBreakPomodoros:['长休息间隔','Long break cadence'],
  autoWorkEnabled:['自动开始专注','Auto-start focus'],autoBreakEnabled:['自动开始休息','Auto-start breaks'],
  banBreakEnabled:['禁用休息','Disable breaks'],isCountdown:['倒计时模式','Countdown mode'],
  completeSoundEnabled:['任务完成音效','Task completion sound'],workAlarm:['专注结束铃声','Focus alarm'],
  breakAlarm:['休息结束铃声','Break alarm'],bgMusic:['背景白噪声','Background noise'],
  ringtoneVolume:['提示音音量','Alert volume'],whiteNoiseVolume:['白噪声音量','White noise volume'],
  isDarkMode:['深色模式','Color mode'],theme:['背景','Wallpaper'],
};
type Translate=(zh:string,en:string)=>string;
const categoryName=(t:Translate,category:PresetCategory)=>({
  timer:t('计时与休息','Focus and breaks'),sound:t('声音','Sounds'),appearance:t('外观','Appearance'),
})[category];

const failureCode=(error:unknown)=>typeof error==='object'&&error!==null&&'code' in error?String(error.code):'failed';
function failureMessage(t:Translate,error:string) {
  const messages:Record<string,string>={
    'preset-stale':t('设置或预设已经变化。请重新预览或重新打开。','Settings or the preset changed. Review again or reopen.'),
    'preset-recovery':t('有待恢复的设置操作。请刷新。','Settings recovery is pending. Reload to continue.'),
    'preset-limit':t('预设数量已达上限。','The preset limit has been reached.'),
    'preset-name':t('请输入有效的预设名称，不能使用「默认」。','Enter a valid preset name other than Default.'),
  };
  return error&&(messages[error]||t('操作未完成。请重试。','The operation did not finish. Try again.'));
}

function CategoryInputs({allowed,selected,setSelected,title,t,disabled}:{
  allowed:PresetCategory[];selected:PresetCategory[];setSelected(value:PresetCategory[]):void;title:string;t:Translate;disabled:boolean;
}) {
  return <fieldset className="preset-categories" disabled={disabled}>
    <legend>{title}</legend>
    {allowed.map(category=><label key={category}>
      <input type="checkbox" checked={selected.includes(category)}
        onChange={event=>setSelected(event.target.checked?[...selected,category]:selected.filter(item=>item!==category))}/>
      {categoryName(t,category)}
    </label>)}
  </fieldset>;
}

export function SettingsPresets(){
  const {services,text,busy,blocked,run}=useWorkspace(),api=services.presets;
  const t:Translate=(zh,en)=>services.language.locale.startsWith('zh')?zh:en;
  useSyncExternalStore(api.subscribe,api.getSnapshot);
  const picker=useRef<HTMLDivElement>(null);
  const focusPicker=()=>picker.current?.querySelector('select')?.focus();
  const [intent,setIntent]=useState<Intent|null>(null),[target,setTarget]=useState<string|null>(null);
  const [selected,setSelected]=useState<PresetCategory[]>([]);
  const [review,setReview]=useState<Review|null>(null),[retry,setRetry]=useState(0);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  let presets:readonly SettingPreset[]|null=null,activeId:string|null=null;
  try { activeId=api.activeId();presets=api.list(); } catch { /* Damaged data is surfaced below. */ }
  const defaultName=t('默认','Default'),none=t('无当前预设','No active preset');
  const value=activeId??':none',chosen=target===null?activeId:target;
  const managed=presets?.find(preset=>preset.id===chosen);
  const allowed=target===''?categories:managed?.categories;
  const createLabel=t('创建预设','Create preset');

  useEffect(()=>{
    if(target===null||!selected.length)return;
    let live=true;
    void api.prepareApply(target,selected).then(plan=>{if(live)setReview(plan)},
      failure=>{if(live)setError(failureCode(failure))});
    return()=>{live=false};
  },[api,target,selected,retry]);

  function clearReview() {setTarget(null);setSelected([]);setReview(null);setError('');}
  function select(id:string) {
    clearReview();setNotice('');
    if(id===':create'){setIntent({kind:'create'});return}
    if(id===''&&id===activeId)return;
    const preset=presets?.find(item=>item.id===id);
    if(id!==''&&!preset)return;
    setTarget(id);setSelected([...(preset?.categories??categories)]);
  }
  async function finish() {
    if(!review||busy||blocked||error)return;
    if(await run(async()=>{
      try {await review.apply()}catch(failure){setError(failureCode(failure));throw failure}
    })){clearReview();focusPicker()}
  }
  async function save(preset:SettingPreset) {
    setError('');setNotice('');
    if(await run(async()=>{
      try {await api.save(preset.id,JSON.stringify(preset))}catch(failure){setError(failureCode(failure));throw failure}
    }))setNotice(t('已保存当前设置。','Current settings saved.'));
  }
  const unavailable=busy||blocked;
  const describe=(field:string,item:PresetValue,caption:string)=>{
    if(field==='theme'){
      if(item===null)return t('未知背景','Unknown wallpaper');
      let background;
      try{if(typeof item==='string'&&item.startsWith('custom_'))background=services.wallpaper.read()[item]}catch{/* Leave the stored ID visible if its metadata cannot be read. */}
      return background?String(background.originalName||background.name||t('自定义背景','Custom wallpaper')):String(item);
    }
    if(field==='isDarkMode')return item===null?t('跟随系统','Follow system'):item?t('深色','Dark'):t('浅色','Light');
    if(typeof item==='boolean')return <input className="legacy-switch" type="checkbox" role="switch" aria-label={caption} checked={item} readOnly disabled/>;
    if(typeof item==='string'&&/^(alm|bgm)_/.test(item)){
      const translated=services.language.legacyText(item);
      return ['Text unavailable','内容暂不可用'].includes(translated)
        ?item.slice(4).replace(/([a-z])([A-Z])/g,'$1 $2'):translated;
    }
    if(typeof item==='number'&&field.endsWith('Interval'))return item%60===0?item/60+' '+t('分钟','min'):item+' '+t('秒','s');
    if(field.endsWith('Volume'))return item+'%';
    return String(item);
  };

  return <section className="settings-presets" aria-label={t(...presetLabel)}>
    <h2>{t(...presetLabel)}</h2>
    {presets===null?<p role="alert">{t('无法读取预设。请刷新后重试。','Could not read presets. Reload and try again.')}</p>:<>
      <div className="preset-page-picker" ref={picker}>
        <SettingsSelect searchable={false} fitDialog selectedMark={activeId!==null} aria-label={t('当前预设','Current preset')}
          value={value} disabled={blocked} aria-disabled={busy||undefined} onChange={event=>{
            const id=event.currentTarget.value;event.currentTarget.value=value;select(id);
          }}>
          {activeId===null&&<option value=":none" disabled>{none}</option>}
          <option value="">{defaultName}</option>
          {presets.map(preset=><option key={preset.id} value={preset.id}>{preset.name}</option>)}
          <option value=":create" disabled={presets.length>=presetLimit}>{createLabel}</option>
        </SettingsSelect>
      </div>
      <div className="preset-page-scroll">
        <div data-local-scroll tabIndex={0} className="preset-page-body">
          {activeId===null?<p role="status">{t('没有当前预设，现有设置已保留。','No preset is active. Your current settings were kept.')}</p>:
            activeId===''?<p>{t('默认预设会自动跟随其支持的日常设置修改。','Default follows the supported settings as you change them.')}</p>:
            <p>{t('自定义预设只在手动保存时更新。','Custom presets update when you save them manually.')}</p>}
          {presets.length>=presetLimit&&<p>{t('预设数量已达上限。','The preset limit has been reached.')}</p>}
          {managed&&<div className="preset-actions">
            {target===null&&<button type="button" disabled={unavailable} onClick={()=>void save(managed)}>{t('保存当前设置','Save current settings')}</button>}
            {([
              ['rename',t('重命名','Rename')],['copy',t('复制','Copy')],['remove',t('删除','Delete')],
            ] as const).map(([kind,label])=><button key={kind} type="button" aria-label={label+' · '+managed.name}
              disabled={unavailable||kind==='copy'&&presets.length>=presetLimit} onClick={()=>setIntent({kind,preset:managed,activeId})}>{label}</button>)}
          </div>}
          {target!==null&&<section className="preset-review" aria-label={t('预览预设差异','Preview preset changes')}>
            <h3>{target===''?defaultName:managed?.name}</h3>
            {allowed&&<CategoryInputs allowed={allowed} selected={selected} disabled={unavailable} title={t('应用类别','Apply categories')} t={t}
              setSelected={next=>{setReview(null);setSelected(next);setError('')}}/>}
            <p>{t('计时和休息设置从下次新会话生效，当前进行中或暂停的会话继续使用原有配置。','Focus and break settings take effect with the next new session. Running or paused sessions keep their current configuration.')}</p>
            {selected.length>0&&!review&&!error&&<p role="status">{t('正在读取差异…','Reading changes…')}</p>}
            {review&&(review.changes.length?<table className="legacy-backup-analysis">
              <caption>{t('将修改的设置','Settings that will change')}</caption>
              <thead><tr><th scope="col">{t('设置','Setting')}</th><th scope="col">{t('当前','Current')}</th><th scope="col">{t('应用后','After applying')}</th></tr></thead>
              <tbody>{review.changes.map(change=>{
                const label=t(...labels[change.field]);
                return <tr key={change.field}><th scope="row">{label}</th>
                  <td>{describe(change.field,change.from,label+' · '+t('当前','Current'))}</td>
                  <td>{describe(change.field,change.to,label+' · '+t('应用后','After applying'))}</td></tr>;
              })}</tbody>
            </table>:<p>{target===activeId?t('所选类别没有差异。','The selected categories have no changes.'):
              t('所选类别没有差异。确认后会切换当前预设。','The selected categories have no changes. Confirm to switch the active preset.')}</p>)}
          </section>}
          {error&&<p role="alert">{failureMessage(t,error)}</p>}
          {notice&&<p role="status">{notice}</p>}
        </div>
      </div>
      {target!==null&&<footer className="preset-page-actions">
        <button type="button" disabled={unavailable} onClick={()=>{clearReview();focusPicker()}}>{text.cancel}</button>
        {error&&selected.length>0&&<button type="button" disabled={unavailable} onClick={()=>{setError('');setReview(null);setRetry(n=>n+1)}}>
          {t('重新预览','Review again')}
        </button>}
        <button type="button" className="primary" disabled={unavailable||!review||!!error} onClick={()=>void finish()}>
          {t('应用所选类别','Apply selected categories')}
        </button>
      </footer>}
    </>}
    {intent&&<PresetDialog intent={intent} active={'preset' in intent&&intent.activeId===intent.preset.id}
      close={()=>{setIntent(null);if(intent.kind==='remove')requestAnimationFrame(focusPicker)}}
      afterSave={()=>{if(intent.kind==='remove'&&target===intent.preset.id)clearReview()}}/>}
  </section>;
}

function PresetDialog({intent,active,close,afterSave}:{intent:Intent;active:boolean;close:()=>void;afterSave:()=>void}) {
  const {services,text,busy,blocked}=useWorkspace();
  const t:Translate=(zh,en)=>services.language.locale.startsWith('zh')?zh:en;
  const preset='preset' in intent?intent.preset:null;
  const creating=intent.kind==='create';
  const [name,setName]=useState(intent.kind==='copy'?t('副本','Copy')+' '+intent.preset.name.slice(0,54):preset?.name??'');
  const [selected,setSelected]=useState<PresetCategory[]>(categories);
  const [pending,setPending]=useState(false),[error,setError]=useState('');
  const titles={create:t('创建预设','Create preset'),rename:t('重命名预设','Rename preset'),copy:t('复制预设','Copy preset'),remove:t('删除预设','Delete preset')};
  const canSubmit=!pending&&!busy&&!blocked&&(intent.kind==='remove'||!!name.trim()&&(!creating||selected.length>0));
  async function submit(){
    if(!canSubmit)return;
    setPending(true);setError('');
    try {
      switch(intent.kind){
      case 'create':await services.presets.create(name,selected);break;
      case 'rename':await services.presets.rename(intent.preset.id,name,intent.preset.name);break;
      case 'copy':await services.presets.copy(intent.preset.id,name);break;
      case 'remove':await services.presets.remove(intent.preset.id,intent.preset.name,intent.activeId);break;
      }
      afterSave();close();
    } catch(failure){setError(failureCode(failure))}
    finally{setPending(false)}
  }
  return <Dialog appTile className="legacy-backup-dialog local-data-check preset-dialog" title={titles[intent.kind]} close={()=>{if(!pending)close()}}>{dismiss=>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <div className="preset-dialog-body">
        {intent.kind!=='remove'&&<label className="preset-name">
          {t('名称','Name')}<input value={name} maxLength={presetNameLimit} required disabled={pending} onChange={event=>setName(event.target.value)}/>
        </label>}
        {creating&&<>
          <CategoryInputs allowed={categories} selected={selected} setSelected={setSelected} disabled={pending} title={t('保存类别','Save categories')} t={t}/>
          <p>{t('外观可保存显示模式和当前内置或自定义背景。预设共享本地图片资源。','Appearance saves the color mode and current built-in or custom wallpaper. Presets share local image resources.')}</p>
        </>}
        {intent.kind==='remove'&&<>
          <p className="preset-item-title">{intent.preset.name}</p>
          <p>{active?t('删除当前预设后会保留设置，但暂时没有当前预设。','Your settings will stay as they are, with no active preset.'):
            t('删除这条预设会保留当前设置。','Deleting this preset keeps your current settings.')}</p>
        </>}
        {error&&<p role="alert">{failureMessage(t,error)}</p>}
      </div>
      <footer>
        <button type="button" onClick={dismiss} disabled={pending}>{text.cancel}</button>
        <button type="submit" className="primary" disabled={!canSubmit}>{intent.kind==='remove'?t('确认删除','Confirm deletion'):t('保存','Save')}</button>
      </footer>
    </form>
  }</Dialog>;
}
