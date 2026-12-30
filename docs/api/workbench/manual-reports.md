# 电话／现场代录接口（T17 手填、T18 核实选择与 T19 本人处理）

普通代录的 `schema_version: 2` 及受控迁移见[按已选通讯录成员受理](manual-directory-admission.md)。本页保留 v1 的请求、回执和已核实候选协议。

本页涉及的看板和事项详情读取在角色或处理组快照变化时可返回可重试的 403 `P2_016_SCOPE_SNAPSHOT_CHANGED`。按状态处理的客户端沿用各读取入口的 403 行为。见[看板与详情](board.md)。

返回[API 导航](../README.md) · [入口索引](../endpoint-index.md) · [T17 执行记录](../../../plans/admin-workbench-integration/execution/t17.md) · [T18 执行记录](../../../plans/admin-workbench-integration/execution/t18.md) · [T19 执行记录](../../../plans/admin-workbench-integration/execution/t19.md)

本页描述当前实现的 HTTP 合同：工作人员手填报修、受控成员候选与明确选择、原命令回执、MANUAL 复核材料及正式管理端展示、明确代录后本人承接开始。相关功能默认关闭。具体被测提交、通过/失败/未运行项目及整票状态以执行记录为准；实现存在不代表生产启用、真实外部目录验证或 Gate 批准。

## 1. 入口、认证与开关

宿主 **W**，内部工作人员会话；页面为 `/workbench/app/reports/new`。POST 使用 JSON、同源 `Origin`、现有 CSRF 校验，`Idempotency-Key` 必须等于 body 的 `client_command_id`。浏览器不能指定 actor、状态、处理人、应用范围、人员绑定或 WeCom 收件人。

当前 active ADMIN／DISPATCHER，或实际属于至少一个 active 处理组的 HANDLER 可以代录。查询、提交、重放和回执读取均重新验权；目录等待结束后再核验当前创建权。受理回执不会扩大对 Ticket／Journey／Review 的既有读取范围，也不会自动接单或建立沟通责任。代录后立即处理使用第 10 节 T19 的独立显式命令。

| 方法与路径 | 用途与返回 |
| --- | --- |
| `GET /api/lifecycle/bootstrap` | 原工作人员引导信息，含下列可选能力字段；字段仅控制入口展示 |
| `GET /api/workbench/reports/capabilities` | 当前创建许可、033/042 readiness 与本用途恢复能力 |
| `GET /api/workbench/reporter-candidates?q={query}&limit={limit}&cursor={opaque}` | 获权候选页；只搜索，不选择、不受理、不写命令账本 |
| `POST /api/workbench/reports` | 手填或明确选择后受理；新成功 202、原意图成功重放 200 |
| `GET /api/workbench/reports/commands/{commandId}` | 只读核对原 UUID 的 UNKNOWN／FAILED／COMMITTED |
| `GET /api/manual-reviews/{reviewId}` | 在原 Review 权限内返回该次 MANUAL 材料与安全资料快照 |
| `GET /api/workbench/board` | 沿既有看板查询返回来源及报修人标签 |
| `GET /api/workbench/items/{kind}/{id}` | kind 为 ticket、review 或 intake；沿既有详情读取权限返回来源及报修人标签 |

| 宿主配置 | 默认值与关系 |
| --- | --- |
| `workbenchManualReportsEnabled` | `false`；关闭代录用途，拒绝其 capabilities／POST／receipt，不读取 042 存储 |
| `workbenchReporterCandidatesEnabled` | `false`；必须同时启用原代录用途，才开放候选查询和 VERIFIED_SELECTION POST |
| `manualReporterDirectory` | `null`；显式装配受控应用、目录 scope 与窄 Directory Port，浏览器不得覆盖 |
| `workbenchManualReportDraftRecoveryEnabled` | 仅控制新报修的普通与本人处理草稿、原命令 GET 核对。需要同时开启代录用途。人工首版 APP 配置默认 `false`，仅接受布尔值 |
| `workbenchDraftRecoveryEnabled` | 通用 Runtime 默认 `false`。旧调用方省略新选项时，代录恢复沿用此值。显式指定新选项为 `true` 或 `false` 时均优先，备注、转派和复核仍沿用原值 |
| `workbenchManualReviewEnabled` | `false`；MANUAL 复核材料工作区还受原 T14 开关和对象权限约束 |

bootstrap 的 `manual_reports_enabled`、`reporter_candidates_enabled`、`manual_report_draft_recovery_enabled` 缺省视为 false，非法组合拒绝；候选位为原代录与候选 option 的合取。实际创建许可仍取 capabilities 并由服务器每次操作验证。capabilities 闭合返回：

```json
{"can_create":true,"manual_contact_required":true,"external_notification":false,"draft_recovery_enabled":false}
```

这里的 `manual_contact_required:true` 是手填入口基线，不能替代某次核实选择结果的独立通知资格。代码：[宿主装配](../../../app/server/src/p2-016-runtime.mts)、[bootstrap](../../../app/server/src/p2-016-workbench-http.mts)、[代录 handler](../../../app/server/src/workbench-manual-reports.mts)。

## 2. 候选查询 GET

只接受各出现一次的 `q`、`limit`、`cursor`。`q` 去首尾空白后 2–100 个字符，原值拒绝控制字符；`limit` 默认 10、最大 20；`cursor` 省略表示第一页，否则为 1–512 个 `[A-Za-z0-9_-]` 字符的 opaque 引用。PC 当前每页请求 10 项。

返回闭合形状见[候选页 Schema](../../../contracts/workbench_reporter_candidates.schema.json)：

```text
{schema_version:1, candidates:[{
  candidate_ref, candidate_version, display_name, departments,
  profile_source:WECOM_DIRECTORY|THIRD_PARTY_STAFF_DIRECTORY,
  binding_verified:true, message_reachability:REACHABLE|UNREACHABLE|UNKNOWN
}], next_cursor:string|null, manual_fallback_available:true}
```

候选数不超过请求 limit，整页最多 16 KiB；`candidate_ref` 为 32–256 个上述字符，`candidate_version` 为 64 位小写 SHA-256 字符串。姓名及各部门名称为 1–100 字符、非纯空白、无控制字符，每人最多 20 个唯一部门名称。保留目录原资料，不按姓名或部门文本推导身份；不返回电话、工号、头像、原始外部 ID 或完整目录。

`searchAuthorizedCandidates` 必须先裁剪 principal 在配置应用/目录中的获权对象，再分页。Port 负责 cursor 与 principal、corp/app、目录 scope、query、limit、资料版本的绑定及最多 5 分钟有效期；不存在、过期或不匹配的 cursor 用 400 拒绝。宿主对输入、闭合页形状、大小和资源预算再次检查。opaque 引用与 `binding_verified:true` 都不是提交授权凭据。

合法无结果为 200 空页。配置缺失、目录离线/超时（含目录 `55P03` 等存储错误）或无效/超限页保持返回 `503 P2_016_ACTION_FAILED`（`retryable:true`），不能伪装成空页。查询结束后当前人员失权为 403；搜索不会调用提交验证、创建 Intake/Ticket、保存 profile/proof/receipt 或产生外发。

## 3. 代录 POST：两个互斥 reporter 分支

顶层闭合字段和基础限制相同：

| 字段 | 约束 |
| --- | --- |
| `schema_version` | 固定 `1` |
| `client_command_id` | UUID，与 Idempotency-Key 相等；同一意图重试保持不变 |
| `source` | `PHONE` 或 `ON_SITE` |
| `description` | 去首尾空白后 1–4000 字符；允许换行，拒绝非法控制字符 |
| `location` | 闭合 `{text,unknown}`；unknown=true 时 text 必须 null；否则为非空 1–200 字符单行位置 |
| `reporter` | 只能采用下面一个闭合分支 |

Body 最多 16 KiB。字段不得包含患者详情、口令或其它敏感业务记录。

**T17 手填**：[命令 Schema](../../../contracts/workbench_manual_report_command.schema.json)。`reporter` 为 `{"verification":"UNVERIFIED","name":"合成报修人","contact":"人工联系100","department":null}`。姓名和联系方式各 1–100 字符，科室为 null 或 1–100 字符；去首尾空白、拒绝控制字符。服务器保留 `HAND_ENTERED` 快照，不自动匹配目录，不把名字、电话或科室变成身份绑定。手填不依赖目录、映射 proof 或 045/051。

**T18 核实选择**：[命令 Schema](../../../contracts/workbench_verified_manual_report_command.schema.json)。`reporter` 仅为 `{verification:VERIFIED_SELECTION,candidate_ref,candidate_version}`。ref/version 沿候选页约束；禁止添加 name、departments、contact、actor、proof、app、scope 或收件人 ID。服务器重查当前绑定、对象权限、版本及可达性，不能只回显浏览器的 version。拒绝后不自动降为手填或改绑；显式改为手填属于新意图，必须使用新 UUID，并先解决原操作的不确定结果。

成功返回原持久受理结果；不把 Review 称为已建 Ticket：

```text
{ok:true, client_command_id, intake_id, intake_no, source,
 reporter_verification, manual_contact_required, external_notification:false,
 result_code, ticket:{id,number,status}|null, review:{id,status:PENDING}|null,
 replayed, [仅 VERIFIED: notification_eligibility]}
```

| 分支/本次观察 | `reporter_verification` | `notification_eligibility` | `manual_contact_required` |
| --- | --- | --- | --- |
| 手填 | `UNVERIFIED` | 字段不存在 | `true` |
| 明确绑定且目标应用 REACHABLE | `VERIFIED` | `ELIGIBLE` | `false` |
| 明确绑定但 UNREACHABLE／UNKNOWN | `VERIFIED` | `NOT_REACHABLE` | `true` |

见[手填结果 Schema](../../../contracts/workbench_manual_report_result.schema.json)、[核实结果 Schema](../../../contracts/workbench_verified_manual_report_result.schema.json)。回执不含人员姓名/联系方式、完整描述或 private proof。所有分支均 `external_notification:false`；资格不表示已创建 Delivery 或已送达。T18 不调用 SDK/Sender，后续 H5／VERIFIED_MANUAL 通知由 T25（#80）与原独立外发开关、Outbox/Delivery 合同承担。

### PC 原页回执与连续登记

[MRD-32](../../../plans/manual-report-directory/tickets/32.md) 以成功返回的原始对象决定入口。显示受理编号、来源和已生成的工单编号。回放说明记录的是当时结果，查看时按当前权限重新读取。未定操作继续核对，已回滚的本人办理保留明确改为普通办理的入口。两者都不显示成功回执。

| 原始结果 | 原页主操作 | 查看入口 |
| --- | --- | --- |
| 普通受理已建单 | 继续代录下一条 | 查看工单，不执行接单 |
| 有待复核材料，含同时建单的情形 | 查看复核材料 | 打开原复核对象 |
| 只有受理记录 | 继续代录下一条 | 查看报修记录 |
| 本人已承接并开始 | 查看工单 | 打开原工单 |

成功只结清原稿和原命令。点击「继续代录下一条」打开独立的普通空表，聚焦姓名，仅保留电话或现场来源。单有来源不占草稿名额，不自动打开其他未提交草稿或待核对操作。

## 4. 幂等、确定拒绝与 GET 回执

账本沿原 authenticated principal＋`WORKBENCH_MANUAL_REPORT` 用途＋UUID，保存规范化原命令的 hash。相同 UUID 改变原意图返回 409，不改写旧命令或快照。业务 savepoint 内仅已明确确认的业务拒绝回滚受理事实并写入终态 `FAILED` 回执；暂态存储故障（`40P01`/`55P03`/`57014`/`40001`/`25P03` 或显式 `503 WORKBENCH_STORAGE_FAILED`）、可重试 `403 P2_016_SCOPE_SNAPSHOT_CHANGED` 及未确认的目录超时、端口占用、畸形证明（含含 `INACTIVE`/`UNVERIFIED` 但时钟或任意字段不完整的证明）均回滚整笔事务且**不写终态 `FAILED` 回执**，同一 UUID 恢复后可重新执行并重放。其他非暂态数据库异常（如触发器 `P0001`、缺表 `42P01` 等部署故障）保持基线兜底：回滚业务 savepoint 后写入终态 `FAILED / P2_016_ACTION_FAILED`，同一 UUID 重放返回 `503` 已存结果而不再执行，需以新 UUID 重新提交。没有另建 Ticket、Person、owner 或 receipt 事实源。

核实选择的 POST 成功重放必须先重新验证当前创建权，并对原保存的目标执行 `READ_COMMITTED` 对象授权。并发原命令先提交时，返回前仍补原目标 READ 和人员/目标围栏。GET 最小回执则只沿当前工作人员权限、原 principal 和用途读取原账本，不依赖在线 Directory 或新资料，也不回传对象 profile。

启用本用途恢复后，`GET /api/workbench/reports/commands/{commandId}` 返回 200 的三种闭合形状：

```text
{client_command_id,state:UNKNOWN}
{client_command_id,state:FAILED,error:{code,retryable:false}}
{client_command_id,state:COMMITTED,result:{原受理结果,replayed:true}}
```

见[回执 Schema](../../../contracts/workbench_manual_report_receipt.schema.json)。READ ONLY 事务在读取前与返回前核验当前创建权限。UNKNOWN 不写账本，也不证明未提交；同 UUID 的其它 principal 或其它用途返回 UNKNOWN。失去当前创建权后读取/重放拒绝，不能据此创建新意图重试；闭合保存结果无效为 503。恢复开关关闭时 GET 回执拒绝且不查询账本。关闭恢复不等于撤销创建权，不批量删除本机旧稿或服务端受理。当前创建权确实撤销时同时清理普通与本人处理两个用途的敏感草稿，保留仍未核对的操作标识。核对不授予新建权限，不回传原报修正文。

**HTTP 拒绝状态本身不等于确定未受理。** 核实选择的 Directory 前置核验失败后，只有当前创建权限仍有效，且原 actor/body/UUID/purpose 在原账本锁下确定为 FAILED，服务器才返回以下闭合失败信号（403 为示例）：

```json
{
  "error":{"code":"P2_016_FORBIDDEN","retryable":false},
  "receipt":{
    "client_command_id":"00000000-0000-4000-8000-000000000018",
    "state":"FAILED",
    "error":{"code":"P2_016_FORBIDDEN","retryable":false}
  }
}
```

顶层只有 error/receipt，receipt 只有原 UUID、FAILED 和 error；两个 code 必须相同，retryable 均 false，不含资料/目标。原 COMMITTED 不得被失败覆盖，也不通过对象拒绝返回其正文。目录等待期间当前创建权失效，先拒绝，不为该失败新建账本记录。定义与解析见[拒绝类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)、[闭合 decoder](../../../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mts)。

浏览器仅在严格解析同 UUID 的 FAILED 信号且重新读取的当前创建能力仍获准时，结算原标识并允许显式手填。额外字段、错 UUID、矛盾 state/code 或普通错误都不证明失败。提交后权限复验拒绝、网络丢响应等保留 UNKNOWN 和原操作；权限恢复也不自动重提，仅按原 UUID 显式或重连只读核对。真正创建失权仍按原用途清理敏感内容。

| 状态 | 主要情形 |
| --- | --- |
| 400 | 闭合输入（含孤立 UTF-16 代理项）、UUID/幂等键、cursor 或参数不合法（含已存 `P2_016_INPUT_INVALID` 回执的首次返回与重放） |
| 401 | 未认证/会话失效 |
| 403 | 当前创建权或对象权拒绝（含已存 `P2_016_FORBIDDEN` 回执的首次返回与重放，不再映射为 503；可重试的 `P2_016_SCOPE_SNAPSHOT_CHANGED` 不写 FAILED）；是否确定 FAILED 取决于上述闭合信号 |
| 404 | 不支持的路径/方法或既有对象不可读取（含已存 `P2_016_NOT_FOUND` 回执重放）；不是未提交证明 |
| 409 | 原 UUID 变意图、选择资料/绑定版本变化或 T19 本人处理状态冲突（含已存 `P2_016_VERSION_CONFLICT`/`P2_016_COMMAND_CONFLICT`/`P2_016_SELF_HANDLING_STATE_CONFLICT` 回执的首次返回与重放，不再映射为 503） |
| 413 | 请求超过 16 KiB |
| 503 | 关闭、缺必要 schema、配置/proof 不合法（不写 FAILED）、目录不可用/2s 超时/资源超限（不写 FAILED）、暂态存储故障（`WORKBENCH_STORAGE_FAILED`，`retryable:true`，不写 FAILED）、已存 `P2_016_ACTION_FAILED` 或存储类失败 |

422 不使用。稳定错误沿 `P2_016_*` 公共约定；可能提交过的选择命令不能仅凭 code 或 HTTP 状态清除原操作。

## 5. 服务端身份验证 Port（不是公开 REST）

[Port 类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)与[私有 envelope Schema](../../../contracts/workbench_reporter_verification.schema.json)仅用于受控服务端适配。宿主固定 application、directorySourceScope，以及来自现有映射 authority 的 `mappingConfigHash,mappingProofRef,proofKind,validationProfile`；GET 可不配置 verificationAuthority，VERIFIED POST 必须配置并校验。`SYNTHETIC` 只允许 `ISOLATED_TEST`，`LIVE` 标记不构成现场或发送授权。

身份复用既有 `YxxIdentityMapping` 的 `VERIFIED_DELEGATED_MAPPING/configHash`、`YxxMemberScope` 的 corp/app/canonical scope/proofRef、Directory Provider/Store 与显式 ProviderUidResolver。第三方 user_id、wecom_id、官方 open_userid、Bot UID、姓名或手机号没有自动等价关系；directory.identity_binding 本身也不能证明目标应用账户或消息可达性。

`verifyAuthorizedCandidate` 接收当前 principal、受控 application/目录 scope、原 selection、AbortSignal，及以下互斥用途：

| 用途 | 服务器传入 | Port 成功返回 |
| --- | --- | --- |
| `ADMISSION` | `committed_target_scope:null` | 当前完整 `proof` |
| `READ_COMMITTED` | 从原账本关联 Intake 取得的原 `YxxMemberScope` | 与该原目标精确相等的 `target_scope` |

共同返回闭合字段为 `schema_version:1,purpose,selection,application,directory_source_scope,actor_principal_id,object_access:ALLOWED,authorized_at,authorized_at_epoch_ms,valid_until,valid_until_epoch_ms`，再只允许各自的 proof 或 target_scope。目录等待在数据库事务外；返回后、进入受理事务及回复前按实现重验权限和证明。

ADMISSION 同时检查：用途/selection 精确匹配；envelope/proof actor 为当前人员；两层 corp/app、目录 scope 与宿主相同；mapping hash、scope.proofRef、proofKind 匹配受控 pin；账户 ACTIVE、绑定 VERIFIED；reachability.target_scope_hash 与同目标应用的 proof.scope.scopeHash 相同。STALE/CONFLICT、停用、跨对象/应用或重核失败不能降级或换人。REACHABLE 必须有该目标的独立非空可达性 proof；ACTIVE、目录存在或可登录均不能替代。

`candidate_version` 使用既有 `hashP2016` 稳定 canonical JSON，精确输入为：

```text
{candidate_ref,scope,mapping_config_hash,verification_method,profile_source,
 directory_source_scope,directory_snapshot_version,profile_at_report,
 binding_proof_ref,account_status,binding_state,proof_kind,
 reachability:{status,target_scope_hash}}
```

GET producer 与 ADMISSION producer 基于同一现有权威生成/重算，宿主再次重算。profile 包含报修时姓名、部门；scope 不能从姓名/手机号生成。授权/过期时刻、可达性检查时刻与其短期 proof_ref 不参与版本，避免时钟推进制造版本冲突；稳定资料、绑定或可达性观察改变会使原选择提交返回 409。

绝对时刻采用 Asia/Shanghai 无时区后缀秒精度字符串和 epoch 毫秒字符串双值，须由[时间合同](../../../app/server/src/platform/time-contract.mts)验证一致，不能用 Date.parse 猜时区。授权/验证不能在未来，返回时授权不超过 5 分钟；`0 < valid_until_epoch_ms-authorized_at_epoch_ms <= 300000` 且当前时刻未过期。proof.verified_at 与授权时刻相同，reachability.checked_at 不晚于它且间隔至多 5 分钟。envelope 最多 16 KiB；畸形、错 pin、错 actor/app/目标或时间不自洽拒绝，不制造成功。

READ_COMMITTED 只证明当前可读原对象：target 必须与原持久目标一致，不要求旧 candidate_version 等于最新目录版本，不重建 profile/reachability 或改写原结果。原 ADMISSION 的过期时钟不被当成新的授权。实现：[候选边界](../../../app/server/src/workbench-reporter-candidates.mts)、[proof 解析与原目标](../../../app/server/src/workbench-reporter-verification.mts)。

## 6. 受理规则、MANUAL 复核与来源展示

明确症状经现有纯规则/安全动作执行器进入 Unified Ticket Core；Ticket 状态与编号取 Core，Review 取原队列。高风险、规则不可用、咨询或缺少可判现象沿原路由进入必要 Review。MANUAL 入口的 `WBINT_T17_MANUAL_SYMPTOMS/1.0.0` overlay 只将实际症状“无法打印”映射到既有 `PRINT.NO_OUTPUT`，委托原 AliasResolver、FaultTaxonomyResolver 和规则路由，不修改 BOT/WEB 默认 profile、旧词表或历史规则。

局部 `workbench-manual-print-affirmation/1.0.0` 排除明确否定、纯词义/假设提问；电话转述“打印机无法打印”和“打印机无法打印怎么办”仍可生成症状。原描述、Source 引用、source/input hash 保留；safe_result 的 classification_source 记录实际 base/overlay ID、版本、hash、new_alias_applied 与 affirmation_gate_version。engine=`workbench-manual-rule-adapter/1.0.0`，policy=`workbench-manual-safe-route/1.0.0`。缺少可判现象保留 `NEEDS_DESCRIPTION` 并同事务追加既有 `ENQUEUE_MANUAL_REVIEW`，不伪造已建单或发送催问。见[规则适配](../../../app/server/src/workbench-manual-report-policy.mts)。

受理同事务保存原 Intake、Journey/Leg、Decision、Core 或必要 Review、公开资料快照及核实分支 private ADMISSION 观察。不会凭空建立 Channel Message、Conversation、Reporter Access、Communication/Notification Outbox/Delivery；AI 和 Sender 不参与。Core 标题/Intake 摘要沿 200/500 UTF-16 单位上限取完整 Unicode 字符前缀，原描述与 hash 保持。

`GET /api/manual-reviews/{reviewId}` 在当前 Review/Journey 权限与保留期内返回 `material_basis.source_kind:MANUAL`、固定来源 revision 1、原描述材料 `manual:{intakeId}`，不套用 Bot 消息窗口改写原 Decision。`manual_report` 是以下闭合联合：

| 字段 | 手填 | 核实选择 |
| --- | --- | --- |
| 公共字段 | 两者均含 `source_kind:MANUAL_REPORT,source,description,location,actor_principal_id,manual_contact_required,external_notification:false` | 同左 |
| `identity_source` | `HAND_ENTERED` | `VERIFIED_DIRECTORY_SELECTION` |
| `reporter` | `{verification:UNVERIFIED,name,contact,department}` | `{verification:VERIFIED,name,departments}` |
| `notification_eligibility` | 不存在，manual_contact_required 固定 true | ELIGIBLE 对应 false；NOT_REACHABLE 对应 true |

见[联合资料 Schema](../../../contracts/workbench_manual_report_projection.schema.json)、[核实资料 Schema](../../../contracts/workbench_verified_manual_report_projection.schema.json)、[原资料读取](../../../app/server/src/workbench-manual-report-source.mts)。核实公开资料不含联系方式、raw 成员 ID、candidate ref、scope/hash、配置或 private proof；T17 联系资料仅在原获权 MANUAL 材料范围内展示，仍未核实，不能用来推断 Person/WeCom 身份。后续目录改名/调岗不更新任一报修时快照。

正式复核页独立显示报修主体与代录主体；仅 actor UUID 等于当前 principal 时取当前工作人员名称，其它 actor 保留实际标识，不按姓名猜身份。看板/列表/详情统一显示“电话代录/现场代录”，核实选择附“本次已核实”，手填附“身份未核实”。沿既有读取权限和保留期，不通过回执授予额外权限，也不为展示查询当前 Directory。[聚合](../../../app/server/src/web01-workbench-query.mts)、[复核 facade](../../../app/server/src/p2-016-manual-review-facade.mts)、[复核 UI](../../../app/pc-admin/src/features/manual-review/ReviewWorkspace.tsx)。

MANUAL 复核沿原账本、材料 capture hash/provenance 和事务，仅执行适用的 APP_ONLY 数据库动作。`CONFIRM_TICKET_ELIGIBLE`/`CLASSIFY_SERVICE_REQUEST` 将原 Intake request_type 设为 INCIDENT/SERVICE_REQUEST，再创建原生 Core QUEUED、未分配工单；另外六种合法结论不建单。所有结论保留原来源和 Decision，不自动接单或发送通知；BOT/WEB 原权限、材料和通知语义保持。

## 7. 正式表单、草稿与未知结果

[草稿与待核对入口](../../../app/pc-admin/src/features/manual-report/ManualReportOperations.tsx) 在未启用本用途恢复时不读取本机列表。启用后按当前员工和用途分开计数。仅打开草稿时[核对当前权限并读取必要摘要](../../../app/pc-admin/src/features/manual-report/manual-draft-preview.ts)，本人模式另核对原组。切换前先完成可写内容的保存，原操作未定时先验证其留存。满额进入管理，取消丢弃不修改任何稿件，确认删除再次核对归属、修改记录和编辑权。其他窗口正在编辑的稿件只可查看。待核对只显示办理模式、时间和核对入口，不从服务端返回浏览器存储目录。

表单通过授权候选 combobox/option 明确选择，提交仍由服务器重新核实。SEARCH 对象拒绝只触发当前创建能力重读；仍获权则保留描述、位置、来源和姓名，用户可以明确改为手填。已发 POST 的拒绝按第 4 节确定信号/UNKNOWN 规则处理；不能把“目录不可用”自动转为未核实提交。

草稿复用 T03 当前浏览器 AES-GCM、不可导出 key、最多 20 份/每份 16 KiB、首次保存后固定最长 24 小时。scope 绑定 principal、intake、随机本机草稿 UUID 和 manual-report 用途。该 UUID 只标识浏览器草稿，真实 Intake UUID 仅由受理返回。恢复先核对当前账号和创建能力，只保存业务密文，不保存 Cookie/CSRF 等凭据。

同一员工在本机的普通代录与本人处理合计五份未提交稿。按最后保存时间列出，初始空白、空白字符和未上屏组字不占位。切换模式时先按新作用域加密并校验，再以版本和权限代次为条件在同一个 IndexedDB 事务中替换，沿用原首次保存时间。另开时先等当前稿保存。五份上限在事务内校验，持有原操作标识的待核对副本不占这五份，仍受共用密文库与操作库各 20 行的限制。容量或存储异常显示未保存，不挤占其他草稿。撤销代录权限时清除该员工两种用途的敏感内容，不清除仍获授权的其他用途。

同稿编辑权按员工和本机草稿 UUID 互斥，普通与本人处理共用。另一窗口可在授权后只读查看，点击「切回原窗口」会发出聚焦请求。浏览器可能限制自动切换，仍可手动切回。每次取得编辑权都生成新的随机代次，保存在原 IndexedDB 的 control 内。正常离开等最后的保存结束再释放，页面关闭时浏览器也会释放该代次的 Web Lock。浏览器支持检查锁时可识别已消失的页面，其他情况等待占用失效。每 8 秒尝试续期，30 秒失效。失效后点击「重新尝试编辑」重新验权、争取编辑资格并读取最新已存版本，不把休眠前未保存的输入自动覆盖到新版本。

[编辑状态](../../../app/pc-admin/src/features/drafts/use-manual-editor.ts)只作界面提示。[本机存储](../../../app/pc-admin/src/features/drafts/encrypted-drafts.ts)在写入、切换、丢弃和回执清理事务中校验当前编辑代次，发起受理前另核原命令与已保存版本。存储失败时不另发命令。广播只用于失效和请求切换窗口，不含姓名、电话或描述。退出、失权时随对应作用域一并清理占用，避免旧持有者续期。旧客户端不识别新占用协议，版本回退前需先停止编辑并关闭旧窗口。

旧固定槽位 `00000000-0000-4000-8000-000000000072` 按用途分别迁入。打开对应稿时以原权限读取，校验旧载荷和原处理组，在新 UUID 下重新加密、解密比对后原子转存。中断保留原槽位或已完整提交的新槽位。未定命令沿原作用域核对，旧选择意图不推断成员。关闭恢复后不再写入新稿，保留既有副本。升级前的客户端不识别分稿，不应在旧端覆盖或清除这些副本。

- 未提交的旧候选只保存选择意图，刷新后需重新选择成员或明确手填。关闭候选时不能静默变为手填。
- 新目录中明确核实的选择沿[加密草稿扩展](../../../app/pc-admin/src/features/manual-report/saved-reporter.ts)保留当时人员、科室关系、核实时间和字段来源，以及本单回拨号码、手改标记和原处理组。普通与本人处理互切仍沿用同一槽位。先确认主体、创建权限、原处理组和当前人员资料读取资格再展示。组不再适用时不代选其它组。手填沿用的目录字段仍按原人检查，不能通过切换到手填绕过权限。
- `POST /api/workbench/reporter-directory/draft-access` 是使用原登录、同源校验和 CSRF 的只读请求。仅接收 `directory_version`、`person_ref`、`department_ref`、`relationship_ref`、`selection_ref`，不接受客户端提供的姓名、电话或授权结论。仅在代录、草稿恢复和目录选择启用时可用。响应只含 `phone_allowed`、`sex_allowed` 两个布尔值。当前关系或授权不符时不返回资料。应用在只读事务内验证原关系与原绑定，无目录重搜、外部取号或受理操作。超过短期核验有效期时可按现权查看未过期草稿的上次记录，保存时仍须重新核实。
- 已提交结果未知：只保存一次原命令 body、selection ref/version 和 UUID；不得修改原意图、重新选择覆盖或自动 POST。正文过期后仅保留 opaque 操作标识，支持用户显式 GET 或重连只读核对。
- 成功、主动丢弃、退出、真实失权和过期沿原 T03 清理。清理尚未确认时禁止新提交；新意图仅在原结果确定及清理条件满足后建立。

沿 T38 authorization epoch/transport fence，新提交先核对连接事实；只读原操作核对不产生新命令。实现：[表单](../../../app/pc-admin/src/features/manual-report/ManualReportForm.tsx)、[本用途草稿](../../../app/pc-admin/src/features/manual-report/use-manual-report-draft.ts)、[API client](../../../app/pc-admin/src/api/client.ts)、[闭合 codec](../../../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mts)。

## 8. 数据库、迁移、资源与关闭方式

T17 的 [042](../../../database/migrations/042_workbench_manual_reports.sql) 在同一 Intake 保存人工来源、描述/Reporter 未核实快照、authenticated actor 与原命令引用。T18 的 [045](../../../database/migrations/045_workbench_verified_manual_reports.sql) 增加 nullable `manual_reporter_verification`，约束闭合 VERIFIED public snapshot 与 private envelope 一致；[051](../../../database/migrations/051_workbench_verified_manual_report_candidate_ref_check.sql) 前向修正 candidate_ref 检查为独立长度 32–256 与同 ASCII 字符集，不缩窄 HTTP/JS/Schema 合同、不删除 CHECK。两份历史 SQL 原字节不改，不回填旧 UNVERIFIED、不新建长期身份或 Ticket 事实源。

公开入口是 [migrateWorkbenchVerifiedManualReports](../../../app/server/scripts/workbench-verified-manual-reports-migrate.mts)（模块 API，非 HTTP）：

```text
migrateWorkbenchVerifiedManualReports({databaseUrl, mode?:'check'|'apply'})
→ {status:PENDING|APPLIED|NOOP_ALREADY_APPLIED,
   migration_id:'045_workbench_verified_manual_reports'}
```

默认 `check` 不写 schema/ledger，缺 045 或 051 返回 PENDING，完整一致返回 NOOP_ALREADY_APPLIED。`apply` 校验原 042 前置及两份 SQL checksum，在原 advisory lock 与单事务内按 045→051 补缺项；齐备为 NOOP，checksum 冲突或缺前置拒绝。root migration_id 保持兼容，status 代表整条所需链；函数的独立 max1 pool 在 finally 关闭。运行时基础代录要求 033/042；VERIFIED POST 在调用 Directory/创建 receipt 前要求 045 与 051 都有迁移记录，缺项为 503。普通宿主 readiness 的手填项不代替核实选择的写入前检查。

资源维持单 App/Worker、Gateway 单活动连接、SSE 默认 32、共享 pool max4/总预算建议不超过 8。T18 搜索与核验共用一个目录在途位，整次等待加解析上限 2000ms；每 principal 每 60 秒最多 10 次，最多 128 个活跃速率主体、惰性清理，无无限队列或后台全量同步。超时会 abort；适配器忽略 abort 时，在原 Promise 真正结束前继续占用唯一在途位。没有新增常驻 worker；仅使用有界请求 deadline timer。

关闭 `workbenchReporterCandidatesEnabled` 停止候选搜索和核实 POST，保留原快照/账本，既有手填与 GET 回执继续按各自开关和权限工作。关闭原代录用途停止其入口；关闭恢复能力停止本用途 GET 回执。恢复/结构修复使用前向迁移，不能 drop 旧事实、修改旧 SQL、重写历史 proof 或撤掉约束。真实目录/映射适配、外部发送、用户库、部署、full/certify 和 Gate 启用沿原独立授权边界。

## 9. 验证与历史导航

本页只记录当前合同。实际 head、case 结果、历史 RED/SETUP_FAILURE/NOT_REACHED、资源清理与整票收口统一查阅 [T17](../../../plans/admin-workbench-integration/execution/t17.md)、[T18](../../../plans/admin-workbench-integration/execution/t18.md) 执行记录；不能因存在测试文件或实现就推导 PASS。

| 风险/入口 | 主要测试源码 |
| --- | --- |
| 手填、规则、复核与原回执 | [T17 HTTP](../../../tests/wbint-t17-manual-report.integration.test.mts)、[规则](../../../tests/wbint-t17-manual-report-policy.test.mts)、[风险](../../../tests/wbint-t17-manual-risks.integration.test.mts)、[回执](../../../tests/wbint-t17-manual-receipts.integration.test.mts) |
| 候选 GET、核实 POST、正式选择资料 | [GET](../../../tests/wbint-t18-reporter-candidates.integration.test.mts)、[POST](../../../tests/wbint-t18-verified-selection-admission.integration.test.mts)、[生产 bundle](../../../tests/wbint-t18-normal-verified-form.browser.test.mts)、[聚合标签](../../../tests/t18-verified-summary.integration.test.mts) |
| Proof/预算、重放/撤权/回滚、迁移 | [proof/resources](../../../tests/t18-candidate-proof-resources.test.mts)、[admission boundaries](../../../tests/t18-verified-admission-boundaries.integration.test.mts)、[迁移入口](../../../tests/t18-required-migrations.integration.test.mts) |
| 拒绝与恢复 | [明确回退](../../../tests/t18-candidate-refusal.browser.test.mts)、[选择与 UNKNOWN 恢复](../../../tests/t18-selection-recovery.browser.test.mts)、[拒绝 codec](../../../tests/t18-rejection-contract.test.mts)、[拒绝账本](../../../tests/t18-rejection-ledger.integration.test.mts)、[提交后拒绝](../../../tests/t18-postcommit-refusal.browser.test.mts) |

## 10. 代录后由本人立即处理（WBINT-T19）

### 已核实目录成员 v2

[MRD-12](../../../plans/manual-report-directory/tickets/12.md) 复用 `POST /api/workbench/reports/take-and-start` 和原工作台命令回执。请求是[普通目录代录 v2](manual-directory-admission.md)的完整正文，另在顶层增加必填的 `resolver_team_id`。字符串以大写英文字母开头，后续只允许大写英文字母、数字和下划线，最多 64 个字符。沿用同源、CSRF、16 KiB、UUID 幂等键及权限检查。除 v2 普通受理的授权和 088 外，必须开启 `ticketSelfHandlingEnabled` 且原本人处理结构已就绪。关闭任一用途即可停止新复合受理，不需要额外迁移。

员工通过 `GET /api/workbench/reports/self-handling-context` 读取可用处理组，即使只有一个组也须主动选择。服务端不默认分组。管理员同样必须实际属于所选在用组。核实前、等待后及提交前重验当前主体、工作台会话、组资格和原报修人。复用已提交回执时不重新取号或修改原人。

| 结果 | 处理 |
| --- | --- |
| 202 首次成功、200 原意图重放 | [核实结果](../../../contracts/workbench_manual_report_self_handling_contracts.d.ts)保留原身份和联系资格，`ticket.status` 为 `IN_PROGRESS` 且 `review` 为 null。一次提交包含原受理、唯一工单、首轮责任及开始事件 |
| 409 `P2_016_SELF_HANDLING_REVIEW_REQUIRED` | 需要复核，尚未受理。即使规则还要求最小工单，也一并回滚受理、工单、复核、联系方式及业务事件。响应含 `ok:false`、`error.retryable:false` 和 `replayed`。原 UUID 只读核对得到 `FAILED` 同码。保留字段和原选择，只有工作人员明确切回普通办理后才以新 UUID 提交 |
| 409 `P2_016_REPORTER_CONTACT_CHANGED` | 沿用普通 v2 的同人差异确认。明确未受理时按原操作确认，不自动改号、改组或切换办理方式 |
| 409 `P2_016_COMMAND_CONFLICT` | 不可用已提交或确认失败的 UUID 改组、改人或改为普通办理 |
| 400、401、403 | 缺组或格式非法、会话失效、成员或组无权。不得据此重选默认组 |
| 503 或未收到可靠响应 | 保留原意图和原 UUID，开启恢复后仅通过 `GET /api/workbench/reports/commands/{commandId}` 核对。不得从客户端补发第二条开始命令 |

服务端入口见[代录服务](../../../app/server/src/workbench-manual-reports.mts)和[原首接事务](../../../app/server/src/workbench-ticket-self-handling.mts)。[隔离 HTTP 验证](../../../tests/wbint-t19-manual-self-handling.integration.test.mts)覆盖重复点击、回执丢失、混合复核、组失权和最后实时事件等待期间的会话到期。

### 手填 v1

以下为 v1 入口及其[原执行记录](../../../plans/admin-workbench-integration/execution/t19.md)。v1 仅接受 UNVERIFIED 手填报修人。已有 VERIFIED_SELECTION 意图必须沿 T18 明确操作，不能静默改人、降级或转成复合命令。

| 方法与路径 | 合同 |
| --- | --- |
| `GET /api/workbench/reports/self-handling-context` | W、READ ONLY；当前创建权限和真实活动组成员资格。闭合 `{can_take_and_start,resolver_teams:[{id,name}],manual_contact_required:true,external_notification:false,draft_recovery_enabled}`。稳定按 id 排序、最多 100 组；超过上限明确 503。仍有创建权但无合法组时返回 false 和空数组，真实失权返回 403 |
| 同一 GET 的 `?resolver_team_id={原组}` | 只允许这一单值参数。恢复时精确核验已捕获组的当前有效成员资格，不以有界候选列表缺项认定失权；未获权组 403。返回同一闭合 context，仅含该组，不扩大候选页或权限 |
| `POST /api/workbench/reports/take-and-start` | W、同源 Origin、CSRF、16 KiB、UUID Idempotency-Key 与 body 一致。T17 原闭合 body 增加必填 `resolver_team_id`；首次完成 202、同原意图重放 200。处理人固定为当前认证人员 |
| `GET /api/workbench/reports/commands/{commandId}` | 原 MANUAL 用途只读 UNKNOWN／FAILED／COMMITTED 核对。按原主体、当前创建权、当前真实会话有效期及原恢复开关重新核验，不写账本或发送命令 |

输入 [Schema](../../../contracts/workbench_manual_report_self_handling_command.schema.json)、[context](../../../contracts/workbench_manual_report_self_handling_context.schema.json)、[结果](../../../contracts/workbench_manual_report_self_handling_result.schema.json)和[类型](../../../contracts/workbench_manual_report_self_handling_contracts.d.ts)保持原合同。成功仍为闭合 ManualReportResult，必须有 `ticket.status=IN_PROGRESS`、`review=null` 和 `result_code=TICKET_ELIGIBLE|SERVICE_REQUEST`。无现存 Ticket 的新报修只接收 `schema_version:1`，不接收虚构 expected_version 或浏览器 actor／状态／身份绑定。

两个入口同时要求显式启用 `workbenchManualReportsEnabled` 和 `ticketSelfHandlingEnabled`，以及原 033／039／042 readiness。ADMIN、DISPATCHER、HANDLER 均须具有当前创建权，并实际属于所选活动处理组；ADMIN 身份不替代成员资格。选组可不同于 Core 默认组，多组必须明确选择。receipt、人员／角色／成员／组、Ticket 和业务锁等待后重新核验；最终真实 session 行锁结束后，在事务提交前用新语句重验物理有效期，退出或到期不能只改变响应而留下已提交业务。

沿原 `WORKBENCH_MANUAL_REPORT` 用途和 `P2_016:<actor>` scope，在同一账本事务及业务 savepoint 内持久化 Intake、来源快照、Journey／MANUAL Leg、Decision、唯一 Unified Ticket Core、显式 accept→start、首轮 cycle1 和 created→accepted→started 追加事件。新 canonical action 为 `manual-report-take-and-start`；普通 `manual-report` canonical、hash、receipt 结果保持。相同 UUID 跨 action、改组或改正文返回 409；同原 UUID 的并发或重放只有一个受理和 Ticket。

规则要求 Review、没有合法最小 Ticket 或不能承接（`P2_016_SELF_HANDLING_STATE_CONFLICT`）时，业务全部回滚并保存原稳定 `FAILED` 回执，首次与重放均返回 `409`（不再映射为 `503`），失败重放不重新执行。原始报修人、代录人和本次处理人分别来自手填快照、真实认证人员和实际责任事件。PHONE／ON_SITE 来源独立保存。没有新增 Person、长期 Ticket／owner／receipt 表、SQL／DDL 或虚构 Conversation；也不生成外部通知、Communication／Outbox／Delivery 或 Reporter Grant。工作人员仍须人工联系报修人。

正式页面为 `/workbench/app/reports/new?handling=self`，从原新报修表单明确选择“由我处理”，再明确选择本人处理组。已核实选择和未定操作不能被模式切换覆盖。成功文字只描述该次命令的历史结果；后续合法转派或完结不会改写原回执，当前状态、责任、版本与轮次仍须在原获权 Ticket 查询中读取。

草稿复用 T03 当前浏览器 AES-GCM、不可导出 key、每份 16 KiB／最多 20 份及首次保存固定 24 小时；使用独立 `manual-report-self-handling` 用途，切换模式沿用同一份本机草稿 UUID，保留完整输入、原组与一次性原 UUID。恢复先核验当前人员、创建权和精确原组；目录不参与 UNVERIFIED 分支。UNKNOWN 只允许按原 UUID 显式或重连 GET 核对，不能自动 POST、换 UUID／组、降级普通受理或串行补旧接单。401／403／404、可信撤权或过期清理敏感明文／密文，仅保留规定 opaque 未定操作标识；网络／5xx 保留真实未定原意图。异步保存或清理的迟到结果受原 generation／当前 capture 围栏约束，不能覆盖后来的撤权或新意图。清理未确认时禁止新提交。

实现：[原代录服务](../../../app/server/src/workbench-manual-reports.mts)、[表单](../../../app/pc-admin/src/features/manual-report/ManualSelfHandlingForm.tsx)、[独立用途草稿](../../../app/pc-admin/src/features/manual-report/use-manual-self-handling-draft.ts)、[闭合 codec](../../../app/pc-admin/src/contracts/workbench-manual-self-handling-browser-contracts.mts)。资源沿单 App／Worker、Gateway 单活、SSE32、共享 pool4／总预算8、单表单 in-flight1，无新常驻 worker。关闭任一入口依赖停止新复合命令，已存受理、责任、轮次、事件和原回执保留；原 GET 核对按自身代录／恢复开关及现权工作。显式关闭 `workbenchManualReportDraftRecoveryEnabled` 停止本用途恢复和 GET 核对，保留手填受理和已存事实。

原 first 4280B 的真实 404→202、正式 bundle 控件 RED→GREEN、后续真实权限／会话／恢复风险和当前必要消费者结果见执行记录及 D 盘原件。历史失败、observer 错误与未到达断言均保留。本地隔离验证不等于真实目录、外发、部署、full／certify、阶段 Gate 或生产批准。

### SOURCE 准备历史（保留原记录）

以下各次有限 SOURCE 同步记录描述其当时尚未实施、NOT_RUN 的事实；当前状态以上文和最新执行记录为准。


### 2026-10-14 SOURCE 同步与后续验证边界

本票只普通同步固定 Root `b5808ee88ee749df61a6a82708d1d5bd26971743`。四份候选合同与原首 HTTP 输入、首次202／重放200及原 UUID 断言保持原字节；继承当前 T17／T18、共享 fixture 和后续业务模块，不预补 take-and-start／context／表单。当前候选仍只含原 UNVERIFIED 分支，不能以 T18 已完成推导核实复合处理已具备，也不能擅自自动回落为手填或普通受理。

本次无 SQL／DDL；上文“计划无新增SQL”仍是待验证设计，旧 admit 用途与 042 receipt 约束的技术适配尚未证明。未来 WHOLE 先以同一真实编译候选和原正向首例验证公开 POST，受理、唯一 Core、有效组本人承接／开始及原账本同事务完成；Reporter、Recorder、Handler、电话／现场来源保持独立，禁止虚构 Conversation。七项验收全部 PENDING，types／build／tests／PG／HTTP／production browser 与资源清理均 NOT_RUN，默认 false、现权与预算不变；当前不宣称接口挂载或业务验收通过。完整原件、真实 merge 冲突及后继身份见[本票 SOURCE 同步记录](../../../plans/admin-workbench-integration/execution/t19.md#2026-10-14-固定-rootb580-的有限-source-同步)。

本次 Source 保存还区分两种字节表示：旧 `git archive` 导出可带 CRLF，不称真 Git blob canonical；原记录和失败保留，新 `git-canonical-forward/receipt.json` 以固定对象 `cat-file --batch` 做前向绑定。原首及四个候选合同前后物理字节与 Git blob 均不变，没有归一化测试、合同或历史原件；该表示更正不构成业务运行或验收。


### 2026-10-14 固定 Root6dfe 的有限 Source 交接

仅同步固定Root6dfe0ffda54358889e406bde0d17bde3d5e44604与原T19冻结Source，原四候选合同、原first4280B／65690e2b及helper不变；没有挂载新API或实施表单。原七全PENDING，运行与资源清理全NOT_RUN；未来WHOLE先合入届时最新Root，再用同一真实制品执行原正向首例。

T33新Conversation receipt用途用P2_006_DELIVERY:<actor>，MANUAL原用途／P2_016:<actor>和普通canonical hash保持。061保有效旧资源predicate，不把Ticket／MANUAL套入Conversation控制，不授当前创建、组、Ticket READ或核对权。T19仍须在原MANUAL同事务／savepoint内真实受理、新Core和accept→start；原UUID跨action／改组冲突、锁后当前授权、UNKNOWN只读核对与闭合原结果沿上文合同。Ticket复合ACK或Conversation envelope不能替换ManualReportResult。有限源码分析未发现必须改变四合同或新增DDL的依据，不预造首例或机制；旧admit／042技术适配仍待真正WHOLE证明。

固定Root630／160／364与T19原一入口、四资源形成631／160／368并集。SQL45、历史合同／Evidence、用户原件、旧Source／未运行身份保留。真实merge和完整保护见[本票执行记录](../../../plans/admin-workbench-integration/execution/t19.md#2026-10-14-固定-root6dfe-的有限-source-同步)及D盘新交接。

### 待核对操作与网络恢复

[MRD-24](../../../plans/manual-report-directory/tickets/24.md) 沿用原 GET 接口与已有的创建、会话和原对象终检。恢复开启时，普通与本人处理的待核对操作按当前账号及用途单列，冻结原 UUID、办理动作、组与正文。普通草稿的五份额度不包含待核对操作，操作仍有本机共享上限。另开前重新读取同一作用域的原操作并验证密文中的命令号。正文过期后仅按原权限使用保留标识。未保全、记录变化或清理失败时不能通过此入口换单。

[在线核对](../../../app/pc-admin/src/features/manual-report/manual-receipt-checks.ts)只监听浏览器恢复联网，不因刷新页面发起核对。一次最多检查本机 20 条操作，优先当前项，串行读取。两轮至少间隔 30 秒，每次读取有 8 秒上限。自动与人工入口共享按员工和原 UUID 划分的窗口锁。必须重新确认当前登录主体，不跨窗口转发回执正文。当前项按有效结果结算，其他操作只在本页标记已有结果，重新打开后仍按现权读取。UNKNOWN 和暂时不可用不释放原操作。仅已确认的失败经本地清理后可以显式发起新意图。
