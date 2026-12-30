# 新报修通讯录发布与更新

对应 [首次发布](../../../plans/manual-report-directory/tickets/04.md)、[定时更新](../../../plans/manual-report-directory/tickets/05.md)和[管理员主动同步](../../../plans/manual-report-directory/tickets/06.md)。已发布目录的按人授权、科室过滤、响应预算及游标失效见[报修人候选检索](reporter-suggestions.md)。

## 开启条件

首次与定时更新沿用 [036 目录结构](../../../database/migrations/036_p2_007_third_party_staff_directory.sql)。可选的主动同步另需 [086 队列与审计](#开启与回退)。启用 `pinyinEnabled` 另需 [087 检索键](reporter-suggestions.md)，两项独立。人工版配置中省略 `workbenchReporterDirectory` 或设为 null 即关闭。只有在组织范围和第三方读取已获授权时，才按下面的示例配置获准根和全部首层子树。以下均为合成值。

```json
{
  "workbenchReporterDirectory": {
    "rootRef": "synthetic-approved",
    "departmentIds": ["a"]
  }
}
```

Worker 用已有的 `THIRD_STAFF_INFO_SYNC_KEY` 读取组织树。该用途不向 App 或 Gateway 提供密钥，不打开工作人员授权、报修人取号、头像或自动关联。先核对第三方能按批准的 parent_id 返回完整树，所有节点都有 users 和 children 数组，空数组也应保留。首层部门标识必须与批准集合完全相同，授权覆盖其下属子树。不能验证此合同的现场保持关闭。

## 同工号的人员隔离

默认严格拒绝重复工号。2026-12-30 经用户确认，可在获准的报修人范围内将 `workbenchReporterDirectory.quarantineEmployeeConflicts` 设为布尔值 `true`。这项策略仅用于报修人同步，员工登录目录和企微成员映射维持原规则。

先验证完整组织树，按人员键合并多科室任职，再对工号去掉首尾空白并忽略大小写。两个或更多不同人员共用一个工号时，整组人员和他们的所有科室关系都不进入发布快照和拼音索引。其余人员正常发布。既有停用记录只保留撤权所需的键，没有可检索的关系。上游恢复唯一后，下一次完整同步重新判定，不自动恢复已撤销的资格。

Worker 成功发布后输出 `REPORTER_DIRECTORY_EMPLOYEE_CONFLICTS`，只附冲突工号组数、人数和关系数。管理员在运维日志中查看，核实时通过获准的源系统处理。不得按返回顺序、姓名或号码选定某人。整批冲突、异常缩减、结构缺失、重复关系、超限及写入失败仍保留上次有效版本。关闭隔离后如仍有冲突，下次同步恢复整批拒绝。

## 定时与补试

沿用现有 Worker 循环，首次启动立即检查，运行中至多每 15 秒检查一次。按服务器北京时间每天 00:00 一轮，不再于正午发起。计划使用数据库的上海时间，固定在该轮起点后的第 5、15、30 分钟补试。进程唤醒时间只影响本次检查时刻，不推迟下一轮。打开表单、键入姓名或查询状态都不触发拉树。

运行记录沿用 036 的 `directory.sync_run`。以同范围开始时间所在的北京时间自然日确定计划轮次，以最近已经过的尝试时点确定本次机会。已有目录时，恢复只在 00:00 至 01:00 前执行最近一次到期机会。01:00 起不追跑，等下一次零点或管理员主动同步。没有成功版本的首次初始化可以立即进行。当前快照的成功时间已经覆盖本轮时直接跳过，时钟回拨也不会重做。当前机会已记录失败则等待下次机会。错过多轮不会逐轮回放。过期领取或显式停用导致的中断允许接任，不能让迟到结果覆盖后来版本。

关闭目录配置并重启兼容服务可停止本用途。关闭中的在途拉取会收到取消信号，撤销后不再定时发起读取。历史成功版本不会随关停或重试耗尽被清空。

## 数据和撤权

按验证环境、企业、应用、根和首层授权集合隔离 source_scope。Worker 在首次无版本或更新到期时领取同一范围唯一的运行记录，释放数据库连接后拉树。领取 90 秒过期，只有当前在途记录可在同一事务内更新 036 的部门、人员、归属、当前版本及成功时间。上游标明部分结果、重复关系、部门循环、超限、人数或部门数不足前一版本一半时拒绝发布。此缩减保护是初始工程阈值，现场调整需单独核验。没有完成标记和数量的上游无法仅靠结构判断遗漏，须先核实供应方返回完整树的保证。

公开检索投影只保存人员和工号键、姓名、状态及组织结构，不写电话、头像、企微账号和性别原值。获准的[加密联系资料](reporter-selection.md#独立回填)使用单独的受限表。按人员键去重，保留多科室。内容未变化时不替换当前行或重置版本发布时间，只更新成功检查时刻和运行记录。替换时旧绑定失效，不复制旧资料。已知停用状态不能被新树的未知值重置。新版本读取按 source_scope 和 snapshot_version 同语句关联，并排除 INACTIVE。名单和未知状态均不能证明绑定、取号或通知资格。检索前还须按当前权限裁剪。

## 管理员读取

仅具备管理员权限并已配置此用途的会话在 bootstrap 收到 `reporter_directory_status_enabled=true`。主动同步关闭时，设置中的“报修人通讯录”只调用 `GET /api/workbench/reporter-directory/status`，不接受参数。最终读取语句核对原会话、主体和当前 ADMIN 角色。无权限或已失效按工作台 401/403 处理，不下发组织树或成员明细。

成功响应仅有 `last_success_at`（北京时间 YYYY-MM-DD HH:mm:ss）、`departments`（部门数）和 `members`（上次发布的去重成员数，含停用记录）。尚无版本时分别为 null、0、0。检查失败不清除旧版本。无可用版本时仍可手填。关闭后重启兼容 App 与 Worker 即停止本用途，不能据此清理原目录或更改其他授权。

## 同步时效

以最近一次成功的 `fetched_at` 为准，失败、中断、进程重启和查询均不刷新时间。超过 24 小时设置页提示同步异常，超过 7 天两种代录表单都轻量提示“通讯录数据较旧，请核对联系电话”。两种情况均保留最后成功版本及可用回拨号码。成功同步即使内容相同也重置时效，页面刷新状态后撤除提示。撤权、停用、离职和身份冲突不因旧版本继续使用而例外。

## 主动同步与运行历史

设置 → 工作台管理 → 报修人通讯录。仅当前有效管理员在开启后收到额外的 `reporter_directory_sync_enabled=true`。下列接口均使用工作台登录 Cookie 和 `Cache-Control: no-store`，逐次复核同一会话、在岗状态及 ADMIN 角色。禁止记录 Cookie、CSRF、请求与响应正文和数据库绑定值。接口不提供名册导出。

| 操作 | 请求 | 结果 |
| --- | --- | --- |
| 发起同步 | `POST /api/workbench/reporter-directory/sync`，无 URL 参数。要求同源、`X-CSRF-Token`、`Idempotency-Key` 及 JSON `{"client_command_id":"<UUID>"}`，标识须一致 | 202 返回 `run_id` 和 `status`。受理后按同一运行查结果 |
| 刷新状态 | `GET /api/workbench/reporter-directory/sync` | 200 返回上次成功、人数和科室数，另有 `next_scheduled_at`、`history`（按请求时间倒序，最多十条）和 `tracked`（默认 null） |
| 核对结果 | 上述 GET 可带一个 `run_id` 或 `client_command_id`，均为 UUID | `tracked` 为同一范围的指定运行。命令标识只查当前管理员的请求。查不到时为 null，不能据此判定写入失败。状态刷新和核对均不创建任务 |

每次主动意图生成一个命令标识。回包丢失时先用原命令标识只读核对。需要重试时沿用原标识，同一管理员跨范围重放返回 409。参数错误返回 400，会话或权限失效返回 401/403，功能关闭或服务暂不可用返回 503。无权时清除原状态。

运行返回 `run_id`、`status`、`trigger`（MANUAL / SCHEDULED）、`operator`（获准显示名或“管理员”，定时任务为 null）、`requested_at`、`started_at`、`completed_at`、`added`、`changed`、`removed` 和 `error_code`。时间使用北京时间 YYYY-MM-DD HH:mm:ss，未开始或未完成时对应时间为 null。

- QUEUED 表示已登记，RUNNING 表示 Worker 已领取。SUCCEEDED 表示已原子发布或已核对同版。FAILED 只返回权限失效 ACCESS_REVOKED、领取超时 LEASE_EXPIRED、停止 STOPPED 或一般同步失败 REPORTER_SYNC_FAILED。其余状态错误码为 null。
- 增改移按上次发布与本次成功版本的不同人员计算。换工号按移除原人和新增人员处理。姓名、状态、科室归属、所挂科室的名称或直属上级变化按人只计一次。首次发布全数计入新增，同版成功均为零。未成功以及早期 036 未记录差异的成功运行，三项均为 null。
- [管理入口](../../../app/server/src/manual-reporter-sync.mts)按管理员与命令 UUID 串行核对重试。新建或领取任务与[定时 Worker](../../../app/server/src/manual-reporter-directory.mts)共享范围事务锁。已领取且仍有效的运行允许直接登记重叠请求，发布耗时不会让管理员排出第二次任务。每个请求保留原操作者和命令。已排队任务重启后可继续领取。领取时核实原会话、时限、主体与 ADMIN 授权版本，选择首个仍获准的独立请求。全部失权则终止该操作。领取后不能换用别人的权限。取令牌、拉树前及发布时复验，外部等待不持有数据库事务。独立计划仍按固定时点执行。

## 开启与回退

1. 仅在已批准的目标库上按[运行手册](../../runbooks/human-workbench-runtime.md#发布前只读预检与失败后续作)完成备份及恢复检查。配置受控的 `PILOT_DATABASE_URL` 和独立核对的 `WORKBENCH_EXPECTED_DATABASE`，先运行 `node .build/runtime/app/server/scripts/manual-reporter-sync-migrate.mjs --check`。默认只读，检查 035、036 及目录表。尚未登记时为 PENDING。
2. 获准后以同一制品、相同目标运行上述[迁移](../../../app/server/scripts/manual-reporter-sync-migrate.mts)的 `--apply`。单事务创建独立 `reporter_sync` 模式，登记校验和与结构摘要。重复检查应为 NOOP_ALREADY_APPLIED。迁移失败先查目标和原始记录，结构漂移时停止，禁止改写历史迁移或手工补登记。
3. 在现有 `workbenchReporterDirectory` 中显式设置 `manualSyncEnabled: true` 并同步重启兼容的 App 与 Worker。两者启动时均校验 086。Gateway 无此配置。由已授权管理员核对时间、人数、同一命令重查及实际结果。普通登录、刷新和打开设置不触发主动同步。
4. 移除该项或设为 false 后重启两端，保留 036 读取和固定计划，停止新的手动登记与领取。再次启用前检查仍待处理的请求。保留原运行、受理和变更审计，不删除已发布名册。数据库恢复和现场重新启用另行审批。

[隔离时钟及并发验证](../../../tests/p2-007-third-party-staff-directory.integration.test.mjs)覆盖 09:15、23:55、计划碰撞、撤权和旧版保留。[编译后的工作台验证](../../../tests/human-workbench-process.browser.test.mts)覆盖真实登录、HTTP 保护和 Worker 协同，第三方及企微使用合成替身。
