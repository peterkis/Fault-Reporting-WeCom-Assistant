# ADR-0064　固定 YXX 当前就绪检查的第三版范围

Status: Accepted（2026-12-11，决策人 Peter）

## 背景与决定

2026-12-11，Peter 为卡 268 确定了四项边界。

1. v3 固定 main 提交 `72800381b3ca7d38f1ca6c1747ddbb416f831ec8`，树 `28328814f58e985c3874a41ab985e0c77f8be6ff`。从该 Git 树生成路径、mode、blob 和 UTF-8/LF SHA-256。当前检查同时核对完整历史、祖先、索引、工作文件以及迁移目录的精确集合。
2. SS009 保留 T02 提交 `7eefaa99591bfaa2e787701efd315ff701c51f35` 的 `.gitignore` blob `aa57596e5110d368ed27f59bf698f5433670544b`。v3 在 scope 的 `files` 中、六个状态文件之后追加当前 `.gitignore`，blob 为 `861ab26f11665993eb7f62adfc10d7892ed184db`。治理测试独立核对当前工作文件和索引，并逐行验证 T02 规则仍按原顺序出现。该差异新增了 42A 的单份迁移日志例外及本地 `/.local/` 排除规则。
3. 自 080 起，新增迁移的卡同时交付下一版 scope（v4 起），审定精确文件、依赖顺序、catalog、回放与义务集合。现有合同继续以原路径和原字节供诊断。
4. 0063 已用于工作台查询权限。本决策编号为 0064，Peter 已于 2026-12-11 将其改为 Accepted。结构验证、候选认证与具名现场授权各有独立证据。

## 从 49 个 SQL 到 62 个 SQL

ADR-0045 的 base 为 `d3b7fda4f2cfb4291f550a9ed0952812dcf9a18f`，树为 `0f9c36124459cf681902c39c1002636d9e5f17a9`。两个 base 间只有下表 13 个新增 SQL，在 `database/migrations/` 下。050–066 段原有的 050、051、052、053、054、055、057、058、060、061、062、063、064、065、066 已计入 49 个文件。49 个原件的 mode 和 blob 都相同。引入提交取自每个路径的 `git log --diff-filter=A --format='%h %s' -- <path>`。早期未单列编号的工作以其原任务、ADR 和合入 PR 标识。

| 新增文件 | 所属工作 | 引入提交 |
| --- | --- | --- |
| `067_ticket_reporter_profiles.sql` | PC 工作台 Electron 首版，报修人资料生命周期，ADR-0048，PR #123 | `3da6a783` |
| `068_workbench_actor_avatar_cache.sql` | PC 详情与员工头像缓存，ADR-0049，PR #123 | `c38f746b` |
| `069_h5_media_conversion_diagnostics.sql` | 同次后台媒体压缩诊断，ADR-0049，PR #123 | `c38f746b` |
| `070_workbench_media_video_thumbnails.sql` | 员工媒体读取与服务端预览，ADR-0050，PR #123 | `bc8e2615` |
| `071_unified_service_closure.sql` | 卡 27C-A，统一关闭、通知与恢复，ADR-0056 | `344aac7a` |
| `072_ticket_completion_dismissal.sql` | 卡 32C-D，完成与关闭的状态拆分，ADR-0058 | `4146d73f` |
| `073_notification_vocabulary.sql` | 卡 32D-L，通知词汇 | `fc85474b` |
| `074_system_closure_restore.sql` | 系统关闭后的报修人补充恢复，ADR-0056 的 11 月 11 日补充，PR #183 | `9c1e83dc` |
| `075_ticket_terminal_at.sql` | 卡 42A，看板终态时间回填 | `44f3eda6` |
| `076_fk_indexes.sql` | 卡 42C-1，外键支撑索引 | `abdfe0c6` |
| `077_retention_and_time_contract.sql` | 卡 42C-2 至 42C-4，留存扫描与时间合同 | `abdfe0c6` |
| `078_realtime_stream_tail.sql` | 卡 42B-S1，实时流尾索引 | `49861856` |
| `079_skip_locked_claims.sql` | 卡 42B-S5，Worker 领取任务的部分索引 | `74e653a1` |

## 受保护状态与默认能力

| 路径 | v2 base 到 v3 base 的核对 |
| --- | --- |
| `MANIFEST.json` | 同一 blob `4ad97ec8`。清单记录的版本和阶段没有新授权。 |
| `plans/current_phase.json` | 同一 blob `6d07f874`。最后完成任务为 P2-012，最后完成 Gate 为 P2-G1。 |
| `plans/master_backlog.json` | 同一 blob `cc286b30`。P2-G2 的任务与授权记录沿用原值。 |
| `plans/parallel_workstreams.json` | 同一 blob `13b490d6`。各 Lane 的授权任务集合相同。 |
| `tasks/master_backlog.json` | 同一 blob `54318cc5`。任务侧仍引用计划侧主积压表。 |
| `project_summary.json` | 同一 blob `827b9e97`。P2-G2-LIVE 仍为 `next_task_authorized=false`。 |
| `config_examples/yxx-limited-write-authorization.example.json` | 同一 blob `4751902a`。模板为 `NOT_AUTHORIZED`，具名批准、数据库身份、窗口和配额为空，所有 permissions 为 false。 |
| `.env.example` | `e8abc3d1` → `c442db9f`。五行增量包含下述两项赋值和三行说明，原赋值均保留。 |

- `YIXIAOXIU_H5_PERFORMANCE_ENABLED=false`。说明对应 066 和 ADR-0036 的页面聚合读、图片预览和 Range。默认关闭。
- `YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED=false`。说明对应原件保存后由 Worker 压缩，以及 069 的诊断字段。默认关闭。
- `YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT` 仅在注释中说明可选的上一代已验证 H5 资源绝对目录。模板没有赋值，默认未配置。H5 总开关、进度开关仍为 false，配置读取器在总开关未开时拒绝显式上一代目录和已开启的子能力。

## 迁移证明

在自有隔离 PG18 的空库通过各迁移器首次应用。保留 22 文件时的 032、033/034 原始 catalog 正例以及 49 文件时的 `CURRENT_V2_49` 正例。047 先于 044，055 和 058 先于 054。先安装 048，再安装 049，并调用原入口实际安装 057。045/051、041/052、064/065/066 仍由各自的多文件入口处理。

067 核验目标库并创建报修人资料。068 依赖 031，069 依赖 065，070 依赖 066。071 安装关闭记录，072 前向替换完成与关闭词汇，073 对齐通知，074 要求 071 和 073 后再安装系统恢复约束。075 在这些事实表和状态词汇就位后回填终态本地时间与 epoch。076 在外键两端的表就位后建索引。077 安装留存索引、核对并替换时间函数和旧到期索引。078 核验 022 时间合同和实时事件对象后建立流尾索引。此次按 075、076、077、078、079 回放，079 自身强制要求 076 和 077 的回执，078 自身核对 022。079 为 SKIP LOCKED 领取查询创建索引，测试期间不启动 Worker。

`CURRENT_V3_62` 供离线回放显式选择。回放核对 62 个文件和 48 条带原始字节校验和的标记、epoch/上海本地时间对及版本化的 PG catalog。重新调用现有入口，核对全部标记的校验和和实际时间均相同，并查询 Ticket、Intake 行数。070 把 066 的缩略图类型从 IMAGE 扩展到 IMAGE/VIDEO，完整 v3 回放检查其精确约束和部分索引谓词。原 066 入口保留 IMAGE 定义。未知 profile、部分安装和漂移均拒绝。应用、有限写与现场入口继续使用各自既有默认值。

## 验收与回退

[v3 scope](../plans/yxx-current-readiness-scope.v3.json)、[v3 验收清单](../plans/yxx-current-readiness-acceptance.v3.json)、[PG18 catalog](../contracts/yxx_current_migration_catalog.v3.json) 进入受控输入。注册表在此基线上共有 826 项，825 项逐条登记为当前义务，原 SS008 历史义务单列并绑定 SS009 原始对象与严格命令。后续新增义务须显式登记。候选绑定检查当前合同、精确输入、源树和执行证据，前身的完整性读取只供诊断。历史 FAIL、SKIP、NOT_RUN 继续保留。

无参 CLI 成功返回 `STRUCTURE_VALID_NOT_READY`。严格认证仍依赖冻结候选、完整回归、独立审查、清理和追加式发布。P2-G2-LIVE、P2-008 维持停止，`live_authorized`、`parent_gate_advanced` 为 false。实施回退以本卡新增输入、读取器装配和测试为一组。合并后走单独回退变更，保存已有证据和既有数据库状态。[ADR-0045](0045_versioned_current_readiness_scope.md) [ADR-0027](0027_yxx_current_readiness.md)
