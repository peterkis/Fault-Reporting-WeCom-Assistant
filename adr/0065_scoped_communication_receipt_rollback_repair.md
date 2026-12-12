# ADR-0065　通信回执重放的限定变更及 ARCH-006 复核

Status: Accepted（Peter 于 2026-12-09 批准本地校验方案，2026-12-12 确认在卡 42D 中保留）

## 决定

[ADR-0046](0046_scoped_communication_lock_order_repair.md) 只批准先锁 Thread、再锁 Session 的查询替换。卡 42B-S2b-2 在同一模块中另有三处运行时修改。授权只覆盖 [PR #262](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/262) 中的提交 `10f9227c58501a62846f4e9308f393111479fd6e`，用于本地开发与离线验证。保留 [v1 记录](../contracts/communication_lock_order_repair.v1.json) 和原始判定，另立 [v2 记录](../contracts/communication_lock_order_repair.v2.json)。

1. `mapStorageError` 将违反回复项外键 `communication_message_reply_item_fk` 的 `23503`，以及所有 `22P05`，归为输入无效。
2. 对外回复先锁 Thread 和 Session，复核当前命令权限及适用的跟进权限。匹配已提交回执时允许重放。新命令仍检查预期 Session 版本和适用的报修人引用。
3. 内部备注先复核命令权限，再重放匹配的回执。新备注仍检查预期版本，投递目标保持为空。

提交已成功但客户端没有收到确认时，即使会话版本随后变化，仍获授权的调用者也可以凭原 UUID 和相同请求恢复结果。见[回执与重试证据](../docs/db/evidence/v232-card42/42b-s2b-2-receipt-writers.md)。

## 校验与回退

ARCH-006 对 `app/server/src/p2-004-communication-core.mts` 执行独立检查，即使它与远端 main 相同也要检查。指定提交的父版本必须通过 ADR-0046 的完整查询替换验证，提交必须是当前 HEAD 的真实祖先。前后 Git blob、普通文件模式、去类型后的两个模块摘要及本决策正文摘要都要匹配。当前提交、索引和工作文件须对应获批的后版本，工作文件允许 Git 的 LF 或 CRLF 检出。缺少历史或出现额外变更时拒绝。

本决策沿用 [ADR-0064](0064_yxx_current_readiness_scope_v3.md) 的就绪边界。`live_authorized` 和 `parent_gate_advanced` 均为 false。回退时一起撤回 v2 记录、资源登记、增量校验、对应测试和文档。撤销业务变更需独立决策。
