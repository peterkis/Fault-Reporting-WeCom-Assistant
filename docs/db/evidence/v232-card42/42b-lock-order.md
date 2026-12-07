# 42B S4：人工首版事务锁序（#240、#223）

[ADR-0062](../../../../adr/0062_global_lock_order.md) 是新命令的约束；[S1 调用点清单](42b-stream-lock-call-sites.md) 保留变更前的调用关系。下表中的文件在 `app/server/src/`，后缀为 `.mts`。`流` 指同一工作台事务级 stream advisory lock；`父` 只包括本操作涉及的已有父行，同类按 ID 升序。读取目标、无锁权限预检不是取得行锁。`回执` 包含抢占 UUID 或锁定历史回执；取得回执后仍要验证当下权限。

| 入口 / 源文件 | 人工首版 | 变更前 → 本次写事务（从左到右） |
| --- | --- | --- |
| Follow/Unfollow，`workbench-follow` | 是（开关启用时） | 回执 → 锚点；现在流 → 全部来源/调用者锚点受理 → 相关旅程、复核、目标工单 → 回执 → 个人关注 CAS。另一操作者的关注是不同事实。 |
| 复核处置，`p2-016-manual-review-facade`、`p2-015-manual-review` | 是 | 回执 → 流/强复核锁；现在流 → 复核受理及已有工单来源受理 → 旅程 → 复核 → 工单 → 回执 → 处置/业务事实 → 实时投影。处理非取消的 WEB 复核时，在 store.resolve 前向持有回执的外层事务登记终检；新成功和业务拒绝均重新检查绑定未撤销，以及绑定、受理、本复核指定旅程、提交材料的物理期限。不符合时返回 404 并回滚回执。普通 resolve 在复核工作区关闭时仍执行该检查。 |
| 复核并开始处理，`workbench-review-start` | 是 | 回执 → 流 → 复核/已有工单；现在先无锁核验可读性、角色与目标组，再取流和复核父集合 → 回执 → 处置及接手，投影在尾部。 |
| 通用工单动作（含等待、重开），`p2-016-ticket-command-facade`、`p2-016-ticket-query`、`p1-006-ticket-state-actions` | 是 | 流 → 回执 → 工单 `UPDATE` 锁；现在流 → 工单 `NO KEY UPDATE` → 回执 → 状态/审计/通知 → 投影。提交新的成功或失败回执前重验原动作权限，包含组合命令已使用的会话控制授权。授权仍有效的版本冲突保存终态；等待中失权则回滚本次回执。已存结果按原回放权限读取。 |
| 员工处置补充材料，`workbench-supplement-follow-up` | 开关启用时 | 处置材料与工单命令共享操作者的回执 UUID 空间。按 ID 取来源受理 SHARE → 对应旅程 SHARE → 工单 SHARE → 回执 → 材料/权限复核；工单备注也先锁父行再取回执。同一 UUID 跨用途无论哪方先到，后到者均返回 409 COMMAND_CONFLICT。 |
| 自接，`workbench-ticket-self-handling` | 是 | 回执后锁工单 → 工单先于回执。工单锁等待后、回执锁取得后（含回放）、实时追加后的提交前，均重验工单 READ、当前员工会话及绝对到期时间。自接、会话自接、完成、接管及接管并完成的提交前员工组资格检查还在同一事务确认责任组仍启用；不改变 READ 的 team_ids。T04 在新命令和已有成功回执的工单等待期间分别注销，核对责任、事件和回执。组合入口继承外层父锁。 |
| 会话处理，`workbench-ticket-conversation-handling`、`p2-005-conversation-control` | 是 | 回执后锁工单 → 工单先于回执；保留会话代次和双方权限终检，实时追加随外层事务。 |
| 分派，`workbench-ticket-assignment` | 是 | 回执后锁工单 → 工单先于回执；随后校验分派权限、更新责任并投影。 |
| 接管，`workbench-ticket-takeover` | 是 | 之前仅先锁目标工单，续接会话来源工单在回执、会话之后；现在在流锁下发现选中会话的来源工单，与目标按 ID 一起锁定 → 回执 → 会话、成员资格与责任终检。 |
| 取消分派，`workbench-ticket-unassign` | 是 | 回执后锁工单 → 工单先于回执；随后撤销当前分派并投影。 |
| 退回调度，`workbench-ticket-return-to-dispatch` | 是 | 回执后锁工单，先写周期事件再锁周期；现在工单 → 回执 → 锁周期 → 写其事件与责任事实 → 投影。 |
| 完成，`workbench-ticket-completion` | 是 | 回执后锁工单 → 工单先于回执；完成与通知事实仍在同一事务内。 |
| 接管并完成，`workbench-ticket-takeover-completion` | 是 | 回执后组合 → 一次取得流、按 ID 排序的目标及会话来源工单、回执，再执行两个步骤；两步投影不会先于第二步子事实。 |
| 创建/调整/取消跟进计划，`workbench-follow-up-schedules` | 是 | 回执后锁工单 → 流、工单、回执、计划/事件、投影。 |
| 到期标记 Worker，`workbench-follow-up-schedules:runDueBatch` | 是 | 候选查询 → 流 → 工单 `FOR UPDATE` → 计划；现在同位置为 `FOR NO KEY UPDATE`，与回执外键的 `KEY SHARE` 兼容。无命令回执；复验到期与权限，不发送。 |
| 关闭/恢复未建单受理，`workbench-intake-closure`、`service-closure-records` | 是 | 流、回执、受理/旅程/复核；现在流、受理/旅程/复核、回执、关闭或恢复事实、投影。关闭受理内嵌 MARK_OUT_OF_SCOPE 时，WEB 留存终检（含本复核的 journey_id）随外层关闭回执一起执行；CANCEL_REVIEW 沿用原取消权限。 |
| 人工代录、代录并自接及已验证的拒绝，`workbench-manual-reports`、`workbench-manual-report-policy` | 是 | 回执或事务内读规则在取流前后交错；现在事务外准备策略 → 流 → 回执 → 新受理、新旅程及复核/工单、可选自接 → 实时追加。手填代录在业务回调内只读验权，不阻塞注销。新成功在实时追加和回执更新后才取原会话 SHARE 并复验创建权；等待追加时失权整笔回滚，原会话仍有效但在最终会话锁等待中失去创建权则保留 T17 业务拒绝回执；代录并自接另验所选组。已验证代录在所有新结果（含业务 savepoint 失败）提交前复验证明；证明过期则整笔回滚，同一 UUID 可重新核验并提交。历史成功回放仍核验原对象的 READ_COMMITTED 权限，真正的 Directory 拒绝沿独立终态路径验权。T19 阻塞实际实时 INSERT 并推进隔离库时钟至会话截止，核对受理、工单、责任及回执整体回滚。无既有受理父行；拒绝分支不创建业务事实。 |
| Human Worker 领取/执行，`p2-015-worker`、`p2-016-orchestration-adapters`、`p2-016-guided-journey` | 是 | 领取受理后才确定引导父行，动作中途追加实时；现在事务外准备人员资料 → 流、报修人 advisory → 按序领取来源受理并锁定关联父行 → 重新判定/执行 → 尾部追加。竞争候选跳过本轮，无事务内循环。领取时保存实际受理/旅程/工单 ID 及选中旅程；执行时按当前时间无锁重选，与领取清单不同则回滚跳过，下轮重新领取。 |
| Human Worker 绑定补齐，`p2-016-conversation-binding` | 是 | 连接查询同时锁腿、旅程；现在有限候选页 → 按 ID 锁旅程 → 重验并按 ID 锁腿 → 绑定，保留 `SKIP LOCKED`。 |
| WEB 补充编排，`yxx-self-service-orchestrator` | 是 | 绑定、受理联合强锁，投影可能早于后续动作；现在流 → 受理/旅程/复核/既有工单 → 绑定 → 物理时间重读 → 决策、动作与投影尾部。输入必须从首报 1 到目标版本逐条连续，终检按目标版本核对仍在留存期的原提交数；缺行返回 YXX_WEB_INPUT_SNAPSHOT_MISSING 并保留待办游标。 |
| WEB 补充写入及回放，`yxx-self-service-store` | 是 | 与编排共享同一绑定和受理；原联合锁不能保证两个写者顺序一致。共用 lockWebRequest 的路径首次锁受理时先排除留存已到期的绑定或受理；仅新补充同时排除已完成、已关闭的工单，回放、评价、反馈不因此排除终态。补充在 UUID advisory 下锁受理 → 已有旅程（按 ID）→ 关联工单（如有，NO KEY UPDATE）→ 绑定 → 持工单锁重新读取终态及物理期限 → 回执 → 提交材料。SS-006 在实际员工完成命令持有工单时发起补充，完成提交后补充返回 404，材料版本不变；首报先创建新父行。回放在 UUID 锁下只读定位，锁受理 → 绑定 → 历史回执，再查范围/撤销/期限及命令哈希。成员详情按受理 → 绑定分别取 `FOR SHARE`，随后重新读取可见材料，不降级。 |
| H5 催办、评价和 WEB 反馈，`yxx-h5-v2-lifecycle`、`yxx-self-service-feedback`、`workbench-ticket-round-notifications` | 开关启用时 | 原联合 `FOR UPDATE OF b,i` → 当前 READ 预检 → 按受理、已有旅程、关联工单、绑定依次取锁 → 重查身份、来源和期限。H5 催办/评价对受理和工单取 NO KEY UPDATE，对绑定仍取 UPDATE。H5 用例在通知 Worker 持有工单 KEY SHARE 并等待读取 WEB 来源时，回放原催办回执并核对通知意图。WEB「仍未解决」反馈也用相同父行锁，保留绑定 UPDATE 和回放前来源/身份终检。通知 Worker 对不修改键的轮次取 NO KEY UPDATE，与首次重开插入引用旧轮次的外键 KEY SHARE 兼容。 |
| H5 报修人档案补齐，`yxx-h5-v2-profile-enricher` | 开关启用时 | 领取事务仅锁绑定、登记重试并先提交，无第二个父锁。外部目录调用结束后，写事务按受理 SHARE → 旅程 NO KEY UPDATE → 绑定 SHARE → 原归属/证明/留存终检再更新，不再持绑定等旅程。 |
| 公共故障命令与投递控制，`p2-012-incident-command-service`、`p2-012-incident-delivery-control` | 否 | 未改。独立 `enabled`、移交、内部备注与发布开关；人工首版角色不启用公共故障命令。其回执后锁与迁移文件读取仍是单独路径，不据此宣布全库合规。 |

**回滚与时间。** 上表使用 `p2-016-ticket-command-ledger` 的人工命令显式启用有序事务。来自父锁、回执、业务 savepoint 或实时尾部的 `40P01` 走整事务回滚，HTTP 沿用 `WORKBENCH_STORAGE_FAILED`，503、`retryable:true`；不写永久失败、不在请求内部重试。后台无 HTTP 回执的领取不是这条映射。`workbench-command-parents` 统一锁顺序；`workbench-realtime-tail` 只在登记的事务中推迟追加，不变更独立投影行为。受理、旅程、复核、WEB 绑定与提交材料在适用的最后一次等待后按物理时间核验。取消陈旧复核保留原有取消合同；不能用过期材料开始处理。工单自身 READ 仍独立于来源材料。复核/Follow 命令按需显式使用物理时钟；个人已读确认及单独工单详情保留原时钟语义。受理恢复等待关闭记录后再次验证当前 READ、会话与留存；引导绑定先取得续接行锁，再用新语句核对状态与物理截止。自接等就绪检查仅将 `40P01` 原样抛给事务边界，其他查询失败保留原回退。

**D10 与边界。** 代录把字典、目录、规则和其校验/哈希移出写事务；仍调用同一个规则引擎并保存真实版本、哈希或既有失败回退。Follow 写入和回执查询、计划写入和视图读取均在开启事务前准备迁移文件摘要，数据库标记、目录、权限及版本仍在原连接重新验证。数据库查询/锁等待不是客户端闲置事务；这里没有量测或承诺耗时，也没有新外部投递。S1 另列的投递/公共故障文件 I/O 不能据此算作已解决。本轮只统一相交的 H5 催办/评价及 WEB 反馈加锁，不改变其业务语义。Bot 反馈、投递准入及历史重建不是本切片重新实现的命令，不把它们笼统标为未启用。#219/#232/#233/#245、角色超时、性能与生产 Gate 均不在本切片内；S3b 首版 `FOR SHARE` / `FOR KEY SHARE` 锁强度核对见 [42b-for-share.md](42b-for-share.md)。

**复核入口。** `tests/wbint-t34-follow-risks.integration.test.mts` 用真实阻塞连接覆盖同/不同操作者、同/不同 UUID、代录、独立工单来源、有效期和注入 `40P01` 后重试。`tests/wbint-t15-review-start-web-retention-wait.integration.test.mts` 只让 WEB 绑定在竞争期间到期，同时检查独立工单 READ。`tests/t37-due-worker.integration.test.mts` 在未提交的回执仍持有外键锁时验证到期标记。沿用原有测试路由；不以旧 tested_head 或并发计时作为证据。

`tests/t12-takeover-completion.integration.test.mts` 在实时事件插入点用数据库触发器检查完成通知承诺已经可见，再触发 `40P01`。`p2-003-realtime-event-log` 保留可由外层识别的死锁类型，不把底层查询或 PostgreSQL 错误文本暴露给客户端；工作台回滚两步业务与回执，相同 UUID 在解除故障后可重做。WEB 补充使用独立事务，未吸收 SQLSTATE；整事务回滚后由原 WEB 路由返回 `YXX_UNAVAILABLE`（503，可重试）。

**审查 #3 已实施（Peter 方案 a；供 #245 使用）。** 仅在工作台有序命令首次授权时，把 D1 父行加锁 SQL 交给 `preReceiptParentLocks`；同一事务的可见性、父 ID 发现和流锁仍走普通连接。取得回执后即使重走相同的父锁 SQL，也不使用此映射。下列 POST 的父锁发生 `55P03`（锁超时）或 `57014`（语句超时）时，整次事务回滚，不写新回执或业务事实；不自动重试，同 UUID 可重新执行并在成功后回放。历史回执保持原样。

| 实际 POST 路径（开关与权限不变） | 父锁与既有 HTTP 503 响应 |
| --- | --- |
| `/api/tickets/{id}/{queue,accept,start,request-information,wait-vendor,resume,resolve,confirm,reopen,dismiss,restore,notes,internal-notes,transfer}`；`/api/conversations/{sessionId}/takeover-and-accept-ticket` | 工单命令 facade 预锁工单；`{error:{code:"WORKBENCH_STORAGE_FAILED",retryable:true}}`。 |
| `/api/tickets/{id}/{take-and-start,accept-for-later,take-and-start-with-conversations,accept-for-later-with-conversations,assign,transfer-assignment,unassign,return-to-dispatch,complete,follow-up-schedule}` | 预锁目标工单（计划含 SET / CANCEL）；同上。 |
| `/api/tickets/{id}/{takeover,takeover-and-start,takeover-and-complete}` | 按 ID 预锁目标及选中会话的来源工单；同上。 |
| `/api/tickets/{id}/supplement-follow-up` | 按 ID 预锁来源受理、旅程与工单；同上。 |
| `/api/manual-reviews/{id}/{resolve,resolve-and-start}`；`/api/intakes/{id}/{close,restore}`；`/api/workbench/items/{ticket,review,intake}/{id}/follow` | 对各自已发现的受理、旅程、复核及适用工单预锁（Follow 含取消关注）；同上。 |
| `/api/yixiaoxiu/requests/{requestRef}/supplements`；`/api/yixiaoxiu/requests` 已有 UUID 回放（含协商的 H5 V2） | WEB 受理/适用旅程/绑定预锁沿用独立事务和既有 `{error:{code:"YXX_UNAVAILABLE",retryable:true}}`，无需修改 WEB 错误处理。新首报没有已有父行。WEB 新命令执行成功为 202、已存回执回放为 200，不改为工作台的 200。 |

这里不包括无此父预锁的人工代录、独立 READ、投递及无 HTTP 回执的 Worker。没有改角色超时，也没有全局捕获这两个 SQLSTATE。回执行冲突、savepoint 内写入、实时追加等阶段仍按原路径处理；`40P01` 维持原有整事务回滚规则。

**第三轮 PG18.6 验证。** 修改前两个父行等待均实测为 500。T04、SS-006 用独立连接持有父行，观测实际阻塞，再分别由事务级锁超时和语句超时结束请求；阻塞方放锁前已核实 503、零新增回执及业务事实不变。放锁后同 UUID 执行一次，再次调用回放成功；首报历史回执也未被超时回放删除。负向用例确认流锁等待以及回执后相同工单加锁 SQL 的超时仍走原 500。54 个选定编译测试文件：229 通过，0 失败、跳过或取消；不含两例 Card 27C-B Chrome UI 用例。

**第一轮本地验证。** PostgreSQL 18 回环环境，51 个选定测试文件共 308 例：306 通过，2 失败，0 跳过，0 取消。失败的两例来自 T10 等待套件的 Card 27C-B 浏览器用例：送达确认后的恢复再确认、后续历史页失败后的重试。两者均在启动 Chrome、等待 DevTools 端口时超时，未执行 UI 断言；留待编排者在可用的 Chrome 环境复验。此记录不作为完整验收或性能证据。

**第二轮修复验证。** 在 PG18 回环上用 72 个已编译的受影响测试文件复验：287 通过、0 失败、0 跳过、0 取消。两例 Card 27C-B Chrome 用例在本轮先前尝试中仍于 DevTools 启动阶段超时，最终运行按名称排除，未验证 UI。实际 PostgreSQL 检查覆盖就绪查询死锁后同 UUID 重做、WEB 成员详情与补充竞争、低 ID 会话来源工单先锁、回执前目标及来源工单均被持有、关闭记录/续接引用等待后过期。T15 同时验证不可读者不会先占锁，以及阻塞未解除时外部复核 404、独立工单 200。另以同一事务核验人工来源的默认时钟仍可读而显式物理时钟已过期。未产生性能或发布结论。


**第二轮审查后的修复与异常审计。** 仅工作台有序命令（含数据库预检）传播原 `40P01`，由命令边界转既有可重试 503。独立读不使用这个上下文；`55P03/57014` 仍只有回执前父行锁的原例外。以下列出相关“异常改成缺失/不可用”的检查，而非把所有 5xx 泛化为重试：

| 位置 | 原回退及本轮边界 |
| --- | --- |
| `p2-006-workbench-http` 的 API 认证、`p2-006-workbench-authorization.resolvePrincipal` | 对 S4 POST，数据库死锁不是未登录、缺失 Principal 或权限拒绝。其余错误及独立读取继续使用原 null/拒绝。静态页面认证不在范围。 |
| `selfHandlingSchemaReady`、`staffCompletionSchemaReady`、`unassignSchemaReady`、`reopenRoundsSchemaReady`、`manualReportsSchemaReady`、`returnToDispatchMigrationReady`、`roundNotificationSchemaReady` | 原 false 仍用于独立读取、健康检查和其他错误；命令上下文的同一检查抛出原死锁。通用 Ticket 等待动作与其余动作的 ledger 外预检同样返回可重试存储 503；独立详情仍返回其原有能力不可用 503。Follow 准入、已验证代录的前后复验同理。 |
| `p2-005-conversation-control.createAssignedCommunicationAuthorizer`、`workbench-reporter-candidates.bounded`、`workbench-app-notification-target.qualifyOriginalAppTarget` | 命令中不把原死锁变成 false、永久候选拒绝或缺失目标。非死锁的资格、超时、外部不可用及无效证明仍按原合同处理。 |
| `yxx-self-service-command` 的写认证、`checkQuota`、提交前本地复验 | 原数据库死锁直接穿过回调，WEB 返回 `YXX_UNAVAILABLE` 503，不当作配额不足 429；真实 quota=false 仍拒绝。反馈写入的重开就绪检查区分写与读。 |
| `p2-015-safe-action-executor`、Bot/WEB 规则编排、实时追加 | 死锁不降级为通讯失败或规则回退，实时追加保留既有安全错误封装及整事务回滚；纯规则/配置不可用仍保留回退和来源。 |
| 核对后无需改变的回退 | `p2-016-ticket-query` / `p2-016-manual-review-facade` 的可选 WEB 表只捕获 42P01；资料查询的目录缺失、`ticketReporterProfilesSchemaReady` / H5 工具健康检查、schema/游标/凭据解析和只读展示降级均不是有序命令的数据库授权结论。真实无记录、无权和业务 409 不变。 |

T04 注入业务 savepoint 内的 Principal 查询死锁，随后同 UUID 重做及回放；锁住 discovery 的关联表而无旅程行时仍返回原 500。T10 对比读/写就绪错误，关闭和原 UUID POST 回放都在父行等待后拒绝已过期会话；独立上下文的两次检查保持事务时钟。SS-006 让真实补充和 H5 urge 在两个事务竞争，验证 WEB quota 死锁及两处后续子行等待到期：补充不续原件，Worker 不推进游标或提交业务事实。引导候选从多个变唯一时，第一次领取无腿/决策，下一次使用新父集合成功。

**本轮验证（dev4）。** 最终 PG18.6 回环、80 个编译测试文件：349 通过，0 失败、0 跳过、0 取消。R2 原始 Principal 探针由“403、失败回执、重放 403”变为“503 可重试、零回执、重做 200”；原 Worker 探针在两个组受理均未锁定时不再处理幸存旅程，Ticket Core 调用前还会核对实际来源受理及已有工单。中间一轮 347/349：反馈测试未观察到新 SQL，另一个 HTTP 测试将 quota 传给了不接收该选项的 profile；最终针对相同业务结果复验，未删断言。两个已知 Card 27C-B Chrome 用例不在本轮选集；未作性能或发布验收。

**PR #248 外审后的命令终检。** 有序员工命令的账本在新成功、新失败、已有成功和已有失败回执返回之前调用终检；新写入的检查位于实时尾部和回执更新之后、业务 savepoint 之外。动作前持锁的工单用于判断当前操作者是否仍有执行权；原会话的撤销、空闲/绝对截止单独复验。组合命令同时核验实际执行的 Control 接手或转交权限，保存的是动作发生时的来源组。POST 回放继承入口原有 READ/创建资格，不重新执行状态迁移。适用入口包括通用工单动作及内部备注、自接（含会话）、分派/转派、接管、取消分派、退回、完成、接管并完成、共享跟进计划、个人关注、受理关闭/恢复、人工复核及复核并开始、代录和代录并自接。复核并开始在尾部重新读 WEB 绑定、受理、本复核旅程及提交的物理期限。

手填代录在业务 savepoint 已捕获的 T17 授权拒绝仍保留原 FAILED 回执。延迟追加期间才失效的手填代录、终检时已失去会话或创建权的 Directory 拒绝，都撤销本次新回执。Worker 与成员 WEB 入口使用各自的身份、来源及留存合同；独立 GET/ACK 不进入员工写账本。
