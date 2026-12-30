# 医小修新报修 · 规格与实施计划

2026-12-31　员工扫码、动态目录核实与进度卡的当前决定见 [ADR-0073](../../adr/0073_native_workbench_identity.md) 和 [092 手册](../../docs/runbooks/human-workbench-runtime.md#092-代录身份与通知)。代码交付、现场启用和真实通知分开验收。


**八轮产品决定已确认。** 本地基线为 78bb0269，记录于 2026-12-29。已发布[规格 #318](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/318)，六个工作包的 [39 张实施票](tickets/README.md) 均为其直接子 Issue。发布时已逐票核对 154 条验收条件和 62 条 GitHub 原生阻塞关系。任务状态、领取和依赖以 GitHub 为准。当时尚未开始实施。

**2026-12-30 交付更新。** [PR #358](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/358) 已合入主线 `0ea11aa8`，总需求与 39 张实施票均已关闭。查阅[合并复盘及运行边界](../../docs/retrospectives/2026-12-30.md)、[本地试点记录](../../docs/research/manual-report-directory-pilot.md)和[现行接口](../../docs/api/README.md)。

## 从这里阅读

2026-12-30 后续确认的[联系信息与身份分离规则](../../adr/0072_manual_contact_and_identity.md)更新了原先人号绑定和每日两次同步的约束。当前测试站见[加密联系资料与独立受理](../../docs/retrospectives/2026-12-30.md#加密联系资料与独立受理)，原决定表保留用于追溯。

| 想确认什么 | 阅读入口 |
| --- | --- |
| 谁能在什么条件下完成什么操作 | [需求规格和 53 条用户故事](spec.md) |
| 八轮中哪一项决定取代了早期建议 | [Q1–Q38 决定与逐票对照](decisions.md) |
| 人员绑定、本单资料、工单事实和操作恢复的边界 | [领域模型](domain.md) · [统一语言](../../CONTEXT.md) · [ADR-0071](../../adr/0071_manual_report_directory_and_recovery.md) |
| 读取、受理、核实、投递和错误恢复 | [技术架构及拟议接口](architecture.md) |
| 数据结构、发布兼容、历史 B 与回退 | [数据库与本机存储方案](database.md) |
| 实施顺序、任务范围、直接阻塞及逐票验收 | [六个工作包、GitHub 票号及依赖](tickets/README.md) |
| 端到端演示和测试策略 | [14 组整合场景](acceptance.md) · [现有基线和历史测量](baseline.md) |
| 目录与企微身份如何逐项核对 | [现场覆盖、合成结果与只读核对表](identity-coverage.md) · [启用情况和阻塞原因](../../docs/retrospectives/2026-12-30.md#现场分项启用) |

## 工作范围

报修人目录与企微身份、当前资料与随单资料、上次核实记录与当前授权必须分开判断。用户明确选择的最终方案包括 Q8 B 核实关联、Q13 B 历史可信补空、Q15 ComboBox、Q16 零点和正午、Q18 A 完整恢复、Q20 C 持续沿用旧版、Q23 B 五份草稿、Q27 A 本机加密、Q32 C 原页回执。早期讨论稿只用于追溯。

| 工作包 | 票号 | 票数 | 单票验收项 | 能独立证明的结果 |
| --- | --- | ---: | ---: | --- |
| 1 人员资料与身份合同 | 01–03 | 3 | 12 | 区分身份与联系资料，旧库兼容，电话和性别不相互阻断 |
| 2 通讯录同步与检索 | 04–10 | 7 | 28 | 获准人员可快速查找。更新失败仍能使用最后成功版本 |
| 3 企微关联与工单业务 | 11–19 | 9 | 36 | 普通、本人、复核和用户自报沿原来源办理，本人权益与通知独立 |
| 4 多草稿与异常恢复 | 20–25 | 6 | 24 | 多通来电切换、完整恢复、跨窗口和未知操作均不混淆 |
| 5 PC 录入和资料展示 | 26–34 | 9 | 35 | 在正式 PC 页面快速录入、识别同名、核对近期事项和连续办理 |
| 6 历史补全与综合验收 | 35–39 | 5 | 19 | 以同一候选证明权限、性能、历史补空和可回退性 |
| 合计 | 01–39 | 39 | 154 | 62 条直接阻塞关系，四个无前置入口 |

发布时无前置的四张实施票为 [#319](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/319)、[#321](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/321)、[#338](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/338)、[#344](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/344)。就绪标签只表达描述和验收准备程度。实施前要核对真实接口覆盖和字典。缺少现场授权时只使用隔离合成服务，明确标记缺口。后续可随依赖完成并行，不要求整包等待。旧稿、旧回执、已发布 SQL 和历史证据必须保全。

## 适用范围与变更控制

项目保持一个统一工单核心，沿用[人工首版范围](../mvp-release-simplification/README.md)、[当前架构基线](../../docs/architecture_baseline_status.md)和[现行 HTTP 目录](../../docs/api/README.md)。文档中的新增路由、字段名、数据库对象、组件样式及性能建议用于指导实现。没有在已确认产品决定中固定的具体实现细节，须经真实集成测试验证。相同功能的现行实现与目标不同处已在架构方案列出。

2026-12-29 的规格落档未改动正式业务、安装包、持久开关、SQL、测试路由或现场数据。新增的本机模拟与讨论结果不替代 PC、H5、原生桌面和真实收件验收。
