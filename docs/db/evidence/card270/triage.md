# 卡 270-0 分诊：19 个浏览器套件与 `wbint-t17-manual-authority`

> Issue：peterkis/Fault-Reporting-WeCom-Assistant#270。本文件只记录观测结果，不含修复。
> 类别以本次实测为准；凡涉及超时的结论，在 GitHub 托管跑机或 Windows 复核前都只是 macOS 代理结论。

## 1. 对象与环境

| 项 | 值 |
| --- | --- |
| 被测提交 | GitHub `main` `e1437deaaa95416541b405a406052bfdcc924386`（2026-12-10 取，开卡时与 origin/main 一致） |
| 快照 | 全新 detached worktree，`npm ci` 后 `npm run migration:build` 一次；`input_hash` `aa4cfc4e01ffcc5e2dd753881c68e73aa43d2c6b532a69fba44135b7541634db`，typed 1084，outputs 3279 |
| 运行方式 | `.build/tools/run-tests.mjs` 的 `runSelection`，每个套件单独一次调用（失败后继续下一个），条目取自快照自身的 `test-routing`，两轮顺序相同 |
| 计划 | 20 个套件 × 2 轮 = 40 次；计划文件 sha256 `5b00483aec3576b144541d671290bced131a63446c3b31b177d0db64804fe25c` |
| 环境 | macOS（Apple Silicon，代理环境），Node v24.18.0，PostgreSQL 18.6 loopback，`TS_MIGRATION_TEST_DB_ISOLATED=1`（`p2_015_*` 隔离库，合成数据），系统 Google Chrome |
| 时间 | 2026-12-10 06:15:52Z – 06:34:17Z |
| 资源 | 运行结束后无残留 Chrome 进程，无本次新建的数据库残留 |
| 原件 | 每次运行的 TAP：[`triage-tap/`](triage-tap/)（`r1-*`、`r2-*`）；逐次摘要：[`triage-extract.jsonl`](triage-extract.jsonl) |

**GitHub 托管跑机：** 本次没有派发（需要具名授权，已上报编排者）。现有托管证据只有 42D 分支的两次 `full`：run 48474762494（`68e291fa`）和 run 48425425641（`d577ad43`），Ubuntu current shard 1/4 都在 `t04-self-handling` 处停下，用例 1–4 均为 `P2_006_BROWSER_WAIT_TIMEOUT`（约 33–34 s），用例 5–6 通过。其余 shard 在卡 267/268 的失败处提前停止，所以另外 19 个套件在托管跑机上是 **NOT_RUN**。这两次都是 42D 分支而不是 `main`。

**Windows 参考机：** 未在 Windows 取证。

## 2. 总结

- 19 个套件在两轮中**全部失败，且每轮失败的用例集合完全相同**（首个失败用例、错误、失败计数逐一相同）。
- `wbint-t17-manual-authority`：第 1 轮失败、第 2 轮通过，属于偶发。
- 没有任何套件是被 SKIP、取消或运行器超时（240 s）打断的；`P2_006` 类失败都在约 31 s 处结束，即 30 s 等待窗口用尽，不是差一点赶上。
- `p2-g1-human-only-assembly-browser` 在 5 ms 内失败：它自带的浏览器候选列表（`app/server/src/p2-g1-browser-sessions.mts:16`）只有 Windows 与 Linux 路径，没有 macOS 路径，而 P2-006 harness 有 macOS 路径并支持 `TS_MIGRATION_BROWSER_EXECUTABLE`。这条在 macOS 上必然失败，在 CI 上是否失败未知。

## 3. 逐套件结果

环境列：Mac = 本次两轮；GH = GitHub 托管 Ubuntu；Win = Windows 参考机。

### 3.1 D：严格断言失败（11 个）→ 270-A

| 套件 | 首个失败用例（编号:名称） | 首个错误 / 位置（运行树） | Mac r1 | Mac r2 | GH | Win |
| --- | --- | --- | --- | --- | --- | --- |
| `t06-assignment-restoration-boundaries.browser` | 3: production assignment preserves safe explicit choices at version-conflict… | `the original production command must freeze v3 and reach the real Ticket foreign-key lock`，`:102` | 2/3 | 2/3 | NOT_RUN | 未取证 |
| `t10-waiting.integration` | 27: waiting for the Reporter preserves current responsibility… | deepStrictEqual：期望 `P2_016_SELF_HANDLING_UNAVAILABLE`，实际 `WORKBENCH_STORAGE_FAILED`（都是 503、retryable），`:27` | 81/82 | 81/82 | NOT_RUN | 未取证 |
| `t25-manual-bot-feedback-boundary.integration` | 1: MANUAL owned reading never authorizes a Bot feedback receipt… | `#reporter-guidance` 不含「联系工作人员」，`:93` | 0/1 | 0/1 | NOT_RUN | 未取证 |
| `wbint-t43-four-source-first.browser` | 1: T43 same original full service App admits group, direct, H5 and manual… | `.detail-heading` 不含工单号，`:56` | 0/1 | 0/1 | NOT_RUN | 未取证 |
| `human-workbench-process.browser` | 4: compiled parent and three compiled roles wire real OAuth sessions…（另有 5） | `environment.length` 2 !== 3，`:483` | 3/5 | 3/5 | NOT_RUN | 未取证 |
| `workbench-activity-actors.browser` | 1: v2 activity names stay neutral, avatars retain stable identity colors | `three real actor labels use four stable avatar tones…`，`:47` | 0/1 | 0/1 | NOT_RUN | 未取证 |
| `t06-assignment-recovery.browser` | 2: checking a failed peer assignment keeps independent local choices…（另有 6、7） | 分配对话框 `[data-action=transfer-assignment]` 未禁用，`:52` | 4/7 | 4/7 | NOT_RUN | 未取证 |
| `t20-staff-post200-context503.browser` | 1: production HANDLER retains original reopen UUID when a delivered POST200… | `a read failure cannot allow a fresh command`（`reopen-ticket` 可用），`:65` | 0/1 | 0/1 | NOT_RUN | 未取证 |
| `p2-012-reporter-refresh-browser` | 1: Reporter browser retries incomplete ETag render after transient timeline… | `closedMark` 或 `noteAfterTimes` 不符，`:75` | 0/1 | 0/1 | NOT_RUN | 未取证 |
| `wbint-t42-board-capability-fallback.browser` | 1: T42 capability fallback preserves the mounted original UNKNOWN control | `UNKNOWN remains an unresolved original command`（`关闭详情` 未禁用），`:30` | 1/2 | 1/2 | NOT_RUN | 未取证 |
| `t18-postcommit-refusal.browser` | 1: a real post-commit 403 preserves the original verified command… | `assert.ok(receipt)` 为假，`:159` | 0/1 | 0/1 | NOT_RUN | 未取证 |

### 3.2 T：`P2_006_BROWSER_WAIT_TIMEOUT`（7 个）→ 270-B

在 Mac 上全部是**确定性**超时（两轮同一用例）。按计划的判定，只有当某个环境通过时才算 T；目前除 `t04` 外没有别的环境的数据，所以先挂在 T，等 270-B 的超时时刻诊断决定留在 T 还是转 D。

| 套件 | 首个失败用例 | 等待的条件（运行树行号） | Mac r1 | Mac r2 | GH | Win |
| --- | --- | --- | --- | --- | --- | --- |
| `t04-self-handling.browser` | 1: production Ticket-only controls use one POST, GET refresh…（另有 2、3、4） | 点「接单并开始」后等 `.ticket-handling-state` 含「已开始处理」及属性栏（`:37`） | 2/6 | 2/6 | **FAIL**：用例 1–4 超时，5–6 通过（42D 分支两次 full，非 main） | 未取证 |
| `t20-staff-unknown.browser` | 2: raw OFF HANDLER clears its mounted original UUID on same-scope native… | `#detail-title` 与 `.ticket-reopen` 消失（`:146`） | 1/2 | 1/2 | NOT_RUN | 未取证 |
| `workbench-desktop-session-auth.browser` | 5: desktop automatic QR login respects service-503 | 页面文字含「503」（`:44`） | 5/6 | 5/6 | NOT_RUN | 未取证 |
| `p2-016-reporter-browser` | 1: Reporter browser 1440x900…（另有 2: 390x844） | 退出后 `#status` 为「已退出访问。」（`:41`） | 0/2 | 0/2 | NOT_RUN | 未取证 |
| `p2-g2-yixiaoxiu-browser` | 3: YXX-13 YXX-25 YXX-36 old fragment reaches canonical member page…（另有 5） | `#status` 含「重试」（`:61`） | 3/5 | 3/5 | NOT_RUN | 未取证 |
| `t10-privacy-boundaries.browser` | 2: T10 production current-read-revoked keeps original UNKNOWN reconciliation… | 详情读到 404 后 `[data-waiting-purpose]` 与 `#detail-title` 消失（`:56`） | 1/2 | 1/2 | NOT_RUN | 未取证 |
| `wbint-t43-four-source-service-loop.browser` | 1: T43 four normal origins traverse the same current Core… | `.detail-body` 存在且 `.detail-heading` 含工单号（`helpers/t43-service-actions.mjs:92`） | 0/1 | 0/1 | NOT_RUN | 未取证 |

### 3.3 P：环境前置条件（1 个）→ 270-B

| 套件 | 首个失败用例 | 错误 | Mac r1 | Mac r2 | GH | Win |
| --- | --- | --- | --- | --- | --- | --- |
| `p2-g1-human-only-assembly-browser` | 1: P2-G1 live browser sessions navigate to the actual Workbench route… | `P2_G1_TEST_BROWSER_REQUIRED`（`p2-g1-browser-sessions.mjs:76`，约 6 ms） | 0/1 | 0/1 | NOT_RUN | 未取证 |

### 3.4 R：竞态（1 个）→ 270-C

| 套件 | 用例 | 结果 | Mac r1 | Mac r2 | GH | Win |
| --- | --- | --- | --- | --- | --- | --- |
| `wbint-t17-manual-authority.browser` | 1: leaving the manual form does not leave its private draft behind… | r1：`P2_006_BROWSER_WAIT_TIMEOUT`，等最终页的「内部备注」恢复为 `T17 separate authorized note`（`:55`，33.3 s）；r2 通过 | FAIL | PASS | NOT_RUN | 未取证 |

此前编排者在同一提交上的记录：main 10 次失败 2 次，42D 分支 11 次失败 4 次；失败时的诊断里 IndexedDB 草稿为空（`copies.drafts: []`）。

## 4. 与参考初分的差异

- 归类与 issue 的参考初分**一致**，没有套件换类。
- 但要注意：7 个 T 类套件在 Mac 上全是确定性失败，而且等待的大多是 DOM 文案或结构（「已开始处理」「已退出访问。」「重试」`.detail-heading` 等），和 D 类里多处 UI 断言失败（`关闭详情` 未禁用、`.detail-heading` 不含工单号、`transfer-assignment` 未禁用）很像。它们很可能是“在等一个不会出现的状态”，应在 270-B 第 2 步拿到诊断后转入 270-A。这里只是假设，还没有证据。
- `t10-waiting` 的期望错误码与 42B-S2b-4/S2b-5（`abf4abc3`、`acec3a77`：可重试的存储 503 统一）有关的可能性较高，需要在 270-A 用二分确认，未确认前不改期望。

## 5. 限制

- 只有 macOS 代理数据；GitHub 托管跑机只覆盖 `t04`，而且是 42D 分支；Windows 未取证。按计划，凡超时结论都必须再在 GitHub 或 Windows 复核。
- 每个套件只跑 2 次，足以判定 19 个是确定性失败，但不足以给 t17 估计复现率（270-C 会连跑 20 次）。
- 本文件不含根因；行号指运行树 `.build/runtime/tests/*.mjs`，不是 `.mts` 源码行号。

## 6. 后续更正（270-A 执行中）

- `t06-assignment-recovery` 用例 2 的首个坏提交是 `30eb2fc8`（#192），不是 #265。原因是二分判据的前缀有歧义，详见 `270a-bisect/CORRECTION.md`。
- `human-workbench-process.browser` 由 D 改为 P（macOS 下 `TMPDIR` 未透传），转 270-B。
- T 类的 `p2-016-reporter-browser` 和 `p2-g2-yixiaoxiu-browser` 的根因与 `t25` 相同，都是浏览器语言未固定，已并入 270-A。见 [270a.md](270a.md)。

上面各节的原始分诊记录保持原样，没有改动。

## 2026-12-12 主线补充验证

[正式 full 的五份回执](../v232-card42/README.md)对应 `7c83cd88`。[#276](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/276)、[#277](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/277) 和 [#278](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/278) 合并后，上表 19 个套件和 t17 均在托管 Linux 分片通过，无跳过。Windows 原生分片只承接 Electron 与两个图形入口，这 20 个套件未在 Windows 10/11 参考机单独复核。
