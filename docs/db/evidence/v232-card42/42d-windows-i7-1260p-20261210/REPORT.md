# 42D Windows i7 性能复采报告

**两轮新旧 SQL 对拍均为 2/2 通过。看板性能两轮均未达标，且超限的是相同的 6 个受控场景。** 只有活动工单首页和单卡详情在两轮都达到 P95 ≤ 75 ms。近期文本搜索是最慢的受控场景，P95 分别为 **205.55 ms** 和 **210.84 ms**，同一提交的 Mac 对照为 **72.47 ms**。报告保留两轮测量结果以及第二轮九份主语句诊断执行计划。

## 机器、提交与采样条件

| 项目 | 实际记录 |
| --- | --- |
| 机器与偏差 | 经用户确认使用本机 Intel Core i7-1260P，12 核 16 线程，15.7 GiB 内存，D 盘 NVMe。附件原定为 Intel 第 9–12 代 i3/i5，本次结论适用于这台 i7。 |
| 平台 | Windows 11 专业版 x64，构建 26300。Node 24.18.0、npm 11.9.0、PowerShell 7.7.0、PostgreSQL 18.4。 |
| 时间与执行人 | Codex，2026-12-10，北京时间。首轮工作从 11:27:58 到 11:49:03。第二轮从 11:56:42 到 12:05:53。 |
| D 盘空间 | 首轮开始时为 10.288 GiB。首轮回收数据库后为 8.946 GiB，已暂停并告知用户。用户释放空间后，同意复跑。第二轮开跑时实测为 26.160 GiB。两次均按 10,737,418,240 字节核对门槛。 |
| 被测源码与依赖 | HTTPS 独立克隆，分离检出 `e1437deaaa95416541b405a406052bfdcc924386`。首轮按锁文件执行 `npm ci` 成功。第二轮核实同一提交且工作区无 Git 差异后复用依赖，重新执行构建、对拍和性能入口。 |
| 数据库 | 每轮单独初始化 PG18，实际采样实例 PID 分别为 32756 和 11908。核验数据目录和服务端身份后，只连接 `127.0.0.1:55432`，数据库编码 UTF8，排序规则为 `Chinese (Simplified)_China.936`。 |
| 数据与时钟 | 两轮均为 56,000 条合成受理、50,400 张合成工单和 302,235 条事件。每个场景预热 3 次、计时 100 次，在计时连接上核得 `jit=off`。 |
| 静默观察 | 两轮都接通电源，使用平衡电源计划。整条性能命令的窗口分别是 11:42:45–11:49:01 和 11:59:36–12:05:52，包含命令内置的构建、制品校验及采样后的执行计划采集。两个窗口各自前后的 Windows 最后输入计数相同。四次快照均未发现清单中的独立浏览器、IDE、同步和维护进程。执行期间 Codex 与其 WebView2 宿主在运行。 |

[首轮环境](attempt-01/env.json) · [第二轮环境](attempt-02/env.json) · [首轮静默记录](attempt-01/quiet-01.json) · [第二轮静默记录](attempt-02/quiet-02.json)

## 两轮验收

| 项目 | 首轮 | 第二轮 |
| --- | --- | --- |
| 构建 | 退出 0 | 退出 0 |
| SQL 对拍 | 通过 2，失败、取消、跳过、待办均为 0 | 通过 2，失败、取消、跳过、待办均为 0 |
| 8 个受控场景的 P95 | 2 个 ≤ 75 ms，1 个在 75 与 100 ms 之间，5 个 ≥ 100 ms | 2 个 ≤ 75 ms，1 个在 75 与 100 ms 之间，5 个 ≥ 100 ms |
| 性能程序 | `PERF_EXIT=1`，`Gated outcome: FAIL` | `PERF_EXIT=1`，`Gated outcome: FAIL` |
| 正式证据校验 | `CHECK_EXIT=1`，发布文件 0/10，无正式运行号 | `CHECK_EXIT=1`，发布文件 0/10，无正式运行号 |
| 执行计划 | 性能日志含逐语句 EXPLAIN 耗时 | 另存九个场景的主语句诊断计划，9/9 已核对原始字节和缓冲区、规划时间、执行时间字段 |

对拍覆盖看板列表、单卡、多页游标、关注、提醒、搜索和已撤权页键排序。性能失败清单在两轮都只列出 6 项延迟超限。两轮日志均显示 JIT 已关闭，第二轮九份主计划均未显示 JIT 段。[首轮 TAP](attempt-01/42d-parity-windows.tap) · [第二轮 TAP](attempt-02/42d-parity-windows.tap) · [首轮性能日志](attempt-01/perf.log) · [第二轮性能日志](attempt-02/perf.log)

## 九个场景的原始分位数

单位为毫秒。门槛应用于每轮的 8 个受控场景。全年文本搜索单列为观察项。

| 场景 | 首轮 P50 | 首轮 P95 | 第二轮 P50 | 第二轮 P95 | Mac P95 | 两轮判定 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| pending_p1 | 86.19 | 92.44 | 84.81 | 94.69 | 32.25 | 均超过 75 |
| active_p1 | 64.29 | 69.93 | 61.05 | 68.59 | 23.01 | 均通过 |
| handled_recent_p1 | 116.95 | 126.70 | 112.64 | 126.73 | 45.80 | 均 ≥ 100 |
| handled_all_p1 | 149.88 | 160.07 | 143.28 | 158.33 | 59.81 | 均 ≥ 100 |
| handled_all_p2 | 153.75 | 177.40 | 145.84 | 165.72 | 60.04 | 均 ≥ 100 |
| item_ticket | 23.96 | 44.61 | 22.95 | 32.74 | 9.67 | 均通过 |
| search_handled_recent | 163.01 | 172.61 | 157.40 | 176.70 | 56.33 | 均 ≥ 100 |
| search_text_recent | 195.42 | 205.55 | 190.13 | 210.84 | 72.47 | 均 ≥ 100 |
| search_text_all | 1343.59 | 1380.46 | 1329.34 | 1392.72 | 576.11 | 观察项 |

Mac 数据来自同一提交的 macOS arm64、PostgreSQL 18.6 运行 `c1ba42da-4611-41ee-a9c6-fe6905117af3`。随包副本与 GitHub 原件的 Git blob 均为 `6f2c99af24a8390e344d3d59a64b2fa323d221f3`。两平台同时存在硬件、操作系统和 PG 小版本差异，不能由这次对照单独归因。[随包 Mac 原件](mac-reference.txt) · [GitHub 原件](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/907bdd44cd3d6280f2296079a7af70df6d6ec876/docs/db/evidence/v232-card42/42d-perf-e1437dea.bU2PZfKg/42a-perf-board.txt)

## 正式证据与诊断计划

固定版本只有在受控断言和临时库清理都成功后，才发布带同一 `run_id` 的正式摘要与九份计划。两轮都因为 P95 超限退出，校验器报告缺少 `42a-explain-pending.txt`。两轮运行日志保留该错误与全部退出码。[发布逻辑](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/e1437deaaa95416541b405a406052bfdcc924386/app/server/scripts/perf-board.mts#L497-L527) · [首轮运行日志](attempt-01/run.log) · [第二轮运行日志](attempt-02/run.log)

第二轮增加固定版本已有的 `--diag-dir`。程序先完成九个场景的全部延迟采样，再执行 `EXPLAIN (ANALYZE, BUFFERS)` 并写出诊断文本。随包保留九份主语句原文。索引列出每份文件对应的场景、字节数、SHA-256 和 SQL 执行时间。SQL 执行时间与上表的完整请求 P95 分别记录。正式校验结果仍为 FAIL。[诊断文件索引](attempt-02/diagnostic-plans/index.json) · [近期文本搜索主计划](attempt-02/diagnostic-plans/search-text.txt) · [采样及诊断代码](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/e1437deaaa95416541b405a406052bfdcc924386/app/server/scripts/perf-board.mts#L429-L475)

## PowerShell 与清理

- 附件代码块和两份实际执行脚本在 PowerShell 7.7 下均为 0 个语法错误。另用独立样例验证了 npm 参数转发、日志管道后的原生非零退出码和 `Tee-Object -Append` 参数绑定。第二轮单独核验了含诊断路径的完整参数。随包保存两份执行稿的文本副本，SHA-256 与相应回执一致。[首轮验证](attempt-01/powershell-validation.json) · [第二轮验证](attempt-02/powershell-validation.json) · [首轮脚本](execution-scripts/attempt-01.ps1.txt) · [第二轮脚本](execution-scripts/attempt-02.ps1.txt)
- 首次准备时，PG 已成功启动，但原 PowerShell 输出管道未返回。核实实例归属后正常停库，改为单独等待 `pg_ctl` 的进程退出码，在全新目录重建实例。该次准备未进入 SQL 对拍和计时。整个任务共完成两次性能采样。[恢复记录](attempt-01/bootstrap-recovery.log) · [首次启动状态](attempt-01/bootstrap-01/setup-state.json)
- 三处自建实例目录均已清除，任务结束时 55432 无监听。交付日志仅对 `initdb` 输出的本机 Windows 登录名作了脱敏。含登录名的原件保留在本机、未入包。[首轮执行日志](attempt-01/run.log) · [第二轮执行日志](attempt-02/run.log)
- 自动审批拒绝了递归清理本轮独立克隆、npm 缓存和临时目录，返回 `blocked by policy`。已读回确认 `repo`、`npm-cache`、`temp` 仍保留在任务目录内，合计约 1.214 GiB（逻辑大小）。[清理复核记录](cleanup-verification.json)
- 首轮独立 ZIP 已保留，SHA-256 为 `cfbeacf49e14e1533cb1984b80a9ff2bf2995cdaf7611b55ee9862ac6be40c7b`。本包 `attempt-01/` 的 13 份文件已与首轮 ZIP 逐文件按字节比对。[首轮独立报告](attempt-01/REPORT.md)
