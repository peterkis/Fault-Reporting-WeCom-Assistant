# 新报修通讯录首次发布

对应 [MRD-04](../../../plans/manual-report-directory/tickets/04.md) 和 [#322](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/322)。本阶段只提供首个可查版本和管理员只读摘要。定时更新、管理员主动同步、候选搜索与选人核验见[后续任务](../../../plans/manual-report-directory/tickets/README.md)。

## 开启条件

使用原 [036 目录结构](../../../database/migrations/036_p2_007_third_party_staff_directory.sql)，不新增人员表或迁移。人工版配置中省略 `workbenchReporterDirectory` 或设为 null 即关闭。只有在组织范围和第三方读取已获授权时，才按下面的示例配置获准根和全部首层子树。以下均为合成值。

```json
{
  "workbenchReporterDirectory": {
    "rootRef": "synthetic-approved",
    "departmentIds": ["a"]
  }
}
```

Worker 用已有的 `THIRD_STAFF_INFO_SYNC_KEY` 读取组织树。该用途不向 App 或 Gateway 提供密钥，不打开工作人员授权、报修人取号、头像或自动关联。先核对第三方能按批准的 parent_id 返回完整树，所有节点都有 users 和 children 数组，空数组也应保留。首层部门标识必须与批准集合完全相同，授权覆盖其下属子树。不能验证此合同的现场保持关闭。

## 数据和撤权

按验证环境、企业、应用、根和首层授权集合隔离 source_scope。Worker 在首次无版本时领取同一范围唯一的运行记录，释放数据库连接后拉树。领取 90 秒过期，只有当前在途记录可在同一事务内更新 036 的部门、人员、归属、当前版本及成功时间。启动时已存在版本则不回源。上游标明部分结果、重复关系、部门循环、超限、人数或部门数不足前一版本一半时拒绝发布。此缩减保护是初始工程阈值，现场调整需单独核验。没有完成标记和数量的上游无法仅靠结构判断遗漏，须先核实供应方返回完整树的保证。

只保存人员和工号键、姓名、状态及组织结构，不写电话、头像、企微账号和性别原值。按人员键去重，保留多科室。内容未变化时不替换当前行或重置版本发布时间，只更新成功检查时刻和运行记录。替换时旧绑定失效，不复制旧资料。已知停用状态不能被新树的未知值重置。新版本读取按 source_scope 和 snapshot_version 同语句关联，并排除 INACTIVE。名单和未知状态均不能证明绑定、取号或通知资格。检索前还须按当前权限裁剪。

## 管理员读取

仅具备管理员权限并已配置此用途的会话在 bootstrap 收到 `reporter_directory_status_enabled=true`。设置中的“报修人通讯录”只调用 `GET /api/workbench/reporter-directory/status`，不接受参数。最终读取语句核对原会话、主体和当前 ADMIN 角色。无权限或已失效按工作台 401/403 处理，不下发组织树或成员明细。

成功响应仅有 `last_success_at`（北京时间 YYYY-MM-DD HH:mm:ss）、`departments`（部门数）和 `members`（上次发布的去重成员数，含停用记录）。尚无版本时分别为 null、0、0。检查失败不清除旧版本。无可用版本时仍可手填。关闭后重启兼容 App 与 Worker 即停止本用途，不能据此清理原目录或更改其他授权。
