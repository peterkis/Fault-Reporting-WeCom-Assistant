# 联系人收件箱与聊天投影

**阅读和操作使用不同范围。** [联系人分页](#联系人分页)和[相关窗口](#相关主题与窗口)中的 `matching_topic_count`、`topic_ref` 描述原服务范围。[连续消息](#连续消息和团队主题)的 `topic` 选择阅读段落。[团队接管](#团队接管)的 `team_topic` 核对当前手工主题。三者不能互换。接待权、发送权和拆分权分别核验。

本次增量复用 `/workbench/app/conversations`、原 Session 命令、Communication/Outbox/Delivery、个人 Cursor 和唯一 Realtime controller。宿主 W，认证、CSRF、当前授权和时间约定沿[公共约定](../conventions.md)。本地实现的实际验证见[执行记录](../../../plans/admin-workbench-integration/execution/conversation-inbox-v1.md)。所有示例只使用合成资料。

## 开关与兼容

`createP2016Runtime` 新选项 `workbenchConversationInboxEnabled=false`；与 `workbenchConversationsEnabled` 同时开启才提供新视图。bootstrap 增加 `conversation_inbox_enabled:boolean`，旧客户端缺字段按 false。开启时要求已有 `identityHmacKey` 至少16字符。开关只控制入口与新增读取，不能撤销人工接管历史或恢复已暂停主题的普通规则回复。

关闭新开关，新读取返回503，原 Session 页面、默认详情/Items/Delivery 响应及全部原命令保持原合同。现有受理、Journey、消息、责任和事件仍是唯一事实来源。团队主题扩展单独安装，记录阅读分界，不修改跨 Journey 关联或 Bot 连接。

## 联系人分页

`GET /api/workbench/conversation-inbox`

| 参数 | 合同 |
| --- | --- |
| state | 默认 open。仅接受 open、mine、unassigned、waiting_user、failed_delivery、ended。待接待按最新主题判断，单窗口指派不触发团队接管 |
| source | all（默认）/group/direct；按原始来源筛选，可靠群转私聊仍为 group |
| q | trim 后最多128 Unicode字符；只搜索姓名、主题和当前获权工单号；SQL 参数化，`%`/`_` 按字面匹配 |
| source_group_ref | 现有64位小写十六进制安全群引用；从获权来源标签取得，不接受原始群ID |
| cursor | 已签名 opaque keyset cursor；绑定当前主体、认证会话、角色/团队及完整可读 Session 集合摘要，不能自行构造或跨会话复用；集合变化时重置分页 |
| limit | 默认30，1–100 |
| include_participant_sex | 可选 true/false，默认 false。仅 true 且证据有效时返回只读 participant_sex，不改变队列、分页和游标 |
| include_waiting_since | 可选 true/false，默认 false。只有 true 增加只读 nullable waiting_since；不改变筛选、排序或游标身份，缺省/false 保持旧响应键集合 |

响应 `{items,next_cursor}`。每项包含 `contact_ref`、姓名、核实部门或 null、定位 Session、当前筛选内的原服务范围数和本人未读数、最新安全文字摘要、活动时间、原始来源标签、责任摘要与投递异常。来源标签最多8个，额外数量单列。只有未过保留期且当前获权的真实 Session 进入筛选和聚合。`matching_topic_count` 中有可靠 Journey 关联的群聊和私聊窗口合计一次，无法证明关联的 Session 分别计数。这个数字不代表手工主题数。

收件箱和单条 `view=chat` 详情允许显式请求 `include_participant_sex=true`。只接受 `MALE` 和 `FEMALE`，未知时省略。工作台未开启 `workbenchReporterProfilesEnabled`、旧库、未登记 081、资料过期、原工单不可读、来源或身份不一致，以及同一可读联系人证据冲突时均不展示。对原受理、有效 Journey、唯一关联窗口、原工单资料和当前渠道账号下的联系人做交叉核对。列表使用显示姓名所在的同一条记录，不能从同名者、最近消息发送人或工单处理人补值。无关窗口、消息、内部备注、提醒和投递均不增加此字段。

联系人身份为受保护的 provider/account/participant 元组。`contact_ref` 使用已有密钥和专用用途前缀生成 HMAC；`topic_ref` 另有用途前缀。两者不包含可解码身份，不复用内部 reporter hash。响应不输出渠道账号、用户ID、群ID或私有身份元组。列表不继承旧页面200个 Session 的上限。先授权、保留期、筛选与联系人聚合，再 keyset 分页；摘要、本人 Cursor 与投递异常按联系人页批量读取。

联系人 `unread_count` 和侧栏 `my_unread_count` 只统计超过本人原会话游标、当前聊天中能读到正文的 EXTERNAL / INTERNAL 条目。纯投递状态、空白占位和已失效的通信来源不计数。接待事件有可展示文案时仍计入。切换到其他联系人不会自动清零，页面按前台实际阅读更新。侧栏汇总所有未结束会话，列表按当前筛选聚合。详见 [ADR-0054](../../../adr/0054_conversation_inbox_counts_and_waiting_since.md)。

游标绑定主体、认证会话、角色/团队范围、全部筛选与安全 Session 锚点。锚点失权、排序时间/定位 Session 变化、筛选或授权范围变化返回400 `WORKBENCH_CURSOR_INVALID`；客户端从最新页重读，重新核实联系人和当前阅读范围。读取事务的最终快照同时核验当前认证、角色/团队、锚点与返回材料。不得把聚合数或聚合责任解释为可写权限。新收件箱启用时，竞争接管导致TAKEOVER失效但仍有当前READ的请求返回409，重读当前主题接待状态与本人权限；真正失权仍沿原404/403清理。旧默认路径的关闭状态和响应保持原合同。

## 相关主题与窗口

`GET /api/workbench/conversations/{anchorSessionId}/related-sessions`

参数为 `cursor、limit、include_waiting_since?`，默认50、最大100。等待选项仅接受 true/false，缺省/false 保持旧条目键集合；true 返回只读 nullable waiting_since，不参与游标身份。先证明锚点当前可读，再返回同一受保护身份的当前获权真实 Session，包含历史。每项为聊天详情及稳定 `topic_ref`。不跨 Bot、不按姓名、不按共同 Ticket 合并；纯 H5/电话事项没有真实 Session 时不制造聊天窗口。

响应 `{items,next_cursor}`，按活动时间与 Session ID 降序。游标同样签名并绑定认证/范围/锚点/limit；锚点不存在或失权404，分页锚点变化400。同一报修人的私聊和群来源在时间线上连续显示。右栏按已获权的事项去重展示其他关联项，翻页不会改变回复目标。ENDED 只读，不复活旧 Session，也不因会话结束关闭 Ticket。

## 连续消息和团队主题

依据 [ADR-0069](../../../adr/0069_contact_chat_topics.md)，联系人打开后默认查看全部获权消息。左侧的来源、队列和搜索只用于定位联系人。旧的 `matching_topic_count` 仍表示原始服务范围，工作台不再用它表示人工划分的主题数。接待与发送按 [ADR-0070](../../../adr/0070_shared_topic_reception.md) 在当前手工主题处理，取消底层窗口切换。

- `GET /api/workbench/conversations/{sessionId}/contact-items` 用已授权 Session 定位联系人。每次按 provider、渠道账号、参与者及当前权限筛选可见 Session，保留历史及来源。在同一查询内核对登录、角色、团队、消息可见性与保留期。按时间、会话、原始序号排序。默认最新 50 条，`limit` 可取 1 到 100，`cursor` 向前翻页。游标签名绑定员工登录、锚点、可读会话集合、主题和页大小。
- 不带 `topic` 显示全部。传 `first` 查看首个可见分界前的消息，传一个可见起点的消息 UUID 查看从该条起至下个可见起点之前的消息。不可见的分界不参与筛选。返回 `items`、`topics`、`next_cursor`、`topics_enabled`。每条保留消息原会话和序号、可读工单号、来源群标签、能否拆分及起点标志。下拉列表列出最近 100 个可见起点，更早的起点可从历史分隔线进入。预览只取当前可见的外部报修人文字前 24 字。投递状态、本人已读仍按各消息原 Session 核对。
- `POST /api/workbench/conversations/{sessionId}/topic-starts` 指定消息的原 Session。请求包含 `item_id`、`expected_row_version` 和 `client_command_id`，沿用登录、CSRF、If-Match 及 Idempotency-Key。当前团队接待人（无团队接管记录时为原窗口获指派人）或有读取权的管理员可拆分可见消息。冲突返回 409，失权或消息不属本窗口返回 404，未安装扩展返回 503。只保存团队起点。其他前台收件箱在刷新时同步，启用扩展后每 30 秒补查。
- 分界生效可能结束本次接待。原操作者核对原命令时仍须通过当前身份、原会话和消息可见性检查，并匹配原命令号、消息、会话和版本。无需具备新主题的回复权，回执也不授予该权限。成功响应为 `{ok:true,replayed:boolean}`。补划历史分界不影响当前主题草稿，切到新的当前主题时回复和备注分别使用新的草稿范围。
- 安装说明见[工作台手册](../../runbooks/human-workbench-runtime.md#联系人团队主题扩展)。旧版 Session 详情、单窗口消息、接待与发送接口保持原合同。

## 显式聊天投影

默认接口响应和旧 Schema 不变；仅以下 GET 接受 `view=chat`，并要求两个工作区开关同时开启。

| 方法与路径 | 新投影 |
| --- | --- |
| `GET /api/workbench/conversations/{sessionId}?view=chat` | 原详情加联系人/主题引用、核实部门、原始来源、当前窗口和固定本人 Bot 私聊去向；capabilities 仍仅属于明确 Session；可选 include_waiting_since=true 请求等待起点，include_participant_sex=true 请求有依据的联系人图标资料，两者缺省或 false 保持旧键集合 |
| `GET /api/workbench/conversations/{sessionId}/items?view=chat` | 默认最近50，最大200/页；before_sequence 或 after_sequence 二选一。增加实际发送者安全姓名/类别、精确 communication_message_id、来源标签和媒体可用状态 |
| `GET /api/workbench/conversations/{sessionId}/deliveries?view=chat` | 参数 message_ids（最多50个唯一UUID的逗号串）、cursor、limit（默认/最大100），按 Delivery UUID keyset 返回 `{items,next_cursor}`。只能读取当前 Session、保留期内外部 Message 的精确 Delivery |

发送者由原 Message 的 sender/principal、原安全动作及人工复核主体推导；不用当前接待人替代历史发送者。Items 经原 Item Source/Binding 关联精确 Message。Delivery 时间线记录只更新状态，不另建重复气泡。正式 Item 未到时只显示真实 COMMITTED 回执对应的待同步提示，按 Message ID 替换；没有读取到 Delivery 时显示“投递状态尚未读取”，不通过时间/正文猜测。

等待起点的初始/释放规则、联系人完整可见范围最早值及全局计数见[卡 25A 合同](conversations.md#会话全局计数与等待起点卡-25a)。等待选项的空值、非布尔值和重复参数拒绝 400；普通 workspace、Items、Delivery 和 summary 不接受该选项。

媒体没有可用资产时标记 UNAVAILABLE，保留真实消息占位；不返回 Provider URL、密钥、解密资料或伪造预览。已保存附件仍从关联事项的[受控附件](attachments.md)入口下载。本增量不接收保存实时媒体，不新增图片发送或在线预览。

闭合前向合同：[类型](../../../contracts/workbench_conversation_inbox_contracts.d.ts)、[收件箱](../../../contracts/workbench_conversation_inbox_page.schema.json)、[相关窗口](../../../contracts/workbench_conversation_related_page.schema.json)、[聊天详情](../../../contracts/workbench_conversation_chat.schema.json)、[聊天材料](../../../contracts/workbench_conversation_chat_item_page.schema.json)、[聊天投递](../../../contracts/workbench_conversation_chat_delivery_page.schema.json)。前端使用独立运行时守卫，输入异常在后台拒绝。

## 团队接管

- 收件箱详情用 `?view=chat&team=true` 读取 `team_topic` 和 `team_taken`。前者为首个主题的 `FIRST` 或最新手工分界的非授权标识，后者表示该主题已接管。真实 Session 的原指派仍独立保留。即使有原指派，也要有本主题的接管记录才能发消息。
- `POST .../takeover`、`.../messages`、`.../internal-notes` 除原版本及幂等参数外传入 `team_topic`，不能混用旧接管原因码。只有补充回复可另带 follow_up_target，工单、补充版本、原会话、本人目标和当前主题都要通过授权。接管在原控制事件中以 `WORKBENCH_TEAM_TAKEOVER` 和当前分界标识记录，同一主题的竞争操作只确认一次。分界键按同一提供方、渠道账号、参与者核对，不能代替当前身份或对象授权。手工分界、团队接管、沟通提交和发送前准入遵循同一实时锁顺序。
- 先验证真实会话读取权，再核对当前主题及操作权限。管理员、接管人、原会话获指派人员和属于本工单处理组的处理员可在获权范围内协作。仅有调度查阅权的同事不因他人接管而自动获得回复权。内部备注不进入对外投递。群来源人工回复仅投递给本人。手工主题标识进入草稿作用域，原操作不自动跨主题重放。
- 普通 Bot 对话包含群内固定回应和私聊追问。团队接管后阻止本主题自动接话。分界前已经收到的消息不重新触发，保留原工单流转与通知。正式宿主拒绝底层旧接管、转派、释放及无主题的回复，个人已读仍独立可用。旧主题中尚未进入发送阶段的人工回复也会停止，新接管不会令其复活。

## 规则回复与发送事实

见 [ADR-0032](../../../adr/0032_conversation_inbox_and_rule_admission.md)。单进程 Runtime 与分进程 Worker 都先执行既有准入，再根据持久 Safe Action/Decision/Journey 和确定性派生命令身份判断普通规则文字。与接管共用现有事务锁，等待后重读控制历史；接管先提交且尚未跨 LEASED→SENDING 的普通规则消息取消为 CANCELLED / NOT_ATTEMPTED。释放不会恢复自动问答；团队接管的范围延续至同一联系人的下一手工主题，同群其他人保持原行为。无法证明来源、目标或主题时阻止该规则发送。

人工明确复核产生的 HUMAN_OVERRIDDEN 安全动作继续走原权限/发送合同；Incident/工单节点通知保留原独立策略。已通过发送准入的尝试保留实际结果，UNKNOWN / RECONCILIATION_REQUIRED 不自动重发。202 / COMMITTED 只表示受理，SENT 只表示渠道确认，均不表示用户已读。精确恢复继续使用 T33 独立权限，不能由联系人责任推导。

本地合成 Sender 仅验证本地出站边界；真实企微客户端收到、现场配置、部署和 Gate 均另需明确授权。
