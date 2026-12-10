# 卡 42D · 数据库与查询验收证据

2026-12-09 首轮采集时，GitHub `main`、本地制品及首次 CI full 的提交均为 `e1437deaaa95416541b405a406052bfdcc924386`。**2026-12-10 已在该提交补采新旧 SQL 对拍与静默 P50/P95（Mac 代理）。四次 CI full 均失败，剩余失败均为 main 既有问题。** 本地采集使用 Node 24.18.0、Homebrew PostgreSQL 18.6 和合成数据。

| 42D 要求 | 证据文件 | 来源提交与 PG 版本 | 42D 状态 |
| --- | --- | --- | --- |
| 1. 075、076 执行日志 | [42D CLI 原文与索引定义](42d-migrations.txt) · [075 旧回填样例](42a-migration-075.log) · [42C 的 076/077](42c-pg18-execution.md) | `e1437dea`，18.6。旧 075 日志收录于 `653e6258`，旧 076 收录于 `abdfe0c6`，均为 18.6 | **42D 重采。** 两个 CLI 各 8 次调用均退出 0，覆盖首次、重复、回滚与重新应用。075 实装索引按整秒时间和 UUID 排序。 |
| 2. 新旧 SQL 对拍 | [结果、比较字段与游标规则](42a-parity.md) · [对拍入口](../../../../tests/card42a-board-query-parity.integration.test.mts) | 旧侧 `5bc972fb`，新侧原记 42A dev8 后，结果收录于 `653e6258`，18.6。原记录未给新侧完整运行 SHA | **42D 重采。** 2026-12-10 编排者在 `e1437dea` 快照、隔离 `p2_015_*` 夹具上复跑：2/2 通过（看板列表与单卡、多页游标、关注、提醒、搜索及单卡查询与旧 SQL 一致；撤销页键排序保持）。[对拍 TAP](42d-perf-e1437dea.bU2PZfKg/42d-parity.tap) |
| 3. 看板 P50/P95 | [42A 逐场景原始输出](42a-perf-board.txt) · [交替 A/B](42a-perf-ab-two-plans.md) | `019a8821` 加 075 索引与 LF 修正，归档 `10dddcc6`，18.6，运行号 `e9b23778` | **42D 重采（Mac 代理）。** `e1437dea`，18.6，运行号 `c1ba42da`，预热 3、每场景 100 次，`jit=off`。八个受控场景 P95 均 ≤ 75 ms：最高为近期文本搜索 P50/P95 70.80/72.47 ms，全部已处理首页 58.13/59.81 ms。全年文本搜索 562.49/576.11 ms 仍为观察项。证据校验 `PERF_BOARD_EVIDENCE_VERIFIED`。[逐场景输出与九份计划](42d-perf-e1437dea.bU2PZfKg/42a-perf-board.txt)<br>**Windows 11（i7-1260P）未达标，Peter 已接受。** 同一提交、PG 18.4，两轮各 100 次：2/8 受控场景 P95 ≤ 75 ms，6 项超限，最高为近期文本搜索 205.55/210.84 ms，`Gated outcome: FAIL`，未生成正式证据。[Windows 报告与原件](42d-windows-i7-1260p-20261210/REPORT.md) |
| 4. 每条主查询的实际执行计划 | [看板、单卡和搜索 9 份](42d-board-explain.txt) · [领取路径 5 份](42d-claims-explain.txt) · [S5 的 079 默认计划](42b-claims-079.txt) · [实时流尾](42b-stream-tail-explain.txt) | `e1437dea`，18.6，schema 至 079。S5 原件收录于 `13fa88c8`。S1 记录为 `7982b4f7` 加 dev6。两者均为 18.6 | **42D 重采。** 八个受控主计划通过原计划检查。全年文本搜索的 Aggregate 仍有 56,000 次循环。S4 变动路径已补齐，S5 其余九条领取 SQL 和 S1 流尾 SQL 沿用原件。 |
| 5. 实时流锁持有时间 | [42D 输出、断言和复跑命令](42d-lock-hold.txt) · [S1 历史静默测量](42b-README.md) | `e1437dea`，18.6。S1 含 COMMIT 的原测量为 `7982b4f7` 加 dev6，归档 `dc0b455d`，18.6 | **42D 重采。** 20 写者，P50 2.652、P95 3.141、最大 4.998 ms，低于 50 ms。20 个事件 ID 连续，流尾和重放水位断言通过。 |
| 6. FOR SHARE 甄别与 FK 清单 | [88 个锁站点及 S4 增补](42b-for-share.md) · [076 前](42c-fk-index-list.md) · [076 后](42c-fk-index-list-post-076.md) · [目录复核与摘要](42d-migrations.txt) | S3b `91427d57`，静态表，配套用例记录为 PG18。FK 原件 `abdfe0c6`、复核 `e1437dea`，均为 18.6 | **锁表现行，FK 已重采。** 16 个首版站点的锁强度沿用 S3b。208 个 FK 中，完整支撑数 104 → 179，74 个物理索引覆盖 75 条，余 29 条逐项说明。两表重生成后分别与原文件逐字节一致，至 079 再核仍一致。 |
| 7. 留存 ADR 草案 | [42C 草案入口](42c-retention-adr-draft.md) · [ADR-0060 正本](../../../../adr/0060_data_retention_and_cleanup_policy.md) · [干跑原文](42d-migrations.txt) | `abdfe0c6` 收录 Peter 于 2026-11-25 接受的 ADR。政策文件无 PG 版本，`e1437dea` 干跑为 18.6 | **现行，已 Accepted。** 工单与关联数据行永久保留。既有 H5 Worker 处理到期媒体文件。清理器只读扫描 11 表，`write_performed=false`。 |

**证据适用范围。** 原 075 日志早于 `10dddcc6` 的索引修正。076 SQL 与 FK 审计器自 42C 起内容一致，迁移器随后增加了 079 回滚保护及维护连接设置。42A 归档后，S2a 改了压测连接，S4 改了关注与事务锁序，S2b-5 改了看板、搜索与卡片投影的暂态 READ 复核。42D 对同一份全年夹具中的 50,400 张工单、56,000 个受理与 302,235 条事件执行主语句 `EXPLAIN (ANALYZE, BUFFERS)`。这些单次计划用于核对 SQL 和循环次数。请求分位数由下面的静默命令采集。比对范围含 `10dddcc6..e1437dea` 的 `perf-board.mts`、`web01-workbench-query.mts`、`workbench-card-projections.mts` 和 `workbench-search.mts`。[42A 验收说明](42a-README.md) · [未结索引专项计划](42a-open-index-order-explain.txt)

**42B、42C 原件。** S4 新增来源受理预锁，受理领取改用 `FOR NO KEY UPDATE`，会话绑定改为发现候选 → 锁 Journey → 锁 Leg。42D 记录这五条 SQL。S5 的 077/079 成对数据仍属于当时的 11 条领取语句。实时追加成功路径、078 索引和流尾两条查询保持原 SQL，之后的改动在异常处理。42C 的时间函数内联、过期索引和历史失败均有独立记录。[S5 清单](42b-skip-locked-claims.md) · [077 默认计划](42b-claims-077.txt) · [079 强制路径检查](42b-claims-079-plan-shape.txt) · [S4 锁序](42b-lock-order.md) · [42C 时间函数](42c-local-now.md) · [过期索引](42c-realtime-expiry-index.md) · [历史测试](42c-suite-vs-main.md)

**超时链路。** [S2a 角色超时](42b-role-timeouts.md) · [S2b-1 分类器](42b-s2b-1-classifier.md) · [S2b-2 回执](42b-s2b-2-receipt-writers.md) · [S2b-3 补全与 READ](42b-s2b-3-enrichment-read.md) · [S2b-4 客户端恢复](42b-s2b-4-client-retry.md) · [S2b-5 总核对](42b-timeouts.md)

## 全量测试

首次 CI full 48245572358 失败。四个分片都在执行测试前因验收清单与路由不一致而退出。42C 更早的 349 文件汇总为 306 PASS、43 FAIL。[首次 CI 运行](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48245572358) · [42C 历史结果](42c-suite-vs-main.md)

第二次 CI full 48295589201（`7b456ff9`）失败。Ubuntu 第 1 至 4 片分别停在 P2-012 迁移模块加载、ARCH-006、P1-008 首次确认和 ARCH-005 连接工厂检查。Windows 桌面片在 `initdb` 设置目录权限时失败。Ubuntu 和 Windows 的结构工具作业均在制品校验后报 `CURRENT_SCOPE_INVALID`，全量汇总失败。[第二次 CI 运行](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48295589201)

第 6 轮修复了 Windows `initdb` 目录创建（本地 PowerShell 回放）、ARCH-005 的 PG 类型导入、P2-012 与 SS-009 的源码宿主模块解析，以及 P2-016 Worker 对同事务新建工单的锁校验。第 7 轮复核时，ARCH-006 用例 1 拒绝了 `10f9227c` 的回执处理改动。第 8 轮按 ADR-0063 串联 ADR-0046 的锁序校验与 S2b-2 的三个回执改动，用例 1 已在本地通过。[ADR-0046](../../../../adr/0046_scoped_communication_lock_order_repair.md) · [ADR-0063](../../../../adr/0063_scoped_communication_receipt_rollback_repair.md)

ARCH-006 用例 2、3 仍因 YXX 范围漂移失败（固定 49 个 SQL 文件，当前 62 个），由 #268 跟踪。另有 11 个既有失败文件交由编排者分案跟踪，涵盖关闭语义 `#267`、YXX 范围重新固定 `#268`、历史证据与读取竞态 `#269`。[Issue #268](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/268)

编排者在 macOS 快照中运行其余 266 个浏览器、Chrome 驱动及 `p2_015_*` 套件（Mac 仅作代理，部署目标为 Windows 10/11）：247 个通过；19 个在 main `e1437dea` 上以相同首个失败用例复现，属既有失败，由 [#270](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/270) 跟踪。`wbint-t17-manual-authority` 偶发等待超时，main 与分支均可复现（main 10 次失败 2 次，分支 11 次失败 4 次），同样由 #270 跟踪。

第三次 CI full 48425425641（`d577ad43`）仍失败，但 42 卡引入的失败均已消失。Windows 桌面片首次在原生 PostgreSQL 18.7 上通过：三个 Windows 专属套件分别为 1、26、23 个用例，登记数与 TAP 数一致，打包完成。Ubuntu 四片各停在一个 main 上已有的失败：第 1 片 `t04-self-handling.browser`（#270），第 2 片 `p1-008-first-acknowledgement`（#267），第 3 片 ARCH-006 40/42（#268），第 4 片 `p2-012-client-contract-review` 找不到 `tsc`（#271）。Ubuntu 结构工具报 `CURRENT_SCOPE_INVALID`（#268）。Windows 结构工具两次运行均在 `batches.test` 的两个 360 秒子进程上超时，main `e1437dea` 的 full 同样超时，仅较快的 `7b456ff9` 跑机通过，由 #271 跟踪。分片遇首个失败即停，同片后续文件本次未执行。全量汇总因上游失败提前退出，五份回执的核验尚未在 CI 上取证。#271 的两项已在本分支修复：P2-012 改用项目固定的 TypeScript 5.9.3（经 `process.execPath`，不依赖 PATH）；Windows 批处理子进程仅在 Windows `full` 下放宽至 11 分钟、作业上限 50 分钟，其余模式保持 360 秒与 40 分钟。本地已通过，托管 Windows 待下次 full 取证。[第三次 CI 运行](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48425425641) · [Issue #271](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/271)

第四次 CI full 48474762494（`68e291fa`）仍失败，所有失败都来自 main 上已有的问题。Windows 桌面片再次通过。Windows 结构工具的 `batches.test` 全部通过，包括原先超时的改名和包装器子进程，所以 #271 的 Windows 超时修复已在托管跑机上取证。两个结构工具作业的测试全部通过，制品校验也通过，最后都只停在 SS010 `CURRENT_SCOPE_INVALID`（#268）。本次分片顺序与第三次不同，四片各停在一个既有失败上。第 1 片停在 `t04-self-handling.browser` 的 2/6（#270），第 2 片停在 ARCH-006 的 40/42（#268），第 3 片停在 `p1-008-first-acknowledgement`（#267），第 4 片停在 `p2-g2-direct-leg` 的 4/5（#267 已列）。`p2-g2-direct-leg` 用例 5 期望受理后新增 1 条 PERSON 投递，实际为 0。编排者在 main `e1437dea` 快照上复跑，以同一断言复现。`p2-012-client-contract-review` 本次排在停止点之后，没有执行，它在托管跑机上的结果仍待取证。全量汇总再次因上游失败提前退出。[第四次 CI 运行](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48474762494) · [Issue #267](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/267)

825 个路由入口中有 824 个 current，另有 1 个历史入口。第三轮复用 PR 的 Windows 桌面路由，Ubuntu 四片各选 206、205、205、205 个文件，Windows 承接 Electron 集成和两个登录图形入口，归集器要求五份回执恰好覆盖这 824 个路径。全量清单包含下列 18/18 个 36A–39C 套件，以及 18/18 个 `tests/card42*.test.mts`。UI 套件中 14 个使用 Chrome、3 个为单元测试、1 个为 PG 集成测试。卡 38 已延后。[首轮失败、清单差异与分片核验](42d-full-selection.txt) · [选择器](../../../../tools/ts-migration/current-acceptance.mts) · [显式清单](../../../../plans/yxx-current-readiness-acceptance.v2.json)

- **36A–C**　`pc-admin-card36a-motion.browser.test.mts`、`pc-admin-card36b-motion.browser.test.mts`、`pc-admin-card36c-motion.browser.test.mts`。
- **37A**　`pc-admin-card37a-motion.browser.test.mts`、`pc-admin-card37a-optimistic.browser.test.mts`、`pc-admin-card37a-recovery.browser.test.mts`、`pc-admin-card37a-store.test.mts`。
- **37B**　`pc-admin-card37b-keys.browser.test.mts`、`pc-admin-card37b-pauses.browser.test.mts`、`pc-admin-card37b-recovery.browser.test.mts`、`pc-admin-card37b-shortcuts.test.mts`、`pc-admin-card37b-surfaces.browser.test.mts`。
- **37C**　`pc-admin-card37c-hovercard.browser.test.mts`、`pc-admin-card37c-people-profile.integration.test.mts`。
- **39A–C**　`pc-admin-card39a-ring-room.browser.test.mts`、`pc-admin-card39b-arrival.browser.test.mts`、`pc-admin-card39c-bridge.test.mts`、`pc-admin-card39c-owner.browser.test.mts`。

2026-12-10 编排者已在 `e1437dea` 快照按下列命令补采（macOS arm64，负载约 1.2，结果见 [42d-perf-e1437dea.bU2PZfKg](42d-perf-e1437dea.bU2PZfKg/42a-perf-board.txt)）。Windows 10/11 目标机可沿用同一命令复采。八个受控场景的 P95 须低于 100 ms，仓库脚本另要求 P95 ≤ 75 ms。新摘要与九份计划写入独立子目录，保留 42A 原件。

```bash
set -euo pipefail
export PILOT_DATABASE_URL=postgresql://petervans@127.0.0.1:5432/postgres
export TS_MIGRATION_TEST_DB_ISOLATED=1
export TS_MIGRATION_TEST_SOURCE_ROOT="$PWD"
export TS_MIGRATION_TEST_RUNTIME_ROOT="$PWD/.build/runtime"
npm run migration:build
(cd "$TS_MIGRATION_TEST_RUNTIME_ROOT" && node --test tests/card42a-board-query-parity.integration.test.mjs)
out=$(mktemp -d 'docs/db/evidence/v232-card42/42d-perf-e1437dea.XXXXXXXX')
npm run perf:board -- --warmup 3 --iterations 100 --write-evidence "$out"
node .build/runtime/app/server/scripts/perf-board.mjs --check-evidence "$out"
```

**Windows 目标机复采（2026-12-10）。** Peter 用一台 Windows 11 专业版、Intel Core i7-1260P、PostgreSQL 18.4 的机器，按 [Windows 复采手册](42d-windows-perf-runbook.md) 在 `e1437dea` 跑了两轮。该机型高于目标机型（第 9–12 代 i3/i5），结论只代表这台 i7。两轮 SQL 对拍均为 2/2 通过，数据量与 Mac 相同，`jit=off`。两轮均以 `PERF_EXIT=1`、`Gated outcome: FAIL` 结束，校验器因无正式证据报 `CHECK_EXIT=1`。超限的都是同样 6 个场景，下表为 P95（ms）。

| 场景 | 首轮 | 第二轮 | Mac `c1ba42da` |
| --- | ---: | ---: | ---: |
| pending_p1 | 92.44 | 94.69 | 32.25 |
| active_p1 | 69.93 | 68.59 | 23.01 |
| handled_recent_p1 | 126.70 | 126.73 | 45.80 |
| handled_all_p1 | 160.07 | 158.33 | 59.81 |
| handled_all_p2 | 177.40 | 165.72 | 60.04 |
| item_ticket | 44.61 | 32.74 | 9.67 |
| search_handled_recent | 172.61 | 176.70 | 56.33 |
| search_text_recent | 205.55 | 210.84 | 72.47 |
| search_text_all（观察项） | 1380.46 | 1392.72 | 576.11 |

第二轮另用 `--diag-dir` 写出九份主语句诊断计划，`index.json` 中的 SHA-256 已逐份复核（9/9）。在 P95 请求中，耗时最长的单条 SQL 只占一部分。例如，近期文本搜索为 51.98 ms，请求总计为 210.84 ms；全部已处理第 2 页为 101.27 ms，请求总计为 165.72 ms。其余耗时分布在同一请求的其他语句和应用侧。本次没有拆分其中的比例。

**接受决定。** 2026-12-10 Peter 在会话中确认，为尽快上线接受上述 Windows 结果。仓库门槛、断言和 75/100 ms 阈值均未修改。原件按 Windows 字节保存，并由 `.gitattributes` 禁止换行转换。首轮独立包已与 `attempt-01/` 逐字节一致，未重复入库。

## 待办与负责人

- **编排者、CI 维护者**在 #267–#271 修复后重跑 full，回填各分片后续文件、全量汇总的五份回执核验、UI、卡 42 及对拍结果。#271 的 Windows 超时已在第四次 full 取证，P2-012 待取证。
- **CI 维护者**在下次 `certify` 运行时处理原四分片合同中的平台冲突。Ubuntu 第 3 片仍安排 Windows 专属 Electron 入口，该入口会因平台跳过而使分片失败。
- **42A 查询负责人**跟进 Windows 请求延迟：i7-1260P 上 6/8 个受控场景超出 75 ms，Peter 已接受，不阻塞上线。i3/i5 目标机尚未实测，预计不会更快。跟踪近期文本搜索的双计划。全年子串搜索单列，本机 `pg_jit_available()=false`，LLVM 环境与目标机器仍须分别取证。[#229](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/229)
- **42B Worker 维护者**更新 S5 采集器的锁语句标签与顺序后，方可重采同一 S5 夹具的 077/079 成对比较。42D 已附现行 SQL 的默认计划。[S5 采集入口](../../../../tests/helpers/skip-locked-claims-explain.mts)
- **#266 · r3 #2**　公共故障通知异常列表在 ADMIN 降为 HANDLER 且终检取消时返回 503，待恢复权限拒绝语义。[原记录](42b-timeouts.md#open)
- **#266 · r3 #3**　跟进计划回执查询中失去工单组权限时，待补回执对应的工单 READ。[原记录](42b-timeouts.md#open)
- **#266 · r3 #4**　接管目标目录探针取消后，待按原 Cookie 重验并区分暂态 503 与 401。[原记录](42b-timeouts.md#open)
- **#266 · r3 #6**　收件箱第二页读中断时，待保留无效游标应返回的 400。[原记录](42b-timeouts.md#open)
- **#266 · r4 #1**　派发器测试使用替身处理器，待覆盖真实注册的只读处理器及分类错误。[原记录](42b-timeouts.md#open)
- **看板负责人**处理多个处理组导致游标过长的问题，原例为 24 个额外组、2,351 字符游标，续页返回 414。[原记录](42b-timeouts.md#open)
- **Activity / T39 负责人**补齐事项活动、批量查看及续租中的同事编辑租约取消验证。[原记录](42b-timeouts.md#open)
- **PC 工作台负责人**跟踪当前范围变化后 403 的客户端恢复。[#219](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/219)
- **数据库维护者**处理 D10 迁移或共用结构检查在事务内读取 SQL 文件的等待。[D10 清单](42b-role-timeouts.md#d10-与后续归属)
- **投递与公共故障负责人**处理实时流锁内的迁移文件读取，保留等待后的目录与权限复核。[S1 调用点](42b-stream-lock-call-sites.md)
- **H5 媒体负责人**跟进 D10 的事务内存储删除及最终写授权等待第二条连接。[D10 清单](42b-role-timeouts.md#d10-与后续归属)
- **投递 Worker 负责人**保留外部投递结果未知时的对账与恢复。[S2b-5](42b-timeouts.md#open)
- **派单与数据库维护者**核销仍 OPEN、无人指派的 #258。#257 已覆盖非成员同组派单时先改名再撤成员的顺序。跨组顺序和「先撤成员再停用组」仍单独跟踪。[#258](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/258) · [#259](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/259) · [#260](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/260)
- **通知投影负责人**跟踪恢复通知站点 36 的 Ticket 状态竞争。S3b 保留原锁强度。[#256](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/256)
- **42B 锁序负责人**对照已合入的 S4 核销仍 OPEN 的 #240。#232、#233、#245 已关闭。四项 READ 复核和派发器测试缺口由 #266 跟踪。[#240](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/240) · [#245](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/245) · [#266](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/266)
- **42C / 数据库维护者**在来源群名变更频率、父键删改或热点 JOIN 改变时重评 29 条暂缓 FK。将来扩大删除或匿名化范围由 Peter 另立 ADR 决定。[FK 清单](42c-fk-index-list-post-076.md) · [留存决策](42c-retention-adr-draft.md)

**现场授权。** Peter 须对目标库、登录角色和窗口具名批准后，现场负责人方可下发或回退角色在指定库的超时（5 s / 3 s / 30 s）、应用角色的 `jit=off`，或应用／回退迁移 075–079。S2b-1 至 S2b-5 已合入。42D 仅在自有夹具执行操作，收尾时同前缀库和角色均为 0。[运维手册](../../../runbooks/human-workbench-runtime.md#postgresql-角色超时42b-s2a) · [JIT 角色设置](../../../../app/server/scripts/db-role-settings.mts)
