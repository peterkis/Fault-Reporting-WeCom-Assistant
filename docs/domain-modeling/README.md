# 医小修领域导航

[统一语言](../../CONTEXT.md)是全项目唯一业务词汇表。讨论含义先查词条，确定行为再查对应决策，修改接口前核对[实际宿主与路径](../api/endpoint-index.md)。能力是否在某站点开放，以[运行配置](../runbooks/human-workbench-runtime.md#先确定更新范围)和当前授权为准。

## 当前入口

[新报修领域模型与边界用例](../../plans/manual-report-directory/domain.md)区分代录人、原报修人和处理人。核对科室及号码变更、附件重传与待核对操作时，参阅[决策 0071](../../adr/0071_manual_report_directory_and_recovery.md)、[本人补充](../api/member/manual-supplements.md)和[合并复盘](../retrospectives/2026-12-30.md)。

| 业务问题 | 先区分 | 决策与现行合同 |
| --- | --- | --- |
| 已授权的员工能否登录、接单 | [人员与责任](../../CONTEXT.md#人员与责任)中的预授权、工作台开通、处理组成员资格和具体工单责任 | [原生企微身份](../../adr/0073_native_workbench_identity.md) · [人员授权与处理组](../api/workbench/staff.md) · [现场核查](../runbooks/human-workbench-runtime.md#员工扫码与处理权限核查) |
| 新报修能否搜人、回填和认定本人 | 工作台代录资格、站点通讯录范围、原报修人和通知收件资格 | [工作台统一范围](../api/workbench/reporter-suggestions.md#工作台统一范围) · [独立回填](../api/workbench/reporter-selection.md#独立回填) · [核实代录](../api/workbench/manual-directory-admission.md) · [动态通知](../api/workbench/app-notifications.md#动态目录授权) |
| 受理、补充、逐份处置 | [报修与受理](../../CONTEXT.md#报修与受理)中的受理记录、工单、等待补充与补充待跟进 | [人工工作台协作](../../adr/0031_human_workbench_collaboration_policy.md) · [补充及提醒](../../adr/0067_field_acceptance_supplement_notifications.md) |
| 同一人从群聊转到私聊 | [会话协作](../../CONTEXT.md#会话协作)中的原窗口、联系人、手工主题与当前接待 | [连续阅读](../../adr/0069_contact_chat_topics.md) · [团队接待](../../adr/0070_shared_topic_reception.md) · [收件箱](../api/workbench/conversation-inbox.md) |
| 接单、转派、完工、未解决反馈 | [工单及动作](../../CONTEXT.md#工单及动作)中的责任、处理轮次、完成和关闭 | [完成与关闭](../../adr/0058_completion_and_dismissal_language.md) · [关闭与恢复](../api/workbench/closure.md) · [工单命令](../api/workbench/tickets.md) |
| 多人报告相似现象 | [公共故障](../../CONTEXT.md#公共故障)中的候选、人工确认与报修关联 | [公共故障](../api/workbench/incidents.md) |
| 谁在什么渠道收到什么 | [通知与访问](../../CONTEXT.md#通知与访问)中的首接、完工、补充、人工回复和投递 | [通知与成员](../../adr/0034_mvp_notifications_and_application_members.md) · [补充提醒例外](../../adr/0067_field_acceptance_supplement_notifications.md) · [投递异常](../api/workbench/notification-exceptions.md) |
| 登录失效或提示更新 | [工作台与更新](../../CONTEXT.md#工作台与更新)中的网页、客户端、就绪和升级完成 | [登录与验证](../agents/desktop-login.md) · [客户端更新](../../adr/0068_workbench_desktop_updates.md) · [发布与撤回](../runbooks/desktop-updates.md) |
| 看板姓名、时间与会话显示不同 | 区分工单的[处理人](../../CONTEXT.md#人员与责任)和当前主题的[接待人](../../CONTEXT.md#会话协作)，分开核对事项最新活动和时效 | [工作台排版](../ui/design-system.md#工作台排版) · [联系人会话界面](../ui/conversation-inbox.md) |

## 已退役的说法

下表只替换业务表述和默认工作流程。既有原始消息、指派、接口兼容模式和历史审计仍按产生时的合同解释。

| 旧说法或旧假设 | 现行解释与适用边界 |
| --- | --- |
| 人员资料快照、用姓名或电话认人 | 区分当前目录快照、报修时人员资料快照和事后补全的[工单报修人资料](../../adr/0048_ticket_reporter_profile_lifecycle.md)。核实电话不授予工作台权限，也不改变原通知对象。 |
| 工号转换失败就不能登录 | 员工目录有企微标识时，核对当前应用下唯一的本人身份。仅在目录缺少该标识时使用工号转换。显式冲突时停止开通，见 [ADR-0073](../../adr/0073_native_workbench_identity.md)。 |
| 第三方人员目录 Provider、第三方查询 UID、字段可用性 | 业务使用“第三方人员目录”。适配方式、查询输入及返回字段留在 [ADR-0025](../../adr/0025_third_party_staff_directory_provider.md) 和 [ADR-0048 的电话修订](../../adr/0048_ticket_reporter_profile_lifecycle.md)。能取得某字段不代表能长期保留，也不能把人员标识、工号和应用成员标识直接互换。 |
| 主题切换等于切换回复窗口，群聊转私聊要另开一题 | 收件箱用主题筛选阅读历史。[原服务范围与规则准入](../../adr/0032_conversation_inbox_and_rule_admission.md)仍用于追溯来源，原窗口数和手工主题数分别解释。 |
| 接管一律叫 Handoff，领取后只有个人能回复 | 联系人收件箱使用人工接管（Team Takeover）和团队接待（Team Reception）。旧单窗口的 Handoff 指请求与承接流程，释放、转派和取消请求仍可追溯。工单接管与工单转派是独立动作。按 [ADR-0070](../../adr/0070_shared_topic_reception.md) 判断新主题、回复资格和自动对话。 |
| 打开联系人等于全部已读 | 个人未读、待接待人数和补充待跟进分别统计。收件箱按实际可读内容和本人阅读位置计数，见 [ADR-0054](../../adr/0054_conversation_inbox_counts_and_waiting_since.md) 的修订。 |
| 关闭指正常结束、取消工单、自动关闭 | 正常结束用完成，未完成服务就结束用关闭。旧工单状态 `CLOSED`、`CANCELLED` 和旧事件只用于解读历史。看板分组、筛选字段与实际状态的关系见[看板合同](../api/workbench/board.md#结束方式与分组计数卡-27a)。其他对象的取消语义不变。 |
| 所有等待都静默、只有报修人收到应用通知 | H5 等待补充和报修人提交补充有各自的个人提醒。普通等待、等待厂商和派单不因此产生同类提醒。 |
| 下载完就是升级完成 | 发现新版、更新就绪、升级完成分别核验。网页发布不改变本机客户端版本。 |

## 用场景核对边界

- **一人两处来信。** 同一报修人在群里报修，次日从同一渠道账号私聊补充。默认连续阅读，保留原群和原工单标识。另一名同名员工的消息不拼入。同事只能看到自己有权读取的部分。
- **在旧消息处补划分界。** 已有下午的分界，再给上午一条消息标起点，当前主题仍从下午开始。若在更晚的消息处划出新主题，原接管和草稿不自动转入。原操作者可在保有读取权且原操作匹配时核对旧回执，回执不授予新主题回复权。
- **接待人与处理人不同。** 甲接管沟通，获权的乙可以接续私聊，丙仅有查阅权就不能代发。工单仍由原处理人承担。内部备注留在团队内，接待不代表已接单。
- **同一工单有两份补充。** 只处置第二份，第一份仍待跟进，即使已完工也一样。本人反馈“还没好”可在原编号上开启下一轮。误报关闭后的纠正走恢复，区别于重开。
- **已选组但企微身份未核实。** 员工出现在多个子部门时按工号去重，预授权保留所选组。首次核实成功后才开通普通处理权限。工号冲突或无法核实时，姓名相同也不能开通。
- **新员工首次开通。** 本人扫码核实并加入在用处理组后，即可在新报修搜人、查看已知性别、选人回填电话。撤销工作台权限后，原页面和已保存的人员选择都不能继续取号。报修人本人读权及通知资格仍须独立核实。

## 技术合同与历史资料

变更既有 P2 会话身份、时间线投影和重建、实时回放、通信投递、控制、受理编排或工单命令前，必须读 [Conversation Center 技术词汇与变更前置要求](conversation-context-reference.md)，并跟随其中的实现文档入口。该原件中的路径从仓库根目录解析。投影检查点、生成代际和命令回执等技术约束继续适用。旧阶段结论、个人接待流程和原始主题定义不替代当前首版验收或团队接待合同。

[2026-09-22 领域设计提案](domain-design.md)与[探索快照](exploration.md)已退出当前设计和待办入口，保留当时的方案、问题与证据。首版范围见[能力与验收责任](../../plans/mvp-release-simplification/README.md#首版能力与验收责任)，人工工作台交付沿[逐票记录](../../plans/admin-workbench-integration/execution.md)追溯，当前任务以 GitHub Issues 为准。
