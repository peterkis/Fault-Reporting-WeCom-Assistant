# 完整HTTP接口索引

返回 [导航](README.md) · [宿主/公共约定](conventions.md)

按 `METHOD + PATH` 搜索。参数 `{...}` 是占位标识，不是字面URL。W/M/O/P定义见公共约定。`已实现`表示源码有handler并依赖相应装配/默认关闭开关，**不表示当前部署已启用**；`条件兼容`仅特定访问策略，`拒绝`不是可用服务。各行链接包含请求/响应/认证/失败规则及源码/测试。

H5 V2 的 **F** 表示 `FULL_SERVICE_LOOP` 中的 W 成员扩展，与 M 共用成员认证合同，不是新增宿主进程；实际装配见 [H5 V2](member/h5-v2.md#宿主认证和协商)。W 的工作人员权限与 M／F 的成员权限分别核验。


## 卡 27C-A 关闭与恢复

| 方法 | 完整路径 | 宿主 | 用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| POST | `/api/tickets/{ticketId}/dismiss` | W | 六选一原因，开放状态人工关闭（ADR-0058，原 `/cancel` 已删除） | [关闭 / 恢复](workbench/closure.md) |
| POST | `/api/tickets/{ticketId}/restore` | W | 按关闭记录恢复前状态 / 负责人 | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/tickets/{ticketId}/restore/commands/{commandId}` | W | 原用途、当前 READ 安全核对 | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/intakes/{intakeId}/closure-context` | W | 当前版本与关闭 / 恢复能力 | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/tickets/{ticketId}/closure-history` | W | 只读关闭历史、恢复目标与实际通知事实 | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/intakes/{intakeId}/closure-history` | W | 只读关闭历史、恢复目标与实际通知事实 | [关闭 / 恢复](workbench/closure.md) |
| POST | `/api/intakes/{intakeId}/close` | W | 关闭 Intake 及待判断 Review | [关闭 / 恢复](workbench/closure.md) |
| POST | `/api/intakes/{intakeId}/restore` | W | 恢复 Intake / Review / Journey | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/intakes/{intakeId}/close/commands/{commandId}` | W | 原关闭命令安全核对 | [关闭 / 恢复](workbench/closure.md) |
| GET | `/api/intakes/{intakeId}/restore/commands/{commandId}` | W | 原恢复命令安全核对 | [关闭 / 恢复](workbench/closure.md) |

## T32 通知异常与 N3 关联来源（默认关闭）

| 方法 | 完整路径 | 宿主 | 当前状态／用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| GET | `/api/notification-exceptions` | W | 已实现、默认关闭：当前各域获权异常及关联来源，不触发重发 | [通知异常](workbench/notification-exceptions.md) |
| GET | `/api/notification-exceptions/ticket/{parentId}/{deliveryId}` | W | 已实现、默认关闭：精确Ticket异常与当前工单号/标题 | [通知异常](workbench/notification-exceptions.md) |
| GET | `/api/notification-exceptions/session/{parentId}/{deliveryId}` | W | 已实现、默认关闭：精确Session异常与有效主题姓名/null | [通知异常](workbench/notification-exceptions.md) |
| GET | `/api/notification-exceptions/incident/{parentId}/{deliveryId}` | W | 已实现、默认关闭：原Incident用途获权安全异常，N3字段null | [通知异常](workbench/notification-exceptions.md) |

## T31 显式安全公开进展（独立默认关闭）

| 方法 | 完整路径 | 宿主 | 当前状态／用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| POST | `/api/incidents/{incidentId}/publish-update` | W | 本地已实现、默认关闭：独立人工摘要预览确认，不复制内部记录 | [T31公开进展](workbench/incident-public-progress.md) |
| GET | `/api/incidents/{incidentId}/public-progress` | W | 本地已实现、默认关闭：当前用途获权有界发布页 | [T31公开进展](workbench/incident-public-progress.md) |
| GET | `/api/incidents/{incidentId}/public-progress/{publicationId}/deliveries` | W | 本地已实现、默认关闭：具体发布的独立安全按路结果 | [T31公开进展](workbench/incident-public-progress.md) |

原Incident commands读取按同主体原PUBLISH用途及当前授权核对，不另建ledger。新用途不继承旧生命周期现场批准；没有GROUP路由。以上不表示部署已启用。

## T30 内部处置（独立默认关闭）

| 方法 | 完整路径 | 宿主 | 当前状态／候选用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| POST | `/api/incidents/{incidentId}/internal-notes` | W | 已实现、默认关闭：当前获权内部处置追加，不外发 | [T30内部记录](workbench/incident-internal-notes.md) |
| GET | `/api/incidents/{incidentId}/internal-notes` | W | 已实现、默认关闭：当前内部用途获权有界分页 | [T30内部记录](workbench/incident-internal-notes.md) |

原 `/api/incidents/{incidentId}/commands/{commandId}` 的 T28 读取仍为既有入口；默认关闭的 T30 ADD_INTERNAL_NOTE 沿该入口按当前原用途授权核对，不另建 ledger 或回执路径。以上本地实现不表示部署已启用。

## 工作台终检错误

| HTTP / 错误码 | 入口 | 处理 |
| --- | --- | --- |
| 403 `P2_016_SCOPE_SNAPSHOT_CHANGED` | B01 三列（含空页和已处理计数）、B04 服务目录、B02 详情、WB-T41-Q1/Q2 非空页卡片投影、A01 人工复核字段编辑续租 | `retryable:true`，按状态处理的客户端沿用原 403 行为。 |

## 工作台REST

T40 默认关闭的 `GET /api/workbench/reminders` 位于 W 宿主，读取当前授权提醒窗口；无写入口或服务器偏好保存接口。请求／基线／分页／失效、原事件与个人设置合同见 [当前站内提醒](workbench/reminders.md)，本地运行与停止线见 [T40执行记录](../../plans/admin-workbench-integration/execution/t40.md)。不由本地实现推导部署或真实发送批准。

来源群名称增量默认关闭，启用条件和原始来源语义见 [来源群名称](workbench/source-groups-design.md)。

| ID | 方法 | 完整路径 | 宿主 | 状态 / 用途 | 契约文档 |
| --- | --- | --- | --- | --- | --- |
| PR01 | GET | `/api/workbench/items/{kind}/{id}/read-position` | W | 已挂载、默认关闭：当前获权来源的本人位置，kind=ticket/review/intake，有界分页 | [个人阅读位置](workbench/personal-read.md) |
| PR02 | POST | `/api/workbench/items/{kind}/{id}/read-position` | W | 已挂载、默认关闭：确切 source_ref/revision 的本人单调推进，原 UUID | [个人阅读位置](workbench/personal-read.md) |
| PR03 | GET | `/api/workbench/items/{kind}/{id}/read-position/commands/{commandId}` | W | 已挂载、默认关闭：当前主体/来源下原用途 UUID 的安全 UNKNOWN/COMMITTED核对 | [个人阅读位置](workbench/personal-read.md) |
| ST01 | GET | `/api/workbench/staff` | W | 管理员查看计算机中心人员与处理组，默认关闭 | [人员授权与处理组](workbench/staff.md) |
| ST02 | POST | `/api/workbench/staff` | W | 管理员预授权、撤权、修改处理组，默认关闭 | [人员授权与处理组](workbench/staff.md) |
| MRD-04 | GET | `/api/workbench/reporter-directory/status` | W | 管理员读取报修人通讯录上次成功与汇总数量，默认关闭 | [通讯录](workbench/reporter-directory.md) |
| MRD-06a | GET | `/api/workbench/reporter-directory/sync` | W | 管理员读取运行历史或核对原操作，默认关闭 | [管理同步](workbench/reporter-directory.md#主动同步与运行历史) |
| MRD-06b | POST | `/api/workbench/reporter-directory/sync` | W | 管理员按原命令 UUID 幂等请求同步，默认关闭 | [管理同步](workbench/reporter-directory.md#主动同步与运行历史) |
| MRD-07 | POST | `/api/workbench/reporter-directory/suggestions` | W | 只读，按姓名、拼音及科室分页检索当前可见的人员关系，默认关闭 | [候选与限频](workbench/reporter-suggestions.md) |
| MRD-10 | POST | `/api/workbench/reporter-directory/selection` | W | 只读，按原人员、科室关系和版本核实获准资料，默认关闭 | [单人核实](workbench/reporter-selection.md) |
| G01 | GET | `/api/workbench/source-groups` | W | 本地实现：ADMIN观察群目录、q检索、绑定搜索的分页；默认关闭 | [来源群](workbench/source-groups-design.md) |
| G02 | POST | `/api/workbench/source-groups/{groupRef}/name` | W | 已实现：ADMIN登记/改名；默认关闭 | [来源群](workbench/source-groups-design.md) |
| CW01 | GET | `/api/workbench/conversations` | W | 已实现、默认关闭：获权参与者/服务主题分页 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW02 | GET | `/api/workbench/conversations/{sessionId}` | W | 已实现、默认关闭。查看聊天详情时用 `view=chat&team=true` 核对当前主题 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭)／[聊天投影](workbench/conversation-inbox.md) |
| CW03 | GET | `/api/workbench/conversations/{sessionId}/items` | W | 已实现、默认关闭：按sequence保留材料；独立开关支持view=chat | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭)／[聊天投影](workbench/conversation-inbox.md) |
| CW04 | GET | `/api/workbench/conversations/{sessionId}/eligible-principals` | W | 已实现、默认关闭：当前合法沟通转派候选 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW05 | GET | `/api/workbench/conversations/{sessionId}/deliveries` | W | 已实现、默认关闭：精确Message/Delivery状态；view=chat支持message_ids和签名分页 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭)／[聊天投影](workbench/conversation-inbox.md) |
| CW06 | GET | `/api/workbench/items/{kind}/{itemId}/conversations` | W | 已实现、默认关闭：真实canonical事项关联，kind=ticket/review/intake | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW07 | POST | `/api/workbench/conversations/{sessionId}/takeover` | W | 已实现、默认关闭。当前主题人工接管或原会话接管 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) · [团队接管](workbench/conversation-inbox.md#团队接管) |
| CW08 | POST | `/api/workbench/conversations/{sessionId}/transfer` | W | 已实现、默认关闭。原单窗口沟通转派 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW09 | POST | `/api/workbench/conversations/{sessionId}/release` | W | 已实现、默认关闭。原单窗口释放沟通责任 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW10 | POST | `/api/workbench/conversations/{sessionId}/handoff/request` | W | 已实现、默认关闭。原单窗口请求人工接管 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW11 | POST | `/api/workbench/conversations/{sessionId}/handoff/cancel` | W | 已实现、默认关闭。原单窗口取消接管请求 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW12 | POST | `/api/workbench/conversations/{sessionId}/messages` | W | 已实现、默认关闭。人工回复，202 仅表示已受理 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) · [团队接管](workbench/conversation-inbox.md#团队接管) |
| CW13 | POST | `/api/workbench/conversations/{sessionId}/internal-notes` | W | 已实现、默认关闭。内部备注，201 不外发 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) · [团队接管](workbench/conversation-inbox.md#团队接管) |
| CW14 | GET | `/api/workbench/conversations/{sessionId}/messages/commands/{commandId}` | W | 已实现、默认关闭：固定回复purpose安全只读收据 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW15 | GET | `/api/workbench/conversations/{sessionId}/internal-notes/commands/{commandId}` | W | 已实现、默认关闭：固定内部备注purpose安全只读收据 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| CW16 | GET | `/api/workbench/conversation-inbox` | W | 按筛选聚合可见联系人、原服务范围和本人未读，独立开关默认关闭 | [收件箱](workbench/conversation-inbox.md#联系人分页) |
| CW17 | GET | `/api/workbench/conversations/{anchorSessionId}/related-sessions` | W | 同一联系人的可见原服务会话及历史，`topic_ref` 不等于手工分界 | [相关窗口](workbench/conversation-inbox.md#相关主题与窗口) |
| CW18 | GET | `/api/workbench/conversations/summary` | W | 本地实现、沿用独立默认关闭：完整可见范围待接待联系人数、本人未结束会话未读与计算时刻；无筛选参数 | [会话计数与等待起点](workbench/conversations.md#会话全局计数与等待起点卡-25a) |
| CW19 | GET | `/api/workbench/conversations/{sessionId}/contact-items` | W | 连续读取同一联系人获权消息，可按手工主题筛选 | [连续消息](workbench/conversation-inbox.md#连续消息和团队主题) |
| CW20 | POST | `/api/workbench/conversations/{sessionId}/topic-starts` | W | 以所选消息为共享主题起点，需已安装主题扩展 | [手工分界与原操作核对](workbench/conversation-inbox.md#连续消息和团队主题) |
| MR01 | POST | `/api/workbench/reports` | W | T17 手填、T18 已核实选择与默认关闭的目录代录 v2 共用原受理账本。本人立即处理使用 MR06 | [代录报修](workbench/manual-reports.md) · [目录代录 v2](workbench/manual-directory-admission.md) |
| MR02 | GET | `/api/workbench/reports/capabilities` | W | 当前代录创建权限与恢复配置；能力不能替代每次操作验权 | [代录报修](workbench/manual-reports.md) |
| MR03 | GET | `/api/workbench/reports/commands/{commandId}` | W | 原主体／用途同账本只读 UNKNOWN/FAILED/COMMITTED；含核实选择原结果，另需恢复开关 | [代录报修](workbench/manual-reports.md) |
| MR04 | GET | `/api/workbench/reporter-candidates` | W | 已挂载、默认关闭；当前应用／对象获权候选，q/limit/cursor 有界；仅明确选择后才可提交 | [候选查询](workbench/manual-reports.md#2-候选查询-get) |
| MR05 | GET | `/api/workbench/reports/self-handling-context` | W | 已挂载、默认关闭；当前创建／真实活动组成员许可，有界候选或精确原组恢复核验 | [本人立即处理](workbench/manual-reports.md#10-代录后由本人立即处理wbint-t19) |
| MR06 | POST | `/api/workbench/reports/take-and-start` | W | 默认关闭。手填 v1 或已核实目录成员 v2，按本人显式选组，同一事务受理、建单、承接并开始 | [本人立即处理](workbench/manual-reports.md#10-代录后由本人立即处理wbint-t19) |
| A01 | POST | `/api/workbench/activity` | W | 已实现、默认关闭；本地验证完成待父验收：获权可见事项短租期续租／释放 | [活动](workbench/activity.md) |
| A02 | GET | `/api/workbench/items/{kind}/{id}/activity` | W | 已实现、默认关闭；本地验证完成待父验收：当前双方获权的安全同事活动投影（ADR-0057 起含 `field`、编辑者在前） | [活动](workbench/activity.md) |
| A03 | POST | `/api/workbench/activity/batch-view` | W | 卡30A／ADR-0057，默认关闭：1–100 个目标的只读批量在场，只返回有人的双方获权目标；无人目标不鉴权 | [活动](workbench/activity.md#adr-0057-批量读取编辑字段与看板提示卡-30a) |
| C01 | GET | `/api/workbench/bootstrap` | W | 已实现：会话身份/能力 | [会话](workbench/conversations.md) |
| C02 | GET | `/api/conversations` | W | 已实现：会话分页 | [会话](workbench/conversations.md) |
| C03 | GET | `/api/conversations/{sessionId}` | W | 已实现：详情/ETag | [会话](workbench/conversations.md) |
| C04 | GET | `/api/conversations/{sessionId}/items` | W | 已实现：Timeline | [会话](workbench/conversations.md) |
| C05 | GET | `/api/conversations/{sessionId}/eligible-principals` | W | 已实现：转派候选 | [会话](workbench/conversations.md) |
| C06 | GET | `/api/conversations/{sessionId}/deliveries` | W | 已实现：通信投递 | [会话](workbench/conversations.md) |
| C07 | POST | `/api/conversations/{sessionId}/handoff/request` | W | 已实现：请求人工 | [会话](workbench/conversations.md) |
| C08 | POST | `/api/conversations/{sessionId}/handoff/cancel` | W | 已实现：取消接管请求 | [会话](workbench/conversations.md) |
| C09 | POST | `/api/conversations/{sessionId}/takeover` | W | 已实现：接管 | [会话](workbench/conversations.md) |
| C10 | POST | `/api/conversations/{sessionId}/transfer` | W | 已实现：沟通转派 | [会话](workbench/conversations.md) |
| C11 | POST | `/api/conversations/{sessionId}/release` | W | 已实现：释放 | [会话](workbench/conversations.md) |
| C12 | POST | `/api/conversations/{sessionId}/read-cursor` | W | 已实现：已读游标 | [会话](workbench/conversations.md) |
| C13 | POST | `/api/conversations/{sessionId}/messages` | W | 已实现：人工回复/202 | [会话](workbench/conversations.md) |
| C14 | POST | `/api/conversations/{sessionId}/internal-notes` | W | 已实现：内部备注/201 | [会话](workbench/conversations.md) |
| C15 | POST | `/api/deliveries/{deliveryId}/retry` | W | 已实现：通信重试 | [会话](workbench/conversations.md) |
| C16 | POST | `/api/deliveries/{deliveryId}/reconcile` | W | 已实现：通信人工核对 | [会话](workbench/conversations.md) |
| T01 | GET | `/api/lifecycle/bootstrap` | W | 已实现：生命周期身份/能力；WEB01复用及默认关闭的授权实时能力 | [工单](workbench/tickets.md) |
| T02 | GET | `/api/tickets` | W | 已实现：工单队列 | [工单](workbench/tickets.md) |
| T03 | GET | `/api/tickets/{ticketId}` | W | 已实现：工单详情 | [工单](workbench/tickets.md) |
| T04 | GET | `/api/tickets/{ticketId}/events` | W | 已实现：事件分页；T10默认false轮次引用增量源码待验证 | [工单](workbench/tickets.md#等待报修人的同轮次关联wbint-t10首片段) |
| T05 | GET | `/api/tickets/{ticketId}/responsibility` | W | 已实现：双责任 | [工单](workbench/tickets.md) |
| T06 | GET | `/api/tickets/{ticketId}/deliveries` | W | 已实现：工单通知；T24 Bot／T25 App／T26 GROUP 独立轮次默认关闭 | [工单](workbench/tickets.md#bot-原报修人轮次通知读取wbint-t24)、[App](workbench/app-notifications.md) |
| T07 | GET | `/api/tickets/{ticketId}/eligible-principals` | W | 已实现：处理人候选 | [工单](workbench/tickets.md) |
| T08 | GET | `/api/tickets/{ticketId}/reporter-contact` | W | 已实现：内部授权联系资料 | [工单](workbench/tickets.md) |
| T09 | POST | `/api/tickets/{ticketId}/queue` | W | 已实现：入队 | [工单](workbench/tickets.md) |
| T10 | POST | `/api/tickets/{ticketId}/accept` | W | 已实现：接单 | [工单](workbench/tickets.md) |
| T11 | POST | `/api/tickets/{ticketId}/start` | W | 已实现：开始处理 | [工单](workbench/tickets.md) |
| T12 | POST | `/api/tickets/{ticketId}/request-information` | W | 已实现：请求补充；T10默认false同轮次增量源码待验证 | [工单](workbench/tickets.md#等待报修人的同轮次关联wbint-t10首片段) |
| T13 | POST | `/api/tickets/{ticketId}/wait-vendor` | W | 已实现：等待供应商 | [工单](workbench/tickets.md) |
| T14 | POST | `/api/tickets/{ticketId}/resume` | W | 已实现：恢复处理 | [工单](workbench/tickets.md) |
| T15 | POST | `/api/tickets/{ticketId}/resolve` | W | 已实现：解决 | [工单](workbench/tickets.md) |
| T16 | POST | `/api/tickets/{ticketId}/confirm` | W | 已实现：确认 | [工单](workbench/tickets.md) |
| T17 | POST | `/api/tickets/{ticketId}/reopen` | W | 已实现：重开 | [工单](workbench/tickets.md) |
| T18 | POST | `/api/tickets/{ticketId}/dismiss` | W | 已实现：关闭（原 `/cancel`） | [工单](workbench/tickets.md) |
| T19 | POST | `/api/tickets/{ticketId}/notes` | W | 已实现：备注 | [工单](workbench/tickets.md) |
| T20 | POST | `/api/tickets/{ticketId}/transfer` | W | 已实现：处理责任转派 | [工单](workbench/tickets.md) |
| T21 | POST | `/api/tickets/{ticketId}/deliveries/{deliveryId}/retry` | W | 已实现：通知重试 | [工单](workbench/tickets.md) |
| T22 | POST | `/api/tickets/{ticketId}/deliveries/{deliveryId}/reconcile` | W | 已实现：通知人工核对 | [工单](workbench/tickets.md) |
| T23 | POST | `/api/conversations/{sessionId}/takeover-and-accept-ticket` | W | 已实现：原子双责任 | [工单](workbench/tickets.md) |
| T24 | POST | `/api/tickets/{ticketId}/internal-notes` | W | 已实现、默认关闭：可靠内部备注，旧 notes 兼容保留 | [工单](workbench/tickets.md#可靠内部备注wbint-t02) |
| T25 | POST | `/api/tickets/{ticketId}/take-and-start` | W | 已实现、默认关闭：无真会话本人承接并开始，一个原子命令 | [工单](workbench/tickets.md#无会话本人承接与开始wbint-t04) |
| T26 | POST | `/api/tickets/{ticketId}/accept-for-later` | W | 已实现、默认关闭：先接单，本轮首次责任依据 | [工单](workbench/tickets.md#无会话本人承接与开始wbint-t04) |
| T27 | GET | `/api/tickets/{ticketId}/internal-notes/commands/{commandId}` | W | 已实现、默认关闭：按当前授权和原UUID只读核对内部备注终态 | [草稿与核对](workbench/tickets.md#当前浏览器草稿与只读核对wbint-t03) |
| T28 | GET | `/api/tickets/{ticketId}/related-conversations` | W | 已实现、默认关闭：当前可读的真实关联会话，UUID keyset，每页最多20 | [关联沟通承接](workbench/tickets.md#明确选择关联沟通的本人承接wbint-t05) |
| T29 | POST | `/api/tickets/{ticketId}/take-and-start-with-conversations` | W | 已实现、默认关闭：明确会话集合或保留沟通，原子本人承接并开始 | [关联沟通承接](workbench/tickets.md#明确选择关联沟通的本人承接wbint-t05) |
| T30 | POST | `/api/tickets/{ticketId}/accept-for-later-with-conversations` | W | 已实现、默认关闭：明确会话集合或保留沟通，原子本人先接单 | [关联沟通承接](workbench/tickets.md#明确选择关联沟通的本人承接wbint-t05) |
| T31 | GET | `/api/tickets/{ticketId}/conversation-handling-commands/{commandId}` | W | 已实现、默认关闭：原UUID专用安全Ticket终态，无Session结果 | [关联沟通承接](workbench/tickets.md#明确选择关联沟通的本人承接wbint-t05) |
| WB-T06-A1 | POST | `/api/tickets/{ticketId}/assign` | W | 已挂载、默认关闭，验证进行中：明确内部处理人/组，不接单或开始 | [派单](workbench/tickets.md#明确派单与转派wbint-t06) |
| WB-T06-A2 | POST | `/api/tickets/{ticketId}/transfer-assignment` | W | 源码已挂载、默认关闭，待本候选验证：显式转派处理人/组，保留状态和轮次 | [派单](workbench/tickets.md#明确派单与转派wbint-t06) |
| WB-T06-Q1 | GET | `/api/tickets/{ticketId}/assignment-targets` | W | 已挂载、默认关闭，待本候选验证：当前工单权限下的有效处理组与明确所选组成员 | [派单](workbench/tickets.md#明确派单与转派wbint-t06) |
| WB-T07-A1 | POST | `/api/tickets/{ticketId}/takeover` | W | 已实现、本地验证、默认关闭：按独立接管能力条件挂载，本人与实际有效组一起接管，保留状态及同轮首次责任依据 | [T07 合同与证据](workbench/tickets.md#跨团队本人接管wbint-t07-source) |
| WB-T07-A2 | POST | `/api/tickets/{ticketId}/takeover-and-start` | W | 已实现、本地验证、默认关闭：按独立接管能力条件挂载，本人接管与合法accept/start同事务 | [T07 合同与证据](workbench/tickets.md#跨团队本人接管wbint-t07-source) |
| WB-T07-Q1 | GET | `/api/tickets/{ticketId}/takeover-targets` | W | 已实现、本地验证、默认关闭：按独立接管能力条件挂载，当前Ticket原读权下本人实际有效组 | [T07 合同与证据](workbench/tickets.md#跨团队本人接管wbint-t07-source) |
| WB-T07-Q2 | GET | `/api/tickets/{ticketId}/takeover/commands/{commandId}` | W | 已实现、本地验证、默认关闭：按接管和当前浏览器恢复能力条件挂载，原UUID及专用用途的最小Ticket安全核对 | [T07 合同与证据](workbench/tickets.md#跨团队本人接管wbint-t07-source) |
| R01 | GET | `/api/manual-reviews` | W | 已实现：待复核 | [复核](workbench/manual-reviews.md) |
| R02 | GET | `/api/manual-reviews/{reviewId}` | W | 已实现：复核详情 | [复核](workbench/manual-reviews.md) |
| R03 | POST | `/api/manual-reviews/{reviewId}/resolve` | W | 已实现：人工结论 | [复核](workbench/manual-reviews.md) |
| R04 | GET | `/api/contact-journeys/{journeyId}` | W | 已实现：Journey | [复核](workbench/manual-reviews.md) |
| R05 | GET | `/api/contact-journeys/{journeyId}/legs` | W | 已实现：渠道链 | [复核](workbench/manual-reviews.md) |
| R06 | GET | `/api/contact-journeys/{journeyId}/decisions` | W | 已实现：确定性判定 | [复核](workbench/manual-reviews.md) |
| R07 | GET | `/api/manual-reviews/{reviewId}/commands/{commandId}` | W | 已实现、默认关闭：当前Review授权/原UUID只读核对 | [同事项复核](workbench/manual-reviews.md#同事项复核与恢复wbint-t14) |
| WB-T15-Q1 | GET | `/api/manual-reviews/{reviewId}/resolve-and-start-context` | W | 已实现、默认关闭：当前获权原子处理选项，精确原组 hint＋有界100并集 | [T15](workbench/manual-reviews.md#确认明确故障并开始处理wbint-t15默认关闭) |
| WB-T15-Q2 | GET | `/api/manual-reviews/{reviewId}/resolve-and-start/related-sessions/{sessionId}` | W | 已实现、默认关闭：当前精确关联／独立读权，历史 ENDED 不授新接管 | [T15](workbench/manual-reviews.md#确认明确故障并开始处理wbint-t15默认关闭) |
| WB-T15-A1 | POST | `/api/manual-reviews/{reviewId}/resolve-and-start` | W | 已实现、默认关闭：确认／唯一 Ticket／本人处理与显式沟通同事务 | [T15](workbench/manual-reviews.md#确认明确故障并开始处理wbint-t15默认关闭) |
| WB-T15-Q3 | GET | `/api/manual-reviews/{reviewId}/resolve-and-start/commands/{commandId}` | W | 已实现、默认关闭：当前授权／原 UUID 专用安全只读终态 | [T15](workbench/manual-reviews.md#确认明确故障并开始处理wbint-t15默认关闭) |
| I01 | GET | `/api/incident-candidates` | W | 已实现：候选列表 | [公共故障](workbench/incidents.md) |
| I02 | GET | `/api/incident-candidates/{candidateId}` | W | 已实现：候选详情 | [公共故障](workbench/incidents.md) |
| I03 | POST | `/api/incident-candidates/{candidateId}/start-review` | W | 已实现：开始复核 | [公共故障](workbench/incidents.md) |
| I04 | POST | `/api/incident-candidates/{candidateId}/reject` | W | 已实现：拒绝候选 | [公共故障](workbench/incidents.md) |
| I05 | POST | `/api/incident-candidates/{candidateId}/confirm` | W | 已实现：人工确认 | [公共故障](workbench/incidents.md) |
| I25 | GET | `/api/incident-candidates/{candidateId}/commands/{commandId}` | W | 已实现、默认关闭：当前 actor/exact Candidate 的原 UUID 安全回执核对 | [公共故障](workbench/incidents.md) |
| I06 | GET | `/api/incidents` | W | 已实现：聚合列表 | [公共故障](workbench/incidents.md) |
| I07 | GET | `/api/incidents/{incidentId}` | W | 已实现：聚合详情 | [公共故障](workbench/incidents.md) |
| I08 | GET | `/api/incidents/{incidentId}/events` | W | 已实现：事件 | [公共故障](workbench/incidents.md) |
| I09 | GET | `/api/incidents/{incidentId}/reports` | W | 已实现：关联报修 | [公共故障](workbench/incidents.md) |
| I10 | GET | `/api/incidents/{incidentId}/linkable-reports` | W | 已实现：可关联来源 | [公共故障](workbench/incidents.md) |
| I11 | GET | `/api/incidents/{incidentId}/subscriptions` | W | 已实现：订阅 | [公共故障](workbench/incidents.md) |
| I12 | GET | `/api/incidents/{incidentId}/notifications` | W | 已实现：通知投递 | [公共故障](workbench/incidents.md) |
| I13 | GET | `/api/incidents/{incidentId}/direct-destinations` | W | 已实现：ADMIN定向候选 | [公共故障](workbench/incidents.md) |
| I14 | GET | `/api/incidents/{incidentId}/subscriptions/{subscriptionId}/direct-destinations` | W | 已实现：单订阅定向候选 | [公共故障](workbench/incidents.md) |
| I15 | POST | `/api/incidents/{incidentId}/start-investigating` | W | 已实现：开始调查 | [公共故障](workbench/incidents.md) |
| I16 | POST | `/api/incidents/{incidentId}/correct-scope` | W | 已实现：修正范围 | [公共故障](workbench/incidents.md) |
| I17 | POST | `/api/incidents/{incidentId}/primary-ticket` | W | 已实现：主工单 | [公共故障](workbench/incidents.md) |
| I18 | POST | `/api/incidents/{incidentId}/reports/link` | W | 已实现：关联报修 | [公共故障](workbench/incidents.md) |
| I19 | POST | `/api/incidents/{incidentId}/reports/{reportId}/unlink` | W | 已实现：解除关联 | [公共故障](workbench/incidents.md) |
| I20 | POST | `/api/incidents/{incidentId}/reports/{reportId}/mark-recovered` | W | 已实现：个人恢复 | [公共故障](workbench/incidents.md) |
| I21 | POST | `/api/incidents/{incidentId}/subscriptions/{subscriptionId}/pause` | W | 已实现：暂停订阅 | [公共故障](workbench/incidents.md) |
| I22 | POST | `/api/incidents/{incidentId}/subscriptions/{subscriptionId}/resume` | W | 已实现：恢复订阅 | [公共故障](workbench/incidents.md) |
| I23 | POST | `/api/incidents/{incidentId}/resolve` | W | 已实现：解决 | [公共故障](workbench/incidents.md) |
| I24 | POST | `/api/incidents/{incidentId}/close` | W | 已实现：关闭 | [公共故障](workbench/incidents.md) |
| I26 | GET | `/api/incidents/{incidentId}/commands/{commandId}` | W | 已挂载、默认关闭：当前主体/父与原动作用途的安全只读核对；原UUID/当前原动作与子目标权限，沿原ledger | [公共故障](workbench/incidents.md) |
| B01 | GET | `/api/workbench/board` | W | 已实现：WEB01看板 | [看板](workbench/board.md) |
| B04 | GET | `/api/workbench/service-catalog` | W | 已实现：当前内部身份，只读；生命周期工作台默认关闭 | [只读服务目录](workbench/board.md#工作台只读服务目录) |
| B02 | GET | `/api/workbench/items/{kind}/{id}` | W | 已实现：WEB01详情 | [看板](workbench/board.md) |
| B03 | GET | `/api/workbench/items/ticket/{ticketId}/actor-avatars/{actorRef}` | W | 默认关闭：当前工单 READ 下的操作人头像缓存，200 WebP / 204回退 | [头像与媒体](workbench/actor-avatars-and-media.md) |
| WB-T41-Q1 | GET | `/api/workbench/search` | W | 已实现、默认关闭；当前获权全集组合筛选／稳定游标，含结束方式与自然日日期范围，本地隔离验证待父验收 | [搜索合同与错误](workbench/search-source-forward.md) |
| WB-T41-Q2 | POST | `/api/workbench/search` | W | 已实现、默认关闭；同一授权读取的长条件传输，32KiB／Origin-CSRF／同预算，无命令写 | [只读 POST](workbench/search-source-forward.md#get-与有界只读-post) |
| H5-W01 | GET | `/api/workbench/items/{kind}/{id}/web-report` | W | 已挂载、H5 默认关闭：当前 READ 下的 Web 来源材料／催单／评价／公开进度，kind=ticket/review/intake | [网页报修资料](workbench/web-reports.md) |
| H5-W02 | GET | `/api/workbench/items/{kind}/{id}/web-report/media/{mediaRef}` | W | 已挂载、H5 默认关闭：当前获权 Intake 原件／播放副本，逐块终检 | [材料读取](workbench/web-reports.md#get-apiworkbenchitemskindidweb-reportmediamediaref) |
| H5-W03 | POST | `/api/tickets/{ticketId}/member-progress` | W | 已挂载、公开进度独立默认关闭：当前处理人明确公开摘要与预计时间，原 UUID／Ticket 版本 | [公开进度](workbench/web-reports.md#post-apiticketsticketidmember-progress) |
| H5-W04 | GET | `/api/tickets/{ticketId}/member-progress/commands/{clientCommandId}` | W | 当前 READ 下原工作人员／Ticket／UUID／公开进度用途的 UNKNOWN／COMMITTED 核对，不要求新写 | [进度回执](workbench/web-reports.md#get-apiticketsticketidmember-progresscommandsclientcommandid) |

## 成员与Reporter REST

| ID | 方法 | 完整路径 | 宿主 | 状态 / 用途 | 契约文档 |
| --- | --- | --- | --- | --- | --- |
| M01 | GET | `/api/yixiaoxiu/bootstrap` | M / F | 已实现：原成员能力；H5 默认关闭，显式 Accept V2 增加资料／SDK／材料上限 | [自助](member/self-service.md)／[H5 V2](member/h5-v2.md) |
| M02 | GET | `/api/yixiaoxiu/service-catalog` | M / W扩展 | 已实现：授权读写成员目录选择 | [自助](member/self-service.md) |
| M03 | GET | `/api/yixiaoxiu/my-reports` | M / F | 已实现：本人Web/Bot报修；H5 V2 增加先获权后 search／status 筛选分页 | [自助](member/self-service.md)／[H5 V2](member/h5-v2.md) |
| M04 | GET | `/api/yixiaoxiu/requests/{requestRef}` | M / F | 已实现：Web详情／304；H5 V2 增加媒体、当前处理人、公开进度及催单／评价上下文 | [自助](member/self-service.md)／[H5 V2](member/h5-v2.md) |
| M05 | GET | `/api/yixiaoxiu/requests/{requestRef}/timeline` | M / W扩展 | 已实现：时间线 | [自助](member/self-service.md) |
| M06 | POST | `/api/yixiaoxiu/requests` | M / F | 已实现：先受理／202；显式 Accept V2／schema_version:2，支持纯媒体或无需材料的联系请求 | [自助](member/self-service.md)／[H5 V2](member/h5-v2.md) |
| M07 | POST | `/api/yixiaoxiu/requests/{requestRef}/supplements` | M / W扩展 | 已实现：补充/202 | [自助](member/self-service.md) |
| MRD17-1 | GET | `/api/yixiaoxiu/manual-tickets/{publicRef}/supplements` | F | 当前本人补充资格与工单版本 | [本人补充](member/manual-supplements.md) |
| MRD17-2 | POST | `/api/yixiaoxiu/manual-tickets/{publicRef}/media/uploads` | F | 按工单版本预留媒体 | [本人补充](member/manual-supplements.md) |
| MRD17-3 | POST | `/api/yixiaoxiu/manual-tickets/{publicRef}/supplements` | F | 原报修人追加文字或附件 | [本人补充](member/manual-supplements.md) |
| MRD17-4 | GET | `/api/yixiaoxiu/manual-tickets/{publicRef}/supplements/{clientCommandId}` | F | 只读核对原操作 | [本人补充](member/manual-supplements.md) |
| MRD17-5 | GET | `/api/workbench/items/ticket/{ticketId}/manual-supplements/media/{mediaRef}` | W | 按工单核对当前材料读取权限 | [本人补充](member/manual-supplements.md) |
| M08 | GET | `/api/yixiaoxiu/commands/{clientCommandId}` | M / W扩展 | 已实现：本人命令回执 | [自助](member/self-service.md) |
| M09 | POST | `/wecom/yixiaoxiu/logout` | M/O/W按profile | 已实现：JSON或OAuth-only HTML | [自助](member/self-service.md)、[认证差异](platform/auth-health.md) |
| H5-M01 | GET | `/api/yixiaoxiu/department-reports` | M / F | H5 默认关闭：当前已核验科室的有限汇总／公开进度，不共享正文／联系方式／媒体 | [H5 V2](member/h5-v2.md#科室催单和评价) |
| H5-M02 | POST | `/api/yixiaoxiu/requests/{requestRef}/urge` | M / F | H5 默认关闭：本轮催单追加事实、10 分钟冷却、原 UUID／Ticket 版本，不改状态／责任 | [H5 V2](member/h5-v2.md#科室催单和评价) |
| H5-M03 | POST | `/api/yixiaoxiu/requests/{requestRef}/evaluation` | M / F | H5 默认关闭：本人实际完工轮次一次评价、原 UUID／Ticket 版本 | [H5 V2](member/h5-v2.md#科室催单和评价) |
| H5-M04 | GET | `/api/yixiaoxiu/requests/{requestRef}/member-commands/{clientCommandId}` | M / F | H5 默认关闭：当前本人 READ 下原 URGE／EVALUATION 用途的 UNKNOWN／COMMITTED 核对 | [H5 V2](member/h5-v2.md#科室催单和评价) |
| H5-M05 | POST | `/api/yixiaoxiu/js-sdk/signature` | M / F | H5 默认关闭：当前成员写能力／CSRF，受控同源 URL 的 CORP／AGENT 签名，无凭据下发 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M06 | POST | `/api/yixiaoxiu/media/uploads` | M / F | H5 默认关闭：本人／企业／应用范围的持久预留，原 UUID；首次 201／重放 200 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M07 | PUT | `/api/yixiaoxiu/media/uploads/{mediaRef}/content` | M / F | H5 默认关闭：原始材料受控上传，当前写权／CSRF／UUID及等待后终检 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M08 | POST | `/api/yixiaoxiu/media/uploads/{mediaRef}/wecom` | M / F | H5 默认关闭：服务端获取并私有保存临时素材，当前范围／CSRF／UUID，不伪造 Bot 来源 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M09 | DELETE | `/api/yixiaoxiu/media/uploads/{mediaRef}` | M / F | H5 默认关闭：取消本人未绑定材料，当前写权／CSRF／UUID；BOUND／WRITING 拒绝 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M10 | GET | `/api/yixiaoxiu/requests/{requestRef}/media/{mediaRef}` | M / F | H5 默认关闭：本人当前 READ／原 Request 绑定／留存，ORIGINAL／PLAYABLE 逐块终检 | [签名与媒体](member/h5-v2.md#签名和媒体) |
| H5-M11 | GET | `/api/yixiaoxiu/h5/profile` | M / F | H5 默认关闭：当前成员姓名／主部门展示、独立异步加载及终检；不授予科室 READ | [本人展示资料](member/h5-v2.md#本人展示资料) |
| H5-P01 | GET | `/api/yixiaoxiu/h5/entry` | M / F | 性能开关独立默认关闭：当前页面bootstrap与最小获权数据，闭合view合同及等待后终检 | [性能读取](member/h5-performance.md) |
| H5-P02 | GET | `/api/yixiaoxiu/h5/department-summary` | M / F | 性能开关默认关闭：当前组织关系有限统计与不透明修订 | [性能读取](member/h5-performance.md) |
| H5-P03 | GET | `/api/yixiaoxiu/requests/{requestRef}/supplements` | M / F | 性能开关默认关闭：本人补充历史签名游标分页，不改变同路径POST | [性能读取](member/h5-performance.md) |
| H5-P04 | HEAD | `/api/yixiaoxiu/requests/{requestRef}/media/{mediaRef}` | M / F | 性能开关默认关闭：当前READ下的变体MIME／大小，不输出正文 | [获权媒体及Range](member/h5-performance.md#私有媒体与渐进播放) |
| E01 | GET | `/api/reporter/member/session` | M/O/W成员扩展 | 已实现：成员认证状态 | [Reporter](member/reporter-access.md) |
| E02 | GET | `/api/reporter/bootstrap` | 成员或W legacy | 已实现：依策略返回不同DTO | [Reporter](member/reporter-access.md) |
| E03 | POST | `/api/reporter/member-entry/prepare` | 成员扩展 | 已实现：旧卡片浏览器继续入口 | [Reporter](member/reporter-access.md) |
| E04 | GET | `/api/reporter/tickets/{publicRef}` | 成员或W legacy | 已实现：本人/绑定进度；T25核实MANUAL独立READ，T21仅Bot可加feedback_context | [Reporter](member/reporter-access.md)、[App](workbench/app-notifications.md)、[Bot反馈](member/bot-feedback-design.md) |
| E05 | GET | `/api/reporter/tickets/{publicRef}/timeline` | 成员或W legacy | 已实现：公开时间线 | [Reporter](member/reporter-access.md) |
| E06 | POST | `/api/reporter/logout` | 成员或W legacy | 已实现：清对应访问会话 | [Reporter](member/reporter-access.md) |
| E07 | POST | `/api/reporter/access/exchange` | W legacy / 成员扩展 | 条件兼容：旧Grant；成员模式403 | [Reporter](member/reporter-access.md) |
| E08 | GET | `/api/reporter/feedback/bootstrap` | M成员写扩展 | T21已实现，默认关闭：当前WRITE/CSRF | [Bot反馈](member/bot-feedback-design.md) |
| E09 | GET | `/api/reporter/feedback/recovery` | M成员写扩展 | T21已实现：当前Bot独立恢复scope；raw默认关闭，不依赖Web MY_REPORTS | [Bot反馈](member/bot-feedback-design.md) |
| E10 | POST | `/api/reporter/tickets/{publicRef}/feedback` | M成员写扩展 | T21已实现，默认关闭：原Bot本人明确仍未解决 | [Bot反馈](member/bot-feedback-design.md) |
| E11 | GET | `/api/reporter/tickets/{publicRef}/feedback/commands/{clientCommandId}` | M成员写扩展 | T21已实现：当前Bot本人READ下原用途UUID安全核对，与新WRITE分开 | [Bot反馈](member/bot-feedback-design.md) |

## SSE、认证与健康

| ID | 方法 | 完整路径 | 宿主 | 状态 / 协议 | 契约文档 |
| --- | --- | --- | --- | --- | --- |
| S01 | GET | `/api/realtime/events` | W | 已实现：SSE text/event-stream | [实时](platform/realtime.md) |
| A01 | GET | `/workbench/login` | W，员工auth挂载 | 已实现：302登录 | [认证](platform/auth-health.md) |
| A01-D | GET | `/workbench/desktop` | W，员工auth挂载 | 固定PC扫码入口；已登录303，无会话沿原state/绑定登录后回PC | [认证](platform/auth-health.md) |
| A01-E | GET | `/workbench/desktop/embedded` | W，员工auth挂载 | 已登录303工作台，否则200公开工牌/平面扫码壳；复用原5分钟state/绑定与回调 | [认证](platform/auth-health.md) |
| A01-EA | GET / HEAD | `/workbench/desktop/assets/{hashAsset}` | W，员工auth挂载 | 仅本次登录清单内JS/CSS公开；未知404，非法方法/路径/query为400 | [认证](platform/auth-health.md) |
| A02 | GET | `/workbench/callback` | 同上 | 已实现：code/state→303 | [认证](platform/auth-health.md) |
| A03 | POST | `/workbench/logout` | 同上 | 已实现：JSON退出 | [认证](platform/auth-health.md) |
| A04 | GET | `/wecom/yixiaoxiu/login` | O/M/W按profile | 已实现：302成员OAuth；显式 H5 支持白名单 return_to 与一次静默恢复，旧模式无 query | [认证](platform/auth-health.md) |
| A05 | GET | `/wecom/yixiaoxiu/callback` | 同上 | 已实现：code/state→303 | [认证](platform/auth-health.md) |
| H01 | GET | `/health/live` | W / O/M替代server | 已实现：不同宿主不同DTO | [健康](platform/auth-health.md) |
| H02 | GET | `/health/ready` | W | 已实现：注入readiness provider | [健康](platform/auth-health.md) |
| H03 | GET | `/health/metrics` | W | 已实现：JSON metrics | [健康](platform/auth-health.md) |
| H04 | GET | `/healthz` | P1 foundation | 已实现：历史独立健康 | [健康](platform/auth-health.md) |

## P1历史独立REST（非当前W/M别名）

| ID | 方法 | 完整路径 | 宿主 | 状态 / 用途 | 契约文档 |
| --- | --- | --- | --- | --- | --- |
| P01 | GET | `/api/pilot/work` | P | 已实现：历史工作清单 | [P1契约](platform/auth-health.md) |
| P02 | GET | `/api/pilot/tickets/{ticketId}` | P | 已实现：历史Ticket详情 | [P1契约](platform/auth-health.md) |
| P03 | POST | `/api/pilot/tickets/{ticketId}/actions/queue` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P04 | POST | `/api/pilot/tickets/{ticketId}/actions/accept` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P05 | POST | `/api/pilot/tickets/{ticketId}/actions/start` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P06 | POST | `/api/pilot/tickets/{ticketId}/actions/request-information` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P07 | POST | `/api/pilot/tickets/{ticketId}/actions/resume` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P08 | POST | `/api/pilot/tickets/{ticketId}/actions/wait-vendor` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P09 | POST | `/api/pilot/tickets/{ticketId}/actions/resolve` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P10 | POST | `/api/pilot/tickets/{ticketId}/actions/confirm` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P11 | POST | `/api/pilot/tickets/{ticketId}/actions/reopen` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |
| P12 | POST | `/api/pilot/tickets/{ticketId}/actions/dismiss` | P | 已实现：历史动作（原 `cancel`） | [P1契约](platform/auth-health.md) |
| P13 | POST | `/api/pilot/tickets/{ticketId}/actions/add-note` | P | 已实现：历史动作 | [P1契约](platform/auth-health.md) |

## HTML、重定向与静态入口（客户端预期GET）

静态W/P2分发的method限制见[平台说明](platform/auth-health.md)。资源路径范围按当前编译/白名单分发，不是任意文件下载服务。

| ID | 方法 | 完整路径 / 范围 | 宿主 | 状态 / 用途 | 契约文档 |
| --- | --- | --- | --- | --- | --- |
| U01 | GET | `/workbench`、`/workbench/` | W | 旧入口：302/no-store到/workbench/app/ | [平台](platform/auth-health.md) |
| U02 | GET | `/workbench/lifecycle` | W | 旧入口：302/no-store到/workbench/app/ | [平台](platform/auth-health.md) |
| U03 | GET | `/workbench/incidents` | W | 旧入口：302/no-store到/workbench/app/incidents/candidates | [平台](platform/auth-health.md) |
| U04 | GET | `/workbench/app`、`/workbench/app/` | W | 页面：React内部认证 | [看板](workbench/board.md) |
| U05 | GET | `/workbench/app/items/{kind}/{id}` | W | 页面：React详情deep link | [平台](platform/auth-health.md) |
| UC01 | GET | `/workbench/app/conversations` | W | 正式集中会话页，默认关闭、先验身份 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| UC02 | GET | `/workbench/app/conversations/{sessionId}` | W | 正式主题deep link，默认关闭、先验身份 | [集中会话](workbench/conversations.md#集中服务会话工作区wbint-t22默认关闭) |
| U06 | GET | `/workbench/app/assets/{buildAsset}.js`、`/workbench/app/assets/{buildAsset}.css` | W | 静态：inventory成员 | [平台](platform/auth-health.md) |
| U07 | GET | `/static/workbench/workbench.js`、`/static/workbench/workbench.css`、`/static/workbench/workbench-state.mjs`、`/static/workbench/time-display.mjs` | W | 已退役：404 | [平台](platform/auth-health.md) |
| U08 | GET | `/static/workbench/lifecycle.js`、`/static/workbench/lifecycle.css`、`/static/workbench/incidents.js` | W | 已退役：404 | [平台](platform/auth-health.md) |
| U09 | GET | `/wecom/yixiaoxiu/` | O/M/W按profile | 页面：认证/自助主页 | [平台](platform/auth-health.md) |
| U10 | GET | `/wecom/yixiaoxiu/reports` | M/W扩展 | 页面：我的报修 | [自助](member/self-service.md) |
| U11 | GET | `/wecom/yixiaoxiu/reports/new` | M/W扩展 | 页面：新报修 | [自助](member/self-service.md) |
| U12 | GET | `/wecom/yixiaoxiu/reports/{requestRef}` | M/W扩展 | 页面：报修详情 | [自助](member/self-service.md) |
| U13 | GET | `/wecom/yixiaoxiu/continue/{entryRef}` | 成员扩展 | 一次性继续入口/OAuth/303 | [Reporter](member/reporter-access.md) |
| U14 | GET | `/wecom/yixiaoxiu/tickets/{publicRef}` | 成员扩展 | 页面：卡片工单 | [Reporter](member/reporter-access.md) |
| U15 | GET | `/wecom/yixiaoxiu/self-service.js`、`/wecom/yixiaoxiu/self-service.css` | M/W扩展 | 静态：自助 | [平台](platform/auth-health.md) |
| U16 | GET | `/reporter/`、`/reporter/open` | Reporter | 页面：只读进度 | [Reporter](member/reporter-access.md) |
| U17 | GET | `/reporter/reporter.js`、`/reporter/reporter.css` | Reporter | 静态：Reporter | [平台](platform/auth-health.md) |
| U18 | GET | `/`、`/static/pilot-workbench.js`、`/static/pilot-workbench.css` | P | 历史页面/资源 | [平台](platform/auth-health.md) |
| U19 | GET | `/reporter/bot-feedback.js` | M成员写扩展 | T21默认关闭：302到当前Vite第三entry的编译资源 | [Bot反馈](member/bot-feedback-design.md) |
| U20 | GET | `/reporter/feedback-assets/{buildAsset}.js` | M成员写扩展 | T21闭合manifest JS graph；未知404，无源码回退 | [Bot反馈](member/bot-feedback-design.md) |
| U21 | GET | `/wecom/yixiaoxiu/assets/{buildAsset}` | M / F | H5 默认关闭：当前 Vite manifest 可达 JS／CSS／WOFF2／图片；不公开设计稿／preview／inventory，无源码回退 | [H5 静态边界](member/h5-v2.md#错误恢复和公开资源) |

## 已保存附件（WBINT-T16，默认关闭）

| 方法 | 完整路径 | 宿主与状态 | 契约文档 |
| --- | --- | --- | --- |
| GET | `/api/workbench/items/{kind}/{id}/attachments` | W扩展，获权元信息；无Store／开关关闭明确不可用 | [附件](workbench/attachments.md) |
| GET | `/api/attachments/{attachmentRef}?kind={kind}&id={id}` | W扩展，受控PNG/JPEG下载；显式注入受信加密Store | [附件](workbench/attachments.md) |
| GET | `/api/workbench/media/web/{ref}` | W，默认关闭；本次员工认证、一次对象到期、私有原件/播放/缩略图，单Range | [员工媒体](workbench/employee-media.md) |
| HEAD | `/api/workbench/media/web/{ref}` | W，员工媒体元数据，不读取文件正文 | [员工媒体](workbench/employee-media.md) |
| GET | `/api/workbench/media/attachment/{ref}` | W，默认关闭；本次员工认证与受信登记图片 | [员工媒体](workbench/employee-media.md) |

基础会话宿主的旧通配附件路径仍是不可用；上述精确路由仅由P2016附件扩展处理，没有上传、登记或现取Provider能力。

## 明确拒绝与设计路径

T42 [看板合法动作](workbench/board-legal-actions-design.md)已完成本地隔离定向验证，默认关闭、待父原七验收；四份冻结合同仅描述本地表单路由，不新增 HTTP 路径。真实业务仍用本索引已有处理、复核、完工及 STAFF_REOPEN 入口，不能把拖动目标列包装成状态写入接口；被测对象、分段用例、工具预算限制与清理见[本票记录](../../plans/admin-workbench-integration/execution/t42.md)。

WBINT-T37以下三条已完成本地定向验证；新view/write默认关闭，旧ACK独立核当前Ticket READ。历史RED及各被测对象见[共享跟进时间](workbench/follow-up-schedules.md)与本票执行记录。

| METHOD | PATH | 状态 | 合同 |
| --- | --- | --- | --- |
| GET | `/api/tickets/{ticketId}/follow-up-schedule` | W，当前获权安排和最近20条历史 | [共享安排](workbench/follow-up-schedules.md) |
| POST | `/api/tickets/{ticketId}/follow-up-schedule` | W，显式SET/CANCEL，两个版本与原UUID | [维护命令](workbench/follow-up-schedules.md#输入并发与幂等) |
| GET | `/api/tickets/{ticketId}/follow-up-schedule/commands/{commandId}` | W，当前READ下的原主体／用途安全终态 | [原命令核对](workbench/follow-up-schedules.md#输出卡片与恢复) |

| 方法 | 完整路径 | 状态 | 去哪里找 |
| --- | --- | --- | --- |
| GET | `/api/attachments/*` | 未匹配附件扩展的路径，基础W仍显式404不可用 | [附件](workbench/attachments.md)／[会话](workbench/conversations.md) |
| POST | `/api/pilot/tickets/{ticketId}/actions/auto-complete` | P显式403 | [平台](platform/auth-health.md) |
| POST | `/api/tickets/{ticketId}/auto-complete` | 无HTTP动作 | [工单](workbench/tickets.md) |
| POST | `/api/incident-candidates/{candidateId}/expire` | 无HTTP动作 | [公共故障](workbench/incidents.md) |
| POST | `/internal/v1/intakes/wecom` | 仅设计，未挂载 | [设计差异](design-and-gaps.md) |
| POST | `/internal/v1/messages/{messageId}/media` | 仅设计，未挂载 | [设计差异](design-and-gaps.md) |
| POST | `/internal/v1/ai/triage` | 仅设计，未挂载 | [设计差异](design-and-gaps.md) |
| POST | `/internal/v1/wecom/card-actions` | 仅设计，未挂载 | [设计差异](design-and-gaps.md) |
| POST | `/api/yixiaoxiu/requests/{requestRef}/feedback` | M成员写扩展，T20已实现、本地验证、默认关闭：按本人反馈写能力条件挂载，原Reporter明确仍未解决 | [Web反馈合同与证据](member/web-feedback-design.md) |
| GET | `/api/yixiaoxiu/requests/{requestRef}/feedback/commands/{clientCommandId}` | M成员扩展，T20已实现、本地验证、默认关闭：按本人反馈能力条件挂载，当前本人READ下原用途UUID只读核对，不要求新WRITE或敏感草稿恢复广告 | [Web反馈合同与证据](member/web-feedback-design.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/accept` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/start` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/request-information` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/resolve` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/confirm` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| POST | `/api/v1/tickets/{ticketId}/actions/reopen` | 仅设计，未挂载 | [当前工单](workbench/tickets.md) |
| GET | `/metrics` | 早期设计示例，未挂载 | [当前health/metrics](platform/auth-health.md) |
| GET | `/api/workbench/board?scope=related` | W，当前READ交集处理／沟通／显式关注并集，规范去重后分页；默认关闭 | [当前关注合同](workbench/follow-current-contract.md) |
| POST | `/api/workbench/items/{kind}/{id}/follow` | W，当前READ、原UUID／canonical／opaque版本，显式个人关注／取消；默认关闭 | [当前关注输入](workbench/follow-current-contract.md#当前输入输出与-http) |
| GET | `/api/workbench/items/{kind}/{id}/follow/commands/{commandId}` | W，当前READ下原主体／原请求父项／用途的UNKNOWN、FAILED或COMMITTED；默认关闭 | [安全核对](workbench/follow-current-contract.md) |

后端外部Provider的完整URL见 [外部服务索引](integrations/external-services.md)，群内 @Bot 的 `aibot_msg_callback`、chatid及群名称实测见 [WebSocket消息回调](integrations/wecom-message-callback.md)，无REST的Port/事件见 [内部接口索引](integrations/internal-ports.md)。模拟预览和设计不计为当前业务接口。

## 工作人员完工（WBINT-T11，默认关闭）

| 方法 | 完整路径 | 宿主与用途 | 契约文档 |
| --- | --- | --- | --- |
| POST | `/api/tickets/{ticketId}/complete` | W，当前实际处理人的独立过程/已确认摘要，一次原子完工 | [完工](workbench/tickets.md#工作人员完工wbint-t11) |
| GET | `/api/tickets/{ticketId}/completion/commands/{commandId}` | W，当前读权限下按原主体/用途/UUID只读核对安全终态；另需raw recovery | [完工核对](workbench/tickets.md#工作人员完工wbint-t11) |

内部持久承诺reader不属于REST；默认false的旧Pilot不能执行或广告complete，旧resolve/confirm语义保留。

## WBINT-T08 撤销未开始派工（已实现，默认关闭）

| 方法 | 完整路径 | 当前用途 | 合同 |
| --- | --- | --- | --- |
| POST | `/api/tickets/{ticketId}/unassign` | 获权 ADMIN/DISPATCHER 撤销当前未开始派工；明确内部原因；默认保留沟通，显式所选交接同事务 | [撤派合同](workbench/tickets.md#wbint-t08-撤销未开始派工) |
| GET | `/api/tickets/{ticketId}/unassign/commands/{commandId}` | 当前 Ticket 读权和原 principal/用途/UUID 的最小终态核对；独立 T08 consumer 启用即可，raw recovery 可关闭 | [安全核对](workbench/tickets.md#wbint-t08-撤销未开始派工) |
| GET | `/api/tickets/{ticketId}/unassign/communication-targets` | 当前合法动作的活动内部沟通目标；可用 `target_principal_id=UUID` 验证保存的目标；结果至多 100，不授予 Control 写权 | [目标读取](workbench/tickets.md#wbint-t08-撤销未开始派工) |

三入口和正式管理端消费已完成本机合成隔离 PG、真实 loopback HTTP、生产 bundle 浏览器及相关兼容验证。独立 `ticketUnassignEnabled` 默认 false；准确被测源码、原七项、原始 FAIL/PASS、制品与资源证据见[本票执行](../../plans/admin-workbench-integration/execution/t08.md)。本地验证不构成真实外发、部署或 Gate 授权。

## WBINT-T12 同事接管并工作人员完工（默认关闭）

| 方法 | 完整路径 | 当前用途 | 合同 |
| --- | --- | --- | --- |
| POST | `/api/tickets/{ticketId}/takeover-and-complete` | 当前获权同事、真实 SELF 组与逐 Session 选择，一次原子接管并工作人员关闭 | [复合完工](workbench/tickets.md#同事接管并工作人员完工wbint-t12默认关闭) |
| GET | `/api/tickets/{ticketId}/takeover-completion-targets` | 当前合法动作的 SELF 活动组；可选 resolver_team_id独立核验，展示最多100 | [SELF 候选](workbench/tickets.md#同事接管并工作人员完工wbint-t12默认关闭) |
| GET | `/api/tickets/{ticketId}/takeover-completion/commands/{commandId}` | 当前 Ticket READ及原 actor/用途/UUID 的安全终态，只读；另需 raw recovery | [原操作核对](workbench/tickets.md#同事接管并工作人员完工wbint-t12默认关闭) |

独立 `ticketTakeoverCompletionEnabled` 默认 false，复用039/040、无新 SQL。已实现并有隔离公开 PG/HTTP/生产 bundle 验证；最终整票检查、原始 FAIL/PASS、两轴审查和清理以[本票执行](../../plans/admin-workbench-integration/execution/t12.md)为准。本地验证不授权外发、部署或 Gate。

## Incident 分路投递控制（T33）

| ID | METHOD | PATH | 宿主 | 当前状态 | 详情 |
| --- | --- | --- | --- | --- | --- |
| IDC01 | GET | /api/incidents/{incidentId}/notifications/{deliveryId}/control | W | 当前精确READ/绑定与独立用途；闭合JSON8及authority Header | [投递控制](workbench/incident-delivery-control.md) |
| IDC02 | POST | /api/incidents/{incidentId}/notifications/{deliveryId}/retry | W | 已实现、默认关闭；确定未应用/独立RETRY/v2尝试 | [投递控制](workbench/incident-delivery-control.md) |
| IDC03 | POST | /api/incidents/{incidentId}/notifications/{deliveryId}/reconcile | W | 已实现、默认关闭；ADMIN/独立RECONCILE/明确结论 | [投递控制](workbench/incident-delivery-control.md) |
| IDC04 | GET | /api/incidents/{incidentId}/notification-commands/{commandId} | W | 当前原动作用途安全只读原UUID；关闭控制不删除事实 | [投递控制](workbench/incident-delivery-control.md) |

## 补充待跟进（T36，默认关闭）

| 方法 | 完整路径 | 宿主 | 状态／用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| GET | `/api/tickets/{ticketId}/supplement-follow-up` | W | 已实现：当前获权留存补充页与完整范围 pending | [精确补充跟进](workbench/supplement-follow-up-design.md) |
| GET | `/api/tickets/{ticketId}/supplement-follow-up/material` | W | 已实现：source_ref/revision 精确当前材料，不依赖首页成员判断 | [精确补充跟进](workbench/supplement-follow-up-design.md) |
| POST | `/api/tickets/{ticketId}/supplement-follow-up` | W | 已实现：内部处置＋明确标记，仅原精确修订 | [精确补充跟进](workbench/supplement-follow-up-design.md) |
| GET | `/api/tickets/{ticketId}/supplement-follow-up/commands/{commandId}` | W | 已实现：当前原主体/用途的安全只读收据 | [精确补充跟进](workbench/supplement-follow-up-design.md) |

可选 bound reply 复用 `POST /api/workbench/conversations/{sessionId}/messages` 和 `GET /api/workbench/conversations/{sessionId}/messages/commands/{commandId}`；仍202受理，全部必要原 Delivery可靠完成才解除原材料，既有无绑定合同不变。关闭新入口不阻断获权旧 bound Message 的只读核对；已应用062后必需binding表缺失返回503，冷旧宿主原路径兼容。无 Session 不造 Conversation。部署/真实外发仍未授权。


## 工作台姓名与部门展示

| 方法 | 完整路径 | 宿主 | 当前状态／用途 | 契约文档 |
| --- | --- | --- | --- | --- |
| GET | /api/workbench/profile | W | 当前登录人员姓名、部门；只读、当前会话及角色终检 | [身份](platform/auth-health.md) |
| POST | /api/workbench/people/profile | W | 按 `display_name` 查询同处理组在岗同事（或本人）姓名、部门；只读 POST、Cookie/CSRF 及双侧可见性终检 | [身份](platform/auth-health.md) |
| GET | /api/workbench/items/{kind}/{id}/reporter-profile | W | 当前获权 H5 报修人展示资料；历史快照优先 | [H5资料](workbench/web-reports.md) |


### 绿色旧页退役（2026-11-04）

正式PC宿主：GET `/workbench`、`/workbench/`、`/workbench/lifecycle` 为302到 `/workbench/app/`；GET `/workbench/incidents` 为302到 `/workbench/app/incidents/candidates`，均no-store。上述U行仅保留入口检索含义，不再存在旧HTML客户端；旧 `/static/workbench/*` 为404。裸G1不装配新PC时不会跳转到不存在的页面。认证/回调/退出接口未退役，详见[平台入口](platform/auth-health.md)。
