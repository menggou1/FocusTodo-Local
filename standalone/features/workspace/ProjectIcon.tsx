import today from '../../../public/img/project-today.png';
import tomorrow from '../../../public/img/project-tomorrow.png';
import week from '../../../public/img/project-week.png';
import planned from '../../../public/img/project-upcoming.png';
import someday from '../../../public/img/project-someday.png';
import overdue from '../../../public/img/project-overdue.png';
import seven from '../../../public/img/project-next7days.png';
import high from '../../../public/img/project-priority-high.png';
import medium from '../../../public/img/project-priority-medium.png';
import low from '../../../public/img/project-priority-low.png';
import all from '../../../public/img/project-all.png';
import calendar from '../../../public/img/project-calendar.png';
import history from '../../../public/img/prj-history.png';
import tasks from '../../../public/img/project-tasks.png';
import project from '../../../public/img/project.png';
import folder from '../../../public/img/folder.png';

const icons: Record<number, string> = { 1000: project, 2000: folder, 4000: today, 4001: tomorrow, 4002: planned, 4003: someday, 4004: seven, 4006: overdue, 4007: week, 5001: low, 5002: medium, 5003: high, 7000: all, 7001: calendar, 7003: history, 7005: tasks };
export function ProjectIcon({type,color}:{type:number;color?:string}){if(type===7006)return <svg className="workspace-nav-icon workspace-trash-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M5 7h14M9 7V4.5h6V7m2.5 0-.8 12h-9.4L6.5 7M10 10.5v5.5m4-5.5v5.5"/></svg>;if(type===2000)return <span className="workspace-nav-icon legacy-folder-color" style={{backgroundColor:'#'+(color||'aebdc3').replace('#','')}}/>;if(type===3000)return <span className="workspace-nav-icon workspace-tag-color" style={{backgroundColor:'#'+(color||'aeaeae').replace('#','')}}/>;if(type===1000&&color)return <span className="workspace-nav-icon workspace-project-color"><i style={{background:'#'+color.replace('#','')}}/></span>;return <img className="workspace-nav-icon" src={icons[type]||project} alt=""/>;}
