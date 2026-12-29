# 新报修 · 按姓名和科室检索

[MRD-07](../../../plans/manual-report-directory/tickets/07.md) · [目录来源](reporter-directory.md) · [既有代录协议](manual-reports.md) · [请求及响应类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)

## 边界和授权

`POST /api/workbench/reporter-directory/suggestions` 是只读检索。使用原工作台的 Cookie、同源和 CSRF 检查，禁止 URL 查询参数。词和游标仅在 JSON 正文内传输，避免出现在反向代理和应用的普通 URL 日志中。响应为 `Cache-Control: no-store`。运维侧也不得采集正文、会话、授权清单或 SQL 绑定值。拒绝时仅返回标准错误。

保留 `GET /api/workbench/reporter-candidates` 原有最低长度、已核实身份和提交证明要求。新候选只用于获权检索，不能用作已核实证明、通知收件人或人数统计。检索不触发整树、逐人资料、工单写入或外发。拼音排序和选人回填分别由 [MRD-08](../../../plans/manual-report-directory/tickets/08.md)、[MRD-10](../../../plans/manual-report-directory/tickets/10.md) 衔接。

省略 `workbenchReporterDirectory.searchGrantsFile` 时本入口关闭。启用现有[报修人目录](reporter-directory.md)之后，在其配置内显式提供仅 App 可读的本机绝对文件路径，Worker 与 Gateway 无此路径。仅使用受信任系统目录，限制写入者，禁止由浏览器提供路径或身份。启用前使用只含合成数据的隔离配置检查。

以下是验证环境的授权清单样例，企业为 `synthetic-corp`，应用为 `1000001`，组织根为 `synthetic-approved`，首层范围为 `["a"]`。

```json
{
  "schemaVersion": 1,
  "scope": "workbench-reporter:3d6885c31b34960de979e994e8bf926f2e92297b7a5d0f78173e253ef8c15cce",
  "revision": 1,
  "validUntilEpochMs": "1893456000000",
  "grants": [
    {
      "principalId": "11111111-1111-4111-8111-111111111111",
      "departmentIds": ["a"],
      "people": [{"person": "synthetic-a", "employee": "staff-01"}]
    }
  ]
}
```

- `scope` 取受控配置的 [reporterScope](../../../app/server/src/manual-reporter-directory.mts)，包含验证环境、企业、应用、根及首层部门集合。文件上限 128 KiB，过期、缺失、范围不匹配、格式非法或授权不明时拒绝读取。
- `principalId` 是工作台内部主体 UUID，每人只能有一条授权。仍须满足当前代录资格、会话和在岗条件。管理员、工作人员目录、取号权限都不会自动授予检索资格。
- `departmentIds` 按实际科室逐项授权，不隐式包含下级。可用 `people` 进一步限制目录人员键和原工号的配对。空列表无人可见，省略该字段表示允许检索所列科室内所有未停用且有姓名的人员。目录的未知状态不能证明在职、实名绑定或可通知。
- 临时撤权时移除对应授权或缩小范围，递增 `revision`，在同一卷原子替换文件。每次访问及终检核对文件元数据、时限及授权内容，替换后自动重读。旧游标不能继续使用。不得原地逐行改写文件。改变文件路径后重启 App。关停本用途时移除检索配置并重启，不清除已发布目录或其他用途授权。

## 查询与分页

请求示例为 `{"q":"门诊 张","limit":10}` 或 `{"q":"张","department":"门诊"}`。以后页响应的 `next_cursor` 填入同样请求的 `cursor`。仅允许这四个字段，`q` 必填，支持一个汉字或至少两个连续英文字母。拒绝空词、控制字符、通配符和无效游标。规范化宽窄、大小写和空格后，每个输入最多 64 个字符。两个空格分隔词允许科室在前或在后。当前英文按姓名本身匹配。

| 结果 | 含义 |
| --- | --- |
| 200 READY | 按当前权限先过滤再排名，姓名精确、前缀、包含依次排序，同级按规范姓名和稳定人员键。按组内最佳项排列科室 |
| 200 EMPTY | 有权且有可用版本，未找到匹配人员 |
| 200 NOT_READY | 有权但尚无已发布版本，可继续手填 |
| 400 / 401 / 403 | 输入错误、登录失效或当前无权。变更主体、范围或授权后清除旧页 |
| 409 CURSOR_INVALID | 请求条件、主体、授权、目录版本、续页边界发生变化或游标过期。从第一页重查 |
| 503 | 未启用或暂时故障。不得转为零结果，也不得回源同步 |

响应 `schema_version` 为 1。顶层含 `state`、`directory_version`、`last_success_at`、`groups` 和 `next_cursor`。每组含 `department_ref`、`department_name` 和 `people`，每人只含 `person_ref`、`relationship_ref`、`display_name` 和 `ambiguous`。同名同科标记不可区分，不自动选人。同人跨科保留多个关系，关系引用是行键。所有引用由服务端按用途、主体和范围生成，不返回电话、工号、头像、人员原键或未获权数量。

每页最多 10 位不同人员、96 条归属，最终 JSON 不超过 16 KiB。极宽的一人可跨页，按关系续读，不截断姓名或科室。游标绑定主体、企业应用和目录、授权内容及修订号、规范查询、页长、版本和上一条关系。自首页起最多 5 分钟，授权先到期时提前失效。每次取页均复查原会话、当前角色和活动组，终检同时核对每个已选关系、原人员和工号、姓名、科室、状态及版本。

## 验证入口

- [真实三角色与 HTTP](../../../tests/human-workbench-process.browser.test.mts)覆盖启用、同源读取、角色隔离、撤权及空版本。
- [隔离库](../../../tests/wbint-t18-reporter-candidates.integration.test.mts)覆盖同名、多科、超宽续页、跨用户、过期、原人及授权变更。
- [只读 POST 路由](../../../tests/p2-006-workbench.test.mjs)覆盖临时数据库故障时原 Cookie 终检。
