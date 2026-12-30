# 实施任务与直接阻塞关系

2026-12-30 已核对父票和全部子票均已关闭。见[合并与验证结果](../../../docs/retrospectives/2026-12-30.md)。下方保留发布时的依赖关系。

2026-12-29 发布快照。六个工作包的 39 张实施票均已关联到[父规格 #318](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/318)。GitHub 上的 62 条直接阻塞关系及其反向关系已逐票核对。点击 GitHub 票号查看当前状态，点击 MRD 标题查看本地任务与验收条件，共 154 项。

[返回交付目录](../README.md) · [决定对照](../decisions.md) · [验收规则](../acceptance.md)

**发布时无前置**　[01 身份核查](01.md)、[03 兼容读写](03.md)、[20 隔离恢复能力](20.md)、[26 手填页面布局](26.md)。各自只需现有基线，01 允许在合成数据上验证。真实人群覆盖需另行取得只读授权。领取前以 GitHub 当前状态和实际阻塞为准。

**如何读清单**　只列完成当前任务必需的直接前置。工作包编号不代表必须串行等待整个前一包。比如 07 只需 04 发布了一份可读目录，不必等管理页面。14 和 15 可以使用各自原入口，不能依赖 PC 选人 UI 先完成。31 可在原有手填表单独立验证，组合风险最后在 38 验证。前置完成与能否实际启用分开，39 的全部前置均通过仍不代表已经部署或准许真实投递。

## 工作包 1　人员资料与身份合同

1. [#319](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/319) · [**MRD-01　核验目录人员与企微成员的唯一对应**](01.md)（无前置）用合成人员证明哪些记录可选、可关联、可通知，拒绝越权或歧义映射。　4 项验收。
2. [#320](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/320) · [**MRD-02　独立取得可信性别与联系电话**](02.md)（前置 01）同一次详情查询中，缺号码仍可取得可信性别，反向亦然。　4 项验收。
3. [#321](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/321) · [**MRD-03　兼容升级工单报修人资料**](03.md)（无前置）从旧库升级，获权工单详情可读可空的性别与来源，旧资料和回执仍可读。　4 项验收。

## 工作包 2　通讯录同步与检索

4. [#322](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/322) · [**MRD-04　首次发布独立的报修人通讯录**](04.md)（前置 01）管理员可见初始同步结果，未获准的部门、坏批次和空树不能覆盖有效版本。　4 项验收。
5. [#323](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/323) · [**MRD-05　按零点和正午更新，补跑并保留旧版**](05.md)（前置 04）固定时点、不因重启漂移，失败三次补试后仍可用最后成功版本。　4 项验收。
6. [#324](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/324) · [**MRD-06　管理员在设置中发起同步并追踪结果**](06.md)（前置 05）显示状态、人数、变化及历史，重复点击和定时碰撞只执行一次。　4 项验收。
7. [#325](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/325) · [**MRD-07　按姓名和科室返回获权候选页**](07.md)（前置 04）单汉字可查，先过滤权限后分页，同名、多科室和空结果可区分。　4 项验收。
8. [#326](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/326) · [**MRD-08　支持拼音、多音姓与混合排序**](08.md)（前置 07）全拼、首字母、混输和姓名加科室可查，排序稳定且后续页不漏人。　4 项验收。
9. [#327](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/327) · [**MRD-09　多人查询时保留受理核验能力**](09.md)（前置 07）并行检索不再共用一个在途位，不挤占已选人员的提交核验。　4 项验收。
10. [#328](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/328) · [**MRD-10　只为选中的人员读取资料**](10.md)（前置 02、07）按人员与科室关系复核，只在获准后取得单人电话、核实状态和独立的消息资格。　4 项验收。

## 工作包 3　企微关联与工单业务

11. [#329](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/329) · [**MRD-11　核实代录并保存本次联系人**](11.md)（前置 03、10）普通受理将明确选择的原人员关联到企微本人，保留代录人、原来源及可编辑的本单联系信息。　4 项验收。
12. [#330](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/330) · [**MRD-12　由我处理时一次核实、受理并开始**](12.md)（前置 11）本人显式选组后原子受理并开始，需要复核时整笔回滚并给出原内容上的明确转办入口。　4 项验收。
13. [#331](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/331) · [**MRD-13　人工复核转单继承原报修人**](13.md)（前置 11）待复核材料按权限显示，转单沿用当时身份与资料，不用今日目录改写。　4 项验收。
14. [#332](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/332) · [**MRD-14　H5 自助报修随单保存性别**](14.md)（前置 02、03）自助单从原签名身份取得并独立补齐性别，缺电话也能受理。　4 项验收。
15. [#333](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/333) · [**MRD-15　机器人单聊与群聊随单保存性别**](15.md)（前置 02、03）从可信的原始报修人资料入单，不能取群内其他人或接待人的信息。　4 项验收。
16. [#334](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/334) · [**MRD-16　本人在“我的报修”查看代录工单**](16.md)（前置 11）本人可查列表、详情与安全时间线，通知不可达也可按有效资格阅读。　4 项验收。
17. [#335](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/335) · [**MRD-17　本人对代录工单补充说明和附件**](17.md)（前置 16）在允许补充的状态下，原报修人能追加文字和附件，工作人员可见一次。　4 项验收。
18. [#336](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/336) · [**MRD-18　本人就本轮完工反馈未解决**](18.md)（前置 16）仅本人对适用轮次反馈一次，按原反馈规则处理重试、过期和并发。　4 项验收。
19. [#337](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/337) · [**MRD-19　核实代录的首接与完工个人通知**](19.md)（前置 11）每轮只在适用节点向原绑定本人发出获准的进度卡片，失败或未知可追查。　4 项验收。

## 工作包 4　多草稿与异常恢复

20. [#338](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/338) · [**MRD-20　单独启用新报修草稿和只读核对**](20.md)（无前置）开启新报修恢复不连带开启其他用途，原受理结果仍只能由获权人核对。　4 项验收。
21. [#339](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/339) · [**MRD-21　管理五份加密草稿并兼容旧稿**](21.md)（前置 20）两种模式共用五份，独立恢复、过期、切换与撤权清理，旧稿安全迁入。　4 项验收。
22. [#340](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/340) · [**MRD-22　同稿跨窗口防止相互覆盖**](22.md)（前置 21）同一稿单窗口可写，其他窗口可回到编辑处，异常退出后可恢复编辑。　4 项验收。
23. [#341](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/341) · [**MRD-23　完整恢复已选人员和本人处理组**](23.md)（前置 12、21）恢复 A 方案的原选择、核实记录和本单字段，普通切换本人不丢资料或新增一份。　4 项验收。
24. [#342](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/342) · [**MRD-24　独立核对结果未知的操作**](24.md)（前置 20）保留原命令，网络恢复后只读核对。仅在可靠保存后允许办理另一单。　4 项验收。
25. [#343](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/343) · [**MRD-25　在新报修页管理草稿与待核对操作**](25.md)（前置 21、24）不同入口显示草稿及待核对记录，另开、满额、取消丢弃和确认丢弃均有明确结果。　4 项验收。

## 工作包 5　PC 录入和资料展示

26. [#344](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/344) · [**MRD-26　交付紧凑布局和稳定的字段位置**](26.md)（无前置）在常用窗口与窄屏均能键盘录入和手填，保存、返回、切页不会被普通输入拦截。　4 项验收。
27. [#345](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/345) · [**MRD-27　按科室分组并在中文组字时检索**](27.md)（前置 08、26）姓名栏直接键入，未上屏双字母出现候选，中文输入法按键不误选、不提交。　4 项验收。
28. [#346](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/346) · [**MRD-28　选人后回填、改选和移动焦点**](28.md)（前置 10、27）明确选人后回填科室与电话，旧结果不串人，未核实给出重选与手填入口。　4 项验收。
29. [#347](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/347) · [**MRD-29　提交时确认本次资料的实际变化**](29.md)（前置 23、28）只比较同一人、有权看的变化，保留手改号码，身份冲突时不允许沿用旧绑定。　4 项验收。
30. [#348](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/348) · [**MRD-30　提示近 24 小时同一报修人的未结工单**](30.md)（前置 28）只显示有权查看的原单，展开可核对，另一台设备仍可正常报修。　4 项验收。
31. [#349](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/349) · [**MRD-31　统一保存按钮与键盘提交**](31.md)（前置 26）非输入态 N、Tab、Esc、Enter 和 Ctrl+Enter 各司其职，组字和按键重复不重复提交。　4 项验收。
32. [#350](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/350) · [**MRD-32　按实际受理结果展示回执并连续录入**](32.md)（前置 12、26）普通、待复核、仅保存、本人处理各有正确去向，下一条只保留来源。　4 项验收。
33. [#351](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/351) · [**MRD-33　在获权的 PC 工单和复核面展示性别**](33.md)（前置 13）候选、已选人与随单资料使用一致的彩色 SVG，缺失时不占位，跨页按权限显示。　4 项验收。
34. [#352](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/352) · [**MRD-34　会话联系人按可靠身份显示图标**](34.md)（前置 02）只对可读且身份可证的联系人展示，退出和撤权清除，不改变主题接待或工单责任。　3 项验收。

## 工作包 6　历史补全与综合验收

35. [#353](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/353) · [**MRD-35　只读评估历史工单可补范围**](35.md)（前置 03）按历史 B 分组报告可补、已有、身份冲突、无依据及超期，不读取当前全院目录反推。　3 项验收。
36. [#354](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/354) · [**MRD-36　按批次幂等补空并验证回退**](36.md)（前置 35）在隔离库按批准范围补空，可中断续作，批次回退不覆盖后来更正。　4 项验收。
37. [#355](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/355) · [**MRD-37　验证检索性能和目录更新并发**](37.md)（前置 05、09、28）用相同合成数据记录首次打开、组字、并发、旧数据与更新时间，不隐去拒绝或丢结果。　4 项验收。
38. [#356](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/356) · [**MRD-38　验收桌面连续办理、草稿和异常恢复**](38.md)（前置 22、25、29、30、31、32）在真实桌面进程与浏览器中走通多来电、提交、恢复、改选和撤权，核对侧栏与最小窗口。　4 项验收。
39. [#357](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/357) · [**MRD-39　验收跨渠道身份、通知和迁移回退**](39.md)（前置 06、14、15、17、18、19、33、34、36、37、38）在同一候选版本核对原始来源、本人归属、数据隔离和升级回退，交付可审查的试点报告。　4 项验收。

## 依赖图

箭头从前置指向被阻塞的任务。单票中链接的是直接前置。完成票的整合验证在第六工作包，不把父规格作为实现的阻塞项。

```mermaid
flowchart TB
    subgraph WP1["1 人员资料与身份合同"]
        T01["01 核验目录人员与企微成员的唯一对应"]
        T02["02 独立取得可信性别与联系电话"]
        T03["03 兼容升级工单报修人资料"]
    end
    subgraph WP2["2 通讯录同步与检索"]
        T04["04 首次发布独立的报修人通讯录"]
        T05["05 按零点和正午更新，补跑并保留旧版"]
        T06["06 管理员在设置中发起同步并追踪结果"]
        T07["07 按姓名和科室返回获权候选页"]
        T08["08 支持拼音、多音姓与混合排序"]
        T09["09 多人查询时保留受理核验能力"]
        T10["10 只为选中的人员读取资料"]
    end
    subgraph WP3["3 企微关联与工单业务"]
        T11["11 核实代录并保存本次联系人"]
        T12["12 由我处理时一次核实、受理并开始"]
        T13["13 人工复核转单继承原报修人"]
        T14["14 H5 自助报修随单保存性别"]
        T15["15 机器人单聊与群聊随单保存性别"]
        T16["16 本人在“我的报修”查看代录工单"]
        T17["17 本人对代录工单补充说明和附件"]
        T18["18 本人就本轮完工反馈未解决"]
        T19["19 核实代录的首接与完工个人通知"]
    end
    subgraph WP4["4 多草稿与异常恢复"]
        T20["20 单独启用新报修草稿和只读核对"]
        T21["21 管理五份加密草稿并兼容旧稿"]
        T22["22 同稿跨窗口防止相互覆盖"]
        T23["23 完整恢复已选人员和本人处理组"]
        T24["24 独立核对结果未知的操作"]
        T25["25 在新报修页管理草稿与待核对操作"]
    end
    subgraph WP5["5 PC 录入和资料展示"]
        T26["26 交付紧凑布局和稳定的字段位置"]
        T27["27 按科室分组并在中文组字时检索"]
        T28["28 选人后回填、改选和移动焦点"]
        T29["29 提交时确认本次资料的实际变化"]
        T30["30 提示近 24 小时同一报修人的未结工单"]
        T31["31 统一保存按钮与键盘提交"]
        T32["32 按实际受理结果展示回执并连续录入"]
        T33["33 在获权的 PC 工单和复核面展示性别"]
        T34["34 会话联系人按可靠身份显示图标"]
    end
    subgraph WP6["6 历史补全与综合验收"]
        T35["35 只读评估历史工单可补范围"]
        T36["36 按批次幂等补空并验证回退"]
        T37["37 验证检索性能和目录更新并发"]
        T38["38 验收桌面连续办理、草稿和异常恢复"]
        T39["39 验收跨渠道身份、通知和迁移回退"]
    end
    T01 --> T02
    T01 --> T04
    T04 --> T05
    T05 --> T06
    T04 --> T07
    T07 --> T08
    T07 --> T09
    T02 & T07 --> T10
    T03 & T10 --> T11
    T11 --> T12
    T11 --> T13
    T02 & T03 --> T14
    T02 & T03 --> T15
    T11 --> T16
    T16 --> T17
    T16 --> T18
    T11 --> T19
    T20 --> T21
    T21 --> T22
    T12 & T21 --> T23
    T20 --> T24
    T21 & T24 --> T25
    T08 & T26 --> T27
    T10 & T27 --> T28
    T23 & T28 --> T29
    T28 --> T30
    T26 --> T31
    T12 & T26 --> T32
    T13 --> T33
    T02 --> T34
    T03 --> T35
    T35 --> T36
    T05 & T09 & T28 --> T37
    T22 & T25 & T29 & T30 & T31 & T32 --> T38
    T06 & T14 & T15 & T17 & T18 & T19 & T33 & T34 & T36 & T37 & T38 --> T39
```

## 领取与验收

1. MRD 编号用于本地追踪。实施、领取和依赖变更以 GitHub Issue 为准，父规格 #318 不参与阻塞。
2. 发布时 39 张票均标记为 ready-for-agent。只有未关闭、未领取且所有前置都已经完成的票才可领取。不得因清单标记就并行启动全部工作。
3. 每一票保留实际演示结果、失败路径、回退、证据及未覆盖项。实际合并、上线、试点和关闭以对应 Issue、PR 及具名授权为准。父规格不自动关闭。
