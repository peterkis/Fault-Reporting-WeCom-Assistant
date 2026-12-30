# 新报修 · 按姓名和科室检索

[MRD-07](../../../plans/manual-report-directory/tickets/07.md) · [目录来源](reporter-directory.md) · [既有代录协议](manual-reports.md) · [请求及响应类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)

## 边界和授权

`POST /api/workbench/reporter-directory/suggestions` 是只读检索。使用原工作台的 Cookie、同源和 CSRF 检查，禁止 URL 查询参数。词和游标仅在 JSON 正文内传输，避免出现在反向代理和应用的普通 URL 日志中。响应为 `Cache-Control: no-store`。运维侧也不得采集正文、会话、授权清单或 SQL 绑定值。拒绝时仅返回标准错误。

保留 `GET /api/workbench/reporter-candidates` 原有最低长度、已核实身份和提交证明要求。新候选只用于获权检索，不能用作已核实证明、通知收件人或人数统计。检索不触发整树、逐人资料、工单写入或外发。拼音见 [MRD-08](../../../plans/manual-report-directory/tickets/08.md)，选人回填见 [MRD-10](../../../plans/manual-report-directory/tickets/10.md)。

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

## 拼音检索的启用与回退

1. 默认关闭。先在隔离环境确认已具备 [036 目录](../../../database/migrations/036_p2_007_third_party_staff_directory.sql)，使用锁文件准备生产依赖。Worker 在构建检索键时加载本地 `pinyin-pro@3.29.5`，App 查询时只读 PostgreSQL。
2. 用受控环境传入 `PILOT_DATABASE_URL` 和 `WORKBENCH_EXPECTED_DATABASE`。运行 `node .build/runtime/app/server/scripts/manual-reporter-search-migrate.mjs --check` 只读核对。首次返回 `PENDING`，获准后同一入口用 `--apply` 执行可选 [087 迁移](../../../app/server/scripts/manual-reporter-search-migrate.mts)。再次检查应为 `NOOP_ALREADY_APPLIED`。数据库名、源校验或结构不符时停止。此步骤不拉取或写入人员。
3. 在原 `workbenchReporterDirectory` 中增加 `"pinyinEnabled": true` 并重启兼容进程。App 与 Worker 检查结构及回执。App 仍需单独配置检索授权。Worker 对已存在的当前版本按原范围补建检索键，常规更新与人员发布同事务，失败保留上一版。版本和词典相同则不重算。Gateway 不获得该配置。
4. 回退时移除该开关并重启 App 与 Worker，保留 036 原名检索和手填。下一次替换当前目录时清除该范围已过时的键。没有批准时不删除迁移、不改既有工单和授权。

独立的 `reporter_search` 模式只有迁移回执、当前发布版本及可重建的姓名索引。读音表每人保存规范姓名、全拼、首字母、逐字音节及至多一项校对别名。前缀表用范围、起查键和目录人员键组成 B-tree 主键，覆盖单个汉字、两字母及混输开头，保留姓名字面包含匹配。姓名和检索键按个人资料保护，运维账号、日志及备份沿用目录限制。数据不包含手机号、工号或身份凭据。

## 查询与分页

科室名称中的半角或全角斜线作为普通字符处理，例如 `心内一科/病区 张明`。请求示例为 `{"q":"门诊 张","limit":10}` 或 `{"q":"张","department":"门诊"}`。以后页响应的 `next_cursor` 填入同样请求的 `cursor`。仅允许这四个字段，`q` 必填，支持一个汉字或至少两个有效字母。拒绝空词、控制字符、通配符和无效游标。规范化宽窄、大小写和空格后，每个输入最多 64 个字符。不开拼音时仍按姓名本身匹配，最多两个分词。

开启后可查 `张明`、`zhangming`、`ZM`、`张m`、`z明` 或 `zmi`。音节间可加空格、撇号、连字符或间隔号，ü 可写 v。混输逐字接受汉字、整音节或首字母，末音节可只输前缀。可把科室置于首尾，如 `心内 张明`、`张明 心内`、`zhang ming 心内`。有歧义时用独立的 `department` 限定目标科室。校对姓氏别名限定为单、解、仇、查、区、曾、乐、朴、缪、尉迟。实际读音须由使用方核对。别名仅影响检索，不影响人员、科室引用和本人绑定。

| 结果 | 含义 |
| --- | --- |
| 200 READY | 先过滤当前权限，再按姓名精确、姓名前缀、全拼精确、首字母精确、拼音前缀或混输、字面包含排序。同级按规范姓名和稳定人员键。按组内最佳项排列科室 |
| 200 EMPTY | 有权且有可用版本，未找到匹配人员 |
| 200 NOT_READY | 有权但尚无已发布版本，可继续手填 |
| 400 / 401 / 403 | 输入错误、登录失效或当前无权。变更主体、范围或授权后清除旧页 |
| 409 CURSOR_INVALID | 请求条件、主体、授权、目录版本、续页边界发生变化或游标过期。从第一页重查 |
| 429 P2_016_SEARCH_RATE_LIMITED | 当前查找繁忙或超出频率，`retryable: true`。保留输入，按 `Retry-After` 的秒数等待后再查，也可继续手填 |
| 503 | 未启用或暂时故障。不得转为零结果，也不得回源同步 |

响应 `schema_version` 为 1。顶层含 `state`、`directory_version`、`last_success_at`、`groups` 和 `next_cursor`。上次成功后同步失败或错过最近定时点 90 秒仍未更新时，另给 `stale: true`，仅此时在浮层底部展示上次成功的北京时间。无成功版本时仍返回 `NOT_READY`。

每组含 `department_ref`、`department_name` 和 `people`，每人含 `person_ref`、`relationship_ref`、`display_name` 和 `ambiguous`，仅当下列条件全部满足时附 `sex`。同人跨科保留多个关系，关系引用是行键。所有引用由服务端按用途、主体和范围生成，不返回电话、工号、头像、人员原键或未获权数量。

### 候选姓名旁的图标

- 先核准组织树 `users[].sex` 的编码和显示用途。在 `workbenchReporterDirectory` 单独设置 `candidateSexDictionary`，如合成字典 `{"male":"M","female":"F"}`。该项默认关闭。Worker 原子发布的规范值随字典变化失效，App 不接受旧字典版本或未经规范化的原文。只在详情返回性别时不为候选逐人请求详情。
- 员工的原检索授权还需 `candidateSex: true`，撤销时换版授权文件。原有 `selectionFields` 只允许在明确选人后读取单人资料。两项互不授予。未知、跨科资料冲突、无资格时不返回该字段。只接受 `MALE`、`FEMALE`，用带无障碍名称的 SVG 呈现。
- 同科同名只按当前可见资料判断。存在缺值或相同图标时，仍不能区分的人员标为 `ambiguous: true`，允许转手填。可区分时也必须明确点选，由单人接口核对原人和关系。图标不能作为身份或收件证明。停用时移除字典、重启 App 与 Worker，旧值立即不显示，下次成功同步清除。

每页最多 10 位不同人员、96 条归属，最终 JSON 不超过 16 KiB。极宽的一人可跨页，按关系续读，不截断姓名或科室。游标绑定主体、企业应用和目录、授权内容及修订号、规范查询、页长、版本和上一条关系。自首页起最多 5 分钟，授权先到期时提前失效。每次取页均复查原会话、当前角色和活动组，终检同时核对每个已选关系、原人员和工号、姓名、科室、状态及版本。

## 查找预算和受理核验

[MRD-09](../../../plans/manual-report-directory/tickets/09.md) 在单个 App 进程中使用[独立的检索预算](../../../app/server/src/manual-reporter-search-budget.mts)。现行 App 连接池上限为 4。每次查找只用一个连接执行目录事务，最多同时运行 3 次查找，给受理等操作留出连接。身份验证也会访问数据库，因此请求在 Cookie 验证前进入队列。最多 13 个请求可以排队，先到先处理。等候满 2 秒或队列已满时返回 429。排队期间断开连接会直接移除。已在执行的请求须等数据库工作结束才让位。目录只读事务采用“读已提交”隔离级别，每条语句限时 2 秒。终检重新读取会话、授权与人员关系。

| 范围 | 可连续发起 | 恢复速度 |
| --- | ---: | ---: |
| 所有建议页请求，包括尚未验证的请求 | 128 次 | 每秒 32 次 |
| 每名已获代录资格的员工，所有有效查询共用 | 24 次 | 每秒 4 次 |
| 同一员工的单汉字查询及所有续页，另计 | 8 次 | 每 3 秒 1 次 |

各项按时间连续恢复，到上限即止。换词、改空格、换科室、缩小页长、换窗口或重新登录都不重置同一员工的额度。单字词加分隔符或与科室分词仍计入较小额度。每次翻页同时扣减两类个人额度。建议使用姓名与科室缩小范围。最多保留 256 个员工计数，空闲 60 秒后回收。只有计数和内部主体键进入限流状态，查询词、候选名册和游标均不保存。

检索不调用外部目录，也不使用[核实代录](manual-reports.md)的核实配额。原有外部候选与受理核实仍遵循 2 秒调用上限。核实超时会发出取消信号，若适配器还在运行，外部在途位保持占用。超时与忙碌返回 503，未确认的操作不写终态失败回执。下游结束后只可按原始命令和 UUID 重试。正常检索、过载、无匹配、失权均不自动提交。

## 验证入口

- [真实三角色与 HTTP](../../../tests/human-workbench-process.browser.test.mts)覆盖启用、同源读取、角色隔离、撤权及空版本。
- [隔离库](../../../tests/wbint-t18-reporter-candidates.integration.test.mts)覆盖同名、多科、超宽续页、跨用户、过期、原人及授权变更。MRD-08 用人工标注的同一合成名册和独立枚举对照每页科室、显示顺序、原人员与关系引用、同名标记及游标结束位置。还验证首次补建、迁移竞争、写入中断保留旧键、版本变更和关停。
- [只读 POST 路由](../../../tests/p2-006-workbench.test.mjs)覆盖临时数据库故障时原 Cookie 终检。
- [预算测试](../../../tests/t18-candidate-proof-resources.test.mts)控制时钟、排队断连和额度恢复。[HTTP 与隔离库并发](../../../tests/wbint-t18-reporter-candidates.integration.test.mts)在 4,000 人、8 个科室、9 个员工会话下，同时执行 8 路查找和 1 次核实受理。另以测试连接锁定关系表，核对等待期间核实仍可完成，记录请求至认证、核实及响应的时间、取消、拒绝和原命令重试。该测试不衡量输入框到可见结果的时延。
