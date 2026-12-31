# 已核实代录工单的本人补充

[MRD-17](../../../plans/manual-report-directory/tickets/17.md) 沿用“我的工单”中的代录详情。电话、现场仍是受理来源。工作人员查看的这份补充来自 H5，按已存在的网页材料规则使用 `web:<材料 UUID>`，修订从 2 开始。不会创建网页报修、Bot 会话、新工单、轮次或通知。

## 本人操作

所有路径均以 `/api/yixiaoxiu/manual-tickets/{publicRef}` 为前缀。只接受当前企业应用内已核实的原报修人。继续检查原受理、旅程、工单关联、当前成员和授权期限。链接、工单号、科室共享和员工权限都不能代替本人资格。

| 方法和路径 | 含义 |
| --- | --- |
| `GET /supplements` | 当前 `can_supplement` 和 `ticket_version`。允许新建、排队、已接单、处理中、等待报修人、等待厂商、重开状态。完工、关闭和已解决状态不允许 |
| `POST /media/uploads` | [H5 预留上传](h5-v2.md)的请求字段加 `expected_ticket_version`。预留只适用于此工单和版本。后续上传、主动移除沿用原媒体接口 |
| `POST /supplements` | 仅接收 `schema_version: 1`、`client_command_id`、`expected_ticket_version`、`text` 和 `media_refs`。文字最多 2000 字，文字和附件至少一项。附件沿用 H5 件数、时长和总大小限制，累计按工单核算。首次提交返回 202，同命令重放返回 200 |
| `GET /supplements/{clientCommandId}` | 以原 UUID 只读核对。仍有资格时返回 `COMMITTED` 或 `UNKNOWN`。不返回正文、附件、收件人或内部意见 |

写入要求同源、当前会话、`X-CSRF-Token`、与命令 UUID 一致的 `Idempotency-Key` 和用双引号包裹工单版本的 `If-Match`。状态变化、换人、附件不属于该人或该单、过期、已绑定、同 UUID 改写内容均不能增加材料。超时或 5xx 无法确认结果时保留当前页面，先查原 UUID。重试使用原标识和原正文。

## 编辑期间工单更新

工单状态或版本更新后，仍有本人读取资格时保留当前页编辑内容。新版本的补充资格未确认前，暂停新提交。附件预留绑定旧版本，用户确认重传时沿用选中的本地文件，重新取得上传资格。已发出的补充即使失去响应也保留原命令，只读查询仍按原人、原单和原操作核验。失去读取权限、登出或换号时清除原页面内容。见[报修人和工作人员联合用例](../../../tests/helpers/manual-member-supplement-browser.mts)。

## 工作人员

[补充跟进](../workbench/supplement-follow-up-design.md)只提供逐份状态。正文只从当前获权的工单详情读取，报修资料清单按相同工单 READ 展示有效的代录补充附件，无需领取、跟进或回复权限。内部处置记录不进入报修资料。使用 [工单媒体](../workbench/employee-media.md) 的 `GET /api/workbench/items/ticket/{ticketId}/manual-supplements/media/{mediaRef}`、HEAD 及单 Range，核实会话、工单、受理、旅程、原始报修人、补充记录与附件留存。到期清理仍归 H5 Worker。

## 启用与暂停

先核对[088 代录资料](../workbench/manual-directory-admission.md)及 065 媒体登记、目标库名和备份。使用 `PILOT_DATABASE_URL` 与 `WORKBENCH_EXPECTED_DATABASE`，执行 `node .build/runtime/app/server/scripts/manual-supplement-migrate.mjs --check` 只读预检。仅在具名授权范围内用 `--apply` 安装[089 扩展](../../../app/server/scripts/manual-supplement-migrate.mts)，再检查应为 `NOOP_ALREADY_APPLIED`。安装需短时独占媒体表。保留旧外键及 Web 约束，增加预留工单、版本和材料关联，使用独立迁移登记。

启用 H5、本人列表、自助写入、代录本人核验及工作人员补充跟进后，将 `YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED` 设为 `true` 才开放入口。默认关闭。暂停时设回 `false` 并重新加载受控配置，保留 089、原记录和历史读取。无需关闭 H5 或清除附件。
