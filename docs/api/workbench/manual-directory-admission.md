# 普通代录 v2 · 按已选通讯录成员受理

[实施票 #329](../../../plans/manual-report-directory/tickets/11.md) · [单人核实](reporter-selection.md) · [原 v1 代录入口](manual-reports.md) · [字段类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)

## 启用与回退

人工版 App 显式配置 `workbenchReporterDirectory.selection.admissionEnabled: true`，且已启用[单人核实](reporter-selection.md)及下述 088 结构时，`GET /api/workbench/reports/capabilities` 可返回 `reporter_directory_admission_enabled: true`。未配置默认关闭。该标记只说明装配，点击和提交仍须核实当前会话、代录、科室、人员、字段和应用成员资格。

暂停新受理时关闭 `admissionEnabled` 并重启兼容 App，保留人员核实与原操作读取所需配置、历史数据、088 登记和原回执。不要删除表或将已有直连应用身份降为旧委托身份。旧手填、原候选、原 UUID 及其回执继续按 v1 使用。

## 请求与回执

W 宿主 `POST /api/workbench/reports`，工作台登录、同源和 CSRF 检查沿用原入口。JSON 正文最多 16 KiB，不接受 URL 参数，`Idempotency-Key` 与 `client_command_id` 的 UUID 一致。合成请求中的引用仅演示格式，实际必须使用同一次已核实选择返回的值。

```json
{
  "schema_version": 2,
  "client_command_id": "11111111-1111-4111-8111-111111111111",
  "source": "PHONE",
  "description": "打印机无法打印",
  "location": {"text": "一楼服务台", "unknown": false},
  "reporter": {
    "verification": "DIRECTORY_SELECTION",
    "directory_version": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "person_ref": "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    "department_ref": "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
    "relationship_ref": "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
    "selection_ref": "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
    "contact_version": "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
    "contact": "2301",
    "contact_edited": true,
    "department": "门诊一楼"
  }
}
```

各字段均必填，不接收额外键。来源为 `PHONE` 或 `ON_SITE`。描述必填，最多 4,000 字。位置未知时 `text` 为 null，否则必填且最多 200 字。六个引用均为 43 字符。`contact` 是本单回拨号码，必填且最多 100 字，允许内线。手改过时 `contact_edited` 为 true。只有未手改且与本次核实的目录号相同，服务端才会记录目录来源。`department` 是本单科室，可为 null，填写时最多 100 字。禁止传入姓名、性别、通知收件人、消息资格和授权凭据。

| 结果 | 处理 |
| --- | --- |
| 202 首次受理，200 原意图重放 | [原核实代录成功回执](manual-reports.md)，`reporter_verification` 为 `VERIFIED`。待复核只表示已登记。不可达或资格不明仍保留原归属，`manual_contact_required` 为 true。受理动作不立即外发 |
| 409 `P2_016_REPORTER_CONTACT_CHANGED` | 已核实同人但获准电话或科室发生变化。响应有 `accepted:false`、原 `client_command_id`、`error` 和 `current` 最新获权单人结果。此时没有受理或命令回执。工作人员明确选择保留本次填写或使用新值后，用新引用和原 UUID 提交，再次核实 |
| 409 `P2_016_VERSION_CONFLICT` | 引用或关系失效、重名歧义、原绑定被替换等。需重选或明确改手填，不能直接确认成另一人 |
| 409 `P2_016_COMMAND_CONFLICT` | 已有相同主体和 UUID 的不同命令或正文。保留原操作，不覆盖已提交结果 |
| 400、401、403 | 输入非法、会话失效或不再获权。清除失权资料 |
| 503 或没有可靠响应 | 不推断失败。开启原恢复功能时用 `GET /api/workbench/reports/commands/{commandId}` 只读核对。未知时保留原意图和 UUID，禁止换单重发 |

原人、原组织关系和审批未变时，无关目录更新可静默重核。远程核验在业务事务之前进行，沿用单人查询的真实在途位、8 秒预算、每人每分钟 10 次和 128 个活跃主体。与本地候选查询分开。相同操作并发等待完成时只复用完成信号，各自重新验证当前读取资格。成功回执不暴露电话、性别、工号、原始应用身份和证明。已提交重放不重新取号。

## PC 端资料确认

[提交时的资料确认](../../../plans/manual-report-directory/tickets/29.md)适用于普通受理与由我处理。草稿恢复只查当前读取权限及近 24 小时未结工单，不更新历史号码或自动提交。无关的名册变动不需要重新选人。

- 收到与原 UUID 一致的同人变化响应后，先结清本机待核对记录。失败时保留原操作核对入口。对比所选关系原来的科室、目录电话和服务端返回的当前获权值，只列出发生变化的项目。操作员填写过的值默认保留，其余有新值的项目默认采用通讯录。缺号时不会用空值覆盖回拨号。
- 每项可分别选择，主按钮或 Ctrl+Enter 才能确认并发起本次受理。用同一操作标识，重新核验原关系、当前授权与最新资料。再次变化时重新比较。离开页面仅保留合格的原稿，关闭差异对比，不把最新号码写入额外的明文缓存。
- 遇到关系失效、同名歧义或身份冲突即取消选择，清除原选择带入的字段，保留单独输入的故障内容。可以重新选择或明确手填。账号或权限变化时沿用现有撤权清理。响应缺失、错配、格式不可信或操作标识冲突时不允许直接更换标识重发。

## 088 数据变更

[迁移入口](../../../app/server/scripts/manual-reporter-contact-migrate.mts)导出 `migrateManualReporterContact({databaseUrl,expectedDatabase,mode})`。先核对目标数据库、备份、原 045 与 051 登记及约束指纹、[081 随单资料](../../../app/server/scripts/ticket-reporter-sex-migrate.mts)。使用 `PILOT_DATABASE_URL` 和 `WORKBENCH_EXPECTED_DATABASE`，编译后执行 `node .build/runtime/app/server/scripts/manual-reporter-contact-migrate.mjs --check` 只读检查。仅在目标库写入已独立获准时使用 `--apply`，随后重复检查，状态应为 `NOOP_ALREADY_APPLIED`。首次检查未安装为 `PENDING`，应用成功为 `APPLIED`。

此扩展使用独立的 `workbench_reporter.contact_migration` 登记，与原平台及 081 登记分离。088 从固定摘要的 051 构造前向验证约束，完整保留 v1 验证条件，仅新版私有记录支持 `VERIFIED_APP_OPENID`。应用时需要短期锁定受理表，锁超时 3 秒，语句超时 30 秒。结构漂移或写入失败停止并整体回滚，核查后再以相同入口重试。

同一事务保留原代录人、电话或现场来源、原受理与旅程，按原审批记录准确身份方式。公开投影沿用已核实姓名与原科室。受限表 `workbench_reporter.manual_report_contact` 按受理唯一保存原应用成员、受控关系、本单科室、回拨号与来源、手改标记及已获权性别。读取遵守原受理权限和时限，禁止面向无权主体返回原标识。建单时以原人和原受理写入 081 资料，性别来源为 `REPORT_SNAPSHOT`，缺值独立为空。只读核对及历史重放不能用新目录改写这些资料。

实现见[受理和回执](../../../app/server/src/workbench-manual-reports.mts)、[资料保存](../../../app/server/src/manual-reporter-admission.mts)、[选人核实](../../../app/server/src/manual-reporter-selection.mts)。[隔离验收](../../../tests/helpers/manual-directory-admission.mts)通过[原 HTTP 入口](../../../tests/wbint-t18-verified-selection-admission.integration.test.mts)运行，使用合成映射和模拟第三方响应，不代表现场开户、写库或投递批准。
