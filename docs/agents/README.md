# Agent 文档导航

[根指令](../../AGENTS.md)给出默认工作方式。按任务选入口，遇到具体合同再追到实现或原始证据。

## 可复用提示词

| 目的 | 可直接使用的模板 | 验收重点 |
| --- | --- | --- |
| 读项目、评估风险、交接 | [接手](../../prompts/agent_bootstrap_prompt.md) | 当前对象、优先级和可执行范围 |
| 修复或交付 | [实施](../../prompts/implement_phase_prompt.md) | 用户可见结果与回归证据 |
| 找缺陷或复审 | [审查](../../prompts/code_review_prompt.md) | 当前差异、触发条件与影响 |
| 设计或补充验证 | [测试](../../prompts/test_generation_prompt.md) | 用例能发现目标回归 |

模板可直接引用当前请求。只在有帮助时补充目标用户、已知现象、交付物、验收条件和授权边界。带版本的设计卡、P2 专项提示及现场手册仅用于对应任务。分诊模型的 JSON 输出合同独立维护。

## 按影响查证

| 任务 | 权威入口 |
| --- | --- |
| 业务、接口或写票 | [统一语言](../../CONTEXT.md) · [旧称与现行含义](../domain-modeling/README.md#已退役的说法) · [领域与合同](domain.md) · [架构基线](../architecture_baseline_status.md) · [工作台 API](../api/README.md) |
| Issue 发布、领取和收口 | [任务状态与依赖](issue-tracker.md) · [标签](triage-labels.md) |
| 代码、Schema、跨层装配、集成或资源 | [开发边界与交付](development.md) · [TypeScript 约定](../../adr/0026_typescript_strict_incremental_migration.md) |
| PC 界面与桌面宿主 | [工作台排版与字体回退](../ui/design-system.md#工作台排版) · [布局、闪动与提示残留](../ui/design-system.md#布局与交互走查) · [登录、安装与设备验证](desktop-login.md) |
| 构建、测试与认证 | [验证规则](validation.md) · [CI 慢或失败](validation.md#ci-慢或失败时) · [路径策略](../../plans/testing-policy.json) · [迁移执行入口](../../plans/typescript-migration/README.md) |
| 排错、并行、合并与清理 | [会话运行与交付](session-operations.md) · [历史身份审查](../../.github/review/README.md) |
| 发布、备份、恢复与回退 | [服务、配置和迁移范围](../runbooks/human-workbench-runtime.md#先确定更新范围) · [桌面包与更新通道](../runbooks/desktop-updates.md#是否需要新安装包) |
| 旧计数、阶段交接与现场批准 | [历史适用范围](baseline-history.md)及对应原始证据 |
| 复盘或调整指令 | [复盘索引](../retrospectives/README.md) · [指令与工作流取舍](../retrospectives/2026-12-17.md#指令与工作流审查) · [首次拆分映射](refactor-20261016.md) |

重复出现的项目经验放入对应主题。能通过程序判断的错误优先接入现有检查，审查者集中判断跨层语义。
