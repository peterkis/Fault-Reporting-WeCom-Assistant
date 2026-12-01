# 人工首版：研发规则、CI 与测试生命周期收敛

本次独立 PR 的实施计划与记录。来源为负责人提供的十二部分实施计划；前向决定见 [ADR-0053](../../adr/0053_mvp_delivery_and_test_policy.md)。不另拆任务票，不复制历史任务状态。

## 目标与边界

首版服务链：报修进入 → 信息科查看 → 人工领取或派工 → 记录处理过程 → 完工 → 报修人查看结果 → 必要通知及异常人工处理。

交付首版范围/验收说明、同步研发规则、按影响选择的 PR CI、测试降级/替换/逐步退役规则。保留稳定增强能力，不自动删除功能。本 PR 不改状态机、权限、业务命令、收件人、数据库、依赖或真实开关；不重做迁移/full/certify/SS009，不接管其他会话，不部署/真实发送/现场写库/推进 AI 或 P3。

## 开工快照与顺序

- 2026-11-03 从最新 `origin/main`：`498d310148b7fd2058ead00ad85f7b9d7a316732` 创建 `codex/mvp-release-simplification`，工作树 `D:\worktrees\mvp-release-simplification`。此 SHA 仅为本次快照，后续任务重新 fetch。
- 原主目录干净；另有 `D:\worktrees\pc-admin-v21-card15`，保持其分支、工作树、资源原样。本 checkout 由本会话单写。
- GitHub 只读：`main/protection` 返回 404 `Branch not protected`，`rulesets` 返回 `[]`；不修改仓库设置。
- 原普通 PR 固定 `v3-p09`，快照 251 入口；路由总库存 764。固定 PG18、PyYAML、ffmpeg 和统一应用构建；手动 full/certify 保持。
- 顺序：保存计划 → ADR/规则 → profiles/策略 → 计划与负向测试 → CI → 少量历史分类 → 稳定候选验证 → 独立 PR。中间编辑不要求每次完整构建。

## 首版能力与验收责任

| 能力 | 定位与验收责任 |
| --- | --- |
| 报修、本人读取、人工领取/派工、内部备注、处理完工、基本历史、必要附件 | 首版主体；按实际开放渠道和角色完成主链，验证本人/他人边界及内部内容隔离 |
| Bot 人工复核、本人未解决反馈、对应渠道通知 | 随实际开放入口纳入；核渠道身份、收件人、异常人工处理 |
| 完整会话中心、复杂跨团队接管、代办完工、完整草稿 | 按使用需要保留；不设为普遍前置 |
| 关注、个人已读、补充待跟进、共享预约、正在查看/编辑、声音 | 增强协作；退出首版必达清单，改动时按需验证 |
| Incident、AI/OCR、Copilot、自动执行、P3 内网接入 | 不纳入本次首版验收；现有停止线与默认关闭保持 |
| SSE | 保留稳定依赖及基本刷新；身份、失权及关键事实更新的安全检查保留 |
| 全量组合检索、拖动、命令面板、动画完善 | 不作上线门槛 |

完整草稿体验可延期；已提交命令的 UNKNOWN 核对、原 UUID 恢复、等待后授权终检必须保留。耦合能力保持现有装配，先记录依赖，避免为了关闭增强功能引入业务重构。人工首版候选验收须绑定实际候选、开放入口、角色/设备和未执行范围；此范围表不代表已经验收或获准部署。

## 策略与实施约定

使用 [testing-policy.json](../testing-policy.json) 维护路径→profile→selection 与少量历史专用理由；入口、host、flags、资源元数据唯一来源仍为 [test-routing.json](../typescript-migration/test-routing.json)。[pr-plan.mts](../../tools/ts-migration/pr-plan.mts) 使用 Node 内置能力，真实 Git NUL 差异包含新增/删除/改名双方及中文路径；多模块取并集去重，非法 base/profile/入口/空业务集合失败，未知路径回退较宽首版集合。

| 影响 | 默认策略 |
| --- | --- |
| 普通文档/记录/截图 | 文档链接及指令检查；无 PG/浏览器/媒体依赖/应用构建 |
| AGENTS、工作流、路由、验证策略及工具 | 策略/相关工具、strict、一次应用构建、小规模既有贯通 |
| PC / H5 | 各自代表主链及直接风险；PC 不默认混入 H5/Incident，H5 不默认原生桌面 |
| 工单核心、身份、事务、通知 | 服务/HTTP/PG、授权/幂等/隔离/UNKNOWN 和必要浏览器 |
| SQL、锁文件、共享装配或未知生产路径 | 扩大到当前首版相关组合 |
| 桌面认证、下载、导航、打包边界 | 追加既有 Windows 原生验证 |

应用构建第一版统一保留。构建后通过 `runSelection` API 执行并集；不调用会再次构建的 run-tests CLI，不放宽制品验证。资源从所选入口推导，构建/工具/原生额外需求显式声明。未选择是 NOT_SELECTED，不是 PASS。

CI 保留 `typescript-merge-check` 稳定汇总；计划、文档/无库/有库执行及必要 Windows 的实际结果必须匹配计划。所选 job 失败、取消、跳过、未完成均拒绝。汇总使用 `always()` + `needs`，依据 [GitHub 官方说明](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)。手动 full/certify 与轻量 evidence-history 保留；两个 SS009 历史 PR 专用 workflow 不作为减负重点。

## 测试生命周期

当前必需保护首版底线和本次直接风险；按需扩展用于仍使用的增强功能；历史专用用于旧流程/布局/候选；后续可物理移除须逐项处理替代、路由、旧别名和消费者。本 PR 只分类少量代表，不删除旧入口/注册保护/冻结证据。具体路径、原风险、适用性及替代或退出原因只写在策略文件，避免重复台账。

新策略测试验证漏检风险：文档无资源、前端隔离、核心扩展、锁文件/共享构建、重命名/删除/中文、多模块去重、未知路径、坏 base/profile/入口/空集合、汇总异常、历史分类及现有源码/制品漂移拒绝。使用受控样本和临时 Git fixture，不创建试验远端 PR。

## 验证、证据与收口

普通交付记录改动、实际验证、结果/未执行及原因、已知问题、回退；按影响补合同/Schema/数据库/安全/资源/flags/Issue。保留被测候选、环境、FAIL/取消/NOT_RUN、发布与受保护证据；日常 CI 原件沿既有 14 天保留，不逐文件人工复核、不复制整套依赖/工作树/数据库到多份报告。资源只清理自有、停用且可重建部分。

适用正式命令：一次 `npm run migration:build`，`node .build/tools/gate.mjs types`，新策略测试、相关工具检查、`check-agent-docs.mjs`、`verify-artifact.mjs`；业务子集构建后用 API。扩大验证需具体风险、缺口和停止条件，通过即停止。历史 task/full/certify 不自动增加义务。实际本地、模拟计划与 GitHub 耗时分别报告；以已有 CI 对照，不重跑旧重型 CI。

验收：文档一致；业务/配置边界不变；文档零应用资源；前端有界选择；核心扩大；每执行环境一次正式应用构建；汇总拒绝意外跳过；历史分类有理由且原件保留；strict/构建/策略/相关工具/制品检查通过。PR 提供数量、资源、结果与限制，不声称 full/certify/生产就绪。最终以规则/工具可审查、相关验证通过和独立 PR 为止，不自动合并。

### 实际结果与遗留

实现及本地检查记录位于 `D:\CodexEvidence\mvp-release-simplification-20261103`，最终提交和远端实测结果随本 PR 正文更新。前驱 `474f2ce26f65c90520eaeebcb03a81c7688cca24` 的统一构建、strict/negative types、1/1 编译贯通通过；6 个工具文件的批次为 115 项中 114 PASS、1 FAIL（H5 清理断言比较 Windows 原生路径与本会话设置的正斜杠 TEMP）。原批次保持 FAIL；改用规范化 TEMP 后 H5 13/13 PASS。后继定向策略/文档检查 33/33、调度 1/1 通过；后继完整工具结果以其实际 CI 为准，不重绑前驱记录。

本次修复了负向检查暴露的汇总 AND 链漏错、测试非空断言、composite 必填输入说明和历史导航文档过宽分类。计划执行要求干净 checkout 且 head 与被检出对象相同；未提交生产改动和错 head 拒绝执行。原失败输出均保留。Windows 临时集群仅在本步骤确认路径原先不存在并登记 ownership 后清理，预存路径保持。

最后的路径审查另发现未知目录图片按扩展名或深层目录名误入文档类别的漏检，已用 SVG/PNG 正反样本修正。图片只在明确的文档根目录或应用顶层文档目录按文档处理；其余未知生产资源回退首版组合，生产子目录按其应用范围检查。旧 head 的运行保持原范围，修正后的 head 独立验证。

普通规则/工作流/计划工具只选计划及文档工具；构建、制品或路由工具改动才追加已有完整工具回归。本 PR 改到了输入指纹和路由，因此仍选 6 个工具文件。候选每执行环境统一构建一次；工具负向夹具原有的隔离构建继续用于验证漂移与失败恢复，不能把这类内部构建省略或说成“总共只有一次构建”。

模拟计划数量（不是业务运行结果；数据库、浏览器及媒体需求来自所选入口）：

| 差异样本 | 入口 | 浏览器入口 | 额外资源 |
| --- | --- | --- | --- |
| 普通文档/历史导航 | 0 | 0 | 无应用资源、无应用构建 |
| 规则/工作流/计划工具 | 1 | 0 | PyYAML；2 个定向工具文件 |
| 构建/制品/路由工具（本 PR） | 1 | 0 | PyYAML；6 个相关工具文件 |
| PC | 14 | 8 | PG、浏览器；无 H5/Incident、无媒体工具 |
| H5 | 12 | 1 | PG、浏览器、ffmpeg/ffprobe；无 Windows 原生 |
| 工单/事务 | 11 | 2 | PG、浏览器 |
| 身份 | 15 | 2 | PG、浏览器及渠道身份检查 |
| SQL/锁文件/共享装配/未知生产路径 | 49 | 10 | 首版组合及所需 PG/浏览器/媒体工具 |

PC/核心集合保留一条现有 SSE 实流的身份、失权与 UNKNOWN 核对场景。这里的入口数与远端实际测试数、耗时分别报告；没有宣称这些模拟样本已经跑过对应业务验收。

已有远端对照为 [PR136 成功运行 attempt 2](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/actions/runs/41572759070/attempts/2)：251 入口/827 测试，merge-check 从 03:44:31Z 至 04:25:44Z，41 分 13 秒；固定 PG18、PyYAML、ffmpeg。没有重新运行旧 CI 制造对照。

首批三项历史专用样例原本就不在旧 `v3-p09` 中；本次为其增加明确历史理由及默认混入拒绝，不能宣称从旧 251 集合删除了这三项。T35 风险替代已加入当前 PC/首版集合；原默认中的两个 T39 service/integration 检查改为 presence 按需类别，改到相关实现时保留原检查及失权生命周期测试。

`p2-staff-directory` 保留领域触发和原身份/权限覆盖；`.github/review` 的文档路径缩为代码/JSON触发，避免单独改历史说明启动PG。该 workflow 自身变更仍触发既有领域回归。本 PR 不取消它；未来核心改动中与新首版 profile 的少量重叠保持并明确报告，未建设跨 workflow 调度。Windows 原生安装/进程/包验证是条件路径；本次策略工具改动不触发原生候选验收，其远端 bootstrap 结果仍须由实际适用运行证明。

## 遗留测试与 CI 收敛（2026-11-14）

按首版能力表把普通 PR 计划收敛到首版主体；分类、理由和触发路径只记在 [testing-policy.json](../testing-policy.json)。

- 分类：`history` 由 2 项扩到 237 项。out-of-scope（Incident 公共故障，90 项）；on-demand（完整会话中心、完整草稿、跨团队接管/代办完工、关注、个人已读、补充待跟进、共享预约、提醒/声音、组合检索，共 138 项）；historical（T43 同候选验收 4 项、SS009 证据/治理工具 3 项，另含原有 2 项）。每项带 class、风险、处置和自身风险区 `triggers`。
- 直接编辑：首版主体测试被改仍直接执行。已分类且 `applicable:false` 的旧测试只改文案、选择器或措辞时不执行，计划以 `EDITED_NOT_SELECTED` 列出理由；理由是该改动不改变其风险，严格类型检查仍编译该文件，而它保护的首版底线由默认集合覆盖。当时其功能源码变化时自动执行（`RISK_AREA_CHANGED_SELECTED`），与是否改测试无关。现行策略对 `out-of-scope` 入口仅报告风险区变化，可通过手动 workflow_dispatch（full/certify）按需执行，见[验证规则](../../docs/agents/validation.md)。
- 底线：新增 `required`，列出 UNKNOWN 核对、原 UUID 恢复、等待后授权终检、身份/失权、SSE 关键事实的具体入口；计划工具拒绝它们离开默认并集或进入 `history`。
- 默认集合：`pr-pc`/`pr-core`/`pr-notification` 移出 5 个 Incident 入口（T30 内部处置、T31 公开进展投递、T32 Incident 异常），`pr-core` 增加 `t11-completion.integration`（工单完工的内外记录、权限、双 UUID 原回执与回滚）作为工单侧替代。
- 规则：T05–T18、ALL43、会话测试改走 PC profile，不再落入未知路径的全量首版回退；`docs/**/evidence/*.json` 回执按文档处理。
- 工作流：删除只对已关闭 PR #19 生效的 `ss009-file-coverage.yml`、`ss009-published-history.yml`，以及 `p2-staff-directory.yml`（旧原型构建、v1.4 架构和 P2-016 冻结历史校验）；其当前目录/Bot 复核回归 `t02-baseline` 改由计划工具的 `directory` profile 及首版并集执行。历史运行记录保持原样。
- V1 自助 API：旧版 H5 页面重放测试已由 PR #181 删除；剩余 `yxx-ss-*` 覆盖仍在生产挂载的 V1 自助 API（新 H5、Bot 反馈复用），不是历史。新增 `pr-h5-api`（`yxx-ss-007-native-http-errors`、`yxx-ss-009-http-recovery`、`yxx-ss-010-runtime`）并入 H5 profile 与首版并集；`yxx-self-service-*` 源码改走 H5+core；`yxx-ss-009-http-recovery` 列入原 UUID 恢复底线。
- 物理删除：本次不删除测试文件。被分类的入口仍是现有功能（默认关闭）的测试，或被 full/certify、命名 selection 和旧别名消费，不满足“明确作废且无消费者”。
- 已知问题（不由分类掩盖）：`t37-shared-time-card-list` 在 main 上确定失败（期望完整到期时间，界面显示短格式），现归入共享预约按需类；`t02-expiry` 冻结重放在本地 main 同样失败（`T02_EXPIRY_NOT_PROVEN`），不在任何 PR profile 中。
- 模拟计划（入口数，不是运行结果）：PR #186（base 为与 `origin/main` 的 merge-base `310fa421`，head `e2ad10f3`）158 → 91，浏览器 111 → 67，PG 141 → 82，不再落入首版全量回退、不再准备 ffmpeg；其中 45 个只改文案的旧测试以 `EDITED_NOT_SELECTED` 列出，25 个按需测试因 #186 实际改了会话收件箱服务端和共享草稿基础设施而执行。改 t06/t28/wbint-t27 测试样本 58 → 15；docs 证据 JSON 55 → 0；PC 15 → 14；通知 14 → 11；H5 12 → 15（`pr-h5-api`）；目录 11 → 28、首版并集 55 → 71（并入原 `p2-staff-directory` 工作流的 17 项 `t02-baseline` 与 3 项 `pr-h5-api`）。
