# 卡 42 · 数据库与查询验收

**主线基线。** [2026-12-12 的正式 full](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48959256979) 在 `7c83cd88` 通过了 825 个入口、4,506 个用例。这个结果早于 [ADR-0065](../../../../adr/0065_scoped_communication_receipt_rollback_repair.md) 的增量校验。下文分别记录数据库实测、主线全量和该校验的验证对象。

**MVP 例外。** Windows 11 参考机两轮都有 5 项超过原卡 100 ms 上限，Peter 于 2026-12-10 接受本次延迟。原始判定保留 FAIL，脚本门槛不变。实际目标 i3/i5 仍缺实测。页面响应、候选认证和现场授权分别验收。

## 2026-12-13 合并后正式验收

[正式 full](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288)在 main [`9773df19`](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/commit/9773df19f36cdda6aa6bba3e0f570d105db6836f) 的第二次尝试中完成。**825 个入口、4,543/4,543 个用例通过**，失败、跳过、取消和待办均为 0。基线 `7c83cd88` 的 4,506 个用例增加到 4,543 个，增量来自 ARCH-006（9 → 46）。[归集作业](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150817671576)逐文件核验了五份回执。[验收摘要](42d-full-49024567288.json)保留 Git 提交、源码树、清单、制品摘要、逐片计数、关键 TAP 和上次未执行的文件。

| 执行环境 | 文件 | 通过用例 |
| --- | ---: | ---: |
| [Linux 第 1 片](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949318) | 206 | 1,122 |
| [Linux 第 2 片](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150806459158) | 206 | 1,489 |
| [Linux 第 3 片](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949356) | 205 | 890 |
| [Linux 第 4 片](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949374) | 205 | 991 |
| [Windows 原生](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949056) | 3 | 51 |

[首次运行的第 2 片](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949437)在 T29 工单交接恢复测试等待预期的 401 响应时超时，前 163 个文件通过，后 42 个未执行。本机在同一提交、独立 PG18 和 Chrome 下按原路由连续 5 轮通过 15/15。此次未定位到确定根因。只重跑失败作业及汇总，代码、断言和时限不变。第 2 片完整复跑 206 个文件，T29 为 3/3，后 42 个文件均已执行。其他四片沿用同一提交的首次成功回执。

卡 42 的 18 个文件（608 个用例）、36A～39C 的 18 个 UI 文件（277 个用例，38 延后）、#267 的 4 个文件和 #270 的 20 个文件均在通过清单内。SQL 对拍与 P2-012 客户端检查均为 2/2。[Ubuntu](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949345) 和 [Windows](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/49024567288/job/150793949269) 工具检查均通过。ADR-0064 返回 `STRUCTURE_VALID_NOT_READY`，`live_authorized=false`。本次验收没有执行严格 certify 或现场操作。

### 合并后的两次失败与修正

[PR #290](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/290) 将 42D 证据与 ADR-0065 校验合入 `9932520e`。该提交的 full 第 4 片两次都在通过 191 个文件后停在 `workbench-detail-media.browser.test.mts`。[首次](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48997097257/job/150704791941) 等待附件图像及转换提示超时，[重跑](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48997097257/job/150720317661) 等待存储提示超时。两次各有 13 个后续文件未运行。

[PR #291](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/291) 只修正该浏览器测试。本机降速复现中，指针未命中附件标签，面板保持隐藏。另观察到头像请求返回 204 时界面可能尚未显示回退文字。现在先确认工单文档，再通过既有交互辅助打开附件面板，并在头像回退可见后核对文字。保留原业务断言和等待上限。隔离 PG18 与 Chrome 下原路由连续 10/10、四倍 CPU 降速单文件 8/8 通过。新 full 在第 4 片重新执行了全部 205 个文件，含原失败入口及后 13 个文件。

## 42D 交付清单

| 项目 | 结果与原始证据 |
| --- | --- |
| 1　迁移 | [075、076 命令原文](42d-migrations.txt)覆盖首装、重复、回退、重装及到 079 的复核。[075 回填](42a-migration-075.log)与 [076、077 验证](42c-pg18-execution.md)保留原采集上下文。078 为实时流尾索引，079 为领取索引。 |
| 2　新旧 SQL 对拍 | 旧实现来自 `5bc972fb`。看板、单卡、分页游标、关注、提醒和搜索的[比较规则](42a-parity.md)包含动态令牌的比较边界。[Mac 2/2](42d-perf-e1437dea.bU2PZfKg/42d-parity.tap)、[Windows 第一轮 2/2](42d-windows-i7-1260p-20261210/attempt-01/42d-parity-windows.tap)、[第二轮 2/2](42d-windows-i7-1260p-20261210/attempt-02/42d-parity-windows.tap)。主线正式 full 的第 1 片也通过 2/2。 |
| 3　P50、P95 | [Mac 受控测量及逐语句耗时](42d-perf-e1437dea.bU2PZfKg/42a-perf-board.txt)、[Windows 两轮报告](42d-windows-i7-1260p-20261210/REPORT.md)、[Windows 初始手册（历史原件）](42d-windows-perf-runbook.md)与[早期双计划对照](42a-perf-ab-two-plans.md)。 |
| 4　执行计划 | PG18 的 `EXPLAIN (ANALYZE, BUFFERS)` 原文覆盖[九条主查询](42d-board-explain.txt)、[流尾](42b-stream-tail-explain.txt)、[领取路径变更](42d-claims-explain.txt)和 [Windows 诊断索引](42d-windows-i7-1260p-20261210/attempt-02/diagnostic-plans/index.json)。S5 [077 原计划](42b-claims-077.txt)、[079 默认计划](42b-claims-079.txt)、[索引可用性](42b-claims-079-plan-shape.txt)均保留。 |
| 5　实时锁 | [计时原文](42d-lock-hold.txt)从取得流锁后到提交确认后计时。20 个写者，P50 2.652 ms、P95 3.141 ms、最大 4.998 ms，低于 50 ms。事件 ID 1～20，互异且连续。该数字只覆盖这组写入。 |
| 6　锁与外键 | [共享锁核对表](42b-for-share.md)保留授权依赖可变列的锁，16 个首版站点逐项复核。[索引前](42c-fk-index-list.md)和[索引后](42c-fk-index-list-post-076.md)共 208 个外键，完整支撑从 104 增至 179，74 个物理索引覆盖 75 个外键，其余 29 个有暂缓理由。 |
| 7　留存 | [草案入口](42c-retention-adr-draft.md)已由 [ADR-0060](../../../../adr/0060_data_retention_and_cleanup_policy.md) 定案。11 张表按到期键分批只读扫描，每批至多 1,000 行，[干跑结果](42d-migrations.txt)为 `write_performed=false`。生产业务行永久保留，H5 媒体文件沿用既有到期策略。 |

## 实现与原卡的对应关系

- **42A**　[查询改写及写入路径](42a-README.md)覆盖 075 的终态时间对、状态变更与恢复、先选键再补全、整秒时间戳和 UUID 游标、查询时钟与 JIT。每页一次主投影，等待后的权限和保留期终检独立取时。保留[旧版性能原件](42a-perf-board.txt)。
- **42B**　[锁调用点](42b-stream-lock-call-sites.md)和[现行锁序](42b-lock-order.md)分开阅读。按 [ADR-0062](../../../../adr/0062_global_lock_order.md)，需要流锁的组合命令先取流锁，再锁父行、处理回执，最后追加实时事件，避免反向抢锁。死锁整笔回滚。保留[流尾证据](42b-README.md)和 [11 条领取语句逐项判定](42b-skip-locked-claims.md)。有外部调用的领取先提交，纯数据库操作按原子性要求保留短事务。旧 S5 记录后，S4 调整了来源受理预锁、受理领取和会话绑定，对应五条 SQL 已另采集。
- **42B 超时**　[角色配置](42b-role-timeouts.md)依次关联[错误分类](42b-s2b-1-classifier.md)、[回执与回滚](42b-s2b-2-receipt-writers.md)、[资料补全与授权复核](42b-s2b-3-enrichment-read.md)、[客户端重试](42b-s2b-4-client-retry.md)和[汇总核对](42b-timeouts.md)。暂态故障按可重试 503 处理，提交确认未知时凭原 UUID 核对。
- **42C**　076 补外键索引。077 覆盖留存索引、[上海本地时间函数内联](42c-local-now.md)及[实时过期索引去重](42c-realtime-expiry-index.md)，保留物理时钟 VOLATILE 和 epoch 过期判定。

## 性能边界

`e1437deaaa95416541b405a406052bfdcc924386` 上以既有夹具生成 50,400 张工单、56,000 条受理、302,235 条事件（合成）。连接回读 `jit=off`，每个场景预热 3 次，计时 100 次。下表为完整服务请求的 P95，单位毫秒。单条 SQL 的执行时间见上表计划。

| 场景 | Mac PG 18.6 | Windows PG 18.4 第一轮 | 第二轮 |
| --- | ---: | ---: | ---: |
| 待处理首页 | 32.25 | 92.44 | 94.69 |
| 处理中首页 | 23.01 | 69.93 | 68.59 |
| 近期已处理首页 | 45.80 | 126.70 | 126.73 |
| 全部已处理首页 | 59.81 | 160.07 | 158.33 |
| 全部已处理第 2 页 | 60.04 | 177.40 | 165.72 |
| 单卡 | 9.67 | 44.61 | 32.74 |
| 近期已处理搜索 | 56.33 | 172.61 | 176.70 |
| 近期文本搜索 | 72.47 | 205.55 | 210.84 |
| 全年文本搜索（观察项） | 576.11 | 1,380.46 | 1,392.72 |

Mac 的 8 个受控场景均达到脚本的 P95 ≤ 75 ms 要求，最高一项 P50 为 70.80 ms。Homebrew 实例不提供 LLVM JIT。Windows 11 i7-1260P 两轮均有 2/8 达到脚本要求、3/8 达到原卡 P95 < 100 ms 要求。全年子串查询仍有 56,000 次 Aggregate 循环。Windows 的九份诊断计划不能替代失败时未发布的正式性能包。

**适用性复核。** 对比 `e1437dea..7c83cd88`，迁移、压测入口、看板与单卡、搜索、关注、提醒、流尾、领取与会话绑定的被测 SQL 未变。后续 Worker 允许同一事务复用刚创建的工单，时间线投影调整了检查点与事实排序。两者不参与上表读取计时或流锁基准。保留原采样提交，主线回归另列。若将来变更上述 SQL、索引、计时方法或目标配置，使用自有 PG18 重新采集相关场景。

**Windows 复采注意事项。** 初始手册仅用于追溯，不可直接执行。首次启动时 PowerShell 管道未返回。实际复采使用独立进程等待 `pg_ctl` 退出，见[当次执行与恢复记录](42d-windows-i7-1260p-20261210/REPORT.md#powershell-与清理)。复采必须新建隔离目录和实例。先核对端口、PID、数据目录和本次创建记录，匹配后才能停用自有实例，确认已停止才能清理。不得根据路径存在就停库或删除。

## 变更前的主线全量与历史失败

[汇总任务](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48959256979/job/150595953551)报告 `CURRENT_CI_SHARDS_COMPLETE`。四个 Linux 分片分别运行 206、206、205、205 个文件，Windows 原生运行 3 个文件共 51 个用例。两端结构工具均通过。五份回执按 [ADR-0064 的显式清单](../../../../plans/yxx-current-readiness-acceptance.v3.json)合并后共 825 项，各出现一次。失败、跳过、取消和待办均为 0。另 1 项为历史义务。

[采集摘要](42d-full-48959256979.json)记录提交、树、作业、制品 SHA-256、汇总日志原值及抽核的 TAP。CI [归集器](../../../../tools/ts-migration/verify-current-shards.mts)逐个核验文件、日志、平台和计数。本地核对五份构建清单及制品目录，抽核关键 TAP。卡 42 的 18 个入口（A 3、B 13、C 2）、36A～39C 的 18 个 UI 入口（38 延后）、另 2 个 card37a 集成入口都在其中。

| 历史运行 | 当时结果 |
| --- | --- |
| [48245572358](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48245572358) | 原验收清单与路由不一致，分片未进入测试。[旧选择清单](42d-full-selection.txt)保留当时的 824 项统计。[42C 历史对照](42c-suite-vs-main.md)保留 306 PASS、43 FAIL。 |
| [48295589201](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48295589201) | 分片分别停在 P2-012、ARCH-006、P1-008、ARCH-005，Windows 初始化失败，就绪范围失配。 |
| [48425425641](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48425425641) | Windows 桌面通过，Linux 分片、Windows 批处理超时和就绪范围仍有失败。 |
| [48474762494](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48474762494) | 旧分支 Windows 通过，四片仍在既有失败处停止。P2-012 未到达，汇总未验五份回执。 |
| [48725312740](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/48725312740) | v3 生效后，构建和浏览器时序等问题继续暴露，由 [#283](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/283) 跟踪。 |

[原 #272 记录](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/b352df9c0a2510f44fd8b2a9de20b3592495c77f/docs/db/evidence/v232-card42/README.md)保留当时的分片停止位置和未运行项。后续通过的记录分别见[关闭策略](../card267/README.md)、[就绪范围](../card268/README.md)、[浏览器分诊](../card270/triage.md)及 [#284](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/284) 至 [#289](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/289)。其中 #269 的历史映射和 H5 断开竞态分别由 #281、#284 处理，#271 的项目编译器在第 4 片通过 2/2，Windows 仍使用 360 秒预算。

## 42D 增量验证

本地验证时间为 2026-12-12。对象是 `7c83cd88` 上的未提交增量，Node 24.18.0、macOS、独立 PostgreSQL 18.6 和本机 Chrome，全部数据由测试夹具生成（合成）。构建输入 SHA-256 为 `58e881798d76470eb816a28d3f13356d9865371394bfcda75cfa6661ffcee537`，制品 manifest SHA-256 为 `6521da6c6319c1008b2d2c20dfdf4a7ad6c0b8aa2b5ad581a9f7d9328ca52f93`。本节只记录本机验证，合并后的结果见上文。

| 经 `runSelection` 路由的范围 | 文件 | 通过用例 |
| --- | ---: | ---: |
| ARCH-006（含 v1 与 v2 独立拒绝） | 1 | 46 |
| YXX current、SS009 治理与证据历史 | 7 | 66 |
| 通信核心及 P2-012 客户端 | 3 | 28 |
| 075、076、077、079 迁移 | 4 | 15 |
| 卡 42 数据库与客户端（含 078 流尾） | 17 | 602 |
| 卡 42B 客户端重试浏览器用例 | 1 | 6 |
| 合计 | 33 | 763 |

六组均无失败、取消、跳过、待办或未执行入口。前后数据库和角色清单一致，测试实例已停止。`migration:build` 对 1,088 个 MJS 逐文件检查语法。严格类型、负向类型、制品、文档和 Mac 原性能包均验证通过。无参就绪结果仍为 `STRUCTURE_VALID_NOT_READY`，未连接数据库或 Provider。

按本次差异计算的普通 PR 选择范围有 84 个文件，其中 14 个已在上表内。其余 70 个入口在同一制品上另跑。初次传入 Homebrew 的 FFmpeg 和 FFprobe 符号链接，两个 H5 媒体入口被既有路径检查拒绝。改用同一安装的真实可执行文件，复测 15/15 通过，未修改业务代码和断言。取每个入口的最后一次结果，PR 范围 1,108/1,108，两批去重共 103 个入口、1,239/1,239，均无跳过。另有 6 个工具文件在 CRLF 检出下通过 154/154。这里记录本机分批结果，GitHub PR 与合并后 full 各自记录运行身份。

初次 CRLF 检出时，嵌套副本沿用本机 LF 配置，旧 Evidence 字节比对失败（45/46）。使用与 CI 相同的检出配置覆盖临时主副本和嵌套副本后，LF、CRLF 均为 46/46。两次均核对 Windows 36 个原件及两份 gold。未修改历史输入。Windows 目录联接测试分支仅静态复审，本机未运行 Windows。

独立审查后补齐了完整 CLI 退出码断言、Windows 目录联接处理、SQLSTATE 适用范围与历史手册提示，增量复审通过。使用 [#272](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/272) 的 58 份证据及说明原件，逐一核对 Git 模式与 blob。保留主线 v3 验收清单、Windows 真实执行及现行超时预算。

## 发布边界和跟踪

- 按[运行手册](../../../runbooks/human-workbench-runtime.md)验证 075～079、JIT、角色超时和连接池。任何真实库下发或回退均需对数据库、角色和窗口的单独具名批准。没有真实发送或部署授权。
- [#229](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/229) 跟踪近期搜索计划波动。目标机性能、全年搜索、S5 重采脚本的锁标签更新分别留给查询及 Worker 维护者。
- [#266](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/266) 继续跟踪四条读路径和派发器覆盖。多组长游标、编辑租约取消、事务内文件读取、媒体等待、未知投递结果见[读取遗留项](42b-timeouts.md#open)与[维护连接清单](42b-role-timeouts.md)。
- #240、#258 结合 S4 和 S3b 的实际覆盖单独核销。#256、#259、#260 保留并发风险跟踪，维护人员遵守手册中的独立事务约束。#219、#279 和 [#280](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/280) 涉及其余权限漂移入口，悬停搜索优先。
- full 汇总中的 `readiness=false` 保持不变。严格认证的退役场景见 [#282](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/282)，certify 四片平台分配另行复核。P2-G2-LIVE 和 P2-008 保持停止。
