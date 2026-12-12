# 卡 267 · Intake 关闭后的测试期望

本轮基线为 main `e1437deaaa95416541b405a406052bfdcc924386`。编排者记录的旧用例在父提交 `728d9d9` 通过，在引入系统关闭规则的 `344aac7a` 和本轮基线失败。`4146d73f` 随后把已关闭 Intake 的状态从 `IGNORED` 改名为 `DISMISSED`。下表列的是本轮测试断言，数据库回归由编排者执行。[ADR-0056](../../../../adr/0056_unified_closure_reasons_notify_and_restore.md) · [ADR-0058](../../../../adr/0058_completion_and_dismissal_language.md)

## 按用例核对

| 用例 | 旧夹具或断言 | 本次断言 | 提交与条款 |
| --- | --- | --- | --- |
| P1-008 首次回执与重试 | 在共享库上只应用 P1 迁移。对「谢谢」只断言无 Ticket、无回复、回执为 `NO_TICKET`。 | 两例共用一个从 `template0` 创建的独立库。按 P1-004 的顺序先应用 001 消息收件箱和 002 服务受理，再由 `migrateCurrentBaseline` 补齐含 003 工单核心、004 状态动作和 005 通知发件箱的迁移链，最后顺序应用 071–075。报修投递仍须从 `PENDING` 重试至 `SENT`。致谢入站须成功并返回 `DISMISSED`，恰有一条主体为 `INTAKE` 的关闭记录，前状态为 `WAITING_DESCRIPTION`，原因为 `NOT_IT_SCOPE / ACKNOWLEDGED`，来源为 `SYSTEM`，`ended_by` 为空。原有三条无工单断言保留。 | `344aac7a`，ADR-0056「用户规则原文」2026-11-06 补充、A0-2、A0-3。`4146d73f`，ADR-0058 决定 3 |
| P2-G2 入站标签 | 三行均期待 Worker 决策，其中带标签的「谢谢」期待 `ACKNOWLEDGEMENT`。 | 三行均核对 `raw_text` 的 `【p2-g2测试】` 前缀和 `clean_text` 的完整值。前两行仍须得到 `NEEDS_DESCRIPTION`、`TICKET_ELIGIBLE`。第三行的 `clean_text` 为「谢谢」，入站即 `DISMISSED`，该 Intake 恰有一条 `INTAKE / NOT_IT_SCOPE / ACKNOWLEDGED / SYSTEM` 关闭记录。Worker 处理数、结果数和该 Intake 的决策行数均为 0。 | `344aac7a`，ADR-0056 补充、A0-2、A0-3。`4146d73f`，ADR-0058 决定 3 |
| P2-G2 建立 Direct Leg 后重放与接单 | 用单聊「谢谢」建立 Direct Leg，然后重放群工单的 `ticket.created`，对比接单前后的个人投递数。 | 改用「在吗」。其 `CHATTER / WAITING_DESCRIPTION` Intake 须由 Worker 处理，并产生 `DIRECT_ORGANIC` 或 `DIRECT_GUIDED`。此时仍只有原群工单，报修人 PERSON 授权为真。重放须返回 `replayed=true` 且各计数不变，接单须返回 200 和 `ok=true`，新增恰好一条 PERSON 投递，Grant 总数为 1。 | `344aac7a`，ADR-0056 补充、A0-3、A0-4 的既有个人目标授权。`4146d73f`，ADR-0058 决定 3 |
| P2-G2 群工单后的纯致谢单聊（新增） | 上一例默认「谢谢」可以建腿，未单独核对关闭和个人目标授权。 | 同一报修人单聊「谢谢」，入站即 `DISMISSED`，恰有一条 `INTAKE / NOT_IT_SCOPE / ACKNOWLEDGED / SYSTEM` 记录。Worker 处理 0 项，只留下 `GROUP_ORIGIN` 腿和原工单，PERSON 授权为假、PERSON 投递为 0。 | `344aac7a`，ADR-0056 补充、A0-2、A0-3。`4146d73f`，ADR-0058 决定 3。建腿后果：Peter 接受为当前行为（2026-12-10），不按缺陷处理，见文末 |
| P2-G2 单条文本 gold，C062–C064 | `OUT_OF_SCOPE` 必须执行 `SEND_FIXED_SCOPE_NOTICE`。 | 按 gold v2 裁决，决策须有已执行或已重放、带结果引用的 `APPLY_INTAKE_CLASSIFICATION`，旧通知动作行数为 0。按决策的 Intake ID 核对终态、唯一关闭记录和通知选择，详见下表。 | `344aac7a`，ADR-0056 A0-2 至 A0-4。`4146d73f`，ADR-0058 决定 3 |

P1 的旧夹具还隐含了文件执行顺序。编排者在干净库观察到缺少 `delivery.next_attempt_epoch_ms`，而仅有历史 P1 约束的库不能写入 `DISMISSED`（SQLSTATE `23514`），也缺少 `closure_record`。编排者用隔离的 PostgreSQL 18 运行首轮夹具时，两例都在 `before` 报 `ARCH_005_LEGACY_MIGRATION_GAP`。提前执行的 004 已使 008 的约束探测为真，此时 006、007 尚未应用。本轮沿用 P1-004 的 001、002 前缀，由基线迁移器一次按序补齐余项。[P1-004 夹具](../../../../tests/p1-004-service-intake.test.mjs) · [基线迁移器](../../../../app/server/scripts/migrate-current-baseline.mjs)

## C062–C064 的 gold v2 裁决

**Peter 已确认（2026-12-10，原话：同意出 v2）**

| 原语料用例 | 旧必需动作 | 新动作、关闭与通知 | 依据 |
| --- | --- | --- | --- |
| P2-007-C062（空调） | `SEND_FIXED_SCOPE_NOTICE` | 执行或重放 `APPLY_INTAKE_CLASSIFICATION`，系统以 `NOT_IT_SCOPE / OUT_OF_SCOPE_CONFIRMED` 关闭 Intake，矩阵选择通知报修人。 | ADR-0056 A0-3 范围外二级原因、A0-4 通知管线，ADR-0058 决定 3 的 `DISMISSED` |
| P2-007-C063（停水） | `SEND_FIXED_SCOPE_NOTICE` | 执行或重放 `APPLY_INTAKE_CLASSIFICATION`，系统以 `NOT_IT_SCOPE / OUT_OF_SCOPE_CONFIRMED` 关闭 Intake，矩阵选择通知报修人。 | ADR-0056 A0-3 范围外二级原因、A0-4 通知管线，ADR-0058 决定 3 的 `DISMISSED` |
| P2-007-C064（座椅） | `SEND_FIXED_SCOPE_NOTICE` | 执行或重放 `APPLY_INTAKE_CLASSIFICATION`，系统以 `NOT_IT_SCOPE / OUT_OF_SCOPE_CONFIRMED` 关闭 Intake，矩阵选择通知报修人。 | ADR-0056 A0-3 范围外二级原因、A0-4 通知管线，ADR-0058 决定 3 的 `DISMISSED` |

三例均要求 Intake 为 `DISMISSED`，恰有一条主体为 `INTAKE`、来源为 `SYSTEM` 的关闭记录，`ended_by` 和 `restored_at` 均为空，`notify_reporter=true`。该字段记录矩阵的通知选择，实际送达需要独立的投递回执。

v2 中这三例保留 `OUT_OF_SCOPE`、`ticket_expected=false`、`manual_review_expected=false`。两个版本各有 89 行，用例顺序和末尾 LF 一致。只有第 56–58 行写入 v2 裁决，其余 86 行逐字节相同。

| 文件 | SHA-256 |
| --- | --- |
| [gold v1，与基线逐字节相同](../../../../tests/fixtures/p2-g2/gold-adjudications.v1.jsonl) | `b59092c6f13e887ccdd697a7a75782bf1c2d718e8a67433ccda0b34d4370d15a` |
| [gold v2，单条文本裁决](../../../../tests/fixtures/p2-g2/gold-adjudications.v2.jsonl) | `8531349e7c39e3d4a1c266c575c9d4bdc722b9a65d30cd72c4d8d96ea1da8241` |

单条文本用例读取 v2，另有独立的无数据库测试核对 v1 指纹、逐行差异和三条裁决的完整字段。`frozen-gold`、`multi-turn-gold`、`ready-candidate` 和 `p2-g2-source-audit` 按设计继续读取历史 v1。

## 审查分诊（第 1 轮 codex 审查）

| 项 | 决定 | 依据 |
| --- | --- | --- |
| 1 · Direct Leg 投递与事件绑定 | ACCEPTED | 原用例按投递数和 Grant 数验收，本卡已增加 Direct Leg、报修人授权及原 Ticket 身份核对。逐事件绑定属于额外覆盖。 |
| 2 · 分类动作的 `result_ref_id` | ACCEPTED | v1 对结果引用只要求 `result_ref_type` 非空，v2 保留同一要求。 |
| 3 · 范围外诉求的人工复核数 | ACCEPTED | v1 和 v2 使用同一复核计数分支。`OUT_OF_SCOPE` 缺少零复核断言是既有缺口，超出本卡范围。 |
| 4 · `REPLAYED` 与 `facts.actions` | ACCEPTED | 每例使用独立报修人，只提交一次新入站，该路径不会得到 `REPLAYED`。 |
| 5 · 关闭通知处理结果 | FIXED（A） | C062–C064 各自运行关闭通知投影。按关闭记录 ID 核对已处理、消息 ID 为空，处理该关闭的事务写入 Message、Outbox、Delivery 均为 0。该报修人的 PERSON 投递和 Provider 调用均为 0。 |
| 6 · 入站标签前两行 | ACCEPTED | 前两行沿用既有的 Worker 结果码断言，本卡改动针对第三行的致谢关闭。 |
| 7 · P1-008 独立库清理 | FIXED（B） | 发出建库命令前保存本轮 UUID 库名，即使成功回执丢失，清理钩子也会对该名称执行 `DROP DATABASE IF EXISTS`。 |

## Peter 接受为当前行为（2026-12-10），不按缺陷处理

Peter 原话：「这两点还是接受，不按缺陷来，尽快先上线，所以把新开的issues关闭」。此前曾为这两项开过 [#273](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/273) 和 [#274](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/274)（#267 的子 issue），现已作为 not planned 关闭，标签为 wontfix。本卡不改生产代码，下面两项的测试断言固定的是 Peter 已接受的当前行为。

### 1. 致谢单聊不建立单聊通道

现象：编排者在父提交观察到，群工单报修人首次单聊「谢谢」会得到 Worker 的 `ACKNOWLEDGEMENT`，并建立 `DIRECT_ORGANIC`。当前规则在入站事务先建 `WAITING_DESCRIPTION`，随即按 `NOT_IT_SCOPE / ACKNOWLEDGED` 系统关闭。Worker 排除已关闭的 Intake，所以这次致谢不会产生 Direct Leg，后续 `ticket.accepted` 没有向该人投递的授权。

Peter 接受为当前行为（2026-12-10），不按缺陷处理。曾短暂决定按缺陷修复（「我认为单聊过就算建立单聊通道」），开了 #273，随后撤回；#273 已作为 not planned 关闭。`tests/p2-g2-direct-leg.integration.test.mjs` 中的 thanks-only 用例固定这一已接受的当前行为。

### 2. C062–C064 群聊首次入站的范围外诉求零投递

现象：群聊首次入站、没有 Direct Leg 的范围外诉求，按关闭矩阵投影的结果是 `DIRECT_DESTINATION_NOT_ESTABLISHED`：只写 `notification_processed_at`，没有 Message、Outbox 或 Delivery，报修人收不到任何提示。旧行为会发送固定范围提示。

Peter 接受为当前行为（2026-12-10），不按缺陷处理。曾短暂决定另开卡改通知矩阵（「选 2，另开卡改通知矩阵」），开了 #274，随后撤回；#274 已作为 not planned 关闭。gold v2 中的零投递断言固定的是已接受的当前行为。

本轮数据库回归的 TAP 路径为「见编排者完成说明」。

## 2026-12-12 主线补充验证

[正式 full 的五份回执](../v232-card42/README.md)对应 `7c83cd88`。[#275](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/275) 合并后，四个关闭策略入口都在正式 full 通过。单条文本 gold 为 78/78。v1 原件 SHA-256 为 `b59092c6f13e887ccdd697a7a75782bf1c2d718e8a67433ccda0b34d4370d15a`。#273、#274 按 Peter 的 MVP 取舍关闭，保留前文的实测现象。
