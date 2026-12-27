# FocusTodo 3.0.0

[更新记录](../CHANGELOG.md) · [English](../en/releases/UPDATE-3.0.0.md)

2026-12-27（Asia/Shanghai），作者 Lexible。

- 新增任务、子任务、专注记录、日程和清单回收。完整清空在同一事务中处理已核验对象、永久 ID 防护、保留记录的解绑和暂停额度的放弃。
- 将权威阳光账本迁入业务库。普通专注可按原成熟时间暂停待领阳光，确认恢复或永久放弃，并在 V3 中保留来源防护。
- 扩展 V3 分块备份、恢复检查和只读启动后的应急数据救援。
- 新增图片完整性检查、隔离资源准备及存储空间预检。
- 完善设置预设、报表原始专注记录导出与历史记录加载性能。
- 增加存储版本保护和并发启动校验，并修复任务与报表交互问题。
- 完善 V3 逐记录解码、逻辑大小核验及恢复路径。应急救援支持声音设置、自定义壁纸及原图和缩略图、符合条件的首个重复任务与独立日期分卷。
- 调整回收站排序及清空入口、工作区拖放、报表导出菜单、账号数据管理和森林阳光显示。
- 保留现有 12 级原始树木和静态图鉴。森林装饰安排到 3.1.0，详见 [3.0.0 计划](../plan/3.0.0.md#森林装饰与各等级树木外观)。

Windows Chromium、Firefox、WebKit 通过合成资料的账本切换、关联任务和清单恢复、清空与 V3 往返。Windows Chromium 另通过 1,600 条分卷历史的独立恢复。V07 强制门禁已在 Windows Edge 的真实长期库隔离副本通过两条正式升级、故障恢复及独立回退验收。开发基线与候选工程证据分别见 [9765d65 的 CI](https://github.com/menggou1/FocusTodo-Local/actions/runs/50736761946) 和 [冻结审核](https://github.com/menggou1/FocusTodo-Local/blob/dev/docs/acceptance/3.0.0-freeze-audit.md)。

原冻结候选为 `81051698bc48b0e79a1654e56f2feba794b7a6b8`。正式候选在其上纳入已授权的交互调整和独立的 P2 待办登记。专项覆盖回收站删除时间排序、未知删除时间、清空确认和取消、拖放取消与跨区域、报表导出菜单、账号备份入口及森林首帧。原 V07 的迁移、备份格式、删除事务和账本规则未改，原隔离副本证据继续适用。最终完整矩阵及独立门禁以发布分支同 SHA 的运行记录为准。[原冻结 CI](https://github.com/menggou1/FocusTodo-Local/actions/runs/51955249950) · [交互调整](https://github.com/menggou1/FocusTodo-Local/commit/d8b8e9717290c4d99e28b08bac0bebc94c2f62a3) · [正式候选 CI](https://github.com/menggou1/FocusTodo-Local/actions?query=branch%3Arelease%2F3.0.0)

本地组合测试中，永久删除预检的键盘用例曾在菜单获得焦点前发出 Enter。独立复跑通过，并为测试补加菜单就绪等待；预检内容、只读保护和焦点断言均保留。

首个正式候选 `01f6dd7` 的三项 Node 24 作业都因旧测试要求拖放预览降为 42% 透明度而失败。现有交互要求预览不闪烁，修正后的回归断言核对整个拖放过程保持全不透明，以及投放后向目标中心移动并淡出的几何和时序。Chromium、Firefox、WebKit 定向复验通过。最终候选重新执行完整矩阵。[首轮失败记录](https://github.com/menggou1/FocusTodo-Local/actions/runs/52091178226)

第二个候选 `d3695a8` 通过了拖放回归，后续设置用例因仍尝试打开已迁移的独立数据标签而失败。导入测试现从账号进入，保留文件取消、错误、正常导入和安全备份断言。Chromium、Firefox、WebKit 的设置回归均通过。[第二轮失败记录](https://github.com/menggou1/FocusTodo-Local/actions/runs/52092658169)

固定 4 GiB 整机专项延期至 3.1.0。真实 Safari 专项延期至有对应设备时。两项均未验收，均不阻断 3.0.0 冻结。受限整机上接近备份上限时的实际内存余量及恢复表现、真实 Safari 的兼容性和系统集成仍未证实。现有 Playwright WebKit 证据只覆盖自动化范围。性能阈值、32 MiB 备份限制、完整性校验、事务回滚、内存不足保护及既有应急救援范围继续适用。未完成事项统一见 [BACKLOG](../BACKLOG.md)。
