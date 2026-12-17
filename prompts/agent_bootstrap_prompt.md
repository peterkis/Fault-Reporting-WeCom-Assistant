# 接手项目

目标是让接手人知道当前要交付什么、哪些事已有证据、下一步能否直接做。用本次请求确定范围，从 [AGENTS.md](../AGENTS.md) 进入相关合同。

- 已指定任务时，核对当前代码和依赖，直接进入[实施](implement_phase_prompt.md)、[审查](code_review_prompt.md)或[测试](test_generation_prompt.md)。已获授权的工作可以连续推进。
- 只要求阅读或评估时，交付简短结论，列出依据、影响和建议。没有指定任务时，结合 [GitHub Issues](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues) 与关联 PR 说明最值得先处理的风险。
- 交接时指出已完成的对象和验证环境。若有阻塞，说明缺的是哪个决定、权限或依赖，以及仍可完成的部分。

验收以接手人能据此判断下一步为准。历史记录中的批准、分支状态和测试结论按原对象保留。
