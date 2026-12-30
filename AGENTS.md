# 医小修项目指令

## 目标与交付

围绕[人工首版](plans/mvp-release-simplification/README.md)交付用户要求的结果。明确谁在什么条件下能完成什么操作，用可观察的结果验收。只读分析交付结论和依据。实施任务默认完成改动、验证和已授权的收尾。

自行选择方案。在授权范围内遇到失败，保留首次证据，查明原因，修复并重跑原场景。路径受阻时尝试替代方案，继续独立工作。只有范围、授权或关键取舍确实缺失时才请用户决策。

交付时说明改动、验证对象与结果、未覆盖风险和必要的回退办法。区分本地验证、CI、部署和用户验收。

默认按[四级验证](docs/agents/validation.md#四级验证)执行。单票开发用 L1，每批本地提交用 L2，工作包完成或 PR 用 L3，发布候选用 L4。按票验收和实际风险补测，复用有效证据。无关历史缺陷独立记录。不得把 PR 并集、整套桌面打包或全量回归默认套到每次本地提交。

## 基线与停止线

- 以 [README](README.md)、[架构基线](docs/architecture_baseline_status.md)和相关 Accepted ADR 为准。Unified Ticket Core 统一拥有工单编号、状态、责任和事件。业务合同冲突先解决再实现。
- 持久 Feature Flag 默认关闭。部署、现场业务写库、真实发送和 Gate 批准分别按本次具名授权执行。P2-G2-LIVE、P2-008 保持停止，P2-G3 与 P3 不自动启动。
- 保全用户原件、未提交改动、历史证据、被测祖先和恢复引用。只清理已确认归属且满足退役条件的资源。Git 使用 HTTPS，任务状态和依赖以 GitHub Issues 为准。

## 按任务读取

| 任务 | 入口 |
| --- | --- |
| 业务、接口和跨层实现 | [领域合同](docs/agents/domain.md) · [开发边界](docs/agents/development.md) |
| 构建、测试、TypeScript 与验收 | [按差异选择验证](docs/agents/validation.md) |
| PC 界面、登录与安装包 | [设计系统](docs/ui/design-system.md) · [桌面登录](docs/agents/desktop-login.md) |
| 排错、并行、合并或清理 | [会话交付](docs/agents/session-operations.md) · [历史身份](.github/review/README.md) |
| 发布、数据库和回退 | [工作台运行手册](docs/runbooks/human-workbench-runtime.md#发布前只读预检与失败后续作) |
| Issue、阶段交接、提示词或复盘 | [任务导航](docs/agents/README.md) · [复盘索引](docs/retrospectives/README.md) |

## Code Review Rules

审查当前差异带来的实际风险。分开核对读取、写入、维护和投递权限，重点看等待后及复用回执前的终检、事务失败恢复和内部备注隔离。用触发条件与影响说明发现，历史身份预检和业务就绪分别判定。
