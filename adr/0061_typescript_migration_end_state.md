# ADR-0061：严格 TypeScript 迁移的终态与剩余 JavaScript 归属

Status: Proposed（2026-12-01，待产品负责人决定是否接受；接受后取代 ADR-0026 的执行部分）

关联：[ADR-0026](0026_typescript_strict_incremental_migration.md)、[ADR-0045](0045_versioned_current_readiness_scope.md)、[ADR-0053](0053_mvp_delivery_and_test_policy.md)、[迁移入口](../plans/typescript-migration/README.md)。

## 决策（Decision）

**严格 TypeScript 的长期规则不变；迁移从“按批次推进到 T12”改为“以登记清单定义的终态”。** 生产源码已基本是 `.mts`。剩余 JavaScript 按下表逐类登记为冻结、待迁移或随测试策略退役，不再以批次台账衡量完成度。ADR-0026 的规则、历史证据与 T00 记录保留原文；接受本 ADR 后，0026 的状态改为“执行部分被 ADR-0061 取代”。在接受之前，本 PR 不修改 ADR-0026 正文。

## 1. 背景

ADR-0026 写于 T00（2026-09-28），当时后端约 183 个 src MJS。2026-12-01 在 main `b4136e36` 的实测（`git ls-files`）：

| 目录 | `.mjs` | `.mts` |
| --- | --- | --- |
| `app/server/src` | 10 | 274 |
| `app/server/scripts` | 61 | 49 |
| `tests`（测试入口 215、支持文件 43） | 258 | 733 |
| `tools` | 0 | 54 |
| `.github/review` | 6 | 0 |
| `evidence/**`（7 个历史证据目录） | 13 | — |
| `app/pc-admin`（`eslint.config.mjs`） | 1 | 25 |

台账实况：T04-05 已由 [PR #37](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/37) 于 2026-10-02 合并（merge `78fc466a`）。此后的 P05–P09 及 D01 沿各自 PR 推进，D01 使原 scope.json 目标达到 181/181（见[迁移入口](../plans/typescript-migration/README.md)的 D01 记录）；T05-01 至 T12 的批次编号未再单独执行。

问题：

1. **台账与代码不一致。** `plans/typescript-migration/progress.json` 仍记录 T04-05 `IN_PROGRESS`、T05-01 至 T12 `PLANNED` 且 `next_batch_authorized_to_start=false`，但 src 已几乎全部为 `.mts`。读者按台账会误判迁移仍处起步阶段。
2. **剩余 JS 没有终态。** ADR-0026 只把 8 个启动脚本列入目标，其余脚本和测试 JS 仅写“按命名清单保留”，没有说明要迁、永久保留还是退役。
3. **与测试策略未对接。** ADR-0053 及 `plans/testing-policy.json` 已把部分测试归为 historical / on-demand / out-of-scope，迁移规则没有说明这些测试是否仍需改写为 TS。

## 2. 长期规则（原样延续 ADR-0026 第 3、5、6、7、8 条）

1. 只保留一张运行模块图：禁止同名 `.mjs/.mts` 并存、源码跳板、缺资源回退源码和复用失败构建产物；生产只运行本轮编译产物。
2. 新生产代码、新脚本、新测试一律使用 `.mts`；`bootstrap_javascript_exceptions` 保持为空。
3. 严格选项：`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`useUnknownInCatchVariables`。禁止 `any`、`ts-ignore`、`ts-nocheck`、`as unknown as`、空 include 及降低严格选项。带原因的 `ts-expect-error` 仅用于负向类型测试。
4. 外部输入从 `unknown` 经原运行时守卫归一化；JSON/SQL/时间/哈希/事务/身份/可靠投递语义不变；不为类型报错补默认值、扩张白名单或删除运行时校验。
5. 源码身份、构建制品与冻结历史证据分别记录；历史 Evidence、SQL 迁移、`tested_head` 与原批准不改写。full/certify 的具名认证合同保持 ADR-0053 所述原含义。

## 3. 剩余 JavaScript 的归属

G0 导入关系（2026-12-01 核对）：`g0-002-sdk-lifecycle.mjs` 被 9 个模块导入，其中 8 个是其他 G0 文件，唯一的非 G0 导入方是 `p2-g1-wecom-gateway.mts`（取 `createSafeSdkLogger`），后者被 `p2-g1-runtime.mts` 与 `scripts/human-workbench-role.mts` 等使用。`g0-004-media-capture.mjs` 只被 `g0-006a` 与 `g0-open-003` 导入，`g0-webhook-message-capability.mjs` 只被 `g0-006a` 导入，均不在生产模块图内。10 个 G0 文件均被测试引用，除 `g0-webhook-message-capability.mjs` 外都是 `package.json` 中 `g0:*` 现场探针入口。

| 类别 | 文件 | 终态 | 规则 |
| --- | --- | --- | --- |
| G0 SDK 生命周期 | `src/g0-002-sdk-lifecycle.mjs` 的 `createSafeSdkLogger` | **待迁移（唯一生产阻塞项）** | 为 `createSafeSdkLogger` 建立窄类型边界，使生产模块图不再导入未类型化 JS：可把该函数迁到已类型化模块供 Gateway 使用，或将整个文件迁为 `.mts`。实现语义不变；`g0:002:*` 探针行为不变。 |
| G0 现场探针 | `g0-003`、`g0-004`、`g0-005`、`g0-006-group-reply-mention`、`g0-006-template-card`、`g0-006a`、`g0-007`、`g0-open-003`、`g0-webhook-message-capability`（9 个） | 冻结保留 | 不迁移、不删除；只允许缺陷修复。它们只被 G0 探针、测试与历史证据引用。若将来要删除，另开任务逐项核验测试、`package.json` 脚本与历史证据引用后决定。 |
| 当前基线脚本 | `scripts/migrate-current-baseline.mjs` | **待迁移** | PR 检查（`.github/actions/pr-check`）与 `types-migration` 工作流在用，属活动入口。运行路径仍为编译产物 `.mjs`，CI 调用不变；迁移前按 ADR-0045 的 ARCH006 规则登记，不放宽检查。 |
| 历史迁移与回放脚本 | `scripts/p1-*`、`p2-00x-*`、`p2-012/015/016-*migrate*`、`yxx-self-service-migrate`、`arch-005-*`、`validate-*` | 冻结 | 已执行过的 Schema 与历史验证语义不改；只允许缺陷修复，不得借修复改写为新逻辑。 |
| 已停止 Gate 的现场脚本 | `scripts/p2-g1-*`、`p2-g2-*`、`*-live-*`、`*-live-check`、`yxx-self-service-live/readiness` | 冻结 | P2-G2-LIVE、P2-008 等保持停止；重新启动对应 Gate 时随该任务迁移。 |
| 当前测试 JS | 测试策略中未归入 history 的 `.mjs` 测试入口（194 个） | 保留，按需迁移 | 不设 100% TS 目标；修改时可原地修，也可顺带迁为 `.mts`，但不得为迁移而改变断言。 |
| 历史 / 按需 / 范围外测试 JS | `testing-policy.json` 的 history 中 historical 4、on-demand 8、out-of-scope 9 个 `.mjs` 入口（共 21 个） | 随测试策略退役 | 不迁移；按 ADR-0053 处理。 |
| 测试支持文件 | `tests/helpers` 41 个、`tests/fixtures` 2 个 `.mjs` | 跟随使用方 | 使用方全部为 `.mts` 后再迁。 |
| 历史审查工具 | `.github/review/*.mjs`（6 个） | 冻结 | 按[历史审查规范](../.github/review/README.md)使用，不为迁移改写。 |
| 历史证据 | `evidence/**/*.mjs`（13 个） | 冻结 | 属于历史 Evidence，永不改写。 |
| 前端工具配置 | `app/pc-admin/eslint.config.mjs` | 保留 | 工具配置文件，不属于运行模块图。 |

精确文件清单以 `plans/typescript-migration/scope.json`（`legacy_g0`、`retained_existing_tooling`）与 `test-routing.json` 为准；本表只定类别与终态。

## 4. 完成标准与台账

1. **迁移完成** 定义为：上表“待迁移”项全部完成（生产模块图不再导入未类型化 JS，`migrate-current-baseline` 为 `.mts`），且仓库中的 `.mjs` 源文件恰好等于登记的冻结、保留与退役清单。完成度不再以 `progress.json` 批次计算。
2. `progress.json` 增加“被 ADR-0061 取代”标记，并补记实况：T04-05 已由 PR #37 合并（merge `78fc466a`），原 181 项目标由 D01 闭合。原字段保留不删除。
3. 新增一项机械检查（后续独立 PR，本 ADR 接受后实施）：仓库中 `.mjs` 源文件集合与登记清单一致；新增未登记 `.mjs` 即失败。检查加入既有 policy/toolchain 检查，不新增 Gate。

## 5. 不做的事

- 不放宽任何严格选项或禁止项。
- 不为“迁完”而改写冻结的历史迁移、现场脚本、G0 探针、历史测试或历史证据。
- 不授权 P2-G2-LIVE、P2-008、P3、真实发送、部署或生产写库。

## 6. 回滚

文档变更。未接受时保持 Proposed 或关闭 PR；接受后如需撤销，另开 revert PR，ADR-0026 恢复为唯一执行依据。无数据库或运行配置变更。

## 7. 草案问题的选择（2026-12-01，产品负责人）

1. G0 中不在生产模块图内的 9 个文件：**冻结保留**；删除另开任务按引用核验后决定。（原草案写 7 个，并把 `g0-004`、`g0-webhook-message-capability` 列为运行依赖；核对后二者只被 G0 探针导入，故并入冻结类。）
2. `progress.json`：**标记取代并补记实况**（见 §4.2）。
3. `.mjs` 清单机械检查：**放到后续 PR**，本 PR 只含文档与台账。
