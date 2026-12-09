# 42B S2a · 角色超时与维护连接

**适用版本**　42B S2b-1 至 S2b-5 合入版本的工作台已定义暂态失败的 HTTP、回执和客户端恢复行为。真实库下发与回退均须 Peter 对数据库、登录角色和窗口具名授权。[操作手册](../../../runbooks/human-workbench-runtime.md#postgresql-角色超时42b-s2a)

对应证据见[分类器](42b-s2b-1-classifier.md)、[回执写入](42b-s2b-2-receipt-writers.md)、[读取终检](42b-s2b-3-enrichment-read.md)、[客户端重试](42b-s2b-4-client-retry.md)和[隔离库三种 SQLSTATE 及维护连接验证](42b-timeouts.md#fixture-role-proof)。

## 设置边界

`db:role:timeouts` 默认检查指定角色在当前库的三个专属默认值。它保留原始配置文本，只将固定白名单里的值交给 PostgreSQL 以事务局部 `set_config` 解析。这样可比较裸毫秒、含单位及带空格的写法，也能区分缺项与真正的漂移。只读检查使用一条自动提交查询，解析所用的值随该语句结束而失效。下发要求匹配 `WORKBENCH_EXPECTED_DATABASE`，在同一事务完成修改与回读。[运维脚本](../../../../app/server/scripts/db-role-timeouts.mts)

普通连接在目标角色重新登录后取得语句 / 锁等待 / 事务空闲预算 `5s / 3s / 30s`。专用维护连接设置语句 `0`（允许长 SQL）和锁等待 `30s`。维护连接继承事务空闲上限，让停在文件或其他外部 I/O 的事务仍受保护。任务在事务中显式设置的预算优先，例如时间线重建、事件清理用语句 `60s`、锁等待 `5s`。[连接初始化及事务局部设置](../../../../app/server/src/platform/postgres-maintenance.mts)

## 维护连接清单

下列脚本名位于 `app/server/scripts/`。所有列为迁移的独立入口都通过 `migrationConnection` 在物理连接建立后初始化，包括 URL、固定 loopback 目标、check、apply 及入口支持的 status。迁移 SQL 原件和摘要保持原样。[迁移连接入口](../../../../app/server/scripts/migration-database.mts)

| 入口 | 预算及范围 |
| --- | --- |
| `migrate-current-baseline`，P1 `003/004/005/006/007/009/010/011`，P2 `001/002/003/004/005/007/012/015/016`，`p2-016-workbench-auth`、`yxx-self-service` 的 migrate | 当前基线、各独立迁移池及基线探针使用维护会话。 |
| `ticket-{reopen-rounds,reporter-profiles,return-to-dispatch,round-notifications,self-handling,staff-completion,terminal-at,unassign}-migrate` | 迁移池使用维护会话，各自原有的事务局部预算继续生效。 |
| `workbench-{display-media,follow,follow-up-due,follow-up-schedules,manual-reports,personal-read,source-groups,supplement-follow-up,verified-manual-reports}-migrate` | 同一迁移连接入口，包括结构和前驱校验。 |
| `incident-{delivery-control,internal-notes,owner-transfer,public-progress}`、`bot-reporter-feedback`、`completion-dismissal`、`conversation-delivery-commands`、`fk-indexes`、`mvp-notifications`、`notification-vocabulary`、`retention-and-time-contract`、`service-closure`、`system-closure-restore`、`yxx-h5`（均为 `-migrate`） | 各自的专用池在连接建立时设置维护预算。结构校验沿用调用者的事务。 |
| `arch-005-reproject-time-hashes`、`p2-002-rebuild`、`p2-003-retention`、`retention-cleanup-check` | 各自的专用池初始化维护会话。最后一项只做留存试算。 |
| `perf-board`、`tests/helpers/full-schema-migrations.mts` | 建库/清理池和造数/ANALYZE/计数池使用维护会话。完整结构夹具复用迁移入口。造数池关闭后才开启普通计时池。诊断 EXPLAIN 只在自己的只读事务内设置预算，提交后写诊断文件。 |
| P1/P2 导出的直接 apply、`applyP2G1Migrations`、历史夹具传入的池 | 独立 CLI 调用它们时继承 CLI 维护连接。历史装配及测试直接传入的通用池沿用调用者策略，未列为 MVP 独立维护连接。 |
| `fk-index-audit`、`db-role-settings`、`db-role-timeouts`、历史 P1 备份恢复演练、Gate/verify 工具 | 独立目录查询、角色配置检查和历史演练各自使用原有预算。应用、Worker、Bot 及健康检查沿用普通连接。 |

## D10 与后续归属

- **ARCH-005 哈希复核已修复。** 旧循环在所有哈希匹配时，持锁计算整张结果集却不再发 SQL。现在时间线和实时事件各自在原事务中按原排序打开行锁游标，每次最多取 64 行。即使整批无需更新，下一批仍会发起数据库请求。行锁保留到事务结束，维护会话继续继承事务空闲上限。回归用例在缩短的空闲上限下复核两个结果集，检查分批行数、改写数量和重跑摘要。[ARCH-005 重投影脚本](../../../../app/server/scripts/arch-005-reproject-time-hashes.mjs)

- **已知 D10 风险，归数据库维护。** 迁移和共用结构校验仍可能在开启事务后读 SQL 文件。例如 044 的标记复核、048/057 在取得 advisory lock 后的兼容与摘要检查、事件通知的后继迁移，以及 H5 迁移前驱检查。若文件系统停顿超过角色的事务空闲上限，数据库可结束会话。维护入口的所有者继续跟进事务内文件 I/O，并保留校验摘要和回滚语义。已确认提交前发生的暂态故障会使整笔命令回滚。若提交确认丢失，先查原回执，再用原 UUID 和原正文重试，已提交结果按原回执重放。[S2b-2 用例 E/H](../../../../tests/card42b-s2b2-receipt-writers.integration.test.mts) 提交前故障和重试已在 [S2b-5 隔离库](42b-timeouts.md#fixture-role-proof) 验证。[关注迁移](../../../../app/server/scripts/workbench-follow-migrate.mts) · [退回调度迁移](../../../../app/server/scripts/ticket-return-to-dispatch-migrate.mts)
- 既有 H5 媒体恢复在事务中等待存储删除，最终写授权还可能等待另一连接。这两项 D10 风险沿用 H5 所有者跟进。S2b 的暂态分类、回执回滚和 HTTP/PC 重试验证见本页开头的五份证据。#232 的回执状态决定见 S2b-2，#233 的八项核对见 [S2b-5 清单](42b-timeouts.md#issue-233)。

## 功能验证

2026-12-02，在基于 `045e1fd5` 的本地工作树，用 Node.js 24.18.0、PostgreSQL 18.6 执行已注册的编译产物测试。首轮三项通过。本轮加入 ARCH-005 回归后，四项全部通过，零跳过。结束后查询集群目录，S2a 前缀的数据库和角色均为零。

隔离的 PostgreSQL 18 测试在随机 `ticket_card42b_s2a_*` 数据库内创建带引号的临时登录角色。测试核对默认与显式检查、缺失/不匹配的预期库名、配置单位等价与真实漂移、其他配置键和角色全局作用域。以该角色真实登录普通池以及两种迁移连接输入，检查事务内优先级与结束后的恢复。夹具逐个移除自建角色与数据库。[集成测试](../../../../tests/card42b-role-timeouts.integration.test.mts)

ARCH-005 用例先修正 513 条时间线记录和 513 条实时事件，再用相同输入重跑。第二次两种扫描均无改写，前后摘要均与第一次修正后的值一致。两种结果集各分 9 批取回。用首轮制品中的旧脚本运行同一回归时，未分批的时间线扫描触发断言。另在隔离库演练操作手册的会话核查，下发及回退后均能识别 App、Worker、Gateway 的旧后端，三池重建后各自核查均返回零行。
