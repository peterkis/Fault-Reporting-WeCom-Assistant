# Issue tracker: GitHub

本仓库任务与规格使用 [GitHub Issues](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues)。仓库：`peterkis/Fault-Reporting-WeCom-Assistant`。

## 发布与读取

- 发布前核对粒度与阻塞关系，按依赖顺序创建并采用已有 triage 标签。
- 使用 gh CLI 时，多行正文写入临时文件并用 `--body-file` 提交，不把正文拼接进 shell 参数。未知发布结果先按稳定票号/标题查询，禁止盲目重复创建。
- 读取票的完整正文、标签、状态和评论；本地清单/缓存不能代替 GitHub 当前结果。
- 来源是已存在 Issue 时，按其子 Issue 关系登记；来源仅为计划文档时不另造父 Issue。不得自行修改或关闭父 Issue。
- 按当前授权发布、评论或关闭。收口时核对原验收条件与关联 PR 的实际覆盖。已缓解的风险、尚未实现的增强项和用户指定保留的 Issue 分开记录。

## 阻塞与领取

优先使用 GitHub 原生 Issue Dependencies。读取阻塞对象时区分真实 Issue number、数据库 id 和 node_id；添加关系使用 blocker 的数据库 id。若当前服务不支持原生依赖，正文明确列 `Blocked by: #number` 作为 fallback，并记录未建原生边的原因。

从 frontier 领取：Issue 未关闭、未被领取、triage 为 ready-for-agent，且全部阻塞 Issue 已完成；依赖票仅有PR或代码并不等于已完成。领取和执行状态、证据、关闭沿仓库完成标准；不要因所有票都带 ready-for-agent 而全部并行启动。

技能所需标签不存在时仅按实际发布需要创建，不覆盖同名已有标签。标签词汇见 [triage-labels](triage-labels.md)。

## PR 与 Issue

分诊以 Issue 为入口，关联 PR 作为证据。用户明确要求处理 PR 时，按[审查与合并](session-operations.md#审查与合并)执行。规格依据见[领域合同](domain.md)。本地清单注明快照日期，关票只说明对应验收范围。
