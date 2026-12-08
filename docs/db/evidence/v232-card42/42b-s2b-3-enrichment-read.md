# 42B S2b-3 · 可选资料降级保持与暂态故障前终检 READ 顺序（#245）

本切片落地 Card 42B S2b-3（衔接 [S2b-1 分类器](42b-s2b-1-classifier.md) 与 [S2b-2 回执写入者](42b-s2b-2-receipt-writers.md)）：修复 `p2-016-ticket-query.mts` 中在最终 Ticket READ 复核之前发生暂态存储故障时跳过终检的顺序缺口，并用单元与 PostgreSQL 18 集成回归锁定三处可选资料补全路径的 best-effort 降级行为。PC 客户端文案与登录标识（S2b-4）、非法 READ 游标/SSE schema/932 处全量核对与运行手册（S2b-5）不在本切片范围内；无新增数据库迁移，不向任何真实库下发角色超时。

## 核心规则

1. **可选资料补全永不传播暂态存储故障（best-effort 保持）**：
   - `reporterContact` 第三方人员目录查询（[p2-016-ticket-query.mts](../../../../app/server/src/p2-016-ticket-query.mts) `directoryStore.findByReporterHash`）：保持 best-effort 行为，任何错误（无论是否暂态）均捕获为 `current=null`，随后执行既有最终 `authorizedTicket(input)` 复核；确认失权（403/404）优先，若最终 READ 复核自身遇暂态故障则返回 `503 WORKBENCH_STORAGE_FAILED` 且不返回工单数据，仍获权读者返回 `200` 且 `current_profile.status='STALE'`。
   - Bot 受理 Worker 报修人目录（[p2-015-contact-journey.mts](../../../../app/server/src/p2-015-contact-journey.mts) `createReporterDirectoryPort.resolve`）：任何五类暂态 SQLSTATE（`40P01`、`55P03`、`57014`、`40001`、`25P03`）及存储 503 形态（`{code:'WORKBENCH_STORAGE_FAILED', status:503}` / `WorkbenchError('WORKBENCH_STORAGE_FAILED', 503)`）均降级为 `{status:'DEFERRED', snapshot:{}}`，不中断 Bot 受理批次，后续候选继续建单（见 [Contact Journey 合同](../../../56_p2_015_contact_journey_continuation.md#reporter-directory)）。仅 `P2_015_INPUT_INVALID` 继续抛出。
   - 企业微信应用成员资料读取（[wecom-application-member.mts](../../../../app/server/src/wecom-application-member.mts) `lookup` / `profileRead`）：在 `user/get` 确认合格成员后，可选 `department/get` 遇到暂态形态错误时不吊销该合格成员，保留 `departmentName:null`；仅在调用方已 abort 或超过截止时间时抛出 `ApplicationMemberUnavailableError`。
   - G2 成员目录（[p2-015-wecom-member-directory.mts](../../../../app/server/src/p2-015-wecom-member-directory.mts) `createWeComMemberDirectory`）：可选 `department/get` 遇到暂态形态或普通错误时保留该部门归属项并置 `name:null`，整体结果维持 `RESOLVED`；`user/get` 失败通过 `createReporterDirectoryPort` 降级为 `DEFERRED`。
2. **终检 READ 必须先于暂态存储 503 暴露（确认失权 403/404 优先于 503）**：
   - 对具有初始与最终 `authorizedTicket(input)` 复核的只读查询，仅对三处必需中间查询（`reporterContact` 中的 journey 查询、`readTicketReporterProfiles`，以及 `deliveries` 中的通知/投递查询）使用 `readBeforeTransient`：若抛出暂态存储故障（复用 S2b-1 分类器并遵守 R-A：非存储类 `WorkbenchError` 的诊断 `cause` 永不参与暂态判定），必须先执行最终 `authorizedTicket(input)`。
   - 确认失权优先：若读主体在等待期间已停用/失权，返回 `403 P2_016_FORBIDDEN`；若工单已不可读（如调离处理组），返回 `404 P2_016_NOT_FOUND`，绝不提示失权读者重试。
   - 若最终 `authorizedTicket(input)` 仍通过，抛出规范存储 503 `WorkbenchError('WORKBENCH_STORAGE_FAILED', 503)`；若最终 `authorizedTicket(input)` 复核自身也遇暂态存储故障（如终检主体查询或工单查询遇 `57014`/`40001`/`55P03`），同样映射为 `503 {"error":{"code":"WORKBENCH_STORAGE_FAILED","retryable":true}}` 且不返回任何工单数据。
   - 非暂态错误保持既有行为不变：journey 查询、`readTicketReporterProfiles` 与 `deliveries` 的非暂态错误（含带诊断 `55P03` `cause` 的类型化 `WorkbenchError`）原样向上抛出且不触发额外终检；第三方人员目录 `findByReporterHash` 的所有错误（含暂态与非暂态）均降级为 `current=null`，经最终 `authorizedTicket(input)` 复核后对获权读者返回 `current_profile.status='STALE'`。
3. **命令作用域传播（`propagateCommandTransientStorage`）不可达上述可选补全路径**：
   - `withCommandTransientStorage` 仅在工作台写入账本 `commandStorage`（[p2-016-ticket-command-ledger.mts](../../../../app/server/src/p2-016-ticket-command-ledger.mts)）中启用。
   - Bot 受理 Worker（[p2-015-worker.mts](../../../../app/server/src/p2-015-worker.mts)、[p2-016-orchestration-adapters.mts](../../../../app/server/src/p2-016-orchestration-adapters.mts)）、后台工单报修人资料补全（[ticket-reporter-profiles.mts](../../../../app/server/src/ticket-reporter-profiles.mts)）、应用成员校验（[wecom-application-member.mts](../../../../app/server/src/wecom-application-member.mts)）及 G2 成员目录（[p2-015-wecom-member-directory.mts](../../../../app/server/src/p2-015-wecom-member-directory.mts)）均在独立后台循环或只读/认证路径中运行，不处于任何 `commandStorage` 作用域内（工作台核实代录使用独立的 `workbench-reporter-candidates.mts`，不经过 `createReporterDirectoryPort`）；因此将 (a) 置于活动命令作用域内并非生产可达组合。
   - 此外，上述三处可选补全模块均未导入或调用 `propagateCommandTransientStorage`；[p2-015-safe-action-executor.mts](../../../../app/server/src/p2-015-safe-action-executor.mts) 中的 `propagateCommandTransientStorage` 在无活动命令作用域时为空操作。防御性单元测试仍额外在 `withCommandTransientStorage` 内直接调用 (a)、(b)、(c)，证明即便组合在活动命令作用域中也不会传播暂态错误。

## `p2-016-ticket-query.mts` 全量 READ 方法核对清单

| 方法 | 是否有后续 `authorizedTicket` | 处置 | 说明 |
| --- | --- | --- | --- |
| `reporterContact` | 是（初始 + 最多三处终检） | **已修复** | 两处必需中间查询（journey 查询、`readTicketReporterProfiles`）使用 `readBeforeTransient`（遵守 R-A）：遇暂态故障先执行最终 `authorizedTicket(input)`，确认失权返回 403/404，终检通过或终检自身遇暂态故障返回规范 `503 WORKBENCH_STORAGE_FAILED` 且无工单数据；非暂态错误原样抛出。第三方目录 `directoryStore.findByReporterHash` 保持 best-effort（可选补全永不传播暂态故障）：任何错误均置 `current=null` 后执行既有最终 `authorizedTicket(input)`，失权返回 403/404，获权返回 200 且 `current_profile.status='STALE'` |
| `deliveries` | 是（初始 + 终检） | **已修复** | 中间通知/投递查询使用 `readBeforeTransient`（遵守 R-A）：遇暂态故障先执行最终 `authorizedTicket(input)`，确认失权返回 403/404，终检通过或终检自身遇暂态故障返回规范 `503 WORKBENCH_STORAGE_FAILED` 且无工单数据；非暂态错误保持原样抛出 |
| `detail` | 否（仅初始 1 次） | 未修改 | 仅在入口执行一次 `authorizedTicket(input)`，后续 `webReportForTicket` 与各能力资格/就绪检查后不存在二次 `authorizedTicket`，不存在跳过终检的顺序缺口 |
| `list` | 否（仅初始 `principal` 1 次） | 未修改 | 仅在入口执行一次 `principal(authContext)` 后执行单条分页查询，无二次授权复核 |
| `assignmentTargets` | 否（仅初始 1 次） | 未修改 | 入口执行一次 `authorizedTicket`，随后查询可选组/成员，无二次 `authorizedTicket` |
| `assignmentHistory` | 否（仅初始 1 次） | 未修改 | 入口执行一次 `authorizedTicket` 后委托 `assignmentHistoryPage`（[workbench-assignment-history.mts](../../../../app/server/src/workbench-assignment-history.mts)），内部无二次 `authorizedTicket` |
| `events` | 否（仅初始 1 次） | 未修改 | 入口执行一次 `authorizedTicket`，随后读取事件分页，无二次 `authorizedTicket` |
| `responsibility` | 否（仅初始 1 次） | 未修改 | 入口执行一次 `authorizedTicket`，随后查询关联会话与处理人/组，无二次 `authorizedTicket` |
| `relatedConversations` | 否（仅初始 1 次） | 未修改 | 入口就绪检查后执行一次 `authorizedTicket`，随后按会话权限谓词分页，无二次 `authorizedTicket` |
| `eligiblePrincipals` | 否（仅初始 1 次） | 未修改 | 入口执行一次 `authorizedTicket`，随后单条查询可用处理人，无二次 `authorizedTicket` |
| `authorizedRelatedConversation` | 否（仅初始 1 次） | 未修改 | 供命令/查询复用，在调用方事务内执行一次 `authorizedTicket` 与会话 `authorizeSession`，无二次 `authorizedTicket` |
| `conversationTakeAllowed` | 否（不调用 `authorizedTicket`） | 未修改 | 基于已解析主体执行单次 `authorizeSession`，无中间查询与二次 `authorizedTicket` |
| `isCurrentCommunicator` | 否（仅初始 1 次，写事务辅助） | 未修改 | 仅在调用方写事务中执行一次 `authorizedTicket` 与会话权限检查，无二次 `authorizedTicket` |
| `principal` / `authorizedTicket` / `confirmTicketWrite` / `commandSession` | 否（鉴权原语与写侧钩子） | 未修改 | 授权基础原语及写命令提交前钩子，不属于存在二次 `authorizedTicket` 的 READ 方法 |

## 可选资料补全核对清单（Scope 2）

| 项目 | 文件 / 函数 | 变更情况 | 证明测试 |
| --- | --- | --- | --- |
| 2a · Bot 受理目录端口 | [p2-015-contact-journey.mts](../../../../app/server/src/p2-015-contact-journey.mts) `createReporterDirectoryPort.resolve` | 无需改代码（main 已正确） | [card42b-s2b3-enrichment-read.test.mts](../../../../tests/card42b-s2b3-enrichment-read.test.mts)、[card42b-s2b3-enrichment-read.integration.test.mts](../../../../tests/card42b-s2b3-enrichment-read.integration.test.mts) |
| 2b · 企业微信应用成员科室读取 | [wecom-application-member.mts](../../../../app/server/src/wecom-application-member.mts) `createApplicationMemberVerifier` / `profileRead` | 无需改代码（main 已正确） | [card42b-s2b3-enrichment-read.test.mts](../../../../tests/card42b-s2b3-enrichment-read.test.mts) |
| 2c · G2 成员目录科室读取 | [p2-015-wecom-member-directory.mts](../../../../app/server/src/p2-015-wecom-member-directory.mts) `createWeComMemberDirectory` | 无需改代码（main 已正确） | [card42b-s2b3-enrichment-read.test.mts](../../../../tests/card42b-s2b3-enrichment-read.test.mts) |

## 测试与文档同步

- 单元测试：[card42b-s2b3-enrichment-read.test.mts](../../../../tests/card42b-s2b3-enrichment-read.test.mts)（无数据库依赖，覆盖 2a/2b/2c 全五类 SQLSTATE + 存储 503 形态 + 活动命令作用域防御测试，`directoryStore.findByReporterHash` 暂态失权 403、获权 `STALE` 及带诊断 `55P03` 的类型化 403 仍降级 `STALE`；journey 查询、`readTicketReporterProfiles` 与 `deliveries` 三处 `readBeforeTransient` 路径的 R-A 类型化拒绝原样返回；`deliveries` 另覆盖原始 `55P03`、`57014` 与普通错误）。reporter-contact 三处查询的暂态 403/404/503 响应由下方 PostgreSQL 集成测试覆盖。
- PostgreSQL 18 集成测试：[card42b-s2b3-enrichment-read.integration.test.mts](../../../../tests/card42b-s2b3-enrichment-read.integration.test.mts)（显式要求 `PILOT_DATABASE_URL`，隔离库前缀 `ticket_card42b_s2b3_*`，单次时钟采样构造 `evaluation_due` 与 `retention_until` 成对字段，使用真实 `ACCESS EXCLUSIVE` 表锁与 `SET LOCAL lock_timeout` 触发真实 PG18 `55P03`：覆盖挂载 HTTP `GET /api/tickets/{ticketId}/reporter-contact` 中第三方目录真实 `55P03` 的失权 403/404 与获权 200 `STALE`、journey/`readTicketReporterProfiles` 及 `GET /api/tickets/{ticketId}/deliveries` 的 403/404 优先于 503；覆盖完整装配的 `createP2015Worker` + `createRuleFirstOrchestrator` + `createThirdPartyReporterDirectory` 在两条合成 Bot 候选遇真实 `55P03` 及 `503`/`40P01` 时降级 `DEFERRED` 并完成双工单创建；结束执行零残留库与连接校验）。
- 路由与策略登记：[test-routing.json](../../../../plans/typescript-migration/test-routing.json)（新增 `card42b-s2b3` selection 与 `pr-core` 条目）、[testing-policy.json](../../../../plans/testing-policy.json)（纳入 `core` profile）、[p2-015-postgres-harness.mjs](../../../../tests/helpers/p2-015-postgres-harness.mjs)（允许前缀 `ticket_card42b_s2b3_`）。
- API 合同同步：[工单生命周期与双责任](../../../api/workbench/tickets.md)（补充第三方人员目录 best-effort 保持、以及 `reporter-contact` 必需查询与 `deliveries` 在暂态存储故障下的确认失权优先与最终 READ 暂态 503 无数据语义）。
