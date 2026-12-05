import {useEffect,useState,useSyncExternalStore} from 'react';
import {presetFields,presetLimit,presetNameLimit,type PresetCategory,type PresetValue,type SettingPreset} from '../../services/preset-model.mjs';
import type {CoreServices} from '../../services/core.mjs';
import {useWorkspace} from './Context';
import {Dialog} from './Dialog';

export const presetLabel=['设置预设','Setting presets'] as const;
const categories=Object.keys(presetFields) as PresetCategory[];
type Intent={kind:'create'}|{kind:'rename'|'copy'|'remove'|'apply';preset:SettingPreset};
type Review=Awaited<ReturnType<CoreServices['presets']['prepareApply']>>;
const labels:Record<string,readonly [string,string]>={
  workInterval:['专注时长','Focus duration'],shortBreakInterval:['短休息时长','Short break duration'],
  longBreakInterval:['长休息时长','Long break duration'],longBreakPomodoros:['长休息间隔','Long break cadence'],
  autoWorkEnabled:['自动开始专注','Auto-start focus'],autoBreakEnabled:['自动开始休息','Auto-start breaks'],
  banBreakEnabled:['禁用休息','Disable breaks'],isCountdown:['计时模式','Timer mode'],
  completeSoundEnabled:['任务完成音效','Task completion sound'],workAlarm:['专注结束铃声','Focus alarm'],
  breakAlarm:['休息结束铃声','Break alarm'],bgMusic:['背景白噪声','Background noise'],
  ringtoneVolume:['提示音音量','Alert volume'],whiteNoiseVolume:['白噪声音量','White noise volume'],
  isDarkMode:['深色模式','Color mode'],theme:['内置背景','Built-in wallpaper'],
};
type Translate=(zh:string,en:string)=>string;
const categoryName=(t:Translate,category:PresetCategory)=>({
  timer:t('计时与休息','Focus and breaks'),sound:t('声音','Sounds'),appearance:t('外观','Appearance'),
})[category];

export function SettingsPresets(){
  const {services,busy,blocked}=useWorkspace();
  const t:Translate=(zh,en)=>services.language.locale.startsWith('zh')?zh:en;
  useSyncExternalStore(services.presets.subscribe,services.presets.getSnapshot);
  const [intent,setIntent]=useState<Intent|null>(null);
  let presets:readonly SettingPreset[]|null=null;
  try { presets=services.presets.list(); } catch { /* A damaged collection must be reported instead of shown as empty. */ }
  return <section className="settings-presets" aria-label={t(...presetLabel)}>
    <h2>{t(...presetLabel)}</h2>
    {presets===null?<p role="alert">{t('无法读取预设。请刷新后重试。','Could not read presets. Reload and try again.')}</p>:<>
      <button type="button" disabled={busy||blocked||presets.length>=presetLimit} onClick={()=>setIntent({kind:'create'})}>
        {t('创建预设','Create preset')}
      </button>
      {presets.length>=presetLimit&&<p>{t('预设数量已达上限。','The preset limit has been reached.')}</p>}
      {presets.length===0&&<p>{t('还没有预设。','No presets yet.')}</p>}
      <ul>{presets.map(preset=><li key={preset.id}>
        <strong>{preset.name}</strong>
        <small>{preset.categories.map(category=>categoryName(t,category)).join(' · ')}</small>
        <div className="preset-actions">
          {([
            ['apply',t('预览并应用','Preview and apply')],['rename',t('重命名','Rename')],
            ['copy',t('复制','Copy')],['remove',t('删除','Delete')],
          ] as const).map(([kind,label])=><button key={kind} type="button" aria-label={label+' · '+preset.name}
            disabled={busy||blocked||kind==='copy'&&presets.length>=presetLimit} onClick={()=>setIntent({kind,preset})}>
            {label}
          </button>)}
        </div>
      </li>)}</ul>
    </>}
    {intent&&<PresetDialog intent={intent} close={()=>setIntent(null)}/>}
  </section>;
}
function PresetDialog({intent,close}:{intent:Intent;close:()=>void}) {
  const {services,text,busy,blocked}=useWorkspace();
  const t:Translate=(zh,en)=>services.language.locale.startsWith('zh')?zh:en;
  const preset='preset' in intent?intent.preset:null;
  const applying=intent.kind==='apply', creating=intent.kind==='create';
  const [name,setName]=useState(intent.kind==='copy'?t('副本','Copy')+' '+intent.preset.name.slice(0,54):preset?.name??'');
  const [selected,setSelected]=useState<PresetCategory[]>(preset?.categories??categories);
  const [pending,setPending]=useState(false),[error,setError]=useState('');
  const [review,setReview]=useState<{selection:PresetCategory[];plan:Review}|null>(null),[retry,setRetry]=useState(0);
  const plan=review?.selection===selected?review.plan:null;
  const code=(error:unknown)=>typeof error==='object'&&error!==null&&'code' in error?String(error.code):'failed';
  useEffect(()=>{
    if(!applying||!preset||!selected.length)return;
    let live=true;
    void services.presets.prepareApply(preset.id,selected).then(newPlan=>{
      if(live)setReview({selection:selected,plan:newPlan});
    },failure=>{if(live)setError(code(failure))});
    return()=>{live=false};
  },[applying,preset,selected,retry,services]);
  const titles={
    create:t('创建预设','Create preset'),rename:t('重命名预设','Rename preset'),copy:t('复制预设','Copy preset'),
    remove:t('删除预设','Delete preset'),apply:t('预览预设差异','Preview preset changes'),
  };
  function value(field:string,item:PresetValue) {
    if(field==='theme')return item===null?t('自定义或未知背景','Custom or unknown wallpaper'):String(item);
    if(field==='isDarkMode')return item===null?t('跟随系统','Follow system'):item?t('深色','Dark'):t('浅色','Light');
    if(field==='isCountdown')return item?t('倒计时','Countdown'):t('正计时','Count up');
    if(typeof item==='boolean')return item?t('开','On'):t('关','Off');
    if(typeof item==='string'&&/^(alm|bgm)_/.test(item))return services.language.legacyText(item);
    if(typeof item==='number'&&field.endsWith('Interval'))return item%60===0?item/60+' '+t('分钟','min'):item+' '+t('秒','s');
    if(field.endsWith('Volume'))return item+'%';
    return String(item);
  }
  const message=error==='preset-stale'?t('设置或预设已经变化。请重新预览或重新打开。','Settings or the preset changed. Review again or reopen.'):
    error==='preset-recovery'?t('有待恢复的设置操作。请刷新。','Settings recovery is pending. Reload to continue.'):
    error==='preset-limit'?t('预设数量已达上限。','The preset limit has been reached.'):
    error==='preset-name'?t('请输入有效的预设名称。','Enter a valid preset name.'):
    error?t('操作未完成。请重试。','The operation did not finish. Try again.'):'';
  const canSubmit=!pending&&!busy&&!blocked&&(applying?!!plan?.changes.length:
    intent.kind==='remove'||!!name.trim()&&(!creating||selected.length>0));
  async function submit(){
    if(!canSubmit)return;
    setPending(true);setError('');
    try {
      switch(intent.kind){
      case 'create':await services.presets.create(name,selected);break;
      case 'rename':await services.presets.rename(intent.preset.id,name,intent.preset.name);break;
      case 'copy':await services.presets.copy(intent.preset.id,name);break;
      case 'remove':await services.presets.remove(intent.preset.id,intent.preset.name);break;
      case 'apply':await plan!.apply();break;
      }
      close();
    } catch(failure){
      setError(code(failure));
      if(applying)setReview(null);
    } finally {setPending(false)}
  }
  return <Dialog className="legacy-backup-dialog local-data-check preset-dialog" title={titles[intent.kind]} close={()=>{if(!pending)close()}}>{dismiss=>
    <form onSubmit={event=>{event.preventDefault();void submit()}}>
      <div className="preset-dialog-body">
        {(creating||intent.kind==='rename'||intent.kind==='copy')&&<label className="preset-name">
          {t('名称','Name')}<input value={name} maxLength={presetNameLimit} required disabled={pending} onChange={event=>setName(event.target.value)}/>
        </label>}
        {preset&&(intent.kind==='remove'||applying)&&<p className="preset-item-title">{preset.name}</p>}
        {(applying||creating)&&<fieldset className="preset-categories" disabled={pending}>
          <legend>{applying?t('应用类别','Apply categories'):t('保存类别','Save categories')}</legend>
          {(applying?preset!.categories:categories).map(category=><label key={category}>
            <input type="checkbox" checked={selected.includes(category)} onChange={event=>{
              setError('');setReview(null);
              setSelected(event.target.checked?[...selected,category]:selected.filter(item=>item!==category));
            }}/>{categoryName(t,category)}
          </label>)}
        </fieldset>}
        {creating&&<p>{t('外观可保存显示模式和当前内置背景。自定义图片不会写入预设。','Appearance saves the color mode and any selected built-in wallpaper. Custom images stay out of presets.')}</p>}
        {applying&&<>
          <p>{t('计时和休息设置从下次新会话生效，当前进行中或暂停的会话继续使用原有配置。','Focus and break settings take effect with the next new session. Running or paused sessions keep their current configuration.')}</p>
          {selected.length>0&&!plan&&!error&&<p role="status">{t('正在读取差异…','Reading changes…')}</p>}
          {plan&&(plan.changes.length>0?<table className="legacy-backup-analysis">
            <caption>{t('将修改的设置','Settings that will change')}</caption>
            <thead><tr><th scope="col">{t('设置','Setting')}</th><th scope="col">{t('当前','Current')}</th><th scope="col">{t('应用后','After applying')}</th></tr></thead>
            <tbody>{plan.changes.map(change=><tr key={change.field}><th scope="row">{t(...labels[change.field])}</th>
              <td>{value(change.field,change.from)}</td><td>{value(change.field,change.to)}</td></tr>)}</tbody>
          </table>:<p>{t('所选类别没有差异。','The selected categories have no changes.')}</p>)}
        </>}
        {intent.kind==='remove'&&<p>{t('删除这条预设会保留当前设置。','Deleting this preset keeps your current settings.')}</p>}
        {message&&<p role="alert">{message}</p>}
      </div>
      <footer>
        <button type="button" onClick={dismiss} disabled={pending}>{text.cancel}</button>
        {applying&&error&&selected.length>0&&<button type="button" disabled={pending} onClick={()=>{setError('');setReview(null);setRetry(n=>n+1)}}>
          {t('重新预览','Review again')}
        </button>}
        <button type="submit" className="primary" disabled={!canSubmit}>{intent.kind==='remove'?t('确认删除','Confirm deletion'):
          applying?t('应用所选类别','Apply selected categories'):t('保存','Save')}</button>
      </footer>
    </form>
  }</Dialog>;
}
