# 42B S3b：`FOR SHARE` / `FOR KEY SHARE` 锁强度核对清单

本文件记录 Card 42B S3b（首版人工工作台路径 `FOR SHARE` 降级与保留理由）在当前主线（基于 `4d7bd6cb`，含 S4 / PR #248）上的完整核对结果。输入审计基线为 S3a（固定于 `045e1fd5`，S4 之前）。

## 范围与规则（产品负责人决定）

1. **仅修改 16 个首版（MVP = `Y`）调用点**：审计编号 `33, 34, 35, 38, 39, 48, 49, 50, 73, 74, 75, 76, 77, 79, 80, 85`。
   - 仅证明外键/授权关系存在的别名（`pilot_principal_role r`、`pilot_team_member m`，以及不依赖 `is_active` 的 `resolver_team rt`，如站点 35 `reopen` 分支）降级为 `FOR KEY SHARE`。
   - 依赖可变非键列（`p.is_active`、`rt.is_active`、`workbench_auth_session` 状态/期限、`conversation.session.status`）的别名保留 `FOR SHARE`，并补齐单行原因注释。
   - 站点 35：`reopen` 分支使用 `FOR KEY SHARE OF m,rt`（不新增 `rt.is_active` 要求）；其余需要活动组的动作使用 `AND rt.is_active FOR KEY SHARE OF m FOR SHARE OF rt`。
   - 站点 49、80 保持 `FOR SHARE`，仅补齐原因注释。
   - **别名加锁顺序规则（PostgreSQL 逐子句加锁）**：PostgreSQL 按 SQL 中各锁子句的书写顺序逐子句获取行锁。拆分为混合强度（`FOR SHARE` + `FOR KEY SHARE`）时，必须保持与原单子句完全一致的别名顺序（必要时拆为多个子句，如站点 33/75/79 为 `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` 保持 `p,m,rt,r`；站点 50 为 `FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt` 保持 `p,r,m,rt`；站点 35 非重开 / 39 / 74 / 77 为 `FOR KEY SHARE OF m FOR SHARE OF rt` 保持 `m,rt`），确保在等待 `pilot_team_member m` 时尚未持有 `resolver_team rt` 行锁，避免与"删除成员后同事务停用处理组"维护操作发生死锁。
2. **S4 新增/重构的 `FOR SHARE` / `FOR KEY SHARE` 调用点**：全部逐项核对。仅在属于首版（`Y`）且只证明键存在时降级；本次 S4 新增点均属 `C`/`N` 且依赖可变非键列，全部保持不变。
3. **未修改项**：所有 `C` 和 `N` 站点均保持不变（`unchanged, out of MVP scope`）；站点 36（`p2-016-ticket-notification-projector.mts` 恢复分支）按产品负责人决定保持不变（`unchanged, see #256`）。不修改任何 `FOR UPDATE` / `FOR NO KEY UPDATE`，不改变 [ADR-0062](../../../../adr/0062_global_lock_order.md) 加锁顺序、业务校验或等待后终检。

下表所有源码路径均相对于 `app/server/src/`。测试列中的 `card42b-for-share` 指 `tests/card42b-for-share.integration.test.mts`（PG18 隔离库 `ticket_card42b_s3b_*`，使用 `pg_stat_activity` 确定性锁观测，无定时睡眠同步）。

## 一、16 个首版（MVP = Y）站点明细

| # | 当前位置 (`app/server/src/...`) | 函数 / 命令 | 变更前 → 变更后（按别名） | MVP | Changed? | 理由 / 源码注释 | 覆盖测试 |
|---:|---|---|---|:---:|:---:|---|---|
| 33 | `p2-016-ticket-assignment.mts:23` | `transferTicketAssignmentP2016` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the target principal and destination team active through assignment. | `card42b-for-share` (Site 33: K non-block on `m,r`, S wait on `p`/`rt`, `m`-before-`rt` order probe & `DELETE` on `m`), `t06-assignment*` |
| 34 | `p2-016-ticket-command-facade.mts:146` | `perform` / current actor | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the Ticket action's final authority check. | `card42b-for-share` (Site 34: K non-block on `r`, S wait on `p`), `t10-current-authority-wait`, `t10-waiting` |
| 35 | `p2-016-ticket-command-facade.mts:150` | `perform` / current team | active-team: `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt`; reopen: `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m,rt` | Y | Yes | Keep the team active where the action requires it; reopen checks membership/team keys only (no `rt.is_active` requirement added). | `card42b-for-share` (Site 35: non-reopen K on `m`, S on `rt`, `m`-before-`rt` order probe; reopen K on `m,rt` incl. inactive team + `DELETE` on `m`), `t20-staff-reopen*`, `wbint-t15-staff-reopen-current-authority-wait` |
| 38 | `service-closure-records.mts:102` | `effectiveClosureAssignee` | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Do not restore responsibility to a now-inactive principal. | `card42b-for-share` (Site 38: K non-block on `r`, S wait on former `p` falls back to `QUEUED`/null), `t10-waiting` |
| 39 | `service-closure-records.mts:107` | `effectiveClosureAssignee` | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | Do not restore responsibility to an inactive resolver team. | `card42b-for-share` (Site 39: K non-block on `m`, S wait on former `rt` & `m`-before-`rt` order probe fall back to `QUEUED`/null), `t10-waiting` |
| 48 | `workbench-intake-closure.mts:113` | `perform` / dismiss or restore | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the intake closure or restoration decision. | `card42b-for-share` (Site 48: K non-block on `r`, S wait on `p`), `t10-waiting` |
| 49 | `workbench-manual-reports.mts:118` | `currentAuthentication(lock)` | `FOR SHARE` → `FOR SHARE` (comment only) | Y | Comment only | Prevent session revocation while the manual command performs its final local authentication check. | `card42b-for-share` (Site 49: S wait on session revoke), `wbint-t17-manual-risks`, `wbint-t19-manual-self-handling-session` |
| 50 | `workbench-manual-reports.mts:148` | `authorizeSelfHandling` | `FOR SHARE OF p,r,m,rt` → `FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt` | Y | Yes | Keep the manual reporter and selected self-handling team active. | `card42b-for-share` (Site 50: K non-block on `r,m`, S wait on `p` & `rt`, `m`-before-`rt` order probe), `wbint-t19-manual-self-handling*` |
| 73 | `workbench-ticket-assignment.mts:71` | `perform` / assignment caller | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the assigning actor active through the final authority check. | `card42b-for-share` (Site 73: K non-block on `r`, S wait on `p`), `t06-assignment-authority-races` |
| 74 | `workbench-ticket-assignment.mts:75` | `perform` / caller's source team | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | `rt` 保留 `FOR SHARE`：同组派单须在此等待组维护，再由站点 33 锁目标成员行；若降为 K，组非键更新与撤销目标成员会和站点 33 互等（PR #257 审查 P2-1）。 | `card42b-for-share` (Site 74: K non-block on `m`; same-team assignment waits on `rt` while the maintenance transaction deletes the target membership without deadlock; K blocks `DELETE` on `m`), `t06-assignment*` |
| 75 | `workbench-ticket-completion.mts:35` | `staffCompletionEligibility` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the completing staff member and responsible team active. | `card42b-for-share` (Site 75: K non-block on `m,r`, S wait on `p` & `rt`, `m`-before-`rt` order probe), `t11-completion`, `t12-takeover-completion` |
| 76 | `workbench-ticket-return-to-dispatch.mts:115` | `perform` / return caller | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the returning actor active through the final authority check. | `card42b-for-share` (Site 76: K non-block on `r`, S wait on `p`), `t09-return-to-dispatch*` |
| 77 | `workbench-ticket-return-to-dispatch.mts:119` | `perform` / current responsibility | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | Keep the current resolver team active while authorizing return to dispatch. | `card42b-for-share` (Site 77: K non-block on `m`, S wait on `rt`, `m`-before-`rt` order probe), `t09-return-to-dispatch*` |
| 79 | `workbench-ticket-self-handling.mts:39` | `selfHandlingResponsibilityEligibility` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the person and team active through first responsibility. | `card42b-for-share` (Site 79: K non-block on `m,r`, S wait on `p` & `rt`, end-to-end HTTP `take-and-start` `m`-before-`rt` zero-deadlock / 404 regression), `t04-self-handling.integration` |
| 80 | `workbench-ticket-self-handling.mts:94` | `selfHandlingEligibility` | `FOR SHARE OF s` → `FOR SHARE OF s` (comment only) | Y | Comment only | Keep a matched session's open/ended state stable. No returned row means no session row is locked. | `card42b-for-share` (Site 80: S wait on session `ENDED`), `t04-self-handling.integration` |
| 85 | `workbench-ticket-unassign.mts:108` | `perform` / unassign | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the final unassignment check. | `card42b-for-share` (Site 85: K non-block on `r`, S wait on `p`), `t08-unassign*`, `t08-state-authority` |

## 二、S4 新增 / 重构的 `FOR SHARE` / `FOR KEY SHARE` 站点核对

| ID | 当前位置 (`app/server/src/...`) | 函数 / 命令 | 当前锁子句 | MVP | 判定 / Changed? | 原因 |
|---|---|---|---|:---:|:---:|---|
| S4-1 | `yxx-self-service-orchestrator.mts:141` | `loadWebRoot` | `FOR SHARE`（`intake.web_submission`） | C | **S** / No | 依赖可变非键列 `retention_until` 及提交内容/连续修订 `kind`/`safe_content`；且属 WEB 通道（`C`）。 |
| S4-2a | `yxx-web-request-locks.mts:12` | `lockWebRequest` (`mode='SHARE'`) | `FOR SHARE OF i`（`intake.service_intake`） | C / N | **S** / No | S4 抽取的公共锁辅助，承接审计站点 86（`N`）、87（`C`）、88（`C`）；依赖可变非键留存/状态/关联字段。 |
| S4-2b | `yxx-web-request-locks.mts:17` | `lockWebRequest` (`mode='SHARE'`, `ticket` 分支) | `FOR ${mode}`（`pilot_ticket.ticket`） | C | **S** / No | 当前无任何调用方以 `mode='SHARE'` 进入 `ticket`/`nonterminal-ticket` 分支（所有 `ticket` 调用方均传 `NO KEY UPDATE`）；工单状态/责任亦属非键列。 |
| S4-2c | `yxx-web-request-locks.mts:19` | `lockWebRequest` (`bindingMode='SHARE'`) | `FOR SHARE`（`intake.web_request_binding`） | C / N | **S** / No | 承接审计站点 86（`N`）、87（`C`）、88（`C`）；依赖可变非键列 `revoked_at`、`retention_until`、版本与证明字段。 |
| S4-3 | `workbench-supplement-follow-up.mts:74, 81` | `lockParents` / `lockAuthority` | `:74` `FOR SHARE`（`contact_journey`），`:81` `FOR SHARE`（`channel_leg`） | N | **S** / No | S4 将审计站点 66（`FOR SHARE OF j,l`）拆分为回执前 `contact_journey` 与回执后 `channel_leg`；两表均依赖可变非键属性且属 `N`。 |

> **S4 其余已核对文件（零 `FOR SHARE` / `FOR KEY SHARE` 站点）**：
> - `workbench-command-parents.mts`：仅使用 `FOR NO KEY UPDATE`（lines 5, 24, 26, 27, 28），无 `FOR SHARE` / `FOR KEY SHARE`。
> - `p2-016-ticket-query.mts:121-124` (`staffTeamMember`)：普通 `SELECT 1 FROM pilot_ticket.resolver_team WHERE team_id=$1 AND is_active`，无行锁子句。
> - `workbench-command-session.mts:9-19` (`assertCommandSession`)：普通 `SELECT <proof.sql> AS current`，无行锁子句。
> - 审计站点 83（`workbench-ticket-takeover.mts` 原 `FOR SHARE OF t`）已由 S4 移除，改由 `lockTakeoverTickets` 在回执前以 `FOR NO KEY UPDATE` 统一预锁。

## 三、全部 88 个 S3a 审计站点完整对照表（含 C / N 与 #256）

| # | 当前位置 (`app/server/src/...`) | 函数 / 命令 | 变更前 → 变更后 | MVP | Changed? | 说明 / 处置 | 覆盖测试 |
|---:|---|---|---|:---:|:---:|---|---|
| 1 | `p1-011-pilot-operations-baseline.mts:1092` | `listAuditEvents` | `FOR SHARE OF principal, role` → unchanged | N | No | unchanged, out of MVP scope | — |
| 2 | `p2-004-communication-core.mts:523` | `persistedReporterDestination` | `FOR SHARE OF i` → unchanged | C | No | unchanged, out of MVP scope | — |
| 3 | `p2-006-delivery-command-port.mts:30` | `current` | `FOR UPDATE OF d FOR SHARE OF m,o` → unchanged | N | No | unchanged, out of MVP scope | — |
| 4 | `p2-006-delivery-command-port.mts:38` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 5 | `p2-006-delivery-command-port.mts:39` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 6 | `p2-006-delivery-command-port.mts:40` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 7 | `p2-006-delivery-command-port.mts:41` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 8 | `p2-006-delivery-command-port.mts:42` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 9 | `p2-006-delivery-command-port.mts:43` | `stable` | `FOR SHARE OF t` → unchanged | N | No | unchanged, out of MVP scope | — |
| 10 | `p2-012-candidate-material.mts:25` | `readCandidateMaterial(lock)` / Web | `FOR SHARE OF b,i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 11 | `p2-012-candidate-material.mts:27` | `readCandidateMaterial(lock)` / Bot | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 12 | `p2-012-candidate-material.mts:28` | `readCandidateMaterial(lock)` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 13 | `p2-012-incident-command-service.mts:123` | `run` / confirm Incident | `FOR SHARE OF p` → unchanged | N | No | unchanged, out of MVP scope | — |
| 14 | `p2-012-incident-command-service.mts:127` | `run` / confirm owner team | `FOR SHARE OF m,team` → unchanged | N | No | unchanged, out of MVP scope | — |
| 15 | `p2-012-incident-command-service.mts:154` | `run` / transfer owner | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 16 | `p2-012-incident-command-service.mts:155` | `run` / transfer owner | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 17 | `p2-012-incident-command-service.mts:156` | `run` / transfer owner | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 18 | `p2-012-incident-command-service.mts:158` | `run` / transfer to named team | `FOR SHARE OF m,team` → unchanged | N | No | unchanged, out of MVP scope | — |
| 19 | `p2-012-incident-command-service.mts:160` | `run` / target's linked-Ticket READ | `FOR SHARE OF r,t` → unchanged | N | No | unchanged, out of MVP scope | — |
| 20 | `p2-012-incident-command-service.mts:245` | `perform` / caller recheck | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 21 | `p2-012-incident-command-service.mts:246` | `perform` / caller role | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 22 | `p2-012-incident-delivery-control.mts:47` | `bind` | `FOR UPDATE OF d FOR SHARE OF b,e,m,o` → unchanged | N | No | unchanged, out of MVP scope | — |
| 23 | `p2-012-incident-delivery-control.mts:59` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 24 | `p2-012-incident-delivery-control.mts:60` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 25 | `p2-012-incident-delivery-control.mts:61` | `stable` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 26 | `p2-012-incident-delivery-control.mts:71` | `sendAdmission` / group | `FOR SHARE OF b,r,l,i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 27 | `p2-012-incident-delivery-control.mts:74` | `sendAdmission` / direct | `FOR SHARE OF b,s,l,j,i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 28 | `p2-012-incident-delivery-control.mts:91` | `receipt` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 29 | `p2-012-public-progress-admission.mts:21` | public-progress worker admission | `FOR SHARE OF s,l,j,i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 30 | `p2-012-public-progress-notifications.mts:15` | public-progress projection | `FOR SHARE OF s,l,j,i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 31 | `p2-016-manual-review-facade.mts:151` | `runResolution` / mark out of scope | `FOR SHARE OF p,r` → unchanged | C | No | unchanged, out of MVP scope | — |
| 32 | `p2-016-reporter-access.mts:58` | `locateLegacyInTransaction` | `FOR SHARE OF g,r` → unchanged | C | No | unchanged, out of MVP scope | — |
| 33 | `p2-016-ticket-assignment.mts:23` | `transferTicketAssignmentP2016` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the target principal and destination team active through assignment. | `card42b-for-share`, `t06-assignment*` |
| 34 | `p2-016-ticket-command-facade.mts:146` | `perform` / current actor | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the Ticket action's final authority check. | `card42b-for-share`, `t10-current-authority-wait` |
| 35 | `p2-016-ticket-command-facade.mts:150` | `perform` / current team | active-team: `FOR KEY SHARE OF m FOR SHARE OF rt`; reopen: `FOR KEY SHARE OF m,rt` | Y | Yes | Keep the team active where required; reopen uses `FOR KEY SHARE OF m,rt` with no active-team requirement added. | `card42b-for-share`, `t20-staff-reopen*` |
| 36 | `p2-016-ticket-notification-projector.mts:34` | `projectPendingClosures` | `FOR KEY SHARE` → unchanged | C | No | unchanged, see #256 | — |
| 37 | `p2-g2-yixiaoxiu-authorizer.mts:53` | `authorize` | `FOR SHARE OF r,t,i` → unchanged | C | No | unchanged, out of MVP scope | — |
| 38 | `service-closure-records.mts:102` | `effectiveClosureAssignee` | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Do not restore responsibility to a now-inactive principal. | `card42b-for-share`, `t10-waiting` |
| 39 | `service-closure-records.mts:107` | `effectiveClosureAssignee` | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | Do not restore responsibility to an inactive resolver team. | `card42b-for-share`, `t10-waiting` |
| 40 | `workbench-app-notification-sender.mts:65` | `readBasis(lock)` | `FOR SHARE OF d,m,ref` → unchanged | C | No | unchanged, out of MVP scope | — |
| 41 | `workbench-app-notification-target.mts:43` | `readOriginalAppNotificationSource` / Web | `FOR SHARE OF i,b,s,l,j` → unchanged | C | No | unchanged, out of MVP scope | — |
| 42 | `workbench-app-notification-target.mts:65` | `readOriginalAppNotificationSource` / manual | `FOR SHARE OF i,j,l` → unchanged | C | No | unchanged, out of MVP scope | — |
| 43 | `workbench-follow-up-schedules.mts:169` | `perform` / shared schedule | `FOR SHARE OF p,r` → unchanged | N | No | unchanged, out of MVP scope | — |
| 44 | `workbench-follow-up-schedules.mts:172` | `perform` / schedule scope | `FOR SHARE OF m,rt` → unchanged | N | No | unchanged, out of MVP scope | — |
| 45 | `workbench-follow.mts:79` | `lockAuthority` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 46 | `workbench-follow.mts:80` | `lockAuthority` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 47 | `workbench-follow.mts:81` | `lockAuthority` | `FOR SHARE OF m,t` → unchanged | N | No | unchanged, out of MVP scope | — |
| 48 | `workbench-intake-closure.mts:113` | `perform` / dismiss or restore | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the intake closure or restoration decision. | `card42b-for-share`, `t10-waiting` |
| 49 | `workbench-manual-reports.mts:118` | `currentAuthentication(lock)` | `FOR SHARE` → `FOR SHARE` (comment only) | Y | Comment only | Prevent session revocation while the manual command performs its final local authentication check. | `card42b-for-share`, `wbint-t17-manual-risks`, `wbint-t19-manual-self-handling-session` |
| 50 | `workbench-manual-reports.mts:148` | `authorizeSelfHandling` | `FOR SHARE OF p,r,m,rt` → `FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt` | Y | Yes | Keep the manual reporter and selected self-handling team active. | `card42b-for-share`, `wbint-t19-manual-self-handling*` |
| 51 | `workbench-personal-read.mts:53` | `lockCurrentAuthority` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 52 | `workbench-personal-read.mts:55` | `lockCurrentAuthority` / review | `FOR SHARE OF j` → unchanged | N | No | unchanged, out of MVP scope | — |
| 53 | `workbench-personal-read.mts:56` | `lockCurrentAuthority` / review | `FOR SHARE OF r,d` → unchanged | N | No | unchanged, out of MVP scope | — |
| 54 | `workbench-personal-read.mts:58` | `lockCurrentAuthority` / candidate Tickets | `FOR SHARE OF t` → unchanged | N | No | unchanged, out of MVP scope | — |
| 55 | `workbench-personal-read.mts:59` | `lockCurrentAuthority` / direct Ticket | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 56 | `workbench-personal-read.mts:61` | `lockCurrentAuthority` / readable leg | `FOR SHARE OF j,l` → unchanged | N | No | unchanged, out of MVP scope | — |
| 57 | `workbench-personal-read.mts:63` | `lockCurrentAuthority` / caller | `FOR SHARE OF p,r` → unchanged | N | No | unchanged, out of MVP scope | — |
| 58 | `workbench-personal-read.mts:65` | `lockCurrentAuthority` / team scope | `FOR SHARE OF m,rt` → unchanged | N | No | unchanged, out of MVP scope | — |
| 59 | `workbench-personal-read.mts:106` | `material` / Bot | `FOR SHARE OF i,rel,m` → unchanged | N | No | unchanged, out of MVP scope | — |
| 60 | `workbench-personal-read.mts:112` | `material` / manual | `FOR SHARE OF i` → unchanged | N | No | unchanged, out of MVP scope | — |
| 61 | `workbench-personal-read.mts:119` | `material` / Web | `FOR SHARE OF i,b,s` → unchanged | N | No | unchanged, out of MVP scope | — |
| 62 | `workbench-review-start.mts:54` | `authorize` / resolve and start | `FOR SHARE OF p,r,m,rt` → unchanged | C | No | unchanged, out of MVP scope | — |
| 63 | `workbench-source-groups.mts:110` | `save` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 64 | `workbench-source-groups.mts:111` | `save` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 65 | `workbench-supplement-follow-up.mts:70` | `lockParents` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 66 | `workbench-supplement-follow-up.mts:74, 81` | `lockParents` / `lockAuthority` | S4 split `FOR SHARE OF j,l` into `:74` (`j`) and `:81` (`l`) → unchanged | N | No | unchanged, out of MVP scope (see S4-3) | — |
| 67 | `workbench-supplement-follow-up.mts:77` | `lockParents` | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 68 | `workbench-supplement-follow-up.mts:82` | `lockAuthority` / actor | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 69 | `workbench-supplement-follow-up.mts:83` | `lockAuthority` / role | `FOR SHARE` → unchanged | N | No | unchanged, out of MVP scope | — |
| 70 | `workbench-supplement-follow-up.mts:84` | `lockAuthority` / membership | `FOR SHARE OF m,t` → unchanged | N | No | unchanged, out of MVP scope | — |
| 71 | `workbench-supplement-follow-up.mts:85` | `lockAuthority` / Web | `FOR SHARE OF s,b` → unchanged | N | No | unchanged, out of MVP scope | — |
| 72 | `workbench-supplement-follow-up.mts:86` | `lockAuthority` / Bot | `FOR SHARE OF m,rel` → unchanged | N | No | unchanged, out of MVP scope | — |
| 73 | `workbench-ticket-assignment.mts:71` | `perform` / assignment caller | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the assigning actor active through the final authority check. | `card42b-for-share`, `t06-assignment-authority-races` |
| 74 | `workbench-ticket-assignment.mts:75` | `perform` / caller's source team | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | `rt` stays `FOR SHARE` so a same-team assignment waits for team maintenance before site 33 locks the target member row. | `card42b-for-share`, `t06-assignment*` |
| 75 | `workbench-ticket-completion.mts:35` | `staffCompletionEligibility` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the completing staff member and responsible team active. | `card42b-for-share`, `t11-completion`, `t12-takeover-completion` |
| 76 | `workbench-ticket-return-to-dispatch.mts:115` | `perform` / return caller | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the returning actor active through the final authority check. | `card42b-for-share`, `t09-return-to-dispatch*` |
| 77 | `workbench-ticket-return-to-dispatch.mts:119` | `perform` / current responsibility | `FOR SHARE OF m,rt` → `FOR KEY SHARE OF m FOR SHARE OF rt` | Y | Yes | Keep the current resolver team active while authorizing return to dispatch. | `card42b-for-share`, `t09-return-to-dispatch*` |
| 78 | `workbench-ticket-round-notifications.mts:88` | `runOnce` / round projection | `FOR KEY SHARE` → unchanged | C | No | unchanged, out of MVP scope (existing K retained) | — |
| 79 | `workbench-ticket-self-handling.mts:39` | `selfHandlingResponsibilityEligibility` | `FOR SHARE OF p,m,rt,r` → `FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r` | Y | Yes | Keep the person and team active through first responsibility. | `card42b-for-share`, `t04-self-handling.integration` |
| 80 | `workbench-ticket-self-handling.mts:94` | `selfHandlingEligibility` | `FOR SHARE OF s` → `FOR SHARE OF s` (comment only) | Y | Comment only | Keep a matched session's open/ended state stable. No returned row means no session row is locked. | `card42b-for-share`, `t04-self-handling.integration` |
| 81 | `workbench-ticket-takeover.mts:99` | `takeoverTicketInTransaction` / caller | `FOR SHARE OF p,r` → unchanged | N | No | unchanged, out of MVP scope | — |
| 82 | `workbench-ticket-takeover.mts:102` | `takeoverTicketInTransaction` / old team | `FOR SHARE OF m,rt` → unchanged | N | No | unchanged, out of MVP scope | — |
| 83 | `workbench-ticket-takeover.mts:116` (removed in S4) | `takeoverTicketInTransaction` / selected session | S4 replaced `FOR SHARE OF t` with pre-receipt `FOR NO KEY UPDATE` (`lockTakeoverTickets:43`) → unchanged | N | No | unchanged, out of MVP scope (replaced by S4 parent lock) | — |
| 84 | `workbench-ticket-takeover.mts:118` | `takeoverTicketInTransaction` / conversation team | `FOR SHARE OF m,rt` → unchanged | N | No | unchanged, out of MVP scope | — |
| 85 | `workbench-ticket-unassign.mts:108` | `perform` / unassign | `FOR SHARE OF p,r` → `FOR SHARE OF p FOR KEY SHARE OF r` | Y | Yes | Keep the actor active through the final unassignment check. | `card42b-for-share`, `t08-unassign*` |
| 86 | `yxx-h5-v2-profile-enricher.mts:53` → `yxx-web-request-locks.mts:12, 19` | `runOnce` | S4 moved `FOR SHARE OF b,i` to `lockWebRequest(...,'SHARE','journey')` → unchanged | N | No | unchanged, out of MVP scope (see S4-2a/c) | — |
| 87 | `yxx-self-service-store.mts:145` → `yxx-web-request-locks.mts:12, 19` | `acceptInTransaction` / replay | S4 moved `FOR SHARE OF b,i` to `lockRequest(...,'SHARE')` → unchanged | C | No | unchanged, out of MVP scope (see S4-2a/c) | — |
| 88 | `yxx-self-service-store.mts:232` → `yxx-web-request-locks.mts:12, 19` | `getRequest` | S4 moved `FOR SHARE OF b,i` to `lockRequest(...,'SHARE')` → unchanged | C | No | unchanged, out of MVP scope (see S4-2a/c) | — |
