# 会话、人工沟通与投递

返回 [导航](../README.md) · [路径索引](../endpoint-index.md) · [公共约定](../conventions.md)

当前联系人收件箱按[手工主题](conversation-inbox.md#连续消息和团队主题)连续阅读，按[团队接待](conversation-inbox.md#团队接管)核验回复与内部备注。下文保留原服务会话的指派、转派、释放和取消接管请求等接口。它们不再是联系人收件箱的操作入口，工单转派仍按[工单合同](tickets.md)执行。

宿主：W。调用方：[正式PC会话](../../../app/pc-admin/src/features/conversations/ConversationInbox.tsx)。实现：[HTTP 路由](../../../app/server/src/p2-006-workbench-http.mts)、[query](../../../app/server/src/p2-006-workbench-query.mts)、[command facade](../../../app/server/src/p2-006-workbench-command-facade.mts)、[授权](../../../app/server/src/p2-006-workbench-authorization.mts)。工厂使用enabled参数；持久政策Flag为默认false的 `HUMAN_WORKBENCH_V2_ENABLED`，获授权G1装配显式enabled:true。消息外发还受通信/实际sender授权和开关约束。

## 查询入口

所有 ID 为 UUID；读取要求内部身份和对象级权限。除注明外成功为 200，详情响应直接是对象。

| METHOD + PATH | Query / Header | 响应字段 |
| --- | --- | --- |
| `GET /api/workbench/bootstrap` | 无必需 query | `authenticated:true, principal, expires_at, expires_epoch_ms, csrf_token?, capabilities[], feature_status, polling_interval_ms:5000, sse_endpoint, max_page_sizes` |
| `GET /api/conversations` | `state` 默认 open；`cursor?`；`limit` 默认 30、最大 100 | `{items:[ConversationSummary],next_cursor}` |
| `GET /api/conversations/{sessionId}` | 无必需 query | `session,assignment,handoff,read_cursor,unread_count,ticket,incident,attachments,delivery_summary,capabilities,etag`；Header ETag |
| `GET /api/conversations/{sessionId}/items` | `before_sequence?` / `after_sequence?` 互斥；`limit` 默认 50、最大 200 | `{session_id,items:[Item],has_more,before_sequence,after_sequence}` |
| `GET /api/conversations/{sessionId}/eligible-principals` | 无必需 query | `{items:[{principal_id,display_name,actions[]}]}`；actions为TRANSFER_TARGET，可加FORCE_TRANSFER_TARGET |
| `GET /api/conversations/{sessionId}/deliveries` | 无必需 query | `{items:[Delivery]}`，最多 100 |

`state` 接受 `open|waiting_human|mine|unassigned|waiting_user|failed_delivery|ended`。会话 `row_version` 在此HTTP投影为number，`sequence_no`为十进制string。Summary包含 `session,queue_state,channel_label,assignment,handoff,last_item,unread_count,ticket,latest_delivery,waiting_duration_seconds,capabilities`。Session含 `session_id,status,control_mode,generation_version,row_version,last_activity_at`；详情read_cursor为 `{last_read_sequence:string,row_version:number}`。

Item 字段为 `item_id,sequence_no,item_type,sender_kind,visibility,text,safe_content,occurred_at`。Assignment 含 `status,version,assigned_to_me,assigned_display_name,assigned_at`；Delivery 含 `delivery_id,status,channel,attempt_count,last_error_code,side_effect_state,sent_at`。普通内部角色可见 INTERNAL/EXTERNAL，RESTRICTED 需 ADMIN。前端不能把内部 Item 转发给成员端。

完整投影定义：[bootstrap schema](../../../contracts/workbench_bootstrap.schema.json)、[page schema](../../../contracts/workbench_conversation_page.schema.json)、[detail schema](../../../contracts/workbench_conversation_detail.schema.json)、[types](../../../contracts/workbench_contracts.d.ts)。查询的扩展字段及精确 null/省略行为以 query 和相应测试核对，旧 types 并非所有扩展字段的完整枚举。

合成空会话列表响应：

```json
{"items":[],"next_cursor":null}
```

## 会话命令

除 read-cursor 外，共同 body 为 `client_command_id:UUID`、`expected_row_version:number>=1`，可选 `reason_code`（大写 code，默认 `WORKBENCH_<COMMAND>`）；Header 需 `Idempotency-Key`、`If-Match: "<expected_row_version>"`，Cookie 另需 CSRF/Origin。未列字段拒绝。

| METHOD + PATH | 额外 body | 成功 status / 服务 |
| --- | --- | --- |
| `POST /api/conversations/{sessionId}/handoff/request` | 无 | 200；requestHandoff |
| `POST /api/conversations/{sessionId}/handoff/cancel` | `handoff_id?:UUID` | 200；cancelHandoff |
| `POST /api/conversations/{sessionId}/takeover` | `target_principal_id?:UUID` 默认当前坐席；`handoff_id?:UUID` | 200；takeover |
| `POST /api/conversations/{sessionId}/transfer` | `target_principal_id:UUID` 必需；`force?:boolean`，force=true 时必需 reason_code | 200；transfer；强制转派仍检查服务端角色 |
| `POST /api/conversations/{sessionId}/release` | 无 | 200；release |
| `POST /api/conversations/{sessionId}/read-cursor` | 改用 `expected_cursor_row_version:number>=0,last_read_sequence:number>=0`（安全整数）；不传expected_row_version | 200；advanceReadCursor；不要求If-Match |
| `POST /api/conversations/{sessionId}/messages` | `text:string` 1..20480；`message_type?` 默认 text；`reply_to_item_id?` | 202；reply，入统一 Communication/Outbox |
| `POST /api/conversations/{sessionId}/internal-notes` | `text:string` 1..20480 | 201；internalNote，不外发 |

响应为底层 control/communication 的结果对象，经 facade 处理；不是 Ticket DTO。控制结果与事件见 [control types](../../../contracts/conversation_control_contracts.d.ts)，消息结果见 [communication types](../../../contracts/communication_contracts.d.ts)。成功后重新读详情，202 和 SDK ACK 均不能代表客户端可见发送成功。

合成接管请求：

```http
POST /api/conversations/11111111-1111-4111-8111-111111111111/takeover
Content-Type: application/json
Idempotency-Key: 22222222-2222-4222-8222-222222222222
If-Match: "3"
X-CSRF-Token: <bootstrap.csrf_token>
Origin: <workbench-origin>
```

```json
{"client_command_id":"22222222-2222-4222-8222-222222222222","expected_row_version":3,"reason_code":"WORKBENCH_TAKEOVER"}
```

## 通信 Delivery 控制

| METHOD + PATH | Body（均需 client_command_id） | 成功 |
| --- | --- | --- |
| `POST /api/deliveries/{deliveryId}/retry` | `reason_code?` | 200，底层 delivery control 结果 |
| `POST /api/deliveries/{deliveryId}/reconcile` | `reason_code` 和 `resolution` 必需；`CONFIRMED_SENT\|CONFIRMED_NOT_SENT_REQUEUE\|CANCEL` | 200，显式核对结果 |

不要求 If-Match。实现：[delivery control](../../../app/server/src/p2-006-workbench-delivery-control.mts)。PENDING 可幂等 no-op；普通 retry 不处理 UNKNOWN/RECONCILIATION_REQUIRED，ADMIN 才可显式 reconcile。Ticket 通知另用 [Ticket delivery 路由](tickets.md)，不要混用两个资源域。

## 失败与限制

共享错误见公共约定；本模块常见 `WORKBENCH_UNAUTHENTICATED/AUTH_EXPIRED/FORBIDDEN/NOT_FOUND/CSRF_INVALID/ORIGIN_INVALID/VERSION_CONFLICT/IDEMPOTENCY_MISMATCH`，投递控制还有 `WORKBENCH_DELIVERY_RETRY_FORBIDDEN/DELIVERY_RECONCILIATION_REQUIRED`。底层控制/通信存储故障映射为可重试 `503 WORKBENCH_STORAGE_FAILED`（直调 Port 仍沿自身词汇解析 `{ok:false,...}`）；不存在的 `reply_to_item_id`（`23503` 外键）及非法文本（含 NUL/`22P05` 或孤立代理项）保持返回 `400 WORKBENCH_REQUEST_INVALID`。无论 `reporterPrivateReplies` 开或关，对外回复与内部备注均在当前授权后、陈旧版本检查前按操作主体查找已提交原回执：提交确认丢失返回 503 后，即便会话版本已推进，同一主体以原 UUID/版本/正文重试仍重放原结果，不返回 409。版本冲突刷新后再决定新意图；网络未知结果保持原 ID。

基础会话宿主的 `GET /api/attachments/*` 明确返回 404 `WORKBENCH_ATTACHMENT_NOT_AVAILABLE`。P2016宿主后继默认关闭的[事项附件扩展](attachments.md)有独立的精确下载合同，不从会话引用自动授予读取权。会话 detail 中 Incident/attachments 的 available:false 是这一参考视图的状态，不代表独立 Incident API 未实现。

核对测试：[unit](../../../tests/p2-006-workbench.test.mjs)、[integration](../../../tests/p2-006-workbench.integration.test.mjs)。更详细背景：[P2-006](../../42_p2_006_realtime_web_workbench.md)。这些是验证入口，不声明本轮重跑了业务验收。
## 集中服务会话工作区（WBINT-T22，默认关闭）

W 的 `workbenchConversationsEnabled=false` 控制正式 React `/workbench/app/conversations` 和 `/workbench/app/conversations/{sessionId}`，以及下列新增别名。关闭时新接口返回503、页面不挂载；既有 `/api/conversations` profile 保留。新入口复用现有 Session/Control/Communication/Delivery 权威事实，无新表、迁移或长期 owner。纯 Web 事项没有 Session 时返回空关联，不创建聊天。

所有读取先核对当前活动主体与对象权限。participant/topic 只显示当前保留资料与获权 canonical Item，缺资料明确显示未知；不输出外部用户、群、Bot、Thread 或目标标识。内部浏览器用 Session UUID 作路由，不把 UUID 当显示姓名或授权。当前服务主题按 persisted sequence 读取，时间较早的新材料不丢失；超期材料不返回。

| 方法与完整路径 | 输入与成功响应 |
| --- | --- |
| `GET /api/workbench/conversations` | `state`：open/mine/unassigned/waiting_human/waiting_user/failed_delivery/ended；`cursor?` opaque；`limit?` 默认30/最大100。`{items,next_cursor}`；每项为安全 Session、participant_label/topic/channel_label、assignment、handoff、capabilities、逐对象获权 canonical_item 或 null |
| `GET /api/workbench/conversations/{sessionId}` | 无query；workspace entry，ETag 为 Session row_version |
| `GET /api/workbench/conversations/{sessionId}/items` | `before_sequence?` 或 `after_sequence?` 十进制 string；`limit?` 默认50/最大200。item_id/sequence_no/item_type/sender_kind/visibility/text/occurred_at 与两端边界/has_more |
| `GET /api/workbench/conversations/{sessionId}/eligible-principals` | 当前合法转派候选 `{principal_id,display_name}`；不是任意人员目录 |
| `GET /api/workbench/conversations/{sessionId}/deliveries` | 最大100个实际 Communication Delivery；安全message_id/delivery_id与purpose/status/side_effect_state/channel/attempt_count/last_error_code/sent_at/created_at；按精确 Message 关联 |
| `GET /api/workbench/items/{ticket\|review\|intake}/{itemId}/conversations` | 先授权事项、再授权各真实 Session；`{items}` 最大100，含真实结束主题；无关联为空数组 |
| `POST /api/workbench/conversations/{sessionId}/takeover` | 共同 UUID/expected_row_version；可选reason_code/handoff_id；200，当前合法接管 |
| `POST /api/workbench/conversations/{sessionId}/transfer` | 共同字段+target_principal_id必需，force/reason_code可选；强制需当前角色/原因，200 |
| `POST /api/workbench/conversations/{sessionId}/release` | 共同字段+reason_code可选；200 |
| `POST /api/workbench/conversations/{sessionId}/handoff/request` | 共同字段+reason_code可选；200 |
| `POST /api/workbench/conversations/{sessionId}/handoff/cancel` | 共同字段+reason_code/handoff_id可选；200 |
| `POST /api/workbench/conversations/{sessionId}/messages` | 闭合 `{client_command_id,expected_row_version,text}`；text1..20480，UI最大2000；202仅受理 Message/Outbox/Delivery，不是已发送 |
| `POST /api/workbench/conversations/{sessionId}/internal-notes` | 同一闭合文本形状；201，仅内部 Message，无Outbox/Delivery |
| `GET /api/workbench/conversations/{sessionId}/messages/commands/{commandId}` | 专用只读回复核对；无query/body |
| `GET /api/workbench/conversations/{sessionId}/internal-notes/commands/{commandId}` | 专用只读内部备注核对；无query/body |

POST 使用 UUID Idempotency-Key、`If-Match: "<expected_row_version>"`，Cookie另需当前 CSRF/Origin；后端重查当前动作与转派目标。沟通 Assignment 不改变 Ticket 处理责任/状态。不提供 personal read writes、Delivery retry/reconcile、AI模式或通知写入口。workspace 不接受 quote/外部 target 字段。启用策略下 Bot 群来源人工回复从保留的 Session/Intake/Thread 一致绑定导出原 Reporter PERSON 私聊；浏览器不能选择外发对象。

文本成功为 `{message_id,outbox_id,delivery_ids,command_status,replayed,created_at}`，内部备注 outbox_id=null、delivery_ids=[]。专用 receipt 只返回 `{session_id,client_command_id,state:"UNKNOWN"}`，或 state:"COMMITTED" 加上述安全result；匹配当前可读 Session、原sender主体、固定purpose和AGENT scope。其他主体/用途/不存在统一UNKNOWN，不返回正文、目标或hash。UNKNOWN不表示未提交。同一原UUID/body/version可在新材料推进Session版本后核对已提交结果；fresh UUID仍要求当前版本。

`conversation_workspace_enabled` 是实际workspace能力；`conversation_draft_recovery_enabled` 还要求 raw `workbenchDraftRecoveryEnabled`。旧 Notes 的 `draft_recovery_enabled` 保持仅Notes含义。恢复scope为 principal+conversation+Session+conversation-reply/conversation-note，复用同一浏览器 AES-GCM 非导出密钥、24h/16KiB/20份限制。恢复前fresh bootstrap和当前Session READ/action，当前失权/跨tab清理/abort优先。原UNKNOWN命令正文/版本/UUID不被新材料替换；24h后敏感正文/密钥清理，原opaque UUID只读GET核对，无自动POST。

正式UI列表最多200项、当前主题材料100条×4页最多400、Delivery100，selected查询备用轮询5秒；启用实时全局刷新时使用单一全局周期。新材料不抢焦点或覆盖输入。共享draft对另一用途settlement导致的epoch变化，仅在fresh own authority且同一未过期row/operationbasis时允许内存rebase；此前真正blank的handle仅从sameprincipal完整scoped unrelatedsettled通知进行fresh检查后metadata刷新。普通save fence、logout/revoke/discard/expiry和新标签row优先，不重新创建被清正文。

与已集成T38共用Session中的单一realtime controller；`conversations`、`conversation-view`（包含当前材料/精确Delivery）、`conversation-eligible`、`item-conversations`四个当前主体活动GET family参与同一失效重读。启用realtime时停用selected备用轮询；关闭时保留既有5秒selected回退，不创建新增EventSource。会话读取复用同一授权epoch/AbortSignal栅栏，迟到读取不得恢复已清授权事实。对象403/404只清目标会话草稿/资料，先取消再清含该主体会话关系的聚合查询并仅重读活动family；主体401/bootstrap403继续清全部当前主体。完整fresh周期失败时新的回复/备注/控制不prepare或POST，输入与选择保留；原UNKNOWN的显式同UUID核对及专用只读receipt保持原合同。这里记录源码接入合同；合入新根后的HTTP/生产bundle验证仍按T22当次候选单独记录。

真实Delivery状态生成时间线投影时，在同一现有投影事务内保留`conversation.item.created`并追加`communication.delivery.changed`有界失效提示。提示以该持久Item作来源及Session授权范围，使用独立event variant，不携带外部目标或Provider回执；客户端仍重读获权Delivery GET，不能把事件payload当作投递成功事实。

闭合 Schema：[文本命令](../../../contracts/workbench_conversation_text_command.schema.json)、[安全收据](../../../contracts/workbench_conversation_command_receipt.schema.json)、[工作区详情](../../../contracts/workbench_conversation_workspace.schema.json)、[工作区分页](../../../contracts/workbench_conversation_workspace_page.schema.json)、[材料分页](../../../contracts/workbench_conversation_item_page.schema.json)、[精确投递分页](../../../contracts/workbench_conversation_delivery_page.schema.json)。材料的 RESTRICTED visibility 沿既有 ADMIN audience；Schema 取值不授予额外读取权。

关闭新workspace选项可回退，保留已提交的Control/Communication/Delivery事实与旧获权profile。源码：[workspace](../../../app/server/src/workbench-conversations.mts)、[production UI](../../../app/pc-admin/src/features/conversations/Conversations.tsx)、[types](../../../contracts/workbench_conversation_workspace_contracts.d.ts)。当前实际测试与精确候选/资源证据见 [T22执行记录](../../../plans/admin-workbench-integration/execution/t22.md)；不代表真实服务发送、部署或Gate批准。

2026-10-10 本地整票验证的实际源码为 `06f3c880c6d759497eb68f44a8865a3c45d1fff3`，制品 manifest `7f7766c7eb05f675d7cd88028e18169034886de3bc013b17214e34a1fa7f5277`。原九文件22项、相关既有14文件46项和有限工具保护原生27/18/1项均通过；回复终态使用隔离PG与明确的合成Sender Port，实际SSE及当前授权GET来自生产bundle/真实loopback HTTP。默认关闭、单一事实源及停止线保持。此文档后继只记录原结果，不重建或重绑被测源码；完整原报告、失败与资源清理指针见执行记录。


## T33 会话 UUID 投递控制前向合同

公共 HTTP retry/reconcile 保持上述路径、Cookie/CSRF 和无 If-Match 约定。新增可选 expected_delivery_attempt_count:安全整数 0..2147483647，使 v2 原意图绑定真实尝试；不借 Session row_version 或 generation_version 推断一次新的 UNKNOWN。原 UUID 先当前 Session READ/当前动作授权，再读取原结果；后续尝试不重复执行。v1 hash 保持，新的 v1 UUID 只允许可证明初次尝试；晚于初次须明确带 v2 尝试。重复 UUID 返回闭合八字段安全 ACK，并标 replayed:true；PENDING no-op 不制造发送尝试。原未带 UUID 的低层调用保持原分支，该兼容不表示公共 HTTP 会降级绕过 ledger。

真实无 Ticket Session 复用 pilot_ticket.ticket_command_receipt 的 CONVERSATION_DELIVERY_RETRY/RECONCILE，命名空间为 P2_006_DELIVERY:<actor>，FK 绑定真实 Session，业务和 receipt 同 caller-owned 事务；Ticket/Review、事件与旧命令/约束保持。061_workbench_conversation_delivery_commands 只增加这个窄用途的既有约束分支，没有第二份 ledger 或伪 ControlEvent。

P2-G1 的现有 bootstrap / migrateCurrentBaseline 不自动安装 061。其组装显式开启 UUID receipt Port 后，缺少目录前置的新 UUID 控制安全返回 503，READ 和回复保持可用；不会自动 DDL 或退回无 UUID 执行。需要显式运行已编译 scripts/conversation-delivery-commands-migrate.mjs --status / --check / --apply，使用既有 PILOT_DATABASE_URL 配置；check 回滚，BASE/MANUAL/INTAKE/BOT 完整目录、旧校验和和前向 031/032/T34 护栏分别核验。Port 工厂默认关闭。

实际原 G1 前置→503→显式 061→同 Cookie/同正文/同 UUID 首次 200 与重放 200 的隔离证据见 [T33 记录](../../../plans/admin-workbench-integration/execution/t33.md)。这不是新的现场或发送批准。

## 会话全局计数与等待起点（卡 25A）

`GET /api/workbench/conversations/summary`：宿主 W，本地只读实现，供侧栏和会话标题使用。沿现有 `workbenchConversationsEnabled=false` 和 `workbenchConversationInboxEnabled=false` 的默认关闭约束，内部认证、guard、当前会话有效性、Principal/角色/团队与对象 READ 的最终快照均复用[联系人收件箱](conversation-inbox.md)。不接受任何 query/body，不需要 CSRF、Idempotency-Key 或 If-Match；未知/重复参数 400，非 GET 404，未认证 401、无内部读取权限 403、关闭 503。成功 200，`Cache-Control: no-store`。

成功响应三个必需只读字段：`unassigned_contact_count:number` 为可见范围内至少有一段未结束且未接待沟通的去重联系人数，接待状态按[当前主题](conversation-inbox.md#团队接管)判定；`my_unread_count:number` 为当前 Principal 在全部可见未结束 Session 上的现有 unread_count 之和；`as_of:LocalDateTime` 为北京时间精确到秒的计算时刻。数字非负，空集合为 0。两个计数分别严格等于无其它筛选的 `state=unassigned` 完整翻页人数和 `state=open` 完整翻页未读之和；OPEN/WAITING_USER 均纳入，ENDED 排除。只数超过本人原会话阅读位置、仍在保留期内且来源可见、正文非空的 EXTERNAL / INTERNAL 条目。纯投递状态、空白事件和 RESTRICTED 不计入。筛选、搜索、队列和 limit 不改变 summary。

```json
{"unassigned_contact_count":3,"my_unread_count":12,"as_of":"2026-11-05 09:00:00"}
```

收件箱条目及 `?view=chat` / related entry 新增可选只读 `waiting_since:LocalDateTime|null`，仅显式 `include_waiting_since=true` 返回：已结束或已接待的会话为 null。其余会话以最近释放时间为起点，未释放过则用会话开始时间。存在当前手工分界时，取这个起点和分界创建时间中较晚者。无分界时原窗口的有效指派仍算已接待。参数缺省或 false 保持旧响应键集合；只接受 true/false，空值、其它值和重复参数 400。该选项只控制投影字段，不参与筛选、排序或游标身份。普通 workspace、Items、Delivery 和 summary 均不接受它。联系人条目取**完整可见范围**该联系人所有待接待 Session 中最早的值，与筛选和页面 anchor 无关。`matching_topic_count` 等原字段仍按筛选聚合；不要据 anchor 或最后消息时间重算等待。

数据聚合为单条 SQL，无按联系人查询；同原收件箱为只读事务、2000 ms statement_timeout、固定身份预检。没有新身份、目标或个人信息字段。沿既有 realtime 家族失效重读，25B 可用 conversation-inbox family 承载 summary、每分钟只本地更新等待显示。旧 Session 自动结束缺少其自身事件的补齐按停止线另待确认，不能宣称全部七类推送已闭合。

兼容方式：当前 PC inbox-client.ts 严格拒绝新增键，因此旧请求默认不返回 waiting_since，保持现有界面可读。本卡未改前端；25B 需显式请求该只读投影，并兼容解码后显示等待时间。

来源与验证：[查询](../../../app/server/src/workbench-conversation-inbox.mts)、[summary Schema](../../../contracts/workbench_conversation_inbox_summary.schema.json)、[类型](../../../contracts/workbench_conversation_inbox_contracts.d.ts)、[集成测试](../../../tests/conversation-inbox.integration.test.mts)、[ADR-0054](../../../adr/0054_conversation_inbox_counts_and_waiting_since.md)、[执行结果与限制](../../../plans/pc-admin-design-v21/card-25a.md)。旧 `/api/conversations` detail Schema 无需新增字段。关闭既有选项可回退，保留已提交的原业务事实；未授权部署或真实发送。
