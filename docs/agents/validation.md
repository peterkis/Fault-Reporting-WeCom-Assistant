# 验证与 TypeScript

选择检查、修改迁移工具、生成制品或执行发布认证前读取本页。普通 PR 按 [testing-policy.json](../../plans/testing-policy.json) 选择 profile；入口属性唯一来自 `test-routing.json`，源码范围来自 `scope.json`。旧活动 selection 保留兼容/历史用途。前向依据为 [ADR-0053](../../adr/0053_mvp_delivery_and_test_policy.md)。

## 四级验证

2026-12-29 起按用户确认的任务阶段选择检查。时间是调优目标。超出目标时先定位耗时，禁止据此跳过断言、放宽时限或把未运行写成通过。

| 等级 | 默认时点 | 完成条件 | 时间目标 |
| --- | --- | --- | --- |
| L1 | 单票开发 | 类型检查、直接单元或相关接口测试。改工具时编译并测实际工具，纯文档检查链接 | 1～3 分钟 |
| L2 | 并行票汇合、本地提交 | 合并各票直接验证，逐条对照验收标准，覆盖受影响的依赖和关键失败路径。新增界面验收真实交互，性能票保留同数据对照 | 5～15 分钟 |
| L3 | 工作包完成或 PR | 使用工作包起点或 PR 真实基线，按下文既有差异并集、分组和宿主执行跨模块集成，包括实际涉及的 Windows 检查 | 20～40 分钟 |
| L4 | 发布候选 | 使用既有 current full、桌面安装与回退、数据库迁移恢复和性能基准，按发布范围走人工验收和具名 Gate | 按发布计划 |

### 本地使用

在独立检出中运行。首次缺工具时执行 `npm.cmd run migration:tools`。它会清理本检出的运行制品，已有有效制品时勿反复运行。仅更新工具可用 `node node_modules/typescript/bin/tsc -p tsconfig.tools.json`。应用代码按需一次 `npm.cmd run migration:build`，使用同一制品执行严格类型门禁和所选入口。仅工具与规范变更按其专属编译、测试和文档检查收口。运行报告放在源码树外全新目录。

```powershell
# 单票开发，包含相对 HEAD 的暂存、未暂存和未忽略的新文件
node .build/tools/pr-plan.mjs --level L1 --working --base HEAD
# 批次整合，BASE 为第一张票之前的提交，先审阅再执行
$base = git rev-parse HEAD^
$out = Join-Path $env:TEMP ("yxx-check-" + [guid]::NewGuid())
node .build/tools/pr-plan.mjs --level L2 --base $base --out "$out-plan.json"
node .build/tools/pr-plan.mjs --level L2 --base $base --run --report-dir $out
# 故障续作，同一制品、宿主、配置和数据前提下，保留旧目录
node .build/tools/pr-plan.mjs --level L2 --base $base --resume $out --out "$out-retry.json" --run --report-dir "$out-retry"
```

示例中的 `HEAD^` 仅适合单提交。多提交用整批共同起点。未提交时加 `--working`，清楚标明工作区验证，不能将其作为提交证明。L1/L2 叠加 [local 路由](../../plans/testing-policy.json) 与直接改动的注册测试。检查计划中的 `matches`、`unmapped`、`pending`、`deferred` 和 `tools`。所有未覆盖的票面条款由实施者补充，例如追加可重复的 `--test tests/wbint-t18-reporter-candidates.integration.test.mts`。未映射的代码必须明确指定覆盖入口并说明对应风险，或升级 L3。桌面原生边界与未识别的根依赖变化升级 L3。已核实仅涉及服务端拼音依赖的清单变动走目录验证。PR 与 CI 默认仍用 L3，禁止用本地子集替代。

同一提交和制品可按时间从早到晚重复传入 `--resume` 指向旧运行报告目录。只复用有完整校验的已通过文件，后来的失败会取消同一文件的早期通过。配置、依赖版本、浏览器、测试数据或其他环境变化时不使用旧结果。工具测试独立执行。保留原始失败、取消、未运行与重试报告。提交改变后以原批次计划为清单，用修复差异追加失败入口、相邻反例及受影响检查，分别记录每项受测提交及复用依据。无影响的旧结果只能按原版本引用。L3 仍按最新 PR 头和现有工作流验收。

按触及的风险保留身份与撤权、敏感资料、消息收件人和内部备注隔离、原 UUID 与未知结果、事务失败恢复、并发、数据库迁移和实时一致性。共享夹具优先复用封存的空库迁移模板，每例单独克隆、逐例核查连接，收尾核对零残留。无关历史问题单列，不随意扩大当前票。数据泄露、错误写入或投递、不可恢复损坏等严重风险须停止相关动作并报告。达到本级验收即停止，升级须说明缺口和停止条件。

### 集成和发布

`--level L3` 等同原 PR 命令。工作包按整包基线执行一次。发布前可用 `node .build/tools/pr-plan.mjs --level L4` 查看完整选择，分片用 `--shard 1/4` 或 `--shard windows`。正式运行按[现行工作流](../../.github/workflows/types-migration.yml)分别准备对应宿主和资源。L4 的 `--run --report-dir` 仅执行当前宿主已构建的对应选择，不代表发布批准、历史认证或现场验收。部署、真实发送、现场写库仍须各自授权。

[ADR-0066](../../adr/0066_workbench_read_indexes_and_yxx_scope_v4.md) 固定的 825 个当前入口和一项历史义务保留原件。之后新增的当前入口在[完整验收规划器](../../tools/ts-migration/current-acceptance.mts)的 `additions` 逐项登记，随完整选择分组。每次都核对注册总表，漏项、重复或历史身份变化均失败。原合同摘要只对应冻结文件。

## 普通 PR

用 [pr-plan](../../tools/ts-migration/pr-plan.mts) 读取真实差异。先用 `npm.cmd run migration:tools` 准备缺少的工具，再核对 `base` 与当前检出的 `head`，PR 使用事件完整 SHA。本地运行 `node .build/tools/pr-plan.mjs --base <base> --head <head> --check-docs --out <plan.json>`。未提交改动另查工作区和暂存区。`--run` 要求干净检出，按实际提交重算计划。

| 计划 | 交付条件 |
| --- | --- |
| 仅 `docs` | 检查变更文档链接和指令预算。无需应用构建。 |
| 代码或 `policy` | 一次 `npm.cmd run migration:build`，再执行 `node .build/tools/gate.mjs types`。按[现有工作流](../../.github/actions/pr-check/action.yml)用同一计划的 `--run --report-dir <目录>` 跑去重后的测试及工具，完成对应专项检查，最后执行 `node .build/tools/verify-artifact.mjs` 并释放自有资源。 |
| Windows 任务 | 以[工作流](../../.github/workflows/types-migration.yml)选中的原生、登录图形和打包步骤为准。发布前在 Win10、Win11 目标机分别验收安装、启动、登录。Windows Server runner 的结果单列。 |

`AGENTS.md` 和本页会触发 `policy`。设计规范等被测试读取的文档也可能选中业务入口。按计划准备 PG、浏览器、PyYAML 或媒体工具。新增入口登记路由。核对所选任务、未选择原因及汇总，所选检查失败、取消、意外跳过或未执行时查明原因。历史保护沿 [SS009](../../.github/workflows/ss009-evidence-history.yml) 执行。手动 full 和两类 certify 保持各自合同。

本次引入的缺陷直接修复并复验。新增验证针对具体风险和覆盖缺口，满足验收条件后收口。目标调整时先保存旧批次已测和未测结果。报告明确本地子集、当前提交 CI 和未覆盖项。

### CI 慢或失败时

先核对 PR 当前 head、工作流运行号和尝试次数。展开耗时最长的任务，区分排队、依赖准备、构建、测试和清理。多组并行时标明计时起止点，比较相同口径。各组耗时之和反映机器占用，不能用来估算用户等了多久。

| 看到的信号 | 下一步 |
| --- | --- |
| `typescript-merge-check` 失败 | 先看 `pr-plan` 和实际选中的上游任务。核对失败、取消和意外跳过。Windows 图形、原生进程与 Linux 测试分开查。 |
| 长时间停在 `Run ./.github/actions/pr-check` | 展开实时日志，找最后一个带时间的步骤。APT 的 `Get:` 是依赖下载，`Fetched` 给出总量、耗时和速率。核对该组是否有 `requires_ffmpeg`，再决定排查镜像源或分组配置。只有外层状态时记录“阶段未确认”。 |
| `MIGRATION_TEST_NOT_PASS` 或某个文件提前终止 | 从该次运行下载对应的 `pr-check-<运行号>-<组号>-of-<组数>-attempt-<次数>`。先核 `source-sha.txt`、`plan.json`，再按 `tests/summary.json` 中失败文件的 `tap_path` 找首条 `not ok`、期望值、实测值和调用栈。按 `executed_path` 区分编译产物与源码行号。保留 `not_run`。 |
| 环境故障或用例失败 | 同一提交确认是临时环境故障时只重跑失败任务。断言失败先用原夹具和失败用例复现，修复后重跑该用例及直接相邻的反例。提交变化后重算 base/head，旧结果只能用于定位。 |

普通 PR 的数据库检查按 Linux 浏览器测试文件数分组，少于 16 个用一组，16～31 个用两组，32 个及以上用四组。每组使用独立的 PostgreSQL 和构建目录，按同一份选测清单轮流分配文件，工具测试由第一组执行。Windows 专项保持独立。核对覆盖范围时，取各组成功尝试的 `tests/summary.json`，连同 Windows 专项与原计划逐项比对。文件应无重无漏，工具测试单列。见[分组实现](../../tools/ts-migration/pr-plan.mts)和[一次慢下载的实测](../retrospectives/2026-12-25.md#ci-耗时与覆盖)。

按每组实际分到的测试准备浏览器、PyYAML 和 FFmpeg。H5 录音和视频转换用例保留 FFmpeg 及 FFprobe 检查。缺少工具时，软件源更新和下载分别限时 90 秒、120 秒，安装阶段使用已下载的包。下载超时记为失败，核实网络后只重跑受影响的任务。

## 四类验证与测试生命周期

| 用途 | 范围与完成条件 |
| --- | --- |
| PR 检查 | 本次差异、直接风险与路由合同；计划所选检查完成 |
| 扩展回归 | 明确风险及覆盖缺口的既有入口；缺口关闭即停止 |
| 人工首版候选验收 | [实际开放能力](../../plans/mvp-release-simplification/README.md#首版能力与验收责任)、主体/对象权限、主链、通知异常与恢复；记录候选、设备、环境和未覆盖项，不等于部署授权 |
| 历史复现 | 固定对象/原合同；原 full/certify 或 SS009 证据仅证明其对应范围 |

测试选择器（class、`data-*`、`id`、URL 参数和接口取值）跟随当前业务词汇（[CONTEXT](../../CONTEXT.md)）：业务词汇或接口取值改名时，源码、样式、契约与测试同次改为新名，不为旧选择器保留兼容别名；早期卡片中的「测试选择器只增不删」不再适用。改名不得顺带删除检查对象、放宽业务或几何断言；被改名的选择器在 PR 中列出新旧对照。

测试分当前必需、按需扩展、历史专用、后续可物理移除；少量历史处置理由只记策略文件。策略文件 `history` 每项写明 class（historical / on-demand / out-of-scope）、风险、处置和自身风险区 `triggers`：`applicable:false` 的旧测试只因改文案、选择器或措辞被编辑时不执行，计划以 `EDITED_NOT_SELECTED` 列出理由；命中风险区时，`out-of-scope` 入口在计划中标为 `RISK_AREA_CHANGED_ON_DEMAND`，普通 PR 不执行，可通过手动 workflow_dispatch（full/certify）按需验证。其余类别命中风险区时仍执行（`RISK_AREA_CHANGED_SELECTED`）。`required` 列出 UNKNOWN 核对、原 UUID 恢复、等待后授权终检、身份/失权、SSE 关键事实五类底线，必须留在默认并集且不能被分类移出。允许随产品更新操作步骤/布局前提，保留有效业务断言；权限、幂等、隐私、恢复退出旧测试前要有替代覆盖。禁止 skip、放宽断言、改报告换通过。物理删除逐项处理路由、别名和消费者；本次保留旧文件/注册库存保护。纯记录后继不要求再生成业务候选或全套复审，原 FAIL/NOT_RUN 与历史 tested_head 不改写。

## 按风险选择已有验证入口

| 本次改动 | 优先复现的场景与入口 |
| --- | --- |
| 首次 401、会话到期、扫码页请求次数 | [会话恢复](../../tests/workbench-desktop-session-auth.browser.test.mts)固定平面扫码，等待面板就绪，核对一次跳转和零业务重放。另由 [Windows 工牌交互](../../tests/workbench-desktop-session.browser.test.mts)核对图形降级后的新扫码请求。 |
| 侧栏、列表吸顶、空结果 | [看板与列表](../../tests/pc-admin-card12.browser.test.mts)先确认侧栏实际状态和可滚动距离，再验证滚动前后位置。无匹配时只留一个空状态，读失败仍有重试入口。 |
| 会话高度、输入区、主题与权限 | 对照[布局核验](../ui/design-system.md#布局与交互走查)，按差异选[收件箱](../../tests/conversation-inbox.browser.test.mts)、[四种编辑器状态](../../tests/wbint-t22-conversations.browser.test.mts)或[主题权限与回执](../../tests/conversation-inbox.integration.test.mts)。 |

只选受影响的行。定位测试失败时，先区分产品缺陷、测试前提变化和环境差异。举例来说，展开分组后恢复按钮仍在移动，应等动效结束并确认真实命中，保留单次点击和恢复结果断言。见[恢复工单](../../tests/t10-cancel.browser.test.mts)。

异步测试以可观察的业务事件同步。比较同义请求时固定测试时钟，投递用数据库记录的到期时刻并核对尝试次数，跨标签截图前确认目标页可见。多次重跑通过只说明当次结果。见[本次复盘](../retrospectives/2026-12-17.md#回归与性能)。

优化前定义主指标和退化边界。看板按日常并发下的接单、派发、处理和详情选优，另列检索、峰值、写入和空间。比较相同数据、默认计划、多轮冷热结果与业务等价性，记录每轮基线。用户调整选优目标时保留旧预算的实测结论。见 [ADR-0066](../../adr/0066_workbench_read_indexes_and_yxx_scope_v4.md)。

查询或媒体性能改动，复用相关真实 PG/HTTP 测试，在相同装配下比较不同卡片数或文件大小的实际 SQL 次数与耗时；数量断言、端到端时延及资源采样分别记录。夹具准备后的首次请求、预热请求与云端测量各按实际口径报告；数据和既有入口见[性能复盘](../retrospectives/2026-10-29.md#r29-02)。

工作台控件变更沿[共享真实交互辅助](../../tests/helpers/heroui-workbench-controls.mts)，相关入口覆盖可用性、稳定/遮挡、焦点及折叠区域；[已注册回归](../../tests/workbench-detail-restructure.browser.test.mts)提供移动/遮挡的负向与正向证明。修复共用辅助后搜索全部调用方，包括[完整 H5 流程](../../tests/yxx-h5-flow.integration.test.mts)，保留原业务、权限、原 UUID 和资源清理断言。

涉及提示、输入区或异步布局时，按受影响场景选用[详情提示](../../tests/pc-admin-card32d-toast.browser.test.mts)、[弹窗与提示胶囊](../../tests/pc-admin-card34a-toast-modal.browser.test.mts)、[会话输入](../../tests/conversation-inbox.browser.test.mts)、[读取与连接状态](../../tests/pc-admin-card35a-states.browser.test.mts)及[详情菜单](../../tests/pc-admin-card37a-motion.browser.test.mts)的现有回归。验证自动提示与用户主动展开分别适用的避让规则，检查目标矩形和真实指针命中；异步变化跨按下到释放时核对原目标。后台重读同时核对内容、输入和焦点稳定，失权仍立即清除。截图对比不能替代这些运行态断言。

Electron 下载、认证跳转或窗口边界改动还运行 `package.json` 的实际桌面验证入口，沿[进程驱动](../../app/pc-admin/desktop/process-driver.mts)核文件字节、导航与原生事件。浏览器/接口结果和实际 Electron 结果分别报告；辅助任务的静态检查不替代整合后的编译与进程运行。两类缺口见[复盘](../retrospectives/2026-10-29.md#r29-03)。

## 指令与复盘文档检查

已编译后可直接运行 `npm.cmd run docs:agents:check` 和 `node --test .build/tools/check-agent-docs.test.mjs`。检查器覆盖根 AGENTS 的项目预算（8 KiB）、指令和复盘目录、[导航](README.md)直接引用的通用提示词及计划中变更的 Markdown 文件。它检查本地路径和锚点，业务语义与外部链接另行核对。

## 历史复现与认证

涉及 `tested_head`、merge-base 或审核快照先读[历史审查规范](../../.github/review/README.md)。该页的严格 ready 命令用于固定历史复现或认证；身份预检通过不等于 readiness。普通 PR 不因该示例自动转为 full/certify。原证据、失败、NOT_RUN 与读取权限继续保留。

## 11. TypeScript 增量迁移编码条款（T00）

下文保留 T00 原条款：语言、strict、单实现及运行时守卫等持续编码约束适用于新增开发；T00/P 批次的进入条件、旧计数、命令与 NOT_APPLICABLE 状态只用于对应历史复现，不作为普通 PR 前置。普通任务使用上文当前策略，按需进入旧迁移记录。

本迁移分支及本 PR 合并后的新增开发遵循 [ADR-0026](../../adr/0026_typescript_strict_incremental_migration.md)。执行入口为 [plans/typescript-migration/README.md](../../plans/typescript-migration/README.md)，本条不改写上文任何已完成状态、业务 Gate 或现场批准。

- 活动后端目标为 Node.js 24 + TypeScript strict + ESM；源码 `.mts`、产物 `.mjs`，相对运行时导入保留 `.mjs`。新增生产 JS/MJS 禁止；现有文件的独立缺陷修复不构成新增模块豁免。
- T00 只记录政策与基线，不安装编译依赖、不改 src/scripts/tests/SQL/Evidence、不改 package 文件。先完成 T01/T02 的管线和宿主验证，再迁移既有生产后缀。
- 181 个主线目标及具体 legacy 文件以 scope.json 为准；测试入口与 helper 以 test-routing.json 为准。临时工具 JS 只能按具体路径、原因和删除阶段登记，当前例外为空，不开放目录级豁免。
- strict 不得被 any、ts-ignore、ts-nocheck、as unknown as 或空检查范围替代；负向类型测试的 ts-expect-error 须有原因。运行时输入守卫、事务、身份、时间和哈希语义保持不变。
- 源码、编译运行树、固定历史 checkout 分别验证；不得保留同名源码双实现、用源码跳板或回退源码掩盖缺失制品。旧 MJS 复制保持原字节，迁移模块只运行本次编译产物。
- T00 缺必要基线时标 BASELINE_INCOMPLETE，types/build 标 NOT_APPLICABLE_T00；不得将历史结果或 Node 22 试跑当作当前 Node 24/PG18 基线。所有批次待真实验收与合并，不自动推进或部署。
