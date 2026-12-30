# 医小修新报修 · 本地试点验收记录

2026 年 12 月 30 日　[总需求 #318](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/318) · [桌面验收 #356](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/356) · [跨渠道验收 #357](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/357)

## 结论与适用范围

本机使用隔离 PostgreSQL、合成目录、模拟企微身份和投递替身核对了接线员、报修人、处理人和管理员的操作。普通输入可以直接切页或退出，已保存的草稿按本机账号恢复。已提交但结果未知时只能核对原操作。目录搜索与电话回填、性别随单、本人服务、通知和历史补空按各自权限处理。

| 项目 | 核验结果 |
| --- | --- |
| 本地业务候选 | `e9aa3f6aaf3446f0076934daa6428a284a5107f6`，Git 树 `aeec9aea8ab05831ec9fa522ab39f661b7d95422` |
| 编译产物 | 清单 SHA-256 为 `ac882e824e39fceeff84399cf7b5bfe44a4ba4c87a2d30cd6773a51d769c3bdb`，Node 24.18.0，Chrome 159.0.8154.113，Electron 45，PostgreSQL 18.4 |
| L2 合并选测 | 30 个文件、190 项通过。覆盖 #347、#356、#357 的共同候选，重合入口只计一次。各批按实际受测版本留档 |
| 直接补测 | 同版另验 4 项提醒和会话反例、实际桌面双来电流程、4,273 人短样本。未将这些数字重复计入 190 项 |
| CI 与集成门槛 | 未执行 CI、L3 或 L4。此次为指定的本地 L2，无远端推送、合并或关票 |
| 部署及历史写入 | 未部署，未连接现场数据库，未对真实历史工单补空 |
| 真实企微和院方目录 | 未验证覆盖率、字段字典、真实扫码、消息可达性或成功送达。未发送真实消息 |
| 设备 | Windows 上实际 Chrome 与 Electron 进程通过受测流程。原生窗口 900×650 和 1440×960，另测 488 px 表单容器。当前缩放 100%，其他 DPI、实体中文输入法、院内终端和手机未实测 |
| 用户验收和批准 | 未做用户验收或 Gate 批准。本次没有开启持久功能开关 |

[规格与验收场景](../../plans/manual-report-directory/acceptance.md)列明各项判据。下表按业务结果指向可执行入口。后续单独提交的这份记录不改变受测程序。

## 接线员和管理员可以观察到什么

| 场景 | 核对结果 | 主要入口 |
| --- | --- | --- |
| 管理员更新 | 北京时间 00:00、12:00 固定同步。设置内主动发起、并发合并、丢响应重查和只读刷新按身份处理。失败保留上次可用版本并显示时间，撤权立即生效 | [管理员界面与 HTTP](../../tests/human-workbench-directory.browser.test.mts) · [时钟、租约与发布](../../tests/p2-007-third-party-staff-directory.integration.test.mjs) |
| 检索、回填和改选 | 姓名框按科室分组，一个汉字或两个有效拼音字母起查。组字可预览，键盘选字不建单。点选后才取获准的单人资料。手改回拨号、旧响应晚到和明确改手填均不改变原身份归属 | [分组、输入法、按压](../../tests/wbint-t18-normal-verified-form.browser.test.mts) · [本机容量](manual-report-directory-performance.md) |
| 保存时资料变化 | 无关人员变化可直接保存。同人科室和号码逐项确认，手填分机默认保留。确认前没有临时受理或回执残留。同一号码再次变化会重新提示。同一笔受理的两次确认和丢响应核对沿用原 UUID。同名冲突或失权不改绑 | [浏览器与实库](../../tests/helpers/manual-directory-contact-browser.mts) · [合同](../api/workbench/manual-directory-admission.md) |
| 多通来电与草稿 | 已开启恢复时，普通办理和本人办理共用五份加密草稿。最后一次合格输入快速切页可恢复。原关系和组别受权复核，不重取号码。测试了旧窗口迟到写、并发争用、存储失败、未确认操作和网络恢复。退出登录及换号后旧内容不可见 | [草稿与键盘](../../tests/wbint-t17-manual-form.browser.test.mts) · [未知回执](../../tests/wbint-t17-manual-unknown.browser.test.mts) · [恢复](../../tests/t18-selection-recovery.browser.test.mts) |
| 实际桌面 | 两通来电分别走本人选组与普通受理，一共两次写请求、两张工单、本人开始一次。继续仅保留来源。点击收起到托盘后用第二次启动唤回。通过「更多操作 → 退出应用」结束进程，重开后已保存草稿可见。再退出登录、换号，临时输入后退出。全程无离开阻断弹窗 | [运行方法](../runbooks/manual-report-desktop-acceptance.md) · [进程断言](../../tests/helpers/manual-report-desktop.mts) |
| 近期提示和提醒设置 | 只按已核实原人展示近 24 小时内当前有权查看的未结工单，另报一台设备不合并。看板切会话不出现提醒误报，真实读取失败在设置内提示，业务操作可继续 | [近期工单](../../tests/wbint-t18-reporter-candidates.integration.test.mts) · [提醒](../../tests/wbint-t40-reminder-recovery.browser.test.mts) |

## 原人、消息和内部资料的边界

| 场景 | 核对结果 | 主要入口 |
| --- | --- | --- |
| 电话、现场和复核转单 | 姓名、原所属关系、本次回拨与操作人分别保存。本人组资格变化时拒绝旧意图。需复核时本人办理回滚，转普通办理必须明确操作。转单沿用首次受理的本人资料 | [普通受理](../../tests/wbint-t18-verified-selection-admission.integration.test.mts) · [复核](../../tests/wbint-t17-manual-review.integration.test.mts) · [本人办理](../../tests/wbint-t19-manual-self-handling.integration.test.mts) |
| H5、机器人单聊和群聊 | H5 绑定原签名申请。机器人绑定原会话、消息和发信人，不借后来发言人、同名人或其他群补齐。电话和性别单独核验，缺一项时仍能保留另一项的可信证据 | [H5](../../tests/yxx-h5-v2.integration.test.mts) · [Bot](../../tests/mvp-group-replies.integration.test.mts) |
| 本人读取、附件和反馈 | 代录工单在现有「我的工单」提供来源筛选。电话不可用或通知不可达不抹去合法读取资格。同一补充仅保留一份，完工轮次的「未解决」反馈只重开一次。共享读者、他人媒体、旧轮次、等待后撤权和过期命令均有反例。内部处置不进入本人时间线 | [本人和反馈](../../tests/t25-manual-bot-feedback-boundary.integration.test.mts) · [本人和附件](../../tests/t25-manual-member-details.integration.test.mts) |
| 按轮次发送 | 分别测试委托映射和直连应用身份。每轮首次实际接手或开始、完工按资格生成通知。重复、误投、改绑、超时和结果未知均核对目标和原操作。接收端只用合成替身，未验证真实网关 | [接收对象及轮次](../../tests/t25-verified-manual-origin.integration.test.mts) · [投递异常核对](../../tests/t25-app-delivery-http-recovery.integration.test.mts) |
| 性别和最小披露 | 获权 PC 通过有形状、颜色和读屏名称的图标显示。已知值不因换目录、换单或姓名相同而覆盖。缺失、失权和身份不确定时无图标。共享、提醒及外部通知不附带该字段 | [随单资料](../../tests/ticket-reporter-profiles.test.mts) · [会话授权](../../tests/conversation-inbox.integration.test.mts) · [会话界面](../../tests/conversation-inbox.browser.test.mts) |

## 迁移、历史记录与回退

1. [旧版兼容演练](../../tests/helpers/manual-directory-upgrade.mts)先使用 v1 核实受理和原始工单。保持现有应用运行，新增功能开关关闭。依次对 081、083、085、086、087、088、089、090 检查、应用和重复应用。每步均核对原始证明、受理资料、旅程、工单状态和回执摘要。旧账号可读原回执，另一账号拿不到结果。
2. 扩展后以原手填合同登记一笔现场报修，重放同一命令，只产生一张工单，无额外目录联系人行。090 无使用记录时回退并重新应用，原证明和前后两种回执仍可核对。已产生反馈事实时拒绝强制回退。工单状态、责任及事件以统一工单核心为准。
3. [历史补空演练](../../tests/ticket-reporter-profiles.test.mts)只在隔离库上预览、登记、恢复中断批次、重放及按写入版本撤回。已有可信值、后来由其他渠道写入的资料和已撤权对象不能被旧批次覆盖。正式库没有执行过历史写入。
4. 回退优先暂停受影响的写入口，保留兼容读取、已有工单、回执与待核对标识。资料、检索、管理员同步、补充和反馈分别受控。若关闭检索，保留手填流程。若关闭新草稿恢复，仍须保护结果未知的原操作。禁止对已使用的扩展删表或覆盖旧回执。参阅[数据库及回退方案](../../plans/manual-report-directory/database.md)、[代录 v2](../api/workbench/manual-directory-admission.md)、[补充](../api/member/manual-supplements.md)和[反馈](../api/workbench/manual-member-feedback.md)。

## 性能与例外

- [三档正式测量](manual-report-directory-performance.md)在 `162a7815ca21` 完成，覆盖 3,000 / 4,000 / 4,273 人，含 330 个部门和 409 名同名人员。三档共 5,775 次计时浏览器操作和 120 次并发查询成功。每档撤权后均返回一次预期的 403。没有混版、越权或重复受理。最后三票新增提交时的资料选择和测试，在共同候选上另用 4,273 人做短验证，检查完整服务分页、重新起查、改选、并发受理、撤权拒绝和过期提示。短样本不参与正式分位数。
- 七类输入共 21 组，中位时间相对同版 250 ms 等待缩短 163.7 至 179.5 ms。15 组达到 P50 ≤150 ms，17 组达到 P95 ≤250 ms。4,000 人的混输 P95 为 281.8 ms，预编辑为 253.5 ms。耗时包括调度、HTTP、组件呈现和两帧可见判定。各档运行时系统负载不同，规模大小不能单独解释差异。
- 初测曾在重复遍历时原样输入同词，脚本等待被界面去重的请求。现已验证同词不重发、清空再输入从第一页开始。另一次联验发现恢复处理组导致近期工单重复读取，改为保持同一人员的提示组件。首次桌面换号试验误用了「重新连接」，有效会话按设计继续使用原账号。改为从账号菜单退出登录后切换，验证新账号无原草稿。首次记录和修复后记录分别保留。
- 构建保留了 Vite 关于部分压缩后分块超过 500 kB 的提示。首次打开耗时从登录后点击新报修开始，未测量从下载安装到登录的耗时。

## 证据定位

- [#347](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/347) 在 `232ea15e` 实现资料差异确认。[#356](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/356) 在 `2ecb7eee` 交付桌面验收程序。[#357](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/357) 在 `e9aa3f6a` 增加旧证明和迁移联验。三项使用上列同一候选。
- 本地验收归档内的 `验收索引.md` 和 `逐票条款.md` 关联全部 39 张实施票与 154 条验收标准。`b8-a/final-receipts.json` 提供入口、测试名称、桌面步骤和制品摘要。原始失败与未执行记录保留其受测版本。第三方适配器仅在服务边界使用合成数据。
- 以前各批按当时项目规则分别记录。第四批按要求提前结束的历史回归中有一个超时入口、40 个未执行入口。这些没有列作通过。本轮复用有效证据，不以 PR 并集或安装包测试替代按票验证。

## 进入现场试点的条件

先由获准人员按[只读核对表](../../plans/manual-report-directory/identity-coverage.md)核对真实企业和应用、原始人员与目录关系、性别字典、唯一映射比例及实际可达性。核对医院网络、终端、输入法、旧版本兼容和备份恢复能力。按[运行手册](../runbooks/human-workbench-runtime.md)执行具名授权的预检。部署、现场写入、发送和 Gate 各自需要明确批准，不能由本报告推定。
