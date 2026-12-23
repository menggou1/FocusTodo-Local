import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {CoreServices,EmergencySettingsExport,EmergencySettingsSummary,EmergencySettingField,EmergencySettingValue} from '../../services/core.mjs';
import {Dialog,DialogTile,useWindowClose} from './Dialog';
import {useWorkspace} from './Context';

export const emergencySettingsExportLabel=['应急导出基础计时设置','Emergency timer defaults export'] as const;
export const emergencySettingsRestoreLabel=['恢复应急基础计时设置','Restore emergency timer defaults'] as const;
export const emergencyAppearanceExportLabel=['应急导出基础外观设置','Emergency appearance export'] as const;
export const emergencyAppearanceRestoreLabel=['恢复应急基础外观设置','Restore emergency appearance'] as const;
export const emergencyBehaviorExportLabel=['应急导出计时行为设置','Emergency timer behavior export'] as const;
export const emergencyBehaviorRestoreLabel=['恢复应急计时行为设置','Restore emergency timer behavior'] as const;
export const emergencySoundExportLabel=['应急导出声音设置','Emergency sound settings export'] as const;
export const emergencySoundRestoreLabel=['恢复应急声音设置','Restore emergency sound settings'] as const;
export const emergencyAvatarExportLabel=['应急导出头像','Emergency avatar export'] as const;
export const emergencyAvatarRestoreLabel=['恢复应急头像','Restore emergency avatar'] as const;
type Access=CoreServices['emergencySettings'];
type Preview=Awaited<ReturnType<Access['prepare']>>;
type Scope='timer'|'appearance'|'behavior'|'avatar'|'sound';
type Props={scope:Scope;close():void;locale:string;source?:EmergencySettingsExport;target?:Access;run?:(action:()=>Promise<unknown>)=>Promise<boolean>;busy?:boolean;blocked?:boolean};
export function EmergencySettingsDialog({close,scope}:{close():void;scope:Scope}){
    const {services,run,busy,blocked}=useWorkspace();
    const targets={timer:services.emergencySettings,appearance:services.emergencyAppearance,behavior:services.emergencyTimerBehavior,avatar:services.emergencyAvatar,sound:services.emergencySound};
    return <EmergencySettingsPanel close={close} locale={services.language.locale} scope={scope} target={targets[scope]} run={run} busy={busy} blocked={blocked}/>;
}
export function EmergencySettingsPanel({close,locale,source,target,run,busy=false,blocked=false,scope}:Props){
    const t=(zh:string,en:string)=>locale.startsWith('zh')?zh:en;
    const appearance=scope==='appearance',behavior=scope==='behavior',avatar=scope==='avatar',sound=scope==='sound';
    const titles={appearance:[emergencyAppearanceExportLabel,emergencyAppearanceRestoreLabel],
        timer:[emergencySettingsExportLabel,emergencySettingsRestoreLabel],behavior:[emergencyBehaviorExportLabel,emergencyBehaviorRestoreLabel],
        avatar:[emergencyAvatarExportLabel,emergencyAvatarRestoreLabel],sound:[emergencySoundExportLabel,emergencySoundRestoreLabel]};
    const [titleZh,titleEn]=titles[scope][source?0:1];
    const title=t(titleZh,titleEn);
    const fileScopes={appearance:'appearance-display',timer:'timer-defaults',behavior:'timer-behavior',avatar:'profile-avatar',sound:'sound-settings'};
    const closing=useWindowClose(close,!!source),input=useRef<HTMLInputElement>(null),body=useRef<HTMLDivElement>(null);
    const live=useRef(true),revision=useRef(0),job=useRef<AbortController|null>(null);
    const [working,setWorking]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<EmergencySettingsSummary>(),[preview,setPreview]=useState<Preview>(),[restored,setRestored]=useState(false);
    const info=source?result:preview?.summary;
    useEffect(()=>{live.current=true;return()=>{live.current=false;revision.current++;job.current?.abort()}},[]);
    useEffect(()=>{const stop=()=>{revision.current++;job.current?.abort()};addEventListener('pagehide',stop);return()=>removeEventListener('pagehide',stop)},[]);
    useLayoutEffect(()=>{if((info||restored||error)&&body.current)body.current.scrollTop=body.current.scrollHeight},[info,restored,error]);
    const supported=(source??target)?.supported;
    const labels:Partial<Record<EmergencySettingField,string>>=avatar?{portrait:t('头像','Avatar')}:appearance?{isDarkMode:t('主题模式','Theme mode')}:behavior?{
        autoWorkEnabled:t('自动开始专注','Auto-start focus'),autoBreakEnabled:t('自动开始休息','Auto-start breaks'),
        banBreakEnabled:t('禁用休息','Disable breaks'),isCountdown:t('倒计时模式','Countdown mode'),
    }:sound?{
        completeSoundEnabled:t('任务完成提示音','Task completion sound'),workAlarm:t('专注结束铃声','Focus alarm'),
        breakAlarm:t('休息结束铃声','Break alarm'),bgMusic:t('白噪音','White noise'),
        ringtoneVolume:t('铃声音量','Alarm volume'),whiteNoiseVolume:t('白噪音音量','White noise volume'),
    }:{
        workInterval:t('专注时长','Focus duration'),shortBreakInterval:t('短休息时长','Short break duration'),
        longBreakInterval:t('长休息时长','Long break duration'),longBreakPomodoros:t('长休息间隔番茄数','Long break cadence'),
    };
    const format=(field:EmergencySettingField,value:EmergencySettingValue|null)=>{
        if(field==='portrait')return typeof value==='string'&&/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/.test(value)?
            <img width={40} height={40} alt={t('头像','Avatar')} src={value}/>:t('未设置或无法预览','Not set or unavailable');
        if(field==='isDarkMode')return value===null?t('未存储（跟随系统）','Not stored (follow system)'):value?t('深色','Dark'):t('浅色','Light');
        if(value===null)return t('未存储（沿用应用默认值）','Not stored (app default)');
        if(typeof value==='boolean')return value?t('开启','On'):t('关闭','Off');
        if(sound)return typeof value==='number'?String(value)+'%':String(value);
        return String(value)+(field==='longBreakPomodoros'?t(' 个',' sessions'):t(' 秒',' s'));
    };
    const errors:Record<string,string>={
        'rescue-size':avatar?t('文件超出 4 MiB 范围。','File exceeds the 4 MiB limit.'):t('文件超出 4 KiB 范围。','File exceeds the 4 KiB limit.'),
        'rescue-format':t('格式不符、重复键或结构损坏。','Wrong format, duplicate keys or damaged structure.'),
        'rescue-checksum':t('校验和不匹配。','Checksum mismatch.'),
        'rescue-empty':appearance?t('未存储明确的明暗模式（跟随系统），没有可导出的设置；不会生成批次或猜测模式。','No explicit light/dark mode is stored (follow system). No batch was produced; the mode is not guessed.'):t('没有任何已存储的受支持值，未生成批次。','No supported stored values; no batch was produced.'),
        'rescue-incomplete':t('设置范围或缺漏标记不一致，拒绝整批。','Settings scope or missing-field declarations conflict; the entire batch is rejected.'),
        'rescue-settings-value':avatar?t('头像或原图无法完整校验，已拒绝整批。','The avatar or its original could not be verified. The batch was rejected.'):appearance?t('发现不合规的外观值，拒绝整批，不猜测或填默认。','An invalid appearance value was found. The entire batch is rejected, without guessing or filling defaults.'):behavior?t('发现不合规的计时行为值，已拒绝整批。','An invalid timer behavior value was found. The entire batch was rejected.'):sound?t('发现不合规的声音设置值，已拒绝整批。','An invalid sound setting was found. The entire batch was rejected.'):t('发现不合规的计时设置值，拒绝整批，不猜测或填默认。','An invalid timer default was found. The entire batch is rejected, without guessing or filling defaults.'),
        'image-resource':t('头像资源或引用核验失败。','Avatar resource or reference verification failed.'),
        'rescue-conflict':t('目标设置已变化，请重新选择文件并预览。','Destination settings changed. Choose the file again and review.'),
        'preset-recovery':t('存在待恢复的设置日志，请保留资料并刷新。','A settings recovery journal is pending. Keep the data and reload.'),
        'incompatible-client':t('无法核实兼容的受保护资料库。','A compatible protected library could not be verified.'),
        'resource-version':t('目标库未通过当前版本保护检查，请保留资料并刷新。','The destination did not pass the current version check. Keep the data and reload.'),
        'rescue-busy':t('资料维护中或被占用。','Data maintenance is pending or busy.'),
        failed:t('操作未完成。请检查维护状态和存储容量后重试。','Operation did not complete. Check maintenance status and storage availability, then retry.'),
    };
    function cancel(){revision.current++;job.current?.abort();setWorking(false);setError('')}
    function dismiss(){if(busy)return;live.current=false;revision.current++;job.current?.abort();closing.close()}
    function failure(value:unknown){setError((value as {code?:string})?.code||'failed')}
    async function start(file?:File){
        if(!supported||working||busy||blocked)return;
        job.current?.abort();const seq=++revision.current,controller=new AbortController();job.current=controller;
        setWorking(true);setError('');setResult(undefined);setPreview(undefined);setRestored(false);
        try{
            if(source){
                const output=await source.exportSettings(controller.signal);
                if(!live.current||revision.current!==seq)return;
                const url=URL.createObjectURL(output.file),link=document.createElement('a');
                try{link.href=url;link.download='FocusTodo-emergency-'+fileScopes[scope]+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ftrescue';document.body.append(link);link.click()}
                finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
                setResult(output.summary);
            }else if(target&&file){
                const checked=await target.prepare(file,controller.signal);
                if(live.current&&revision.current===seq)setPreview(checked);
            }
        }catch(value){if(live.current&&revision.current===seq)failure(value)}
        finally{if(live.current&&revision.current===seq)setWorking(false)}
    }
    async function apply(){
        if(!preview||!run||restored||busy||blocked||working)return;
        setError('');
        const ok=await run(async()=>{try{await preview.restore()}catch(value){failure(value);throw value}});
        if(!live.current)return;
        if(ok)setRestored(true);else setPreview(undefined);
    }
    const className='legacy-backup-dialog local-data-check v3-backup-dialog emergency-list-dialog emergency-settings-dialog';
    const content=<form onSubmit={event=>{event.preventDefault();void(source?start():apply())}}>
      <div className="v3-backup-scroll"><div ref={body} className="v3-backup-body" data-local-scroll tabIndex={0}>
        <p>{avatar?t('独立 1/1 头像批次，最多 4 MiB，保留头像和已有内嵌原图。','Independent 1/1 avatar batch, up to 4 MiB, including any embedded original.'):appearance?t('独立 1/1 批次，最多 4 KiB，仅包含已明确存储的浅色或深色模式。跟随系统没有存储值，不猜测或补造；不包含壁纸、主题库、缩放或其他外观项。','Independent 1/1 batch, at most 4 KiB, containing only an explicitly stored light or dark mode. Follow system has no stored value; it is not guessed or synthesized. Wallpapers, theme library, scaling and other appearance fields are excluded.'):behavior?t('独立 1/1 批次，最多 4 KiB，包含已存储的自动开始专注、自动开始休息、禁用休息及倒计时开关。缺失项会在预览中列出。','Independent 1/1 batch, at most 4 KiB. Includes stored auto-start focus, auto-start breaks, disable breaks and countdown switches. The preview lists missing values.'):sound?t('独立 1/1 批次，最多 4 KiB，包含已存储且通过校验的六项声音设置。缺失项会在预览中列出。','Independent 1/1 batch, at most 4 KiB, containing six validated stored sound settings. The preview lists missing values.'):t('独立 1/1 批次，最多 4 KiB，仅包含已存储且通过校验的四项基础计时设置。缺少的项明确列出，恢复时不覆盖；任何不合规值或结构冲突均拒绝整批。','Independent 1/1 batch, at most 4 KiB, containing only stored, validated values for four timer defaults. Missing fields are listed and left untouched; invalid values or structural conflicts reject the entire batch.')}</p>
        <p>{avatar?t('仅保存头像。文件未加密，不能作为覆盖或清空数据库的完整凭据。','Contains only the avatar. Keep the unencrypted file secure. It cannot authorize replacement or deletion of a library.'):t('不含其他设置、图片、预设、身份、联网同意、锁和版本标记、活动计时、业务记录或阳光。未加密，校验和不等于认证；应急档不是完整 V3，不能放行覆盖或清空。','Excludes other settings, images, presets, identity, network consent, locks and version markers, active timers, business records and sunlight. Unencrypted, checksum is not authentication. Not a full V3 backup and cannot authorize replacement or deletion.')}</p>
        {!source&&<><p>{avatar?t('在独立正常资料库中确认更换头像，原头像在确认前保持不变。','Confirm the avatar replacement in a separate working library. The current avatar stays in place until confirmation.'):appearance?t('请先关闭旧版标签页，在独立正常资料库恢复。仅恢复预览中的明暗模式，其他设置不变。确认后当前界面立即采用该模式。','Close older application tabs first and restore in a separate working library. Only the previewed light/dark mode is restored. Other settings stay unchanged; the interface adopts the mode after confirmation.'):behavior?t('请先关闭旧版标签页，在独立正常资料库恢复。已建立的计时会话保留原设置，下次新会话采用恢复的开关。','Close older application tabs first and restore in a separate working library. Existing timer sessions keep their settings. The next new session uses the restored switches.'):sound?t('请先关闭旧版标签页，在独立正常资料库恢复。确认后应用预览中的声音设置。','Close older application tabs first and restore in a separate working library. Confirmation applies the previewed sound settings.'):t('请先关闭旧版标签页，在独立正常资料库恢复。仅覆盖预览中的设置值，当前计时不变；后续计时按原有规则使用新默认值，任务自有时长不变。','Close older application tabs first and restore in a separate working library. Only previewed setting values are replaced. The active timer is unchanged. Future timers use the new defaults under the existing rules; task-specific durations are unchanged.')}</p>
          <button type="button" disabled={busy||blocked||working} onClick={()=>input.current?.click()}>{t('选择应急文件','Choose emergency file')}</button>
          <input ref={input} hidden type="file" accept=".ftrescue,application/octet-stream" aria-label={t('应急文件','Emergency file')} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void start(file)}}/>
        </>}
        {!supported&&<p role="alert">{t('当前环境不支持完整性校验。','Integrity checks are unavailable.')}</p>}
        {working&&<p role="status">{t('正在读取并校验…','Reading and checking…')}</p>}
        {info&&<section aria-label={t('批次摘要','Batch summary')}>
          <p>{avatar?t('批次 1/1 · 头像','Batch 1/1 · Avatar'):appearance?t('批次 1/1 · 基础外观设置','Batch 1/1 · Appearance'):behavior?t('批次 1/1 · 计时行为设置','Batch 1/1 · Timer behavior'):sound?t('批次 1/1 · 声音设置','Batch 1/1 · Sound settings'):t('批次 1/1 · 基础计时设置','Batch 1/1 · Timer defaults')} · {info.created}</p>
          <table className="legacy-backup-analysis"><caption>{t('设置范围','Setting scope')}</caption><tbody>{(Object.keys(labels) as EmergencySettingField[]).map(field=><tr key={field}>
            <th scope="row">{labels[field]}</th><td>{info.missing.includes(field)?t('缺失 · 不恢复','Missing · untouched'):
              preview?<>{format(field,preview.changes.find(row=>row.field===field)!.from)} → {format(field,info.values[field]!)}</>:format(field,info.values[field]!)}</td>
          </tr>)}</tbody></table>
          <p>{source?t('已生成 SHA-256 校验和（非认证）','SHA-256 checksum generated (not authentication)'):t('SHA-256 完整性校验通过（非认证）','SHA-256 integrity check passed (not authentication)')}</p>
        </section>}
        {result&&<p role="status">{t('已发起下载，请确认文件已保存。','Download started. Confirm the file was saved.')}</p>}
        {restored&&<p role="status">{avatar?t('已恢复预览中的头像。','Previewed avatar restored.'):appearance?t('已恢复预览中的基础外观设置。','Previewed appearance restored.'):behavior?t('已恢复预览中的计时行为设置。','Previewed timer behavior restored.'):sound?t('已恢复预览中的声音设置。','Previewed sound settings restored.'):t('已恢复预览中的基础计时设置。','Previewed timer defaults restored.')}</p>}
        {error&&<p role="alert" className="legacy-backup-error">{errors[error]||errors.failed}</p>}
      </div></div>
      <footer><button type="button" disabled={busy} onClick={working?cancel:dismiss}>{working?t('取消','Cancel'):t('关闭','Close')}</button>
        <button className="primary" disabled={!supported||working||busy||blocked||(!source&&(!preview||restored))}>{source?t('下载应急批次','Download emergency batch'):t('确认恢复设置','Restore checked settings')}</button></footer>
    </form>;
    return source?<section className={'workspace-dialog '+className+' rescue-card'} aria-label={title}><header className="legacy-dialog-tile-heading"><DialogTile/><h2>{title}</h2></header>{content}</section>:
        <Dialog appTile className={className} title={title} motion={closing.motion} close={dismiss}>{content}</Dialog>;
}
