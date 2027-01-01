# 新版人工工作台运行入口

## 正式运行包

唯一正式入口为 human-workbench。APP 核验员工身份并提供工作台和 H5，Worker 处理队列与派生文件，Gateway 只在独立批准后装配实际接收或投递。三者的角色权限不互相推导。源仓库的旧验证入口、回环测试身份、已停止的实验和历史迁移工具不得随正式服务发布。旧版 P1 健康监听、P2 现场工具的快捷启动命令已退役。现有验证脚本仅按各自授权和前置检查使用。

1. 在干净检出中运行 `npm run migration:build`、`node .build/tools/gate.mjs types`、`node .build/tools/verify-artifact.mjs`。用 `npm run workbench:package -- --out <全新绝对目录>` 在检出外生成制品。目标目录已存在时拒绝。失败时隔离不完整输出，不得覆盖现用版本。
2. 核对 release.json 的受测提交、构建标识和逐文件 SHA-256，并在可信渠道另存清单摘要。包中包含三角色入口、必要代码和规则、H5 和桌面登录及网页静态资源、正式数据库校验资源和运行依赖锁。数据库安装和备份工具另行保管。
3. 目标平台使用 Node 24。在新制品根运行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`。已备齐受控缓存时加 `--offline`。核对 sharp 原生依赖及已授权媒体工具。不要复用开发机的依赖目录。
4. 从制品外注入已批准的配置。执行 `npm run check` 进行无网络的配置核对。检查身份、数据库、独立授权与回退条件后才可用 `npm start`。开发检出的对应命令为 `npm run workbench:check` 与 `npm run workbench:start`，均先核验构建。停止时输入 `stop`，确认三个角色退出。故障时停止写入和发送，核对待确认回执，再切回兼容同一正式数据库版本的前一份受验包。不能通过重新运行旧宿主补发消息。

**正式首装和后续升级均按 [B0001 运行手册](formal-database.md)执行。** 本页中 001～092 旧迁移顺序、校验和及回退仅用于原验证环境与对照。正式角色按版本和物理对象核验，启动不安装数据库。维护、资料读取、开通业务及真实发送仍分别授权。

本入口显式选择 `WORKBENCH_RUNTIME_PROFILE=human-v1`，沿用 App、Worker、Gateway、PostgreSQL 和 P2-016 Runtime。未选择时 `--check` 返回 `enabled:false`，`--start` 拒绝启动。旧 P2-016/G1/G2/SS011 演练及 `_ENABLED` 限制保持。前向变更依照 [ADR-0034](../../adr/0034_mvp_notifications_and_application_members.md)，需显式执行 063 增量迁移；启动不自动迁移，不授予现场发送、部署或 Gate 批准。

2026-10-20 的 [ADR-0035](../../adr/0035_yixiaoxiu_h5_multimedia_and_member_service.md) 增加独立默认关闭的 H5 V2／多媒体选项。仅显式启用时要求 064／065；`human-v1` 本身不会自动打开新版 H5 或公开进度写入。

## 能力与实际装配

| 业务能力 | human-v1 装配规则 | 必要依赖／角色 |
| --- | --- | --- |
| 工单检索 | human-v1 基础读取 | 仅返回当前可读的事项，通用宿主由各自装配决定 |
| 工作台媒体查看 | 无独立员工授权开关，始终跟随当前工单查看权限 | APP 与 WORKER 核对 H5 私有存储、066/070、受控媒体工具与 [工单媒体合同](../api/workbench/employee-media.md) |
| 接单、开始、分派、等待／恢复、完工、同单重开 | 正式工单处理，按角色与当前责任校验 | App；原 Core／039／040／043 |
| 人工复核、明确结论并开始、人工代录 | 正式人工受理，分别检查处理权限 | App；原复核／代录合同；手填联系人不自动获得应用发送资格 |
| 主题接待、私聊文字、内部备注 | 会话控制和内部备注分权，接管会话不改变工单责任 | App；真实 Session、原 Control／Communication／CSRF／个人授权 |
| 联系人收件箱、来源标签、个人已读、实时更新 | 会话收件箱、来源、个人已读与 SSE 随正式服务装配 | App；identityHmacKey 映射现有身份密钥；唯一实时控制器 |
| 提交核对、补充跟进 | 补充跟进按原用途和权限 | App；沿各原命令回执，不另建账本；当前页面保留未确认操作，核对后才允许下一次提交 |
| 团队工作、与我有关、本人关注 | human-v1 基础能力 | 依赖 044，基于当前 READ，关注不扩大权限或改变责任 |
| 节点通知、投递异常、受控恢复 | 站内处理和投递异常随宿主装配，实际发送须另行批准 | App 生成／消费原轮次通知意图，Worker 执行 Delivery，Gateway Sender；依赖接单、工作人员完工、模板、时间线、MEMBER_REQUIRED |
| 报修人查询、仍未解决 | MEMBER_REQUIRED、已证明的成员映射与 OAuth；yxxSelfService 的两个原 flags、reporterFeedbackEnabled；botReporterFeedbackEnabled | App；Web requestRef 与 Bot publicRef 分别原报修人验证；无 H5 映射的单独接收模式不装配自助／反馈 |
| 新版 H5、多媒体、催单／评价、管理端 Web 材料与催单提醒 | yxxH5.enabled；原成员 flags 保持；公开进度限当前有处理权的责任人 | 显式 H5 环境；App 的同源成员／工作人员双权限；Worker 的单并发转码与到期清理，064／065 |

正式界面按[第六批合同](../../adr/0081_human_workbench_operations.md)提供责任交接、合法接管及开始、撤销未开始的派单、停止并退回、登记完工和预约跟进。会话沿同事共享主题接待，工单写入不转移沟通责任。工单时间线按真实事件与关联会话权限裁剪。H5 关闭时站内提醒和主动关注仍可用。

未开放的看板拖动、公共故障与其通知、AI/OCR 和内网入口保持关闭。通用草稿、简单派单转派、撤派、关注、Bot 与自助反馈草稿不默认持久化。按用途提供加密内部备注、完工结果、人工复核说明与长退回说明恢复。会话还需当前账号在原会话、当前手工主题和相应用途上具备资格。撤销权限、过期和切换账号需要重新核验，未确定的写入按原 UUID 只读核对，不自动重发。

仅为[新报修](../api/workbench/manual-reports.md)开启本机加密草稿及原操作只读核对时，在 `human-v1` JSON 中设置 `terminalStorage.manualReportDrafts` 为布尔值 `true`。缺省关闭，仅 APP 接收，内部备注、转派、复核和外部渠道不变。先用 `--check` 确认 `manual_report_draft_recovery_enabled` 计划值。经批准重启后，核实员工 bootstrap 的同名字段与代录 capabilities 的 `draft_recovery_enabled`。以合成单验证刷新恢复和原 UUID 只读 GET 核对，确认未重复受理。回退时设为 `false` 并重启刷新，旧版本须先移除此配置项。回退后仍可手填与直接离开，不再写入新本机草稿或开放该 GET，不删除受理与回执。

工单详情使用工单号、人员名称和中文业务状态。数据库标识、内部事件名、规则代码与版本信息不作为操作说明。文案采用短句、一句一事、同一动作使用同一名称的原则，参考 [ASD-STE100](https://www.asd-ste100.org/assets/files/ASD-STE100_ISSUE9.pdf)。这是中文界面的表达约定，不声明英文受控词典认证。接口、授权和审计原件继续保留原始标识与版本。

```mermaid
flowchart LR
  CLI[human-workbench.mjs --start] --> Config[唯一配置解析]
  Config --> Cluster[既有 G1 父进程 / 显式角色白名单]
  Cluster --> App[App / 正式 OAuth / P2-016 / React / SSE]
  Cluster --> Worker[Worker / 原编排 / 原规则准入 / Delivery]
  Cluster --> Gateway[Gateway / 唯一 Bot 连接 / 三种 Sender]
  App --> DB[(原 PostgreSQL / Core / Outbox)]
  Worker --> DB
  Worker --> IPC[既有 IPC 请求与回执]
  IPC --> Gateway
  Gateway --> Bot[Bot 私聊 SDK]
  Gateway --> Group[原群消息推送适配器]
  Gateway --> H5[企业应用通知适配器]
```

App 内 `gatewayEnabled/senderEnabled=false`，不是发信角色。原轮次消费者仍位于 App 的现有调度；受理编排和 Delivery Worker 在 Worker，保留 `composeConversationRuleAdmission`。群路由／提及使用 T26 适配器；H5 使用 T25 应用适配器；Bot 私聊使用原 Sender。发送前仍执行每种适配器原绑定、留存和等待后终检。

## 配置与角色

APP 按正式工作台配方装配搜索、站内提醒和关注。上线前核对 044 及已登记的回执、已读和索引依赖。--check 仅描述计划，员工 bootstrap 和实际 HTTP 另验。

### H5 报修人性别补全

自助报修先按原入口受理。Worker 仅在显式启用后补空。省略 `workbenchReporterSex` 或设为 `null` 时不启用。启用前须分别核准应用、组织根、字段用途、字典和新受理开始时间，并确认 081 扩展完整。不能用此设置追填历史工单。

| human-v1 私有配置 | 要求 |
| --- | --- |
| `workbenchReporterSex.rootRef` | 获准组织根。与取号同时开启时必须相同，单独启用时不开放取号。 |
| `workbenchReporterSex.dictionary` | `male` 与 `female` 是已获确认且互异的两个上游字符串编码。不得按号码、姓名或经验数字推测。 |
| `workbenchReporterSex.sinceEpochMs` | 具名批准的启用起点，正整数毫秒字符串，按原始提交回执的时间判定。重启沿用原值。 |
| `workbenchReporterSex.botEnabled` | 默认关闭。H5 不需要打开机器人资料补全，机器人另按其来源资格和迁移要求验证。 |

H5 启用条件包括 H5 服务、`workbenchReporterProfilesEnabled`、`VERIFIED_APP_OPENID` 和 Worker 的 `THIRD_STAFF_INFO_SYNC_KEY`。APP、Gateway 不接收第三方密钥和字典。电话的开关与旧版本快照格式不变。核验原应用、原报修人签名、原提交、受理、旅程、关联工单及留存资格后，只有获权工单资料能新增 `LATER_LOOKUP` 性别和实际取得时间。本人页面、科室共享、会话和通知不增加性别字段。

每个 Worker 周期最多处理一份 H5 资料。单次详情分别判断电话和性别，共用 064 的八次退避预算，与姓名科室任务分开。来源过期、撤权、换人或领取代次变化时丢弃外部结果。回退时移除该配置并重启 Worker，保留既有工单资料、快照和回执。

### H5 与 Bot 联系电话

2026-12-22 修订见 [ADR-0048](../../adr/0048_ticket_reporter_profile_lifecycle.md)。在 human-v1 的配置文件内，`workbenchReporterPhones` 省略或为 `null` 时停用。启用需先确认组织根和本次核验范围，配置 `{"rootRef":"获准的医院根节点"}`，只在站点私有配置中替换示例。另需启用 H5、`workbenchReporterProfilesEnabled`、`VERIFIED_APP_OPENID`，提供 `THIRD_STAFF_INFO_SYNC_KEY`。取号与头像开关彼此独立。禁用时移除本项并重启，已核实的号码按工单保留。

- 不配置人员列表。企微侧须让应用可见范围覆盖预期部门，测试期间保持已批准范围。不要修改旧工单的 `memberEntry.reporterUserIds`、工作人员登录、通知或 Bot 发送规则。组织根不授予任何应用权限。
- Worker 对发起报修的当前应用成员优先核对目录的唯一密文 ID。缺少匹配时只将同名候选工号按每批最多 32 个提交官方正向转换，逐批核验所有返回项。只有唯一转换到原账号、且详情与目录一致的成员可取号。避免全院盲转造成无效请求。冲突或无法匹配时，由管理员核实应用可见范围与源目录工号、密文 ID、姓名和电话，不手填映射。
- Bot 在新受理资料读取的原有时间预算内尝试取号，失败保留已有姓名和部门。人工代录、历史 Bot 快照不做猜测性补写。
- 每轮最多一份已有工单的有效原始 H5 占位资料。对尚在来源留存期限内的旧单同样适用。数据库记录重试时间，最多八次，超时或冲突留空。取号用组织树仅在 Worker 内存缓存五分钟，用户详情单次按需读取。第三方 ID、头像、凭据不写入报修快照。
- 现场复核只记录原始成员映射是否唯一、详情与目录是否一致、授权详情是否显示手机。重开详情重新读取。本人、同科室、通知不新增号码。过期后仅授权 Ticket 联系人可继续读取固定版本的手机字段。无需迁移，使用既有 064 与 067。不得恢复过期消息或为验证发送通知。

2026-10-26：[ADR-0048](../../adr/0048_ticket_reporter_profile_lifecycle.md)增加可选`workbenchReporterProfilesEnabled:boolean=false`。开启后App读取随Ticket保存的必要来源、姓名、部门；Worker接入人员读取及有界补全，获得最小corpId/agentId配置和已有APP_SECRET，不获得Bot密钥或通知路由。人工代录只投影原姓名、部门及核实标识，不调用人员Provider；H5只沿原签名应用身份读取。资料随工单持续保存，完结后不按30天清理。原消息、正文、媒体、会话和外发的留存与权限保持。

开启前使用当前编译产物`app/server/scripts/ticket-reporter-profiles-migrate.mjs --check`核验067增量，沿受控`PILOT_DATABASE_URL`并显式提供`WORKBENCH_EXPECTED_DATABASE`；具名授权范围内再执行`--apply`。启动不自动迁移，App和Worker均拒绝缺失结构。每轮最多投影20条缺失记录、执行1个资料补全，持久尝试数最多8，失败间隔保留至重启后；`UNAVAILABLE`为已用尽补全次数或无法核实来源，应保留已有资料并人工核对原因。关闭开关停止新增采集和补全，不删除资料表；回退程序和配置时同样保留新资料及原快照。

站内提醒不依赖 H5，桌面通知和声音沿用户偏好。企业微信接收和真实发送仍分别授权。

样例：[运行配置](../../config_examples/human-workbench.json)、[环境](../../config_examples/human-workbench.env.example)、[当前通知目标](../../config_examples/human-workbench-notification-bindings.json)。全部为占位符，直接运行会失败。真实文件放 `secrets/` 或其他受控目录，不提交。

| 名称 | 默认／要求 | 角色 |
| --- | --- | --- |
| WORKBENCH_RUNTIME_PROFILE | 未设置即关闭；仅接受 human-v1 | 父进程及三角色 |
| WORKBENCH_RUNTIME_CONFIG | 绝对 JSON 路径，版本1；未知字段／错误类型拒绝 | 仅父进程读取完整文件 |
| PILOT_DATABASE_URL | 必需；沿现有数据库权限 | 三角色 |
| PILOT_LOG_IDENTITY_HASH_KEY | 现有值，至少16字符；不轮换，不替换成 Reporter secret | App Runtime.identityHmacKey／认证、Worker 编排、Gateway 受理 |
| P2_016_REPORTER_HMAC_SECRET | 现有 Reporter 专用值，至少32字节，与身份密钥不同 | 三角色原 Reporter／通知／绑定用途 |
| APP_SECRET | 现有成员应用凭据；memberEntry 中复用已核对企业／应用／Bot 作用域 | App OAuth；Gateway 在发送或单独接收时使用；Worker 仅在工单资料开关开启时获得读取能力 |
| WECOM_BOT_SECRET | transportEnabled=true 或 botInboundEnabled=true 时必需 | 仅 Gateway |
| WORKBENCH_EXTERNAL_IO_APPROVED／WORKBENCH_EXTERNAL_IO_APPROVAL_REF | 默认无；发送时需 true 和本次具名授权引用；配置本身不授予批准 | 父进程检查，Gateway 接收；不推进任何 Gate |
| WORKBENCH_INBOUND_IO_APPROVED／WORKBENCH_INBOUND_IO_APPROVAL_REF | 默认无；单独接收需 true 和本次接收授权引用，不代替发送批准 | 父进程检查，Gateway 成员核验 |
| settings.transportEnabled | false；true 同时启用 Gateway 与实际 Sender | 父进程、三角色；App 仍无进程内 Sender |
| settings.botInboundEnabled | false；true 可单独启用当前应用可见成员 Bot 接收，须本次接收授权引用 | 父进程、Gateway；不启用 Sender |
| settings.publicOrigin／reporterOrigin／listenPort | 必需；精确 HTTPS origin；后端 loopback 端口 1024–65535 | App；Reporter origin 供原卡片 Sender |
| settings.memberEntry | 新 H5 显式用 VERIFIED_APP_OPENID，无新成员名单；可选 reporterUserIds 只兼容原映射；旧 H5 可继续 VERIFIED_DELEGATED_MAPPING；单独 Bot 接收可用 UNVERIFIED、无 reporterUserIds，H5／反馈／App通知保持拒绝；不伪造 namespace 证明 | App 认证作用域、可选 H5／通知装配 |
| settings.bot | 原 Bot ID、WSS；历史 scope 每类1–20，单独成员接收时两类目标可为空 | Gateway；新接收不使用逐人／逐群名单 |
| settings.groupRoutes | 原 Bot／原群／官方 HTTPS Webhook，最多20，只需覆盖部分群；以 botId + groupId 精确对应，不能按群名路由 | 仅 Gateway 收到 URL；App 只收到 ID 对 |
| settings.appChannelAccountId | 原应用渠道账号，不能用 Bot 账号替代 | App／Gateway 通知用途 |
| settings.notificationBindingsFile | 绝对路径；既有映射／旧记录读取有界资格文件；新 H5 原生通知身份不依赖该文件，无 H5 的单独接收模式不读取 | App／Gateway 当前资格核对；Worker 不接收 |

通知目标文件是本入口消费的受控配置，不是业务表或身份系统。维护方必须提供当前 ACTIVE／VERIFIED／REACHABLE 的 InternalMemberId 资格及独立 Webhook 提及对应证明；OAuth 转换、旧报修快照、姓名或第三方目录标签不构成该资格。每次资格解析重读文件，删除目标／修改映射／到期立即拒绝新资格；不改投、不盲重发 UNKNOWN。文件整体映射摘要由已有 `yxxIdentityConfigHash(memberEntry)` 计算；既有成员配置原值和 proofRef 必须一致。更换已有身份密钥会改变既有身份，不能作为修复办法。

配置检查不连接数据库或 Provider；实际启动沿 Runtime schema readiness 拒绝缺少迁移。先用仓库已有 `migrate-current-baseline`／各工作包 migrate 的 check/status 核对，再在获得数据库授权时使用其 apply。所需扩展包括 063_mvp_notifications_app_members、workbench-auth、ticket-self-handling、staff-completion、round-notifications（包含052）、manual-reports、reopen-rounds、bot-feedback、personal-read、follow（既有回执及关注依赖）、supplement-follow-up、source-groups、conversation-delivery-commands，以及当前发布基线依次要求的 [075 工单终态时间](../../database/migrations/075_ticket_terminal_at.sql)、[076 外键索引](../../database/migrations/076_fk_indexes.sql) 和 [077 留存索引与时间契约](../../database/migrations/077_retention_and_time_contract.sql)（前置表迁移全部就绪后，先对 075 执行 `node .build/runtime/app/server/scripts/ticket-terminal-at-migrate.mjs --check` → `--apply` → `--check`，再按 `node .build/runtime/app/server/scripts/fk-indexes-migrate.mjs --check` → `--apply` → `--check` 与 `node .build/runtime/app/server/scripts/retention-and-time-contract-migrate.mjs --check` → `--apply` → `--check` 顺序对授权全量库执行并校验 checksum 与索引/函数结构）。启动命令保留只读 readiness 核验，不会补写迁移账本。

### 人工首版发布前检查（#234、#255、#259、#260、#219、#256）

按本次冻结制品记录提交、manifest SHA-256、已开入口、设备、目标库与角色的审批记录、值守人和回退制品。普通 CI、合成演练和本页检查均不授予现场操作权限。真实数据库下发、真实发送和部署沿各自批准窗口执行。

#### 数据库与私有媒体联合恢复

1. 确认已获批的专用应用库、隔离恢复环境、维护窗口和可用空间。P1-011 会读取整个数据库，在同一实例创建并删除临时库，还会在来源库写入运维审计。只读预检时禁止执行演练。先用已核验的构建运行 `npm run p1:011:backup-restore:check`，仅确认[配置](../30_p1_pilot_security_operations.md#备份与恢复)。确保 PostgreSQL 客户端与服务端版本相容。
2. 在获批的隔离副本上由运行环境临时注入 `PILOT_BACKUP_RESTORE_DRILL_APPROVED=true`，运行 `npm run p1:011:backup-restore:drill`，结束后撤销该值。全库加密逻辑备份与源表核验共用只读快照。恢复到新库后核对原 13 个必需对象和全部用户普通表、分区表的表名、行数及内容校验值。核对退出码、成功或失败审计、临时库及工件清理。失败即停，保留脱敏告警和审计。此步骤会扫描全表，安排在低峰窗口。
3. 演练输出 `DATABASE_ONLY`，临时工件会删除。长期备份另按制度保留。在同一暂停写入和清理的窗口，加密保存全库、私有媒体根和恢复配置，记录一致时点、版本与摘要。数据库角色、权限、媒体密钥及历史密钥版本另行受控保管和验证。不能从数据库演练推定这些材料齐备。
4. 从留存备份恢复到另一个空库和独立私有目录，隔离外发及自动任务。检查迁移回执、角色权限、工单号、事件与附件关联。核对留存时限后用本人及无权账号分别回读，验证有效附件的内容摘要、他人拒绝和过期材料仍不可见。记录恢复耗时、可接受的数据缺口、核验人与结论。任一项缺失都不得据此放行。

#### 迁移字节与存量回执

1. 从已审提交全新检出并构建。022 起的 SQL 由根 `.gitattributes` 固定为 LF。切换旧工作目录后，Git 可能沿用原 CRLF 文件，即使 `git status` 没有差异。用原编译制品中的 SQL 与迁移器做全部检查、应用及验证，禁止混用其他检出的 SQL。回退使用独立冻结的兼容制品。
2. 在具名目标的只读预检窗口，先独立核对实例、库、角色和备份恢复能力。由受控环境提供 `PILOT_DATABASE_URL` 与事先确定的 `WORKBENCH_EXPECTED_DATABASE`，不从连接串反推期望名称，也不在命令行或日志中输出连接串。执行 `node .build/runtime/app/server/scripts/check-migration-receipts.mjs --check-applied`。本命令在限时只读事务中检查目标库及登记的原始字节哈希。无 022 基线、未知或重复登记、读库失败、文件集或字节漂移均应停止。全新空库按独立首装流程建立基线后再查。
3. 检查输出。非零退出或 `ok=false` 均不得继续。若 `crlf` 非空，旧回执与对应 SQL 的 CRLF 字节匹配，保留旧制品和原回执，另行决定兼容方案。若 `different` 非空或 `unexpected` 大于零，核对部署来源与变更记录。禁止重写回执、直接对生产库重放迁移或把文本等价当成校验通过。
4. `--check-applied` 核对已登记部分。逐项将 `pending` 与本次启用能力和具名增量清单对照；缺少计划外的必要迁移时停止。原 ADR-0064 v3 使用 `--check-complete-v3`，要求全部 48 条登记。新 ADR-0066 v4 使用 `--check-complete-v4`，要求全部 49 条登记。回执检查均不判断结构和业务就绪，仍须逐项执行原迁移器检查和下文的连接池、就绪及业务读回。
5. 变更前后各保存一份脱敏输出。按下文 075～079 顺序升级，任一步不一致停止后续切换；先停依赖进程，再按批准的逆序及各迁移器实际回退前提处理。回退后对原制品和原登记重新核对。保留原始数据库、旧制品与失败记录。

#### 值班人员的操作结果判断

| 观察到的事实 | 操作 |
| --- | --- |
| 命令自身明确拒绝并已记录不可重试的 403 失败回执 | 该操作已结束。恢复权限后先读现状，经本人再次确认后以新 UUID 发起新操作。重放原 UUID 仍返回原失败。 |
| 查询暂时被拒、读取权限已失或会话到期 | 停止展示相应内容。不能仅凭 HTTP 403 判断回执已落库。重新获权后先核对原操作，禁止绕过读取权限。 |
| 存储暂态失败或提交结果未知 | 未确认提交时先按原 UUID 核对；确认可重试时复用原 UUID 和相同正文。禁止换号盲重发。 |

#### 处理组维护

管理员设置入口见[人员授权与处理组](../api/workbench/staff.md)。本入口只提供新建、改名和独立成员操作，禁止将改名、停用和成员增删合并为单个操作。它不替代下列并发维护措施。

- 指定一名维护者，记录源组、目标组、涉及成员和仍在处理的工单。暂停向受影响组派单，等在途操作结束，核对已有责任并完成交接。无法暂停或核清时延期。
- 组改名和停用各自单独提交，成员增删另起事务。跨组派单也要覆盖目标组。每次提交后读回当前成员、组状态和实际工单责任；如果两步之间出现新派单，先处理新责任再继续，禁止把两步拼回一个事务。
- 任一方回滚后分别核对派单原 UUID 与维护结果。派单成功并不代表组维护成功。异常时保持暂停，核对状态或按独立授权恢复，确认组有效、成员和责任一致后再恢复派单。具体并发限制见下文「处理组维护事务」。工作台内的维护已加入事务互斥，另见第六批维护规则。

#### H5 补充通知与试点范围

本次人工首版在 H5、首版通知、轮次通知、应用卡片和外发均启用时，增加[双向补充提醒](../../adr/0067_field_acceptance_supplement_notifications.md)。升级前核准两个方向、企业、人员范围和窗口。旧环境外发已开启时，不能把历史试单许可沿用到新增提醒。未获准时不要在已开外发的站点切换本版本。

1. 员工选择「等待补充」后，原报修人会收到固定应用提醒。内部原因不外发。需补充的具体内容由员工另行说明。
2. 本人提交补充后，系统按每份材料通知当时的当前处理人。两向发送前均验证员工企微身份，非成员、无处理人、失权以及处理人变化时不转投。原单恢复后不再发送旧提醒。真实发送结果未知时在通知异常中核对，禁止另建操作重发。
3. 用两份不同的合成材料逐条跟进，检查卡片「补充待跟进」随最后一条处置消失。跟进不代替工单完工，完工也不自动跟进材料。复核首接、完工和补充提醒分别去重。
4. 无新增迁移。回退前核对新路由 WORKBENCH_SUPPLEMENT_APP 的在途和结果未知投递，避免旧发送器接管未处理的新类型。遵循既有停写、排空、核验及回退窗口。

#### 工作台和恢复通知

- 同一登录出现可重试的权限漂移时，看板、目录、详情最多额外读一次。保持原 UUID，只读核对已有提交。真正撤权后核对受保护数据已清除。验证同次登录的其他标签页退出、同一员工新登录不受旧退出广播影响；升级窗口要求旧页面全部退出并重新打开，跨刷新完整草稿恢复仍保持关闭。
- 在隔离环境用模拟发送端验证，恢复工单后若已解决、完成或再次关闭，旧恢复通知不得到达发送接口。原关闭投递结果未知时先人工核对，禁止自动重发。上线窗口未单独获准时保持真实发送关闭。

### 升级顺序与角色 JIT（卡 42）

以下是授权窗口内的操作说明。卡 42 的 CI、合并和[验收记录](../db/evidence/v232-card42/README.md)均不授权真实库变更。先确认 Peter 批准的实例、数据库、角色和窗口。备份可恢复的数据及原配置，核实恢复路径，暂停相关写入和自动重启。

1. 先核对前置迁移及 074，再按本手册顺序逐项检查 075、076、077、078、079。075 依赖历史状态事件及关闭事实，回填不一致就停下查明原因。每步均使用同一已验证制品，执行前后检查回执与实际结构，只有检查确认待安装且授权包含该项才执行应用。默认运行时不会代装。
2. 为应用角色记录 PostgreSQL 全局角色配置、指定库覆盖及新登录的 `SHOW jit` 原值。JIT 对短事务有额外的编译成本，可能超过单次看板查询本身。新连接目标为 `jit=off`。使用 `npm run db:role:settings -- --role <应用登录角色> --check` 查看，获批后才可使用同一入口的 `--apply`。
3. **JIT 脚本修改整个登录角色的默认值，会影响该角色连接的其他库。** 共用角色须先核清影响并获得相应批准。指定库的覆盖可以优先于全局默认值。若返回 `PENDING`，先检查覆盖来源，暂停切换。下面的三个超时按角色和数据库单独配置。
4. 下发后排空并重建 App、Worker 和 Gateway 的连接池，以应用身份重新连接到目标库，核对 JIT 和三个超时的实际值、只读 readiness 及看板读请求。已有连接不会自动获得新配置。

回退时停止依赖新结构的进程和自动重启，按原值恢复角色配置并重建连接池。只有原先无全局 JIT 覆盖时才用 `--reset`，它会移除角色默认值，不能恢复自定义旧值。保留并核对库级覆盖。需要撤销迁移时单独审批，按 079、078、077、076、075 的逆序逐步验证依赖、可回退条件和结果，禁止手工删除索引或改写账本。

### 078 实时流尾索引

安装 078 前，先等目标库上的其他 DDL 和维护任务结束；安装期间不要启动新任务。除已验证的场景外，078 不支持与其他 DDL 并发执行。

077 核验通过后，在启动任何升级的 `HUMAN_WORKBENCH` 或 `P2_016` 角色前，确认 `PILOT_DATABASE_URL` 指向本次授权目标库，从同一升级制品执行：

1. `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --check`。`PENDING` 表示尚不能启动；如遇 checksum、重复回执或同名对象异常，停止发布，不手工删除对象或补回执。
2. 仅在 `PENDING` 且取得本次数据库变更授权后，在维护窗口执行 `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --apply`；建索引持表锁，会阻塞事件写入。若首检已为 `NOOP_ALREADY_APPLIED`，无需再次写入。
3. 再执行 `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --check`。只有 `NOOP_ALREADY_APPLIED` 才表示 078 的唯一回执、checksum 与索引结构均通过。人工 Worker 启动前还须通过 [079 检查](#079-人工-worker-领取索引)；启动 readiness 保持只读。

如必须回退 [078](../../database/migrations/078_realtime_stream_tail.sql)，先停止或回退**所有要求 078 的二进制及其自动重启配置**，再经独立授权执行 `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --rollback`；用 `--check` 确认 `PENDING`。该回退不删除事件数据；重新启动升级版本前须再次完成上述核验。

### 留存策略

Peter 于 2026-11-25 决定永久保留生产工单及全部关联数据行，未建单的业务数据行目前也保留，均不删除或匿名化。H5 媒体文件是全量保留的例外，已绑定到工单的文件仍由 H5 Worker 到期清理。独立的 42C 清理器默认禁用，不注册到任何调度器。手动干跑使用 077 的索引计数到期候选。清理器的 `--apply` 或可执行策略插件均以既有错误码 `RETENTION_CLEANUP_POLICY_UNDECIDED` 拒绝执行。今后如需扩大删除范围或引入匿名化，须另立 ADR 并单独建任务。[ADR-0060 留存决策](../../adr/0060_data_retention_and_cleanup_policy.md)

### 079 人工 Worker 领取索引

人工 Worker 另要求 [079 领取索引](../../database/migrations/079_skip_locked_claims.sql)。在已完成 076、077 的授权库上，先用 `node .build/runtime/app/server/scripts/skip-locked-claims-migrate.mjs --check` 查看状态；需要安装时使用同一命令的 `--apply`，再用 `--check` 确认 `NOOP_ALREADY_APPLIED`。079 不依赖 078，不修改业务行或发送开关。新 Worker 对缺失或漂移的 079 拒绝启动。若需回退，先停用依赖 079 的 Worker 或切回旧版本，再在授权范围内用 `--rollback`；遇到漂移应停下核对，不手动删除同名索引。各领取点与验证步骤见[42B-4 清单](../db/evidence/v232-card42/42b-skip-locked-claims.md)。

065 未启用预览时，079 只安装待播放媒体索引，不要求缩略图列。以后安装 066 时，应在同一维护窗口、重启 Worker 和恢复受限写入前，再执行 079 的 `--check` → `--apply` → `--check`：完整的旧索引组合返回 `PENDING`，只替换媒体索引，其余三个索引不重建。070 无需再次切换。回退会先按投递、会话分支、媒体表的固定顺序加排他锁，等待后重新核验索引和账本；若等待超时或发现替换，事务整体回滚，不能按名称手工清理。

若需回退 076 或 077，先停用依赖 Worker，并回退 079；否则前置迁移返回 `CLAIM_INDEX_ROLLBACK_REQUIRED`，不提交回退。若已登记 079 但缺少任一前置回执，079 的 `--check` 和 `--apply` 拒绝就绪；仍可用 `--rollback` 核验并撤销其自有索引，不要手工补写回执。

### 080 工作台读取索引和 v4 核对

遵循 [ADR-0066](../../adr/0066_workbench_read_indexes_and_yxx_scope_v4.md)。本节只供具名授权的专用应用库维护窗口使用。性能对照、结构验证或 PR 合并均不授予现场操作权限。运行时不会自动安装 [080](../../database/migrations/080_workbench_read_indexes.sql)。

1. 确认实例、数据库、维护角色和冻结制品。在受控环境中提供 `PILOT_DATABASE_URL` 及独立确定的 `WORKBENCH_EXPECTED_DATABASE`。按前文完成恢复演练、核对回退制品、暂停写入及自动重启。先用编译版 `check-migration-receipts.mjs --check-applied` 判断已安装范围。若尚无 080，应通过 `--check-complete-v3`。049 先于 048 的旧安装可能缺少 048，遇到任何缺口需按原安装历史单独制定方案，严禁伪造登记。
2. 使用 `node .build/runtime/app/server/scripts/workbench-read-indexes-migrate.mjs --check`。三个 CLI 模式都要求提供事先确定的 `WORKBENCH_EXPECTED_DATABASE`，会在迁移器事务中比对实际库名。新装返回 `PENDING` 后方可在已批准的变更窗口执行同一入口的 `--apply`。首次执行应为 `APPLIED`。建索引使用事务内普通 DDL，写入会等待。在数据副本测量空间、WAL、建索引耗时，锁超时或错误立即停止并核对实际状态。不得手工补索引或登记，不得跳过迁移器直接执行裸 SQL。
3. 再次 `--check` 应为 `NOOP_ALREADY_APPLIED`。使用 `node .build/runtime/app/server/scripts/check-migration-receipts.mjs --check-complete-v4` 核对登记，另核当前角色就绪、看板、工单详情、复核与检索。v4 制品允许原 079 版本在完全没有 080 对象和标记时运行。部分安装、同名错误对象和登记漂移都要停机核对。旧版 SS010 对新增目录不兼容，不混用两个版本。
4. 经授权回退时先停止依赖进程，用同一 v4 迁移器 `--rollback`。回退要获取更强的表锁并移除本次索引和回执。确认 `ROLLED_BACK`，再次检查为 `PENDING`，原 v3 全部 48 条登记和业务读回通过，再切换回旧制品。继续回退 075～079 前须先完成 080 回退。保留原发布与诊断记录。

## MVP 通知切换

human-v1 显式启用 `mvpNotificationsEnabled=true`；通用 Runtime 默认 false。063 仅扩展原表，不删除字段、不改写 Message／Outbox、历史绑定或首责事件。执行当前编译候选的 `mvp:notifications:migrate:check`；数据库授权范围内再用 `mvp:notifications:migrate:apply`，重复应用校验 checksum 与结构。所有命令沿受控 PILOT_DATABASE_URL，不自动加载现场环境。

每轮 `FIRST_HANDLING` 取首次实际接单／开始事件，`STAFF_COMPLETED` 取工作人员完工事件。派单、转派和普通等待不触发这两种个人模板。H5「等待补充」和本人提交材料走独立的[双向补充提醒](#h5-补充通知与试点范围)。群只在完工且存在原群 Webhook 时增加投递。Bot 群固定回应按[行为表](../../plans/mvp-notifications-h5/README.md)执行，取消旧群追问／范围／首报回执旁路。关闭新发送仍用原 transportEnabled 与 Worker 开关，保留历史和只读。

正式通知按轮次和目的地去重。指派本身不触发首次处理通知。只消费 FIRST_HANDLING 和 STAFF_COMPLETED，保留短时撤销与个人、群、应用各自的发送资格。不接管旧通知，不以新模板重建已发或未确认的投递。发现非预期旧业务数据时停止安装并核对来源。独立 P1 验证宿主仍用自己的 Worker。

新模式的 proofRef、企业／应用范围、原通知账号和 Reporter HMAC 保持原值；保留可选旧映射和原资格文件，避免破坏旧记录身份。纯原生 H5 不执行启动名单转换，不同步目录。应用发送前用当前 OAuth namespace 再核验成员。Webhook 原生提及沿原 Bot 报修人身份；新模式启用成员准入时先核验原报修人的当前应用资格。

## 检查、启动、停止

### H5 V2 与多媒体显式启用

实际接口及 UNKNOWN 恢复见 [成员 H5 V2](../api/member/h5-v2.md)，工作人员四项读取／公开进度接口见 [Web 报修资料](../api/workbench/web-reports.md)。配置解析使用以下独立环境字段，不给 `WORKBENCH_RUNTIME_CONFIG` 的闭合 JSON 增加未知键；所有示例只列名称，不输出实际密钥或目录原值。

| 字段 | 默认／要求 | 角色边界 |
| --- | --- | --- |
| `YIXIAOXIU_H5_ENABLED` | 缺省 `false`；只接受字面量 `true`／`false` | 显式传入 App／Worker，Gateway 不接收 |
| `YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT` | 可选绝对路径，上一代已验证编译H5目录；H5关闭时不接受 | 仅回退登记的旧资源，不回退HTML、源码或设计原件 |
| `YIXIAOXIU_H5_PRIVATE_ROOT` | H5 开启时必需，绝对路径；预先准备的独立私有目录，不放在公开静态目录下 | App／Worker；构造器不自动创建根目录 |
| `YIXIAOXIU_H5_MEDIA_KEY_HEX` | H5 开启时必需，64 位十六进制，即 32 字节 AES 密钥；不复用身份／Reporter 密钥 | App／Worker，日志与浏览器不接收 |
| `YIXIAOXIU_H5_FFMPEG_PATH` | H5 开启时必需，显式绝对程序路径 | 仅 Worker，App／Gateway 不接收 |
| `YIXIAOXIU_H5_FFPROBE_PATH` | 与 FFmpeg 成对，显式绝对程序路径 | 仅 Worker；既有供应链／程序来源证据单独保留 |

父进程只按角色白名单转交字段。Worker 不持有完整 `memberEntry` 或新增外部发送资格；仅当ADR-0048的 `workbenchReporterProfilesEnabled` 显式开启时，才按前文窄配置获得 `APP_SECRET` 与人员读取用token Provider；Gateway 不接收 H5 存储、加密密钥、转码程序或这些新开关。App 复用已有应用 token Provider 生成受控页面签名／下载临时素材，不向浏览器下发凭据，也不运行转码子进程。

M 的 `MEMBER_SELF_SERVICE` 扩展通过显式 `h5` 选项装配。F 即 `FULL_SERVICE_LOOP` 的 W 成员支路，human-v1 的 P2-016 App 将显式 `yxxH5` 构造成共享运行对象，再分别注入成员 handler 和工作人员 Web 材料／公开进度接口；沿原池和唯一 App 监听。只有 H5 开启才挂载相应支路，原 OAuth-only、成员只读与原成员写开关不被提升。

APP 收到新照片和视频后只在内存处理。视频经本机 IPC 交给 Worker 探测、必要时转码。APP 只将验证后的成品写入私有存储，异步派生缩略图或封面。转换失败保持不可绑定，客户端可重试、重选或移除。语音的 WAV 播放副本、历史读取和原到期清理不变。

人员补全只复用已注入的 Directory Port 与 `localOnly` 当前成员资格；human-v1 没有因此新增人员 Provider 凭据、全员同步或外联默认值。缺少可靠映射、Provider 或当前资格时保持待补／`DEFERRED`，资料缺失不阻断受理。科室共享另外核验当前有效组织关系，不从相似 ID 或人员姓名推导。

启用前核对 [064 成员服务迁移](../../database/migrations/064_yixiaoxiu_h5_member_service.sql) 与 [065 Web 媒体迁移](../../database/migrations/065_yixiaoxiu_h5_web_media.sql) 的当前编译候选、checksum 和适用库。只有在具名数据库授权范围内才显式 apply；配置 `--check` 和 App／Worker 启动不会自动执行迁移 SQL，不得为通过 readiness 自动写迁移账本。H5 开启但迁移缺失时按 `yxx_h5_schema` 失败关闭。064／065 的本地合成应用不能改写旧迁移或视为现场批准。

H5 媒体上传的 `expires_epoch_ms` 初始为预留时间加 24 小时。绑定时，系统取传入的留存截止时间与 Web Request Binding、Submission、Intake 三条记录留存截止时间中的最早值。数据库物理时间达到或超过该时间后，已启用的 H5 Worker 会清理尚未标记清理的原件、播放副本和缩略图，包括已绑定到工单的文件。Worker 在上传记录写入 `purged_epoch_ms`，工单和全部关联数据行继续保留。历史原件仍按原保留期清理。新照片与视频仅在合格成品产生后才可入库。停止时沿原父进程关闭顺序取消并等待 H5 流、私有存储和转码任务。

只停成员新写沿原 `write_flag`／成员写开关，保留 H5 当前获权历史 READ 和原用途核对。`YIXIAOXIU_H5_ENABLED=false` 则退出新版页面／新路由，保留原 V1 读取、数据库和私有文件；它不是删除、回滚迁移或轮换密钥的命令。

H5 客户端和服务端须同步升级。聚合入口失败时重试当前请求，回退须成套切换制品。[性能读取合同](../api/member/h5-performance.md)记录每实例32MiB媒体缓冲、8项等待和60秒含排队截止；App与性能路径Worker合计受控媒体缓冲最多60MiB，并非跨进程共享32MiB，RSS及FFmpeg内存另行测量。实机效果与部署仍需独立验证及授权。

反向代理除原成员路径外，还须保留 `/wecom/yixiaoxiu/assets/` 的编译资源请求。服务只读取本次 Vite manifest 可达的同源 JS／CSS／字体／图片，拒绝设计稿、preview、manifest／inventory 和符号链接；原 Reporter 卡片仍走下文 `/reporter/` 资源路径。不得用公开私有存储目录或放宽 CSP 来修复缺失资源。

### Bot 接收与真实发送分开

[ADR-0033](../../adr/0033_bot_member_intake_without_manual_roster.md) 规定正式 Bot 报修使用企业微信当前应用可见成员准入，不逐人维护报修名单。显式设置 `botInboundEnabled=true` 并提供 `WORKBENCH_INBOUND_IO_APPROVED=true`、本次接收授权引用 `WORKBENCH_INBOUND_IO_APPROVAL_REF` 和既有 `WECOM_BOT_SECRET` 后，可单独接收私聊 Bot／群内 @Bot 消息。

收到消息后，服务使用回调中的发送者 userid 自动进行官方身份转换，并以该应用身份调用 `user/get` 核验当前权限和账号状态。查询在入库事务前完成；失败或无权限时拒绝。不会同步全院人员，不根据姓名或群成员列表授予权限，不自动授予 PC 角色。

仅接收时保持 `transportEnabled=false`；`bot.personTargetHashes`、`bot.groupTargetHashes` 和 `groupRoutes` 可为空数组。它们不作为新接收模式的人员、群白名单。通知与 Webhook 资格文件沿原发送合同，不因报修准入自动建立。`memberEntry.reporterUserIds` 只作为既有身份映射兼容；新 H5 成员准入不使用它，也不是 Bot 报修人名单。

不使用 H5 时，保留 `memberEntry.enabled=true` 和已核对企业／应用／Bot 作用域，设置 `identityMode=UNVERIFIED`、`memberIdsConfirmed=false`、`proofRef=null`、`proofKind=null` 并省略 `reporterUserIds`。此时不转换 H5 名单、不读取通知资格文件，不装配成员自助／反馈或 App通知；原 MEMBER_REQUIRED 读取继续拒绝未证明的跨身份访问，不回退旧 Grant。既有映射模式真实发送仍要求原已证明映射；新 H5 原生应用身份不借用 Bot userid。

成员查询按 1 个实际在途操作串行处理，最多保留 32 项。5 秒截止包含排队等待；超时且 Provider 未结束时仍保留占用，不能累积后台请求。无法核验、超时或队列满的本条消息不会进入业务库，也没有声称已自动重放；需在故障恢复后重新报修，不能把这一限制写成完整投递保障。

2026-10-21的[H5性能窄例外](../../adr/0036_yixiaoxiu_h5_performance_read_and_media_budgets.md)：APP中H5与性能开关都true时，合法entry专用当前成员核验最多2实际操作；与原BASE共用APP总2实际／32项，BASE仍最多1、Gateway／Bot和发送仍走原规则。5秒从入队起、底层未结束继续占槽、逐HTTP实际核验和等待后READ终检不变。该能力不启动额外服务或数据库池，默认关闭；性能验收结论以同编译身份的完整报告为准。

启动前确认目标 Bot 没有其他活动连接，保持一个 Gateway。`--check` 只报告配置，不启动连接或发消息。真实接收后按原 Inbox、Intake、规则、工单核心和工作台查看结果。Sender、投递 Worker 及 App 对外发送仍由 `transportEnabled` 控制。单独接收不代表消息回执、通知或报修人 H5 已验收。

### 执行编译入口

仓库根目录 PowerShell，先完成候选构建；以下入口均执行编译产物：

```powershell
npm.cmd run migration:build
node .build/tools/gate.mjs types
node .build/tools/verify-artifact.mjs
node --env-file=secrets/human-workbench.env .build/runtime/app/server/scripts/human-workbench.mjs --check
node --env-file=secrets/human-workbench.env .build/runtime/app/server/scripts/human-workbench.mjs --start
```

前台控制台输入 `stop` 再回车，或按 `Ctrl+C`。沿原父进程先停 Worker，再停 App／Gateway，关闭连接池；输出 `event:stopped,process_count:0`。父进程意外断开时角色退出。停止不删除工单、回执、草稿事实、待核对投递或历史证据。`transportEnabled=false` 同时关闭新外部发送入口与 Worker/Sender；已有需核对状态保留。正式 UI 为 `publicOrigin/workbench/app`，原工作台登录入口 `/workbench/login`，成员入口沿原 `/wecom/yixiaoxiu/`。

HTTPS 反向代理须转发到本机指定端口，保留原 Host/Origin、Cookie 和 SSE 长连接。本任务不部署代理。正式认证不返回测试 Cookie；原集群仅在显式 externalAuthentication 模式接受此拓扑，旧测试认证检查保持。

按 [ADR-0043](../../adr/0043_h5_notification_entry_and_legacy_ui_retirement.md)，通知卡片详情与自助入口共用新版 H5 资产。代理转发 `/wecom/yixiaoxiu/`、`/api/yixiaoxiu/` 和 `/api/reporter/`，保留各自的成员认证及本人权限。旧卡片入口按既有策略保留。退役的 `/reporter/reporter.js`、`reporter.css`、`bot-feedback.js` 已移出活动制品。验收以当前 H5 资产清单为准。

### 对照代理与应用

从[实际接口](../api/endpoint-index.md)及本次启用的能力选匿名只读请求，在应用回环与公网分别检查。记录状态、内容类型和预期拒绝方式。代理日志排除 OAuth 查询和卡片凭据。

| 验证路径 | 预期 | 失败时优先核对 |
| --- | --- | --- |
| H5 首页与 manifest 中的静态文件、桌面登录 JS、CSS、SVG | 正常 TLS、200、正确 MIME、各编码的制品摘要相符 | 活动容器、挂载、缓存与实际资源名。见[桌面登录诊断](../agents/desktop-login.md#现场出现兼容提示或旧-logo) |
| 企业成员 bootstrap、工单列表、通知异常列表及详情、受理单关闭上下文 | 对已启用且要求登录的路由，匿名请求到达应用并按认证合同拒绝 | 回环返回 JSON 401 而公网返回 HTML 404 时，核对精确匹配及带子路径的路由是否落入默认拒绝 |
| 内部就绪与未启用的能力 | 内部逐项就绪，公网保持隔离 | 检查角色和网关状态，保留默认拒绝规则 |

通知异常同时需要 `/api/notification-exceptions` 和其子路径。关闭与恢复使用 `/api/intakes/` 下的接口。修复时沿用已验证的工作台转发、头部和日志策略，只补已启用能力，先测配置再热加载，复测受影响路径和拒绝边界。本人扫码、查询进度、反馈和投递按各自授权单独验收。

## 发布前只读预检与失败后续作

本节适用于本次已获授权的目标与变更范围；历史发布记录不授予新的部署、业务维护或证书变更权限。按以下顺序完成检查后，再进入原发布脚本的停服、备份和切换阶段。

### 先确定更新范围

以现场运行制品对应的提交为起点，与拟部署的完整提交比较。若现场只留有构建清单，先比对制品文件和输入摘要。记录当前与目标两列，逐项列出下面各层的差异、验证方式和可回退对象。一轮可以同时命中多行。

| 哪一层变了 | 切换时做什么 | 怎样确认生效 |
| --- | --- | --- |
| 服务端、工作台网页、H5 | 按实际依赖构建并切换服务。用现有客户端检查网页与桥接兼容性。 | 对照内部就绪、外部 HTTPS 入口、入口引用的静态文件字节、匿名拒绝和登录后的目标功能。记录活动版本、进程角色及异常重启。 |
| 配置、人员范围、通知 | 分开核对 APP、WORKER、GATEWAY 的实际装配。新收件人、管理员授权及真实试发单列。 | 能看到卡片却搜不到时，先核实际 APP 配方和账号可见范围，再查检索与索引。报修人取号、[员工目录与预授权](../api/workbench/staff.md)、企微应用可见范围分别核对。目录有姓名不代表能登录。 |
| 数据库 | 分别盘点历史基线、独立扩展和运行角色权限。按下文检查后，才在授权窗口应用待执行项。 | v4 全部回执一致仍需独立核对[共享主题扩展](#联系人团队主题扩展)。多次检查须可解释。保留旧消息、已有主题与工单归属。 |
| 桌面外壳、原生桥接或安装器 | 按[桌面包判定](desktop-updates.md#是否需要新安装包)决定是否另发版本。 | 分别记录站点运行版本、签名清单指向、员工已装版本。网页切换成功不能推断客户端已升级。 |

### 停服前与停写后

1. 记录当前唯一活动 owner、实际运行 manifest、Schema marker、supervisor、Nginx 和私有配置哈希，明确将启用的单项设置及回退版本。读取既有回执只能作线索，最终绑定本次读回身份。
2. 从客户端和反向代理所在环境，使用正常 CA 信任链检查公共 HTTPS、H5 静态入口及匿名 API 拒绝。TLS 失败先保存失败与原因；旧版与新版同样失败时，单独处理证书/代理问题，恢复后重读配置身份。内部 `/health/ready` 成功不能代替公网入口检查。
3. 将已应用 `platform.schema_migration.checksum_sha256` 与冻结候选中对应 SQL 的原始字节哈希逐项比较，再检查本次增量的结构与 marker。CRLF/LF 规范化相同只能证明文本等价；兼容包若需沿已部署原件字节冻结，应保留原件来源和真实 dirty/input/manifest，主目录改动保全与恢复另记。保持数据库历史校验值与原 SQL 语义。
   - 原库升级须先核对已登记的原始字节及前置顺序。旧库已装 049 且缺少 048 时，按原安装历史单独处理。
   - 已明确授权干净首装时，封存原件及失败回执，使用独立空库。先在隔离环境按原迁移器验证 048 → 049 → 057、v3 完整核对、080 和 v4 完整核对。只迁入批准的身份、权限和必要配置，确认业务表与投递队列起点。旧库退役需另核清理范围。
4. 沿现有编译迁移器执行相关 `--check`，核目标库与必要依赖。员工媒体读取的 070 使用 `workbench-display-media-migrate.mjs --target=previews --check`，获批后才 apply。开启后从实际 APP/WORKER 角色进程白名单回读目标开关，确认 GATEWAY 的角色隔离；容器 `Config.Env` 可能没有 env-file 或角色设置，不能单独用它判断开关生效。
5. 原发布流程继续核验数据库备份格式、目录和哈希，以及旧版本的 Schema/配置兼容性。备份可列出不等于实际演练过恢复；停止旧 owner 后再次核迁移、来源事实和媒体文件，再执行已授权的增量与切换。验收覆盖正常 TLS、静态资源字节、匿名边界和健康检查，用户会话体验单列。
6. 失败先保留本次 OUT 和回退结果。恢复后使用独立 attempt/owner/输出目录，以当前迁移和配置重新预检；已应用前向迁移按 NOOP 处理，不直接重跑要求全新目录的旧激活脚本。原迁移和派生文件的保留按既有回退合同执行，首次失败不会被后续 PASS 覆盖。

Windows 上可用下面的只读命令检查已从本次授权/配置取得的 `$authorizedOrigin`，在停服前执行；服务器使用 `curl` 并将输出文件换成 `/dev/null`：

```powershell
curl.exe --fail --silent --show-error --connect-timeout 5 --max-time 15 --output NUL --write-out 'http=%{http_code} tls=%{ssl_verify_result}\n' "$authorizedOrigin/wecom/yixiaoxiu/"
if ($LASTEXITCODE -ne 0) { throw 'PUBLIC_TLS_OR_H5_PREFLIGHT_FAILED' }
```

该检查不携带员工 Cookie 或认证查询。后续读取实际进程环境只输出所需布尔值，保持凭据白名单规则。2026-10-29 的 TLS 回退、SQL 字节兼容包和第二次启用依据见[复盘](../retrospectives/2026-10-29.md#r29-04)。

### 切换与退役

- **变更前**核对实例、库、角色、窗口、其他连接和受影响服务。版本以容器实际进程及数据库查询为准。依据上游安全公告和发行版修复状态选更新，用官方摘要或签名索引校验下载，镜像绑定摘要。先隔离验证代理配置、应用依赖、图片和视频处理及数据库恢复。
- **停写后**确认旧进程及自动重启已暂停，在途投递已核清。备份前后核对源数据稳定性。恢复到独立环境，统一时区、字段表示和表排序，逐表比较数量和内容摘要。差异定位到表及字段，保留最初失败。恢复旧进程可能刷新缓存，复查结果不能倒推首次原因。再次切换使用新快照和独立回执。
- **切换后**核对唯一活动版本、进程开关、新连接设置、索引与迁移回执，执行[代理对照](#对照代理与应用)。真实通道获准恢复时确认企业、收发范围与网关认证。区分配置已开、认证成功、实际送达。
- **退役前**逐个核对容器、挂载、镜像引用、转发服务和重启来源。回退所需的库、配置、媒体和制品加密保留并校验可恢复性。核对新写入与回退影响后只清理授权对象。其他库、共享目录及独有证据保持原状。分别记录逻辑恢复、物理备份核验和异地恢复状态。

**交接**时同步现场验收页面的候选提交、服务版本、各迁移结果、已启用能力和客户端版本。把「自动检查通过」「人工真机通过」「未测」按场景分开。原候选的验收结果保留在原版本。新版本尚未实测的扫码、附件、升级及通知继续标为未测。保留数据的窗口对比切换前后工单、附件绑定、人员权限和在途投递的汇总。测试数据清空或免备份只按本次明确授权执行。

见[首次切换记录](../retrospectives/2026-12-17.md#实际部署)与[后续增量升级](../retrospectives/2026-12-25.md#运维与版本)。记录中的版本、域名和授权只适用于当次窗口。

## PostgreSQL 角色超时（42B S2a）

本节适用于包含 42B S2b-1 至 S2b-5 的合入版本。工作台将 PostgreSQL 暂态故障返回为可重试的 503。确认故障发生在提交前时，命令整笔回滚。若提交确认丢失，操作员应先查询原回执，再用原 UUID 和原请求正文重试。已提交的命令会重放原结果。[S2b-2 集成用例 E/H](../../tests/card42b-s2b2-receipt-writers.integration.test.mts) **任何真实数据库的下发或回退，都必须先取得 Peter 对数据库、登录角色和操作窗口的具名授权。**

合入内容和验证见[错误分类](../db/evidence/v232-card42/42b-s2b-1-classifier.md)、[回执回滚与重放](../db/evidence/v232-card42/42b-s2b-2-receipt-writers.md)、[读取与授权终检](../db/evidence/v232-card42/42b-s2b-3-enrichment-read.md)、[客户端重试提示](../db/evidence/v232-card42/42b-s2b-4-client-retry.md)和[角色登录的隔离库验证](../db/evidence/v232-card42/42b-timeouts.md#fixture-role-proof)。

| 角色在指定数据库的新连接 | 目标值 | 作用 |
| --- | --- | --- |
| `statement_timeout` | `5s` | 限制单条语句的执行时间。 |
| `lock_timeout` | `3s` | 限制一次锁等待。 |
| `idle_in_transaction_session_timeout` | `30s` | 结束开启事务后一直空闲的会话，释放它持有的锁。 |

1. **保存原值。** 使用已校验的编译制品，从受控配置取得 `PILOT_DATABASE_URL`，将 `WORKBENCH_EXPECTED_DATABASE` 设为目标库名，`ROLE` 设为实际登录角色。先执行以下只读检查。省略 `--check` 效果相同。

   ```sh
   npm run db:role:timeouts -- --role "$ROLE" --check
   ```

   保存输出中的库名、角色及每项 `current` 的原始值，包括表示无专属设置的 `null`。输出来自该角色与该数据库的 `pg_db_role_setting` 条目。三项均匹配时退出码为 0。漂移时返回 1 并列出各项。参数、连接或角色错误也返回 1。保管回退记录时请勿记录连接串或凭据。

2. **下发并回读。** 核实运行版本包含上述五片变更，并在 Peter 具名授权的窗口执行。脚本在同一事务核对实际数据库与显式的 `WORKBENCH_EXPECTED_DATABASE`，设置三个键并回读。随后再独立检查一次。

   ```sh
   npm run db:role:timeouts -- --role "$ROLE" --apply
   npm run db:role:timeouts -- --role "$ROLE" --check
   ```

3. **排空三类连接池并验收。** 确认下发已提交后、开始排空前，在目标库的 psql 运维连接记录数据库时间。以 `-v target_role="$ROLE"` 传入已核准的登录角色，保持自动提交和同一运维连接。

   ```sql
   SELECT clock_timestamp() AS change_cutoff \gset
   ```

   协调关闭并重建 App、Worker 和 Gateway 的数据库连接池。Gateway 停止角色进程时会关闭池，单独重连企业微信传输仍会保留原数据库连接。用有权查看目标角色会话的运维连接执行下列检查。结果必须为空，才能确认变更前的后端已退出。若仍有记录，按 PID 和应用名协调相应连接所有者排空后复查。

   ```sql
   SELECT pid, application_name, backend_start
     FROM pg_stat_activity
    WHERE datname = current_database() AND usename = :'target_role'
      AND backend_type = 'client backend' AND pid <> pg_backend_pid()
      AND (backend_start IS NULL OR backend_start <= :'change_cutoff'::timestamptz);
   ```

   再以实际应用角色新登录目标库，用普通连接核实登录名、库名和三项有效值。`SET ROLE` 不会加载登录默认值。迁移专用连接使用语句 `0`、锁等待 `30s` 并继承事务空闲上限，单项任务的 `SET LOCAL` 优先。

   ```sql
   SELECT session_user, current_database();
   SHOW statement_timeout;
   SHOW lock_timeout;
   SHOW idle_in_transaction_session_timeout;
   ```

4. **回退。** 按 Peter 具名授权的库、角色和窗口，对照第 1 步原值，仅恢复此次变更的键。原值为 `null` 才使用 `RESET`。有原值则使用 `SET` 写回原值。以下为混合原值示例，执行前以已核准并正确引用的标识符与实际记录替换。将回退语句放在同一事务中，避免 `RESET ALL` 影响其他设置。

   ```sql
   BEGIN;
   ALTER ROLE "approved_role" IN DATABASE "approved_database" RESET statement_timeout;
   ALTER ROLE "approved_role" IN DATABASE "approved_database" SET lock_timeout = '10s';
   ALTER ROLE "approved_role" IN DATABASE "approved_database" RESET idle_in_transaction_session_timeout;
   COMMIT;
   ```

   回退提交后，按第 3 步重新记录本次回退的 `change_cutoff`。再次排空并重建 App、Worker 和 Gateway 数据库连接池，核实回退前的后端已全部退出。用目标角色新登录并执行三项 `SHOW` 核实恢复后的有效值。再执行只读检查，逐项比对第 1 步保存的专属原值。若原配置与策略不同，退出码 1 符合预期。[维护连接清单与已知事务空闲风险](../db/evidence/v232-card42/42b-role-timeouts.md)

### 处理组维护事务（42B S3b）

改名或停用处理组（`pilot_ticket.resolver_team`）必须在单独事务中执行，严禁与处理组成员（`pilot_ticket.pilot_team_member`）的变更放在同一事务中。若在同一事务内先撤销成员再停用处理组（顺序 (b)），并发同组派单可能触发死锁，由 PostgreSQL 选择牺牲者：若派单命令中止（`40P01`），按 [ADR-0062](../../adr/0062_global_lock_order.md) 回滚整笔命令并返回可重试的 HTTP 503（不写回执、工单不变，可用原命令 UUID 重新执行）；若维护事务被中止，派单命令可能成功提交。该风险为**已接受的残余风险**（Peter，2026-12-07，PR #257 第 8–9 轮审查）；通过带 advisory lock 与派单串行化的专用处理组维护入口根治的后续实现跟踪于 #260；跨组派单目标组 `m→rt` 死锁跟踪于 #259。此外，处理组改名事务未提交期间可能短暂阻塞同组派单命令（包括最终会被拒绝的命令），该已接受的延迟开销（PR #257 外部审查 P2 项 1）一并跟踪于 #260。同组预锁与跨组加锁顺序规则见[42B S3b 锁强度核对清单](../db/evidence/v232-card42/42b-for-share.md)。

## 验证与交接

活动 selection 为 `v3-p09`；本任务相关集合 `human-workbench-wiring` 注册两个新入口。进程用例经过编译后的配置解析／父进程／三个角色入口，外部 HTTP/SDK 在专用测试子入口替换；无 runtimeFactory 替代，真实业务、数据库、OAuth Session、HTTP、React 和 Sender 保留。SYNTHETIC／ISOLATED_TEST 配置只能配显式外部测试边界和隔离 loopback 库，正式角色默认拒绝。

接线阶段的历史候选与原件见[接线交付记录](../../plans/admin-workbench-integration/execution/runtime-wiring.md)。当前候选已通过实际三进程的 A–F 隔离闭环，完整身份、定向测试原件、已修补的延迟会话绑定窗口、资源清理和真实试单清单见[隔离闭环验收](../../plans/admin-workbench-integration/execution/runtime-closure.md)。真实企业微信闭环仍为 NOT_RUN，本地合成验收不代表部署或正式启用。

H5 V2 的本地验证单独绑定本次源码／制品和原始输出，不把前述 A–F 的旧结果重记为新版验收。媒体、生命周期、HTTP、静态／制品、管理端消费及角色装配按本次注册选择执行；隔离数据库使用任务自有 loopback 合成库，Provider 和 SDK 明确使用模拟边界，记录失败、SKIP、NOT_RUN 与资源关闭结果，不调用真实企业 API 来补足自动化。

标记 `requires_ffmpeg:true` 的测试还要求显式环境 `H5_MEDIA_FFMPEG`、`H5_MEDIA_FFPROBE`，两者均为受控 FFmpeg／FFprobe 的绝对程序路径。测试路由仅在选中此类入口时前递这两个字段，缺少字段直接拒绝；不根据 PATH 猜测，也不沿用生产密钥或输出数据库连接值。这是测试宿主合同，与运行时 `YIXIAOXIU_H5_FFMPEG_PATH`／`YIXIAOXIU_H5_FFPROBE_PATH` 分开。CI 准备系统程序不证明本地测试已执行。企业微信 iOS／Android 的录音、相机、语言／主题和实际收件须独立现场授权与实机记录，未执行项保持 `NOT_RUN`。

## 联系人团队主题扩展

[ADR-0069](../../adr/0069_contact_chat_topics.md) 为员工收件箱增加独立的团队阅读标记。[扩展迁移](../../app/server/scripts/conversation-topics-migrate.mts) 的编号为 `workbench_chat/001_topic_start`，随服务端制品交付。未安装时仍支持联系人连续阅读，隐藏拆分入口。此扩展使用独立命名空间，不更改 v4 的 63 个历史 SQL、49 条回执或原始消息。启动服务不自动安装。

1. 在已授权窗口核对应用运行库、维护角色、备份和原有 v4 回执。使用实际运行库的所有者执行，以便应用能读写扩展。运行环境提供 `PILOT_DATABASE_URL` 和 `WORKBENCH_EXPECTED_DATABASE`。
2. 在已验证的制品目录运行 `node app/server/scripts/conversation-topics-migrate.mjs --check`。核对输出的 `migration_id`。若为 `PENDING`，在停写窗口用同一脚本执行 `--apply`，再用 `--check` 确认 `NOOP_ALREADY_APPLIED`。首次应用返回 `APPLIED`，重复应用只核对结构。应用按迁移编号取事务锁，事务内创建 `workbench_chat.topic_start`，按消息去重，命令按操作人和 UUID 去重，原消息被清理时连带删除对应分界。
3. 使用不同权限的合成账号核对分界共享、原窗口授权以及历史消息不可见时的隔离。版本回退只切换应用，保留已划分的主题，禁止直接清空团队记录。扩展的结构检查与 v4 回执检查分别记录。

遇到 `TOPIC_DATABASE_MISMATCH` 核对实际库名，`TOPIC_PREREQUISITE_MISSING` 核对会话表和平台时钟。若命名空间已占用或列、默认值、约束异常，脚本报 `TOPIC_SCHEMA_DRIFT`，保留现场排查。锁等待上限 3 秒，单条语句上限 10 秒。失败时回滚事务，重新只读检查后再决定是否续作。

## 员工扫码与处理权限核查

适用于设置里已选处理组、扫码提示无权限，或要确认员工是否已能接单。先记录服务版本、切换时间、预授权时间和核查时间，统一用北京时间。在目标库的只读事务中核对以下事实，只输出时间、状态、角色和必要的组名。登录凭据、个人标识和摘要留在服务端。核查时不代用员工会话，不接单，不试发。

| 要回答的问题 | 核查方法与结论 |
| --- | --- |
| 是否找对员工 | 按[员工目录](../../app/server/src/workbench-staff-directory.mts)的组织根、企业、应用确定范围。姓名只用于定位，核对人员标识、工号、企微标识的唯一性和启用状态。首次开通还要核对最近 15 分钟的成功快照、预授权及在用组。出现歧义时停止归因。 |
| 本人是否成功登录 | 按[扫码回调](../../app/server/src/p2-016-workbench-wecom-auth.mts)在服务端以同一审计密钥和应用身份匹配 `pilot_ticket.workbench_auth_event.identity_hash`。将 `LOGIN_SUCCEEDED` 与 `workbench_auth_session` 按会话、主体、身份摘要三项核对。还没有主体的拒绝事件只能按身份摘要归因。分开统计预授权前后、版本切换前后的结果。 |
| 当前还能否使用 | 对照会话状态、绝对期限、空闲期限和当前主体的在用员工角色。有效会话的 `last_seen_epoch_ms` 晚于签发时间，说明有后续请求通过认证，不能据此判断操作员正在看哪一页。登出、过期或撤销保留历史成功事实。 |
| 处理组是否生效 | 核对预授权已消费、主体启用及角色。原生账号另查[登录绑定](../api/workbench/staff.md#原生企微账号首次开通与复查)。将 `pilot_team_member` 与在用的 `resolver_team` 核对，比较预选组和当前组。普通开通只新增 `HANDLER`。用[派单候选与工单权限](../../app/server/src/p2-016-ticket-query.mts)核对本组资格、本人负责和无关组的边界，另按具体工单状态判断可执行动作。 |
| 能否使用新报修 | 按[代录资格](../api/workbench/manual-reports.md)核对有效会话及在用组。“由我处理”还须选择本人所属的在用组。检索、选人取号与性别另按[下表](#新报修升级后如何判断能力是否开放)核查。 |

遇到 `PRINCIPAL_NOT_ALLOWED`，先看拒绝发生时是否已有有效预授权或正式权限。再查当前应用是否能核实同一成员、启用状态和准确姓名。目录明确提供企微标识时走[原生身份核实](../../adr/0073_native_workbench_identity.md)，仅在目录缺少标识时才走工号转换。保留匿名通用错误提示。

只有登录开始记录、匿名回调错误、就绪检查或隔离演练时，记录“尚无本人成功登录证据”。审计密钥轮换或超过事件留存期也可能无法匹配历史记录。对照[一次现场复查](../retrospectives/2026-12-31.md#从预授权到本人登录)。

## 新报修升级后如何判断能力是否开放

先核对当前容器的提交、角色配置和扩展登记。应用已就绪只说明当前配置可以运行。按操作逐项核对，保留未开启状态及原因。

| 现场现象 | 核查入口 | 判定依据 |
| --- | --- | --- |
| 能手填，却查不到报修人 | [报修人通讯录](../api/workbench/reporter-directory.md)和[工作台统一范围](../api/workbench/reporter-suggestions.md#工作台统一范围) | 确认当前会话、代录资格、站点范围及有效期，再查目录版本和拼音索引。版本 2 无须添加员工名单。旧站点还要检查是否仍在使用版本 1 |
| 能搜索，却无法回填或核实受理 | [选人](../api/workbench/reporter-selection.md)和[代录受理](../api/workbench/manual-directory-admission.md) | 核对具体人员、科室关系、字段权限、成员映射与 088 登记。高亮候选不应触发取号 |
| 能直接离开，却没有恢复入口 | [代录与恢复](../api/workbench/manual-reports.md) | 核对 APP 的 `terminalStorage.manualReportDrafts`、当前会话能力和本机账号。离开页面与持久保存分别验收 |
| 老工单能读取，但没有新增资料或本人操作 | [数据库阶段](../../plans/manual-report-directory/database.md)、[本人补充](../api/member/manual-supplements.md)和[本人反馈](../api/workbench/manual-member-feedback.md) | 兼容版可以在旧 18 列资料结构上工作。单独核对 081、083 及各后续扩展的前置、当次授权和操作资格。禁止以历史补空或真实试发代替检测 |

按[本次交付复盘](../retrospectives/2026-12-30.md)区分合并、兼容部署与启用。部署时保留旧版运行文件、依赖和原服务定义。只退役容器时，回退须按旧定义重建容器并复核挂载和角色。已有新增写入时先评估结构兼容与数据影响。

## 091 报修人加密联系资料

1. 按[预检与退役](#发布前只读预检与失败后续作)核对原目录、081 随单资料、应用版本、角色及备份。确认独立核验的目标库名和正常读取上游的 Worker。停写后重新检查授权及在途命令、校验加密备份，隔离恢复并逐表核对。
2. 使用编译入口 `node app/server/scripts/manual-reporter-contacts-migrate.mjs --check`，同环境提供 `PILOT_DATABASE_URL` 和 `WORKBENCH_EXPECTED_DATABASE`。首次为 PENDING，获准后以 `--apply` 执行并只读复查 NOOP_ALREADY_APPLIED。独立登记，保持原平台台账和 036 投影不变。
3. 服务器独立生成 32 字节随机原始密钥，按最小权限只读挂载，备份与数据库分离。将绝对路径配置到 `workbenchReporterDirectory.contactCacheKeyFile`。核准的 `candidateSexDictionary` 与 Worker 的 `workbenchReporterSex.dictionary` 须完全一致，同一组织根。显式关闭原选人上游字段读取，保留绑定文件。按[工作台统一范围](../api/workbench/reporter-suggestions.md#工作台统一范围)配置版本 2，沿用已核准的站点科室与期限，递增修订。禁止用同步密钥替代缓存密钥。
4. 在原目录范围完成一次正式同步，逐项核对受限表、候选及一般目录的电话暴露数、独立权限、同步时间和首个明确选择。不可扫描全员详情。变更字典或人员身份时复核隔离及重新核实行为。每日调度和提示见[目录合同](../api/workbench/reporter-directory.md#同步时效)。
5. 回退先停用相关配置与授权，恢复相容版本。保留密钥及原受理、消息、回执和备份，不可用新密钥强行读取原密文。用途取消或人员撤权时立即停止该用途的访问，按原留存要求处理后续清理。确认不再需要恢复后才可退役受限资料。

## 081 报修人资料扩展与回退

[ADR-0071](../../adr/0071_manual_report_directory_and_recovery.md) 对应 [#321](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/321)。本扩展沿用 [067 资料表](../../database/migrations/067_ticket_reporter_profiles.sql) 和工单核心。按 [ADR-0066](../../adr/0066_workbench_read_indexes_and_yxx_scope_v4.md) 的 v4 固定清单独立登记为 `workbench_reporter/081_ticket_reporter_sex`，原 63 份 SQL 和原迁移台账不变。v4 通过不能代替 081 核验。执行入口及受校验 SQL 均在[迁移脚本](../../app/server/scripts/ticket-reporter-sex-migrate.mts)。

1. 使用 PG18，先把全部 App、Worker 和重启入口升级到能同时识别 067 原有 18 列和 081 完整 21 列的兼容版。确认旧版读取和回执正常。两个角色按原有 `workbenchReporterProfilesEnabled` 配置检查结构。关闭时不读新资料，不启动资料 Worker。业务服务不安装 DDL。
2. 仅对具名授权库操作，按现有方式安全注入 `PILOT_DATABASE_URL` 和 `WORKBENCH_EXPECTED_DATABASE`。在受验制品根目录执行 `node app/server/scripts/ticket-reporter-sex-migrate.mjs --check`。旧版返回 PENDING。错误库、067 校验和或结构异常、工单与原受理错配、同名对象占用、迁移标记缺失或不符均停止。检查失败仅记录安全错误码，不能通过手改台账放行。
3. 完成备份及恢复演练，评估磁盘、WAL 和锁等待。经批准在停写窗口使用相同命令的 `--apply` 形式。脚本锁定工单和资料表，建立工单与原受理的联合唯一约束及资料外键，增加可空性别、来源与取得时间。结构、约束及带 SHA-256 的独立登记同事务提交。任何失败先查原因，再从只读检查开始，不盲目重发。首次成功为 APPLIED，再次检查或执行为 NOOP_ALREADY_APPLIED。
4. 重启后复核两个角色就绪，比较原台账、旧回执和原单权限。旧单保持未知。本票只提供默认关闭的可信资料补空函数，各渠道需另按对应实施票接入身份核验。回退时停止新写入，必要时关闭资料开关并重启，继续运行兼容版，保留扩展、登记及已保存的值。不得降到仅接受 18 列的版本。实际数据恢复另需具名批准。

## 083 机器人原报修人资料

对应 [MRD-15](../../plans/manual-report-directory/tickets/15.md)。仅当 `workbenchReporterSex.botEnabled` 明确为 true 时，Worker 才校验 083 并维护机器人资料。关闭状态及单独启用 H5 不要求安装 083。使用 081 工单报修人表，沿用原机器人、企业、应用和身份校验密钥。

1. 经授权后，先核对 [081 资料结构](#081-报修人资料扩展与回退)、原有回执、备份、受控组织根、字段用途、有效字典和启用时点。受理范围按原始入站消息的接收毫秒判定。只处理首次登记的原始单聊或群聊旅程，先前的旧单不在本入口补空。
2. 对已明确批准的 PG18 运行库使用已验证的兼容制品。设置 `PILOT_DATABASE_URL` 与 `WORKBENCH_EXPECTED_DATABASE`，运行 `node app/server/scripts/bot-reporter-sex-migrate.mjs --check`。首次返回 PENDING 时，在获准的维护窗口用相同命令的 `--apply` 形式执行，再复查 NOOP_ALREADY_APPLIED。首次成功为 APPLIED。结构漂移、凭证错误、库名或 081 登记不符时停止。服务启动不执行 DDL。
3. [083 脚本](../../app/server/scripts/bot-reporter-sex-migrate.mts)在独立的 bot_reporter 架构登记迁移并建立受限任务表。不修改历史 SQL 或 081 的原有列及登记。资料写入以原受理、第一条消息、旅程首段及原工单为准。未获批准不得开放取号。首报已有的电话与性别共用一次获准的详情读取，电话仍按原规则保存。性别和核验时间单独转入工单，不进入消息、提醒或旅程公开资料。
4. 目录慢或缺值时先完成业务受理。Worker 在已有周期内处理待补资料，首次后至少一分钟再试，共至多八次。后补再次核实来源和当前成员身份，使用实际取得时间。补空只更新原单空值，成功后清理任务，超期记录分批移除。核验后仅检查状态与汇总，不打印人员或来源凭据。合成场景见[原始单聊与群聊测试](../../tests/mvp-group-replies.integration.test.mts)。
5. 停用时关闭 `botEnabled` 并重启兼容 Worker，保留已验证结构和工单资料。停用期间 Worker 不再清理任务。需处理停用期间遗留资料时，按[留存规则](../../adr/0060_data_retention_and_cleanup_policy.md)另外取得授权。不得通过更换启用时点或重新发送报修来补录旧值。

## 092 代录身份与通知

见 [ADR-0073](../../adr/0073_native_workbench_identity.md)。以下步骤只说明经授权后如何操作。

1. 核对 088、091、应用模式和现有密钥。先统计原始企微标识覆盖、冲突、离职及停用人数，验证稳定人员键和企微应用标识属于同一来源。不得记录明文标识。保留数据库、媒体、配置、密钥与兼容制品并验证隔离恢复。只修复员工扫码无需安装 092。
2. 在受控运行环境指定 `PILOT_DATABASE_URL` 和已独立核对的 `WORKBENCH_EXPECTED_DATABASE`。用 `node app/server/scripts/manual-reporter-identity-migrate.mjs --check` 核对。只有 PENDING 且已批准写库，才在维护窗口用同一入口加 `--apply`，再检查 NOOP_ALREADY_APPLIED。扩展独立登记，含受限候选、受理关联和结构校验。不要改旧台账。
3. 保留 `VERIFIED_APP_OPENID`、原有 091 密钥、获权检索范围和有效的空成员身份授权文件。将 `workbenchReporterDirectory.identityMode` 设为 `VERIFIED_DIRECTORY`，明确授权 `selection.admissionEnabled` 和 `selection.contactSource=LOCAL_CACHE`。重启兼容角色，检查 Worker 和 App 都接收目录身份选项，Gateway 不持有联系资料密钥。按批准范围发起首次同步或等待每日定时同步。确认普通目录没有号码和企微标识，冲突人员不能自动认领。用批准的试点人员核对可见与不可见、手动电话、本人读取和其他人拒绝。
4. 先保持动态通知关闭。取得发送范围批准后才建立[动态目录授权文件](../api/workbench/app-notifications.md#动态目录授权)，核对 App 与 Gateway 权限和用途。真实试发另行授权。检查接单、完工各节点只投递原本人，撤权后不再投递。
5. 回退先撤下动态投递文件。需要保留关系时暂停目录同步，再关闭目录身份与核实受理，保留 092、原工单、授权和密钥。关闭核实受理期间普通代录、回填继续可用。恢复同步前评估清空候选对历史本人读权的影响。回退至只会转换工号的程序前先确认已开通员工兼容性。


## H5 新照片与短视频的成品写入

依据 [ADR-0076](../../adr/0076_h5_visual_ingress.md)。H5 只服从 `YIXIAOXIU_H5_ENABLED` 总开关及原有身份和业务授权。升级前从环境文件或编排配置移除 `YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED` 与 `YIXIAOXIU_H5_COMPACT_MEDIA_ENABLED`。无论残留值为 true 还是 false，新进程都不解析、不向角色透传，不能恢复旧存储行为。其他人员与业务授权保持独立。使用相同 H5 私有根与现有密钥的 APP / WORKER 必须同机、同一 IPC 命名空间并成对切换。GATEWAY 不接收该开关。Worker 保留受控 FFmpeg/FFprobe 路径，使用 Windows 命名管道或 Linux 抽象 Unix 套接字。没有新增 TCP 服务。运行环境须支持当前 Node 版本和对应 IPC。H5 启用需 064/065/066/069/070、sharp 与可执行媒体工具。069 仅承载诊断字段。工作台权限跟随工单查看权。

切换前确认上游代理的媒体 PUT 请求体流式转发，关闭该路由的请求体磁盘缓冲，避免请求体日志、转储和交换文件留存，核对上传体积及超时阈值。切换前停止新上传并排空在途任务。切换后确认 Worker 首轮正常，bootstrap 公布 15 秒，非敏感合成样片能保存并生成小图。检查 H5 相机、相册、补充上传和 PC 实际请求。列表应只请求小图，点击音视频后才请求播放内容。每次 GET、HEAD 和 Range 都要验证当前会话、原始归属和工单 READ。临时原件不加密、不落盘仅覆盖自有应用处理链路，不控制手机系统相册和企微原生临时素材生命周期。

失败时暂停新上传、排空正在执行的任务，保留新读兼容代码和现存成品，核对原因。只有仍只保存合格成品且具备工单鉴权的版本可以恢复新写，不能切到保留原件的旧逻辑。不得删改历史附件、迁移账本或旧备份。

## 工作台附件权限升级

[ADR-0075](../../adr/0075_workbench_ticket_media.md) 统一网页与 Electron 的读取规则，不依赖额外媒体授权。升级前备份旧设置，从工作台 JSON 删除 `workbenchMediaEmployeeReadEnabled` 整个键，无论旧值是真还是假都不要保留。严格配置解析拒绝这个已退役的键。确认 APP 与 WORKER 均装配原受信存储，通道登记图片有受信清单和配套密钥。启用 H5 的站点需按既有授权流程核 066、070 和 FFmpeg / FFprobe。禁止用新授权逻辑回填或删改历史原件。

一起切换网页、静态资源和服务端，刷新 Electron 工作台。验收有权未领取人员、获准跨组人员、无权人员持已知 UUID、错误工单、补充附件、会话过期以及撤权后的下一次 Range。旧的无工单媒体入口必须不可用。切换失败先停止附件读取或使用同样具备工单鉴权的兼容版本，禁止为了恢复预览重新开通仅凭引用读取的旧接口。

## 第二批标准能力升级

[ADR-0077](../../adr/0077_human_v1_standard_reads.md) 将工单搜索、站内提醒和本人关注作为 human-v1 基础能力。从旧 JSON 删除 `workbenchSearchEnabled`、`workbenchRemindersEnabled`、`workbenchFollowEnabled` 和目录中的 `pinyinEnabled`。旧环境中的 H5 性能参数不再读取。旧客户端读协议保留，聚合引导、分页、缩略图、Range 和当前成员复核均随 H5 启用。H5 关闭不影响工作台站内提醒和主动关注。

有授权检索来源时核对 087、词典与当前快照版本，Worker 先为获准范围构建索引。授权文件仅属于 APP；缺少授权、已过期或不在可见范围时不得扩大候选集。关注依赖 044，不扩大工单权限。回退保留关注关系与搜索投影，使用兼容配置及制品。

## 第三批 H5 授权与迁移

按 [ADR-0078](../../adr/0078_h5_member_writes.md) 只使用 `YIXIAOXIU_H5_ENABLED`。删除历史环境中的 `YIXIAOXIU_H5_PERFORMANCE_ENABLED`、`YIXIAOXIU_H5_PROGRESS_ENABLED`、`YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED` 和 `YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED`。残留值无效，不能单独停写。升级前确认原有本人身份、成员业务读写范围和当前处理人权限。仅需限制新写时收回对应业务授权。停用 H5 则同时退出 H5 页面与新路由，不删除历史材料及回执。

human-v1 首次启用前按[本人补充](../api/member/manual-supplements.md)和[本人反馈](../api/workbench/manual-member-feedback.md)分别检查 089、090，089 的前置项包括 081、088，需要校验结构，无需开放字段读取。APP 校验登记与约束，缺失或漂移会阻止就绪。只有取得具名授权才可单独执行迁移。回退优先暂停入口，使用具备同等工单鉴权、成品存储和历史记录读取能力的兼容制品，保留已使用过的回执和重开轮次。

## 第四批 人员资料、核实与终端隐私

[ADR-0079](../../adr/0079_directory_source_authority.md) 的配置升级需按原批准范围逐项映射，保留旧配置备份。旧 JSON 键会在启动前被拒绝。不能仅凭数据库、密钥或来源可访问就增加字段、人员或投递资格。

| 退役 JSON 项 | 迁移与预检 |
| --- | --- |
| workbenchActorAvatarsEnabled | 删除。原已批准的头像根放在 workbenchActorAvatarRootRef，未获准保持 null。核对缓存结构，只有 Worker 接收上游凭据。 |
| 目录 manualSyncEnabled | 删除。获准的报修人目录需 036、086。主动操作仍需当前管理员维护权限，等待后重新检查。缺 086 暂停该来源，不自动建表。 |
| 目录 quarantineEmployeeConflicts | 删除。重复工号整组和关联关系从报修人发布结果中剔除，员工登录保留严格拒绝。 |
| 目录 directoryIdentityEnabled | 删除。默认 identityMode 为 VERIFIED_BINDINGS。仅对已有核准的原生核实来源设 VERIFIED_DIRECTORY，需 VERIFIED_APP_OPENID、091、092、对应范围的本地资料和明确核实代录授权。 |
| 目录 selection.phoneEnabled | 删除。无电话授权省略 contactSource。原获准的单人详情选 PROVIDER_DETAIL，原本地缓存选 LOCAL_CACHE，后者需 contactCacheKeyFile。可见字段、操作者、部门、快照、时效、身份与性别字典仍逐项核对。 |
| workbenchManualReportDraftRecoveryEnabled | 删除。仅已有本机加密草稿授权可在 terminalStorage 对象中设置 manualReportDrafts 为 true。默认 false，普通草稿不开放。 |

资料源撤销时停用对应来源，撤销字段授权，检查未执行的队列、缓存访问与失效处理。退版保留目录、工单、身份原证明、同步审计和历史联系人，禁止把新配置直接交给不兼容的旧版。

## 第五批 human-v1 宿主升级

[ADR-0080](../../adr/0080_workbench_host_capabilities.md) 固定正式宿主基础能力。升级 APP、Worker、Gateway 和前端时核对已有个人已读、轮次通知、关注、补充跟进及实时依赖。确认旧宿主、停止写入后的原命令核对和禁用真实发送仍按各自条件工作。停用正式入口不会回滚业务记录，回退必须使用能识别当前回执、人员权限及附件合同的制品。

对已获准的独立通道登记图片来源，配对指定其原 `WORKBENCH_REGISTERED_MEDIA_ROOT`（绝对私有目录）和 `WORKBENCH_REGISTERED_MEDIA_KEY_HEX`（原 32 字节密钥的十六进制）。两项均缺省时不挂载该存储，缺一项或格式错误则拒绝配置。仅 APP 获得来源，逐次校验清单、来源和当前工单查看权，损坏、过期或无法核实的内容不得显示。不扫描目录建档，不借用 H5 密钥，不导入新原件。实际能否解密须用授权样本另验。

## 第六批 只读配置检查

在编译制品中执行 `node .build/runtime/app/server/scripts/human-workbench.mjs --check`。只核验本地配置，不启动服务、连接数据库、联系外部服务或对业务数据执行写入。旧自动化可继续读取 enabled、configuration_valid、network_started 等字段。下列状态需分别判读。

- `planned` 是计划装配，`prerequisites` 列出关键前置项。运行可用性 `runtime_available` 为 null 表示未探测，需复核实际 readiness、登录后 bootstrap 和目标操作的当前权限。
- `PROFILE_NOT_SELECTED` 表示未选择正式宿主。未启用能力分别说明缺少的主开关、获准来源或发送许可。接收和发送分别列出。
- `ignored_environment` 仅列出已退役的环境变量名称。`retired_settings` 列出仍需人工按授权迁移的旧 JSON 键，存在这些键时配置无效并非零退出。未知键、文件路径、人员、密钥、旧值和连接串均不输出。禁止用历史值自动推导新授权。
- [第六批决定清单](../../plans/mvp-release-simplification/workbench-capability-inventory.md)已完成核对。当前 `pending_decision` 为空数组，`unavailable` 与 `retired` 分别列出未开放能力和已退出正式产品的入口。

配置升级顺序为先备份，再对照各批次映射移除旧项，离线检查通过后独立核查现场迁移与宿主依赖。上线和真实发送仍按现场批准执行。

## 第六批 责任操作和维护规则

1. 新安装使用当前结构。除既有基础迁移，核实 039、040、041、043、046、049、053、057、062、063、071 及后续已登记约束。预约到期由 Worker 在原循环内批量投影，按计划版本防重，触发站内更新。未新增定时外发。缺依赖不自动应用迁移。无历史业务原件清理或双读切换任务。
2. 从工单详情验收时间线、当前责任段和查看权。撤销只面向尚未开始的指派，退回须写停止原因和未完成工作。确认保留组和轮次，原办理承诺不重复。接管仅限有业务权限且是目标有效组成员的人。代办完工从登记完工进入，选择本人有效组并明确确认责任变化和对外摘要。失败不能留下半次接管。
3. 按 [ADR-0062](../../adr/0062_global_lock_order.md) 用工作台维护人员和组。组维护与派单接管使用同一事务级使用范围，竞争失败后先核对原操作结果，明确重试仍使用原 UUID。直接手工 SQL 不参与该保护，仍须按上文独立事务安排。工作台未增加任意停用处理组的权限。
4. 未提供通道登记来源时不扫描私有目录。启用时只在详情首屏附清单，文件请求按当前工单查看权决定。受信清单或文件失败不回退到 UUID 直读。撤下旧版候选，普通代录和本人处理使用同一获权通讯录。手填联系人不能自动获得核实身份或投递资格。
5. 现场如需暂停，停止入口并排空正在提交的请求，保留回执、责任历史、内部备注及必要审计。仅可回退到能识别现行权限与媒体格式的制品。不能重新启用旧版原件存储、媒体跨单读取或过时的会话操作。

## 上线前目录合同升级

按 [ADR-0082](../../adr/0082_prelaunch_current_contracts.md) 只安装最新的网页和服务制品。升级前根据[检索文件格式](../api/workbench/reporter-suggestions.md)重新核准站点部门及字段。版本 1 或版本混用会拒绝检索，不会按已有员工名单放宽为全站访问。无批准范围时保留手填。预授权绑定须包含当前应用身份，陈旧简化键不能激活人员。真实登录仍须核验工号、提供者身份和企业微信应用成员。

核实代录保留 045、051 和 088 的结构与原 UUID。历史性别批次工具已退役，既有迁移不变。升级和回退都须核对通知来源、业务权限和资料来源。回退程序时成套恢复原受控配置，不重放结果未知的命令。

## 正式会话与回执

接管、回复、内部备注均绑定当前主题。补充回复还须核对当前工单和原补充材料。原指派、协作和工单责任彼此独立。移除旧消息操作入口不改变个人已读、工单节点通知、电话手填或明确人工复核。分界前待发的自动及人工回复不会因新接管重新投递。已经越过发送边界的结果仍按原 UUID 和投递记录核对，UNKNOWN 不自动重发。

回退时冻结新写入和出站消费，保留审计、回执、已创建的投递及未确定记录。复核权限后整体切回受控的服务和前端版本。不要将草稿或身份字段拷入旧协议，不要跨版本重复产生通知。
