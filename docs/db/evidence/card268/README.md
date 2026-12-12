# 卡 268　YXX current-readiness v3 本地记录

第 1 轮原始记录，2026-12-11，macOS arm64，Node 24.18.0，PostgreSQL 18.6。基线为 `72800381b3ca7d38f1ca6c1747ddbb416f831ec8`，树为 `28328814f58e985c3874a41ab985e0c77f8be6ff`。验证对象是该基线上的未提交工作区。决策状态为 Proposed。[ADR-0064](../../../../adr/0064_yxx_current_readiness_scope_v3.md)

| 核对项 | 实测 |
| --- | --- |
| 无参 readiness | `STRUCTURE_VALID_NOT_READY`，`ADR-0064`，数据库连接 0，Provider 调用 0，监听器关闭，`live_authorized=false`，`parent_gate_advanced=false` |
| 回归 | 路由执行 9 个入口，65/65 通过，失败、取消、跳过、TODO、未执行入口均为 0 |
| 前身 | ADR-0027 的 22 文件和 ADR-0045 的 49 文件分别通过本版诊断测试及实库回放 |
| 最终迁移 | 自有 PG18 空库（合成），62 个 SQL、14 个早期 SQL、48 条标记。每个标记的校验和、epoch 和上海本地时间在回放前后一致 |
| 业务行与清理 | `pilot_ticket.ticket=0`，`intake.service_intake=0`。清理回执中的自有数据库、数据库后端、夹具池和清理观察池剩余数均为 0 |
| 当前义务 | 注册表 826 项。825 项当前义务分成 207、206、206、206 四片，1 项沿用固定历史执行对象 |

源候选指纹为 `0d3e42d507291a9d3db0015167dd6cd8271c7795df9922d4d02cdb0875a318f5`。最终编译制品 manifest 的 SHA-256 为 `5f426e1e761011809c4f681258c9baa5b6de05dc8075353216f83844b258fcd1`。原始迁移 TAP 的 SHA-256 为 `38b0a7143c7a1b459b005fa5943bd601eb74a8546501ee154d505f6d8613fdcc`。TAP 含 `CURRENT_PREDECESSOR_CATALOG`、`CURRENT_SCOPE_CATALOG` 及 `SS009_RECEIPT`，逐文件 SHA、实际时间对、业务计数与清理均可从原件读取。[迁移 TAP](pg18-replay.tap)

TAP 归档摘要按 Git blob 原始字节复核。在包含该 TAP 的提交上，从仓库根运行下面的命令。CRLF checkout 的工作文件使用不同的换行字节，直接对工作文件计算会得到不同的 SHA-256。

```sh
git cat-file blob HEAD:docs/db/evidence/card268/pg18-replay.tap | shasum -a 256
```

从仓库根执行 scope 生成脚本可复现 scope 和验收清单。`$PILOT_DATABASE_URL` 指向隔离 PG18 18.6 的 postgres 维护库。生成脚本从已有构建调用夹具，新建独占空库、按规定顺序应用迁移并读取两个 PG catalog。两次生成得到相同字节。[生成命令、输出和迁移来源](generation.txt)

本轮只在 macOS 运行本地检查。Ubuntu、Windows structure-tooling、独立审查和 Peter 接受 ADR 待编排。原有证据指针及现场 Gate 保持原状态。

第 3 轮将 v3 回放校验与生成器对齐，SQL 与 catalog JSON 均保留 UTF-8 BOM、仅将 CRLF 归一为 LF，单独给 001 SQL 或 catalog JSON 添加 BOM 均触发 `CURRENT_MIGRATION_CATALOG_INVALID`。

## 编排者复核（2026-12-11，macOS arm64，第 3 轮之后）

开发三轮，每轮都是全新的 codex 会话；另外三轮独立的只读 codex 审查：第 1 轮不通过（9 条），第 2 轮不通过（1 条 BOM），第 3 轮通过。全部改动未提交。

| 命令（按 `structure-tooling` 的顺序，外加路由与分片） | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run migration:build` | 0 | |
| `node .build/tools/gate.mjs types` | 0 | |
| 6 个工具测试文件，即 `tooling`、`design-system`、`hosts`、`batches`、`acceptance`、`publication` | 1 | 95 个通过，11 个失败。同一命令在 main 72800381 的干净快照上为 49 个通过，19 个失败。这 11 个全部是 main 已有失败的子集：npm 包装器、T04-03/04 计数、路由报告与截图归档、T02 根目录，均与 scope 无关。本卡让 acceptance CLI、current full runner、shard plan/execution/collection、G2 preflight、runtime identity、T01 owned clone 变绿 |
| `t02-expiry`（`retired T02 replay`） | 0 | |
| `check-g2.mjs` | 0 | |
| `browser-smoke.mjs` | 1 | `P2_006_BROWSER_DISCONNECTED`，main 快照上的失败完全相同，属于 macOS 环境问题 |
| `npm run migration:verify-artifact` | 0 | |
| 无参 `yxx-self-service-readiness.mjs` | 0 | `STRUCTURE_VALID_NOT_READY`，ADR-0064，`live_authorized=false` |
| `run-tests.mjs --current-plan --shards 4` | 0 | 4 片，825 条义务，825 条唯一，每条恰好分到一次 |
| 9 入口路由 `runSelection`，隔离 PG18 | 0 | 71/71，0 skip |
| `npm run docs:agents:check`、`git diff --check` | 0 / 0 | |
| `git diff --stat origin/main -- 'plans/yxx-current-readiness-*.json' contracts/yxx_current_migration_catalog.v2.json evidence/` | 0 | 输出为空；`git status` 只显示两个新增的 v3 文件（`??`） |

Ubuntu 和 Windows 尚未取证，留给 PR 的 Windows 路由或下一次 full。

## 决策状态更新

第 3 轮独立审查通过后，编排会话按 Peter 事先同意（2026-12-11），把 ADR-0064 改为 Accepted。上文第 1 轮记录中的“决策状态为 Proposed”保留原样，作为当时的状态。

## 2026-12-12 主线补充验证

[正式 full 的五份回执](../v232-card42/README.md)对应 `7c83cd88`。[#281](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/281) 合并后，Ubuntu、Windows 两项 structure-tooling 均通过，无参检查为 `STRUCTURE_VALID_NOT_READY`、ADR-0064，`live_authorized=false`。当前清单的 825 个入口由四个 Linux 分片和一个 Windows 分片实际执行。历史映射拒绝用例保持有效，严格认证仍需 [#282](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/282) 的后继证据。
