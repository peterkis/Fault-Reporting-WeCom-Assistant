# 服务接口导航

查业务名称先读[统一语言](../../CONTEXT.md)。[术语对照](../domain-modeling/README.md#已退役的说法)标明哪些旧操作只适用于原单窗口或历史流程。

本目录是前端、后端和 Agent 查找交互接口的统一入口。先从 [完整 HTTP 索引](endpoint-index.md) 找到 `METHOD + PATH`，再阅读对应模块的请求、响应、权限和失败处理。路径必须连同宿主、装配模式一起使用。

初始清单核对日期：2026-10-07（Asia/Shanghai），源码基点：`3cf707945afac7392806f7d8dca3dfb6be94caad`。后续接口接入与验收见各模块文档及[逐票实施记录](../../plans/admin-workbench-integration/execution.md)。现场部署、开关、批准范围须另查当前运行配置和授权记录；接口已实现不表示已启用或允许真实发送。

## 工作台读取错误

| HTTP / 错误码 | 适用入口与处理 |
| --- | --- |
| 403 `P2_016_SCOPE_SNAPSHOT_CHANGED` | PC 的看板、服务目录和事项详情查询在角色或处理组快照变化时丢弃被拒查询的旧数据，保留会话、事项授权及草稿，按当前权限重读一次。连续漂移则停在错误状态。见[公共约定](conventions.md#请求响应与错误)。 |

## 按业务查找

统一关闭原因、处理中关闭与恢复：[关闭 / 恢复合同](workbench/closure.md)，前向替代旧取消自由文本和关闭不可恢复约束。

| 要做什么 | 文档 |
| --- | --- |
| 工作台按工单读取附件、服务端小图与原生播放 | [工单媒体](workbench/employee-media.md) |
| 搜索所有 HTTP 方法和路径 | [HTTP 索引](endpoint-index.md) |
| 确定宿主、认证、JSON、错误、时间、幂等、版本 | [公共约定与宿主](conventions.md) |
| 员工目录、预授权、首次核实与处理组 | [人员授权与处理组](workbench/staff.md) |
| 联系人、全部消息、手工分界、本人未读 | [联系人收件箱](workbench/conversation-inbox.md) · [连续消息和团队主题](workbench/conversation-inbox.md#连续消息和团队主题) |
| 人工接管、团队共享回复、内部备注、普通规则回复暂停 | [团队接管](workbench/conversation-inbox.md#团队接管) · [投递结果](workbench/conversation-inbox.md#规则回复与发送事实) |
| 原服务会话、单窗口指派与交接、回复恢复和安全收据 | [会话命令](workbench/conversations.md#会话命令) · [集中会话原合同](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| 代录工单原本人反馈未解决、重开轮次及原操作核对 | [代录工单的本人反馈](workbench/manual-member-feedback.md) |
| H5 等待补充通知报修人、提交补充通知处理人 | [补充提醒与轮次通知的区别](workbench/app-notifications.md#补充提醒与轮次通知) |
| 工单列表、详情、状态动作、双责任、通知投递 | [工单生命周期](workbench/tickets.md) |
| 获权通知异常队列、精确投递及工单编号/标题、会话报修人姓名 | [通知异常与关联来源（T32 / N3，默认关闭）](workbench/notification-exceptions.md) |
| 原H5／已核实代录本人 App 通知、当前资格、独立投递与安全详情（默认关闭） | [原来源应用通知](workbench/app-notifications.md)／[T25 执行记录](../../plans/admin-workbench-integration/execution/t25.md) |
| 工单共享下次行动（T37，本地定向验证完成，默认关闭） | [共享跟进时间](workbench/follow-up-schedules.md) |
| Bot单聊每轮首次责任／完工通知与真实隔离送达状态（默认关闭） | [轮次节点通知](workbench/tickets.md#bot-原报修人轮次通知读取wbint-t24)／[T24本地七项证据](../../plans/admin-workbench-integration/execution/t24.md) |
| 本人同时承接工单与明确选择的真实沟通、保留原沟通人、24h恢复与安全核对（默认关闭） | [关联沟通承接](workbench/tickets.md#明确选择关联沟通的本人承接wbint-t05) |
| 获权跨团队本人接管、人和实际有效组一起交接（默认关闭） | [T07 接管合同与本地验证](workbench/tickets.md#跨团队本人接管wbint-t07-source)：已实现，按独立接管能力条件挂载；[本地整票证据](../../plans/admin-workbench-integration/execution/t07.md)不代替现场授权 |
| 24h当前浏览器备注恢复、原UNKNOWN操作的只读核对 | [草稿与只读核对](workbench/tickets.md#当前浏览器草稿与只读核对wbint-t03) |
| 精确补充修订的团队待跟进、明确内部处置与可靠绑定回复（T36，默认关闭；本地证据待父验收） | [当前精确跟进合同](workbench/supplement-follow-up-design.md)／[原七执行记录](../../plans/admin-workbench-integration/execution/t36.md) |
| 本人实际看到材料后的独立阅读位置、原UUID安全核对与原 Session cursor（默认关闭） | [个人阅读位置](workbench/personal-read.md)／[T35执行记录](../../plans/admin-workbench-integration/execution/t35.md) |
| 人工复核、Contact Journey 与确定性决策 | [人工复核](workbench/manual-reviews.md) |
| 明确故障确认并原子开始、显式关联沟通、原用途24h恢复／安全核对（T15，默认关闭） | [复核到处理](workbench/manual-reviews.md#确认明确故障并开始处理wbint-t15默认关闭) |
| 新报修通讯录首次、定时及管理员主动同步，查询状态与历史（默认关闭） | [报修人通讯录](workbench/reporter-directory.md) |
| 新报修姓名、科室与候选续页（默认关闭） | [只读检索、授权清单与撤权](workbench/reporter-suggestions.md) |
| 新报修明确选中的人员、单人资料与消息资格（默认关闭） | [单人核实与按字段授权](workbench/reporter-selection.md) |
| 新报修中的同人未结工单（默认关闭） | [近期查询与查看原单](workbench/reporter-selection.md#近期未结工单) |
| 工作人员代录、经核实成员选择及本人立即处理（默认关闭） | [代录报修与候选、回执、恢复合同](workbench/manual-reports.md)；[T17](../../plans/admin-workbench-integration/execution/t17.md)／[T18 本地隔离证据](../../plans/admin-workbench-integration/execution/t18.md)／[T19 本地隔离证据](../../plans/admin-workbench-integration/execution/t19.md) |
| 公共故障候选、人工确认、报告关联、订阅 | [公共故障](workbench/incidents.md) |
| Incident 跟进及原 UUID 安全只读核对（默认关闭） | [公共故障回执](workbench/incidents.md#公共故障跟进wbint-t28) |
| Incident 内部处置（T30，默认关闭） | [内部处置合同](workbench/incident-internal-notes.md)；本地合成验证，当前授权内部输入/有界历史/原用途回执 |
| Incident 独立安全摘要、有效个人定向意图和按路结果（T31，默认关闭） | [显式公开进展](workbench/incident-public-progress.md)；本地合成实现，旧现场批准不覆盖新目的 |
| React 管理端三列看板与详情 | [WEB01 看板](workbench/board.md) |
| 全量获权搜索与组合筛选（T41，默认关闭；本地隔离验证，待父验收） | [当前 GET／只读 POST 合同与资源上限](workbench/search-source-forward.md)／[原七与分段证据](../../plans/admin-workbench-integration/execution/t41.md)／[619d冻结合同](workbench/search-design.md) |
| 看板合法动作与原表单路由（T42，默认关闭；本地定向验证，待父验收） | [当前合同与交互边界](workbench/board-legal-actions-design.md)／[原七与分段证据](../../plans/admin-workbench-integration/execution/t42.md)；不新增 HTTP 命令 |
| 本人显式关注／取消及当前获权“与我有关”（T34，默认关闭；本地定向验证，父验收待定） | [当前关注合同](workbench/follow-current-contract.md)／[历史提案](workbench/follow-design.md) |
| 获权事项的已保存报修附件（默认关闭） | [附件读取](workbench/attachments.md) |
| Web 报修现场材料、需联系意图、催单、评价及工作人员公开进度（默认关闭） | [管理端网页报修资料：四项实际 GET／POST](workbench/web-reports.md) |
| 完整人工工作台怎样分批接入、有哪些后端缺口 | [实施计划](../../plans/admin-workbench-integration/README.md)／[能力映射](../../plans/admin-workbench-integration/capability-map.md)；其中候选路径尚未挂载 |
| 管理员检索／分页维护群名、工单显示具体来源群（默认关闭） | [来源群名称接口](workbench/source-groups-design.md) |
| 成员新报修、补充、我的报修、命令恢复、服务目录 | [医小修成员自助](member/self-service.md) |
| 新版 H5 双主题、中英界面、多媒体报修、科室投影、催单及评价（默认关闭） | [H5 V2：实际路径、协商、SDK 签名、原 UUID 恢复与留存](member/h5-v2.md) |
| H5 页面引导、最小分页、私有预览与获权渐进播放（性能开关默认关闭） | [H5 性能读取](member/h5-performance.md) |
| 机器人卡片工单详情、旧 Grant 与成员读取 | [Reporter 访问](member/reporter-access.md) |
| Bot原报修人明确仍未解决、同Ticket新轮待承接、原UUID恢复核对（默认关闭） | [Bot反馈与当前恢复合同](member/bot-feedback-design.md)／[T21本地七项证据](../../plans/admin-workbench-integration/execution/t21.md) |
| 登录、回调、退出、页面入口、健康检查、历史试点 | [认证与平台入口](platform/auth-health.md) |
| SSE 重放、正式管理端授权重读与轮询降级 | [实时事件](platform/realtime.md) |
| 站内提醒、显式定位、本浏览器主动声音／桌面选择（T40，默认关闭；本地隔离验证） | [当前提醒接口与偏好](workbench/reminders.md)／[七项执行记录](../../plans/admin-workbench-integration/execution/t40.md) |
| 获权查看／编辑短租期活动（T39已实现，默认关闭；ADR-0057 批量读取、编辑字段与看板范围提示） | [活动合同](workbench/activity.md) |
| 后端调用的企业微信、人员目录和通道 SDK | [外部服务](integrations/external-services.md) |
| 群内 @Bot 回调的群ID/群名称、来源识别与本次现场验证 | [企业微信消息回调](integrations/wecom-message-callback.md) |
| 没有 REST 入口的进程内 Port、事件、Worker | [内部接口](integrations/internal-ports.md) |
| 设计接口、模拟前端、契约与实现差异 | [设计与差异](design-and-gaps.md) |
| 新增/变更接口时如何同步、核对与回滚文档 | [维护规则](maintenance.md) |

## 人与 Agent 的阅读顺序

1. 确定调用方：内部坐席、企业微信成员、Reporter、Worker 或外部系统。
2. 在 HTTP 索引搜索完整路径或业务名，读取宿主编号和实现状态。
3. 阅读模块文档和公共约定；版本值、身份和能力从对应 bootstrap/detail 获取。
4. 跟随相对链接核对 `src/*.mts`、`contracts/`、前端调用点和测试。运行产物导入保持 `.mjs`，源码链接使用 `.mts`。
5. 找不到实现时，查设计与差异、外部服务和内部接口；不要自行把内部函数包装成已有 URL。

本目录沿用 [V1.4 权威顺序](../architecture_baseline_status.md#11-文档权威顺序) 和 [AGENTS.md](../../AGENTS.md)。Accepted ADR、Contract/Schema 与实际 handler 不一致时，记录差异并按既有规则解决；本目录不创建新的业务状态或覆盖 Accepted ADR。所有示例均为合成数据，凭据只用占位符。

## 范围与完成边界

覆盖仓库中的 HTTP REST、SSE、OAuth/页面入口，以及外部调用和内部接口索引。设计路径、默认关闭接口、兼容模式和合成原型都有明确标记。静态资源按宿主列出路径范围，不作为业务 REST API。

初次接口盘点为文档整理：没有数据库、运行时代码或Feature Flag变更。后继[来源群名称增量](workbench/source-groups-design.md)和[已保存附件读取](workbench/attachments.md)有独立本地实现状态；[人工工作台接入计划](../../plans/admin-workbench-integration/README.md)中的其他候选路径不据此列为现有。资源上限、Gate、旧证据、认证与现场授权保持原约束。验证记录和后续维护方式见[维护规则](maintenance.md)。

## 通知控制（T33，默认关闭）

[Incident 分路投递控制](workbench/incident-delivery-control.md) 记录独立当前授权、v2 尝试、原 UUID/正文与 scoped 恢复；[Conversation 前向合同](workbench/conversations.md#t33-会话-uuid-投递控制前向合同) 记录真实 Session 既有 receipt 用途及显式 061 前置。原 Ticket 路由沿 [Ticket 合同](workbench/tickets.md)。


2026-11-04：绿色旧版页面退役，界面统一以新PC现有流程为准；旧工作台地址只保留到新PC的302/no-store跳转，旧静态资源404，业务API与成员端不变。现行模块调用方链接已切换正式PC源码；历史证据及固定祖先验证保持原对象。详见[页面入口](platform/auth-health.md)与[退役记录](../../plans/pc-admin-design-v21/legacy-workbench-retirement.md)。
