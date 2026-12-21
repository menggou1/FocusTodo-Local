# FocusTodo

浏览器本地专注清单 · 当前版本元数据 **2.2.1** · 作者 **Lexible** · [English](README_en.md)

[2.2.1 更新报告](docs/releases/UPDATE-2.2.1.md) · [3.0.0 开发记录](docs/NEXT-UPDATE.md)

FocusTodo 使用 React、TypeScript 和 Vite 从完整应用源码构建。任务、专注记录和设置保存在浏览器中，无需账号服务器。项目源自 [Lâm Ngọc Khương 的 FocusTodo 7.1.1](https://github.com/lamngockhuong/focustodo)，原版及完整历史保留在 `upstream/7.1.1`。

`dev` 已合入并由用户接受 3.0.0 开发成果；当前版本元数据仍为 2.2.1，尚无 3.0.0 正式版本 Tag。开发版功能与正式发行版可能不同，未完成的技术验证见[统一待办](docs/BACKLOG.md)。`dev` 用于日常集成。首次发布时，版本 Tag 指向已通过检查的远端 `release/x.x.x` HEAD。发布后将提交同步至 `main` 和 `dev`，Pages 只从 `main` 部署。完整流程见[维护指南](docs/MAINTENANCE.md)。

## 安装与运行

从 [Releases](https://github.com/menggou1/FocusTodo-Local/releases) 下载正式版便携 ZIP 或 tar.gz，并用同页的 SHA256SUMS.txt 核对文件。

便携 ZIP / tar.gz 解压后安装 Node.js 22.12+，运行 `node scripts/start.cjs` 或 `npm start`；无需安装 npm 依赖。Windows 可双击 `启动.bat`，macOS / Linux 可运行 `sh start.sh`。启动器默认打开 `http://127.0.0.1:5500/index.html`；无桌面环境使用 `--no-browser`，其他端口使用 `--port 5511`。Python 3.7+ 可用 `python scripts/serve-static.py` 作为备用服务。压缩包附有 `SHA256SUMS.txt`，不包含 Node/Python 运行时。

从源码运行需要先构建：

```powershell
npm ci
npm run build:release
npm run build
npm start
```

开发预览使用 `npm run dev`（5511）。它使用独立数据库和设置，拒绝读取日常数据。旧版 UI 对照由独立的 archive/1.9.4 归档提供，见[测试指南](docs/TESTING.md)。测试不得使用 5500 稳定服务。

[GitHub Pages](https://menggou1.github.io/FocusTodo-Local/) 仅由 `main` 的成功流水线部署。网页与本地地址的浏览器存储不同，通过备份迁移数据；不能直接双击 HTML 运行。

## 功能

- 清单、清单夹、标签、任务、子任务、优先级、重复、到期日和提醒。
- 倒计时/正计时、暂停与继续、休息、白噪音、计时组件及支持浏览器中的独立小窗。
- 日/周/月日程、快速创建、拖动安排、手动补记、已完成历史与报表。
- 本地专注森林、阳光收取和成就；功能开关控制顶部入口。
- 明暗主题、内置/上传壁纸；Bing 每日壁纸仅在主动开启外部联网后请求允许的来源。
- 完整 V3 二进制备份、旧版 JSON / Gzip 导入、2.2.1 有损兼容导出、体积检查及覆盖前安全备份确认。
- 跟随系统、简体中文和 English；其他既有系统语言词库缺项回退英文。

小组、云同步和在线排名不属于本地版。系统通知、声音、下载和 Document PiP 取决于浏览器及系统能力；减少动态效果设置会关闭相应动画。

## 数据与升级

正式构建继续使用 `PomodoroDB6` v3 和既有设置键。应用采用独立三段式版本号，来源版本为 7.1.1。数据库版本、备份格式和偏好 `Version='6.5'` 独立维护。同一浏览器、协议、主机名和端口下可继续使用原数据。更换 origin 需要导出并导入备份。开发预览使用 `FocusTodoStandalone.PomodoroDB6` 和 `FocusTodoStandalone.data.*`。

升级前导出并妥善保存完整备份。开发版使用未加密的 V3 `.ftbackup`，仍可导入旧 JSON 和 Gzip；回退 2.2.1 时使用隔离环境及有损兼容导出，详见[备份与回退](docs/GUIDE.md#30-备份与回退)。图片仍受浏览器存储配额限制。覆盖或清空前下载完整安全备份，并要求确认已保存且可读；取消会保留现有数据。清除站点存储会丢失本地内容。

计时会话持久化在 TimerSession；超过 5 分钟的执行中断需要确认，停止保存满足 25 秒门槛的有效专注片段。回退应先退出所有窗口并保留完整备份，不删除数据库来绕过兼容检查。

## 文档

| 内容 | 入口 |
|---|---|
| 安装、任务与专注使用 | [使用教程](docs/GUIDE.md) |
| 开发、打包、部署与版本规则 | [维护指南](docs/MAINTENANCE.md) |
| React 架构、服务与数据兼容 | [架构说明](docs/ARCHITECTURE.md) |
| 自动化、UI 对照与验证边界 | [测试说明](docs/TESTING.md) |
| 更新与历史证据 | [更新记录](docs/CHANGELOG.md) |
| 未完成工作及人工验收 | [统一待办](docs/BACKLOG.md) |

## 许可证

[MIT License](LICENSE)。保留 Lâm Ngọc Khương 与 Lexible 的版权声明。[第三方声明](THIRD-PARTY-NOTICES.txt)及构建包中的 `licenses/` 保留第三方许可文本。
