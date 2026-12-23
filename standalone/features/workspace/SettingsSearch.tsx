import {emergencyExportLabel,emergencyRestoreLabel,emergencyFocusExportLabel,emergencyFocusRestoreLabel} from './EmergencyListDialog';
import {emergencySettingsRestoreLabel,emergencyAppearanceRestoreLabel,emergencyBehaviorRestoreLabel,emergencyAvatarRestoreLabel,emergencySoundRestoreLabel} from './EmergencySettingsDialog';
import {wallpaperRestoreLabel} from './EmergencyWallpaperDialog';
import {presetLabel} from './SettingsPresets';
import {clearImageStageLabel} from './ClearImageStage';
import {storageHealthLabel} from './MigrationStorageCheck';
import catalog from '../../shared/catalog.json';

type Label = readonly [string,string];
const legacy=(key:keyof typeof catalog.english):Label=>[catalog.chinese[key],catalog.english[key]];
const local=(zh:keyof typeof catalog.local):Label=>[zh,catalog.local[zh]];
const pages:Record<string,{title:Label;items:Label[]}>={
  account:{title:legacy('usr_acct'),items:[legacy('usr_portrait'),legacy('usr_username'),['账号资料','Profile']]},
  data:{title:['数据管理','Data management'],items:[['导出数据','Export data'],['存储健康','Storage health'],['应急数据救援','Emergency data rescue'],['危险操作','Danger zone'],['导出旧版兼容备份（V2，有损）','Export legacy compatibility backup (V2, lossy)'],['数据检查','Data check'],['检查历史备份','Check historical backup'],['下载完整 V3 备份','Download full V3 backup'],['检查 V3 备份','Inspect V3 backup'],emergencyExportLabel,emergencyRestoreLabel,emergencyFocusExportLabel,emergencyFocusRestoreLabel,emergencySettingsRestoreLabel,emergencyAppearanceRestoreLabel,emergencyBehaviorRestoreLabel,emergencyAvatarRestoreLabel,emergencySoundRestoreLabel,wallpaperRestoreLabel,storageHealthLabel,clearImageStageLabel,['导入数据','Import data'],['删除数据','Delete data']]},
  general:{title:legacy('gen'),items:[['语言','Language'],legacy('gen_new_task_on_top'),local('桌面通知'),legacy('frt'),local('外部联网（实验性）')]},
  pomodoro:{title:legacy('pomo'),items:[legacy('pomo_len'),legacy('pomo_break_short'),legacy('pomo_break_long'),legacy('pomo_break_num'),legacy('pomo_auto_start'),legacy('pomo_auto_break'),legacy('pomo_ban_break'),local('任务完成提示音'),legacy('alm_work'),legacy('alm_break'),[local('提示音')[0]+'音量','Alert sound volume'],legacy('bgm'),['背景白噪声 · 音量','White noise volume']]},
  projects:{title:legacy('gen_project_management'),items:[['清单排序','List order'],['清单可见性','List visibility'],['回收站','Trash'],['删除清单','Delete list']]},
  appearance:{title:legacy('apr'),items:[legacy('apr_dark_mode'),legacy('apr_theme'),['本地上传 · 自定义壁纸','Upload image · Custom wallpaper'],['Bing 每日壁纸','Bing daily wallpaper']]},
  presets:{title:presetLabel,items:[presetLabel,['创建预设','Create preset'],['预览预设','Preview preset']]},
  about:{title:legacy('abt'),items:[['版本','Version'],['本地版作者 · GitHub 项目仓库','Local edition by · GitHub project repository'],['来源项目','Source project'],['许可与版权 · 第三方声明','Licenses and credits · Third-party notices'],['本地数据','Local data'],['下载官方版本','Download the official version'],['官方网站','Official Website'],['支持正版','Support the official app']]},
};

function display(label:Label,query:string,chinese:boolean){
  const primary=label[chinese?0:1],secondary=label[chinese?1:0];
  return !primary.toLowerCase().includes(query)&&secondary.toLowerCase().includes(query)?primary+' · '+secondary:primary;
}
function highlight(value:string,query:string){
  const parts=[],folded=value.toLowerCase();
  let start=0;
  for(let at=folded.indexOf(query);at>=0;at=folded.indexOf(query,start)){
    parts.push(value.slice(start,at),<mark key={at}>{value.slice(at,at+query.length)}</mark>);
    start=at+query.length;
  }
  return [...parts,value.slice(start)];
}
export function SettingsResults({query,chinese,open}:{query:string;chinese:boolean;open:(tab:string)=>void}){
  const needle=query.trim().toLowerCase();
  const matches=(label:Label)=>label.some(value=>value.toLowerCase().includes(needle));
  const groups=Object.entries(pages).map(([tab,page])=>({tab,title:page.title,items:matches(page.title)?page.items:page.items.filter(matches)})).filter(group=>group.items.length);
  return <section className="settings-results" aria-label={chinese?'搜索结果':'Search results'}>
    {groups.length===0&&<p role="status">{chinese?'没有匹配的设置':'No matching settings'}</p>}
    {groups.map(group=><section key={group.tab}><h3>{highlight(display(group.title,needle,chinese),needle)}</h3>
      {group.items.map(item=><button key={item[0]} onClick={()=>open(group.tab)}>{highlight(display(item,needle,chinese),needle)}</button>)}
    </section>)}
  </section>;
}
