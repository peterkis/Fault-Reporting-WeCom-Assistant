# 代录工单的本人未解决反馈

[MRD-18](../../../plans/manual-report-directory/tickets/18.md) 沿用[已确认的本人关联](../../../adr/0071_manual_report_directory_and_recovery.md)。原报修人从“我的工单”或原卡片进入 H5 同一详情，看到本轮工作人员完工后，可以明确提交“未解决”。其他成员、科室共享读者、代录人及仅有卡片链接的人没有此项权限。手填未核实资料不能获得反馈入口。通知不可达不撤销另行核实的本人资格。

## HTTP 合同

路径前缀为 `/api/yixiaoxiu/manual-tickets/{publicRef}/feedback`。仅接受同源 H5 成员会话，响应不缓存。`publicRef` 是原对象定位符，不能用工单编号、网页请求引用或共享访问权限代替。该入口和原 Bot 反馈分开授权。

| 操作 | 请求和可观察结果 |
| --- | --- |
| GET | 读取 `feedback_context`、当前请求使用的 `csrf_token` 和隔离恢复标识。仅 `can_feedback=true` 时返回本轮不透明引用、正整数轮次和工单版本。引用最长有效五分钟。 |
| POST | `application/json` 正文只允许 `schema_version: 1`、`client_command_id`（UUID）、`feedback: "STILL_UNRESOLVED"`、`completed_round_ref` 和 `expected_ticket_version`。请求头 `X-CSRF-Token` 取自本人上下文，`Idempotency-Key` 与 UUID 相同，`If-Match` 为双引号包住的版本号。普通文字、附件和补充不属于此命令。 |
| GET `/commands/{clientCommandId}` | 原本人按同一对象和原操作查 `COMMITTED` 或 `UNKNOWN`。未确定时保留原操作，只读核对，禁止自动重发。已开启加密反馈恢复时，按当前成员、代录反馈用途及对象隔离，失权清理敏感副本。 |

成功返回 `200`，包含本次对象引用、完工轮次引用、下一轮序号、工单号、`REOPENED`、新版本及 `replayed`。同一 UUID 和正文返回原成功结果。同 UUID 异意图、过期凭据、旧轮次新操作及并发晚到者返回 `409`。会话失效、无权和不可见对象对应 `401`、`403`、`404`。暂时不可用或响应丢失时不能据此断定是否已提交。

[命令实现](../../../app/server/src/manual-reporter-feedback.mts)在事务外核验成员，原受理、旅程、本人绑定及有效期使用[原本人校验](../../../app/server/src/yxx-manual-member-access.mts)。与员工和其他反馈共用事务内顺序锁，等待后、复用回执前及提交前复核资格。只有实际工作人员完工的当前轮次可重开。原工单保留原处理组，清空处理人，下一轮等待明确接单。重开事实的来源为 `MANUAL_REPORTER`，工单命令回执用途为 `MANUAL_REPORTER_FEEDBACK`，二者与状态、轮次及事件同事务提交。沿用[原轮次通知](app-notifications.md)，反馈本身不直接发送消息。本人响应不含内部过程、员工身份或联系人资料。

## 090 迁移与回退

1. 使用 PostgreSQL 18，在具名授权的目标库预先备份，确认 `PILOT_DATABASE_URL` 与 `WORKBENCH_EXPECTED_DATABASE`。编译后执行 `node .build/runtime/app/server/scripts/manual-reporter-feedback-migrate.mjs --check`。该[迁移](../../../app/server/scripts/manual-reporter-feedback-migrate.mts)独立核对原 050 回执、两项约束以及自己的登记，未安装时为 `PENDING`。v2 资料另需 [088](manual-directory-admission.md)，旧 v1 不依赖 v2 资料。
2. 经单独授权使用 `--apply`，在同一事务内短暂排他锁定工单命令回执与重开记录，锁等待 3 秒，单语句 30 秒。成功为 `APPLIED`，复查为 `NOOP_ALREADY_APPLIED`。历史记录不改写。权限、结构、目标库或摘要不符时暂停，核查原因后重试。
3. 先升级能识别 `MANUAL_REPORTER` 的服务端和 PC，再在已开放 H5、本人自助、我的工单、反馈及完工重开的应用上显式设置 `YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED=true`。默认关闭。验证时对照[隔离 HTTP、数据库和浏览器用例](../../../tests/helpers/manual-member-feedback.mts)。
4. 设为 `false` 并重启可停止新反馈，保留现有本人读取与原 UUID 核对。只有未产生任何代录反馈或重开记录、已停止写入且批准回退时才使用 `--rollback`。已有业务记录时拒绝回退，保留兼容读取器、约束与回执，不删除已提交事实。
