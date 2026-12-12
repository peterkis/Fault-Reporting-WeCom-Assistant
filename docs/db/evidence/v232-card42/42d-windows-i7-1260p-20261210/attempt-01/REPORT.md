# 42D Windows 复采报告（首轮，合成数据）

**SQL 对拍 2/2 通过。看板性能未通过。** 8 个受控场景中有 2 个 P95 ≤ 75 ms，1 个在 75 ms 与 100 ms 之间，5 个达到或超过 100 ms。九个场景均得到 P50 和 P95。仓库程序以退出码 1 结束，本轮没有生成正式性能摘要、九份独立执行计划或证据运行号。[SQL 对拍 TAP](42d-parity-windows.tap) · [性能原始输出](perf.log)

## 本机与被测版本

| 项目 | 实际记录 |
| --- | --- |
| 执行人、时间 | Codex。本轮于 2026-12-10 11:27:58 开始，11:49:03 完成数据库清理，均为北京时间。 |
| 硬件与机型偏差 | 经用户确认，使用 Intel Core i7-1260P，12 核 16 线程，内存约 15.7 GiB，D 盘为 NVMe。附件原定 Intel 第 9–12 代 i3/i5，以下结果的适用范围为这台 i7。 |
| 系统与工具 | Windows 11 专业版 x64，构建 26300。Node 24.18.0，npm 11.9.0，PowerShell 7.7.0，PostgreSQL 18.4。 |
| 工作卷与空间 | 实际任务目录在 D 盘，开跑前可用 11,046,739,968 字节（10.288 GiB），门槛为 10,737,418,240 字节。 |
| 被测源码 | HTTPS 克隆后分离检出 `e1437deaaa95416541b405a406052bfdcc924386`，构建输出绑定同一完整提交。 |
| Mac 对照 | 同一提交，macOS arm64、PostgreSQL 18.6。对照运行号为 `c1ba42da-4611-41ee-a9c6-fe6905117af3`。 |
| 隔离实例 | 仅监听 `127.0.0.1:55432`。已用进程路径、PID、监听及 SQL 回读确认本轮数据目录，实际采集实例 PID 为 32756，编码 UTF8，排序规则为 `Chinese (Simplified)_China.936`。 |
| 采样条件 | 接通电源，平衡电源计划。11:42:45 至 11:49:01 为整条性能命令的窗口，含其内置构建及制品校验。窗口前后系统最后输入计数相同，两次快照均未发现清单中的浏览器、IDE、同步或维护进程。Codex 及其 WebView2 宿主在运行。 |

[环境记录](env.json) · [静默观察原件](quiet-01.json) · [Mac 对照原件](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/907bdd44cd3d6280f2296079a7af70df6d6ec876/docs/db/evidence/v232-card42/42d-perf-e1437dea.bU2PZfKg/42a-perf-board.txt)

## 执行结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 安装、构建 | 两项退出码均为 0。构建记录 1,084 个编译 Node 文件语法检查通过。 | [依赖安装](npm-ci.log) · [构建](build.log) |
| 新旧 SQL 对拍 | 退出码 0，测试 2、通过 2、失败 0、取消 0、跳过 0、待办 0。覆盖看板、单卡、多页游标、关注、提醒、检索，以及已撤权页键排序。 | [TAP](42d-parity-windows.tap) |
| 性能采样 | `Warmup=3, Iterations=100, jit=off`，九个场景各计时 100 次。使用合成受理 56,000、工单 50,400、事件 302,235 条。日志输出 `Gated outcome: FAIL`。受控失败清单只列出 6 个 P95 超阈值。 | [性能日志](perf.log) |
| JIT | 计时连接核实 `jit=off`。日志列有 `ZERO JIT functions` 断言，受控失败清单无 JIT 错误。 | [性能日志](perf.log) |
| 正式证据 | `CHECK_EXIT=1`，首个缺件为 `42a-explain-pending.txt`。固定提交的程序在性能断言失败后退出，正式文件数为 0，也没有 Windows 发布运行号。日志保留了逐语句 EXPLAIN 耗时。 | [运行日志](run.log) · [发布逻辑](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/blob/e1437deaaa95416541b405a406052bfdcc924386/app/server/scripts/perf-board.mts#L497-L527) |

## 九个场景

单位为毫秒。末列依据 Windows P95 判定，全年文本搜索只作观察。

| 场景 | Windows P50 | Windows P95 | Mac P95 | 判定 |
| --- | ---: | ---: | ---: | --- |
| pending_p1 | 86.19 | 92.44 | 32.25 | 超过 75 |
| active_p1 | 64.29 | 69.93 | 23.01 | 通过 |
| handled_recent_p1 | 116.95 | 126.70 | 45.80 | 达到或超过 100 |
| handled_all_p1 | 149.88 | 160.07 | 59.81 | 达到或超过 100 |
| handled_all_p2 | 153.75 | 177.40 | 60.04 | 达到或超过 100 |
| item_ticket | 23.96 | 44.61 | 9.67 | 通过 |
| search_handled_recent | 163.01 | 172.61 | 56.33 | 达到或超过 100 |
| search_text_recent | 195.42 | 205.55 | 72.47 | 达到或超过 100 |
| search_text_all | 1343.59 | 1380.46 | 576.11 | 观察项 |

Windows 数据来自本轮 `perf.log`。其中的 `p2_015_perfboard_b934787c_5d9d_4a21_b55d_2b7b5602f3ff` 是合成数据库名。Mac 与 Windows 的机器、系统和 PG 小版本都有差异，本次测量无法单独归因。

## PowerShell 验证、启动修正与清理

- 已对附件中的 PowerShell 代码块和实际执行脚本分别做 PowerShell 7.7 语法解析，两者均为 0 个错误。在独立小样例中核实了 `Tee-Object -Append` 参数绑定、原生进程退出码 7 经过日志管道仍为 7，以及 npm 将预热次数、迭代次数和输出目录逐项传入最终 Node 进程。[验证回执](powershell-validation.json)
- 首次初始化成功，PostgreSQL 已开始监听，但 `pg_ctl` 退出后，PowerShell 的日志管道仍在等待。此时尚未开始任何 SQL 对拍或性能采样。核实 PID 24352 及目录后正常停库。改用独立隐藏启动进程读取退出码，在全新数据目录重新初始化。沿用已核验的同一份源码和依赖。记录中首次停机后找不到 PID 文件的错误发生在原启动脚本恢复执行时。[启动恢复记录](bootstrap-recovery.log) · [首次实例日志](bootstrap-01/pg18.log) · [首次执行状态](bootstrap-01/setup-state.json)
- 两个实例均已停止，两处本轮数据目录均已清除，复核时 55432 无监听。正式采样实例的停库退出码为 0。本报告记录一次实际性能采样。[实例日志](pg18.log) · [执行与清理日志](run.log)
- 交付版运行日志对 `initdb` 回显的两处 Windows 本机登录名作了脱敏。原始日志留在本机，测量数据与退出码保持原值。

本报告覆盖指定提交在本机的合成数据复采。
