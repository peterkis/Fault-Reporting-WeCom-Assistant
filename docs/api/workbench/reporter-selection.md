# 新报修 · 核实已选人员

[MRD-10](../../../plans/manual-report-directory/tickets/10.md) · [候选页](reporter-suggestions.md) · [映射依据](../../../plans/manual-report-directory/identity-coverage.md) · [请求和响应类型](../../../contracts/workbench_reporter_candidates_contracts.d.ts)

## 目录身份自动核实

[ADR-0073](../../../adr/0073_native_workbench_identity.md) 为原生应用增加显式开启的目录模式。授权模式 `workbenchReporterDirectory.identityMode` 默认 VERIFIED_BINDINGS，获准后可选择 VERIFIED_DIRECTORY。只有已启用本地联系资料、核实代录及 092 结构才可使用。该模式仍校验 `selection.bindingsFile` 的来源、配置摘要、用途、证明及有效期，要求 `bindings` 为空。不得混合使用原静态成员清单。动态人员关系以当前 PostgreSQL 目录和 092 的连续有效记录为准，文件中的初始快照版本不用于认定当前成员。

同步时在受限表存放候选。候选的来源标识不进入通用目录、搜索结果或浏览器。应用只在明确选中及实际业务核实时查当前成员，不因搜索、翻页或高亮批量查询。应用确认无法核实时，当前进程至多暂缓一分钟后再查，临时错误暂缓十秒，最多记录 512 个失败摘要。成功结果不免除后续受理、本人读取或发送时的成员核验。

电话回填和性别获取单独进行。已核实且消息可达时显示可自动通知，已核实但没有有效通知授权时提示人工联系。无匹配、标识重复或无法核实时维持普通代录，已提交工单不会被事后自动认领。旧文件模式仍按下文的快照和静态映射核对。

## 独立回填

[ADR-0072](../../../adr/0072_manual_contact_and_identity.md) 对应的 `reporter_directory_contact_enabled` 为真时，普通代录与本人处理的明确选人同时触发本地回填和独立的企微核验。改选或离开会取消旧请求。电话未取到时可以手填。未关联时沿原未核实合同受理，不授予本人读权，不投递消息，已提交的意图不受迟到结果影响。未开启本地联系资料时继续使用下面的原模式。

- `POST /api/workbench/reporter-directory/contact` 要求工作台登录、同源与 CSRF。正文仅有 `choice`（原四项不透明关系引用）及 `mode`。按当前会话、在岗角色、代录、科室、成员、版本、身份冲突及字段权限复核，响应禁止缓存。每人每分钟最多 10 次首次回填。
- `fill` 最多返回一个已获权的本地号码；性别缺失且获权时仅登记按需查询，不等上游。`poll` 只读已缓存状态，不返回电话。`draft` 只复查已保存的关系及字段资格，不取号、不查性别。身份、授权或版本失效后不得据旧稿重取号码。
- 仅电话受理可用 `X-Yxx-Reporter-Choice` 附带四个不透明引用，依次为目录、科室、人员、关系，点号连接。服务端核对当前人员、姓名、授权和原受理后只登记性别补空提示，最长保留一小时。请求头和正文不得写入日志。提示不改变工单归属或原回执，客户端不能提交性别值。
- 号码使用独立服务端密钥按来源、版本、人员、工号和用途加密。数字时效阈值只产生[同步提示](reporter-directory.md#同步时效)。明文不进入搜索结果、索引、运行日志或公开投影。已受理的本次回拨号码按原工单资料规则处理。
- 性别密文按来源、人员、工号、字典及用途绑定，不依赖目录版本。已有可信值长期复用，明确空值等待 7 天，临时错误从 5 分钟起指数退避，上限 320 分钟，未知编码等待字典核实。[工作台统一范围](reporter-suggestions.md#工作台统一范围)内显示已有可信性别图标，旧版清单仍检查 `candidateSex` 及 `SEX`。H5、机器人仍复核当前应用成员，工作台回填无需企微可见。更正只用于后续核验，历史工单不自动改写。

## 只读请求

工作人员明确点选一条科室关系后，向 W 宿主发送 `POST /api/workbench/reporter-directory/selection`。仅搜索、展开或键盘高亮不应调用。沿用工作台 Cookie、同源与 CSRF 核验。只收 JSON 正文，不接受 URL 参数、数组、姓名、身份、电话、性别、核实结果、凭据或其他字段。正文上限 32 KiB，每个字段都是必填的 43 字符不透明引用。以下值仅示意格式，实际必须取自同一获权候选页。

```json
{
  "directory_version": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "department_ref": "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  "person_ref": "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
  "relationship_ref": "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"
}
```

服务先核对原会话、当前角色及在岗资格。数据库按授权文件裁剪科室和人员，在该科室内核对人员与关系引用。版本与范围、应用、主体、授权修订绑定。同科同名仍无法区分时拒绝强选，未获权同名人员不参与判定。整个来源内的工号复用会阻止取号。使用原有连接池，外部等待不持有数据库连接。取号前和等待后复查资格、版本、原人、工号、姓名及隶属。每次仅查一人，不读取整树，不据此创建受理、工单或消息。

## 返回与错误

200 响应含 `schema_version: 1`、原四个引用、`display_name`、`department_name` 和以下字段，`Cache-Control: no-store`。无分页、写入回执或幂等键。不得采集正文、标识、绑定文件、SQL 参数或上游响应到普通日志。

| 字段 | 含义 |
| --- | --- |
| `state` | `VERIFIED` 已通过当前核实。无有效绑定或成员不可见时为 `UNBOUND`，不发放已核实引用，不取号，可重选或明确手填 |
| `verified_at`、`selection_ref` | 已核实时分别为北京时间 `YYYY-MM-DD HH:mm:ss` 和本次选择引用，未绑定均为 null。引用不授予本人读权或投递资格，不能直接充当旧版代录证明 |
| `contact_version` | 仅已核实时返回，用于[普通代录 v2](manual-directory-admission.md)复核原人当时可见的科室与电话。与 `selection_ref` 一样为 43 字符不透明值 |
| `phone_status`、`phone` | `AVAILABLE` 时含获准的合格手机号。未授权为 `NOT_AUTHORIZED`，缺号、格式错误或未绑定为 `MANUAL`，两种均返回 null 并允许手填 |
| `sex` | 可信且有权时为 `MALE` 或 `FEMALE`，否则 null。缺号不影响有效性别，未知性别不影响取号 |
| `message_reachability` | 独立核对原目标，返回 `REACHABLE`、`UNREACHABLE` 或 `UNKNOWN`。不可达仍可保留有效归属，须人工联系。可达不表示已经发送或已批准外发 |

错误沿用工作台标准错误体。400 为输入非法，401/403 为登录、同源或授权不满足。409 `P2_016_VERSION_CONFLICT` 表示引用错误、歧义、资料冲突或原关系有变化，清除旧选择并重查。503 表示未启用、当前无法核实、限额或暂时故障，不能解释为无绑定。外部单人核验和原有核实共用一个真实在途位及每人每分钟 10 次的额度，保留至多 128 个活跃主体。本入口总预算 8 秒，旧核实仍为 2 秒。断连或超时请求取消，忽略取消的实际调用结束前不让出容量。

若要重核原稿中的同一人，除原有四字段外必须同时传入原 `selection_ref`。服务端验证绑定、当前可见性及获权字段。若只涉及无关人员的版本更新，可以得到同人新引用。授权撤销、换人、关系失效或核实冲突均不允许换绑。此操作会重新检查成员和获准字段，普通草稿打开时不调用。

## 近期未结工单

普通录入和“由我处理”在[明确核实报修人](../../../plans/manual-report-directory/tickets/30.md)后，使用只读 `POST /api/workbench/reporter-directory/recent-tickets`。仅在代录和目录选人已启用时可用。与选人共用登录、同源、CSRF 和正文要求。正文只含原来的四个引用和同次核实所得的 `selection_ref`，引用不放入 URL 或普通日志。无需写入命令标识。临时手填不调用此接口。

服务端按原员工、当前会话、代录权、查人范围、原人及科室关系复验，不再取号或请求外部服务。核实代录使用受理时留存的原人证明，网页报修使用同企业应用的有效成员绑定，群聊或私聊使用同一 Bot 下经官方转换确认的原成员。只有应用开放身份时不推断 Bot 身份。姓名、性别、电话、科室和受理人都不能推导归属。

按北京时间取服务器当前秒及其前 24 小时之间的建单时间，两个端点都包含。沿[看板](board.md)的未结口径，排除 `RESOLVED`、`COMPLETED` 和 `DISMISSED`。重开的工单仍按原建单时间判断。取数前和等待后复核访问资格，逐张按原工单 READ 裁剪。200 响应为 `{schema_version: 1, selection_ref, items}`，按建单时间和 ID 降序。每项只含 `id`、`number`、`title`、`status` 和北京时间 `created_at`，无不可见总数，响应禁止缓存。

浏览器在描述下方默认折叠显示可读数量，展开时重查，点“查看原单”沿原详情重新鉴权。空数组不显示。请求失败或引用失效时清除旧摘要，允许重试和继续登记，不据此合并、接单、催办或通知。错误沿用选人接口的状态及标准错误体。停用选人即可停用此读取，无新表或写入。

## 默认关闭与授权

先配置[已获权的目录检索](reporter-suggestions.md)。只有启用代录且明确配置 `workbenchReporterDirectory.selection` 才开放选人。以下为合成配置片段。

```json
{
  "selection": {
    "bindingsFile": "D:/synthetic/approved-directory-members.json",
    "contactSource": "PROVIDER_DETAIL",
    "sexDictionary": {"male": "M", "female": "F"}
  }
}
```

- `bindingsFile` 是 App 专用、只读、绝对路径的受控映射清单，须与检索授权文件分开。仅在已确认的正式映射可用时配置。不可从姓名、工号、第三方企微字段或号码自动生成对应关系。无可信映射时使用空绑定清单，或关闭该用途。
- 仅旧版检索文件逐项设置 `"selectionFields":["PHONE","SEX"]`，省略或空数组不返回任何可选字段。选择 `PROVIDER_DETAIL` 或提供核准的 `sexDictionary` 时，App 另需只读单人详情凭据 `THIRD_STAFF_SELECTION_KEY`。不得复用同步或其他角色密钥。仅启用身份核实时，设 `phoneEnabled` 为 false 且省略字典，不下发详情凭据。
- [App 装配](../../../app/server/scripts/human-workbench-role.mts)复用应用的官方委托转换、当前成员核验及原代录消息目标解析。两项字段均未获准时不查详情。第三方无字段掩码，获准读取一项时在原适配器解析阶段丢弃其他项。仅使用现有明确批准的员工编号查询方式，详情的人员键和工号须与原人一致。

映射文件的顶层字段全部必填。下列合成占位摘要须由受控来源提供实际值。

```json
{
  "schemaVersion": 1,
  "scope": "workbench-reporter:3d6885c31b34960de979e994e8bf926f2e92297b7a5d0f78173e253ef8c15cce",
  "snapshotVersion": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mappingConfigHash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "mappingProofRef": "tests/synthetic-identity-correspondence",
  "proofKind": "SYNTHETIC",
  "validUntilEpochMs": "1893456000000",
  "bindings": [
    {"person": "synthetic-a", "employee": "staff-01", "openUserId": "open-synthetic-A", "memberUserId": "synthetic-A", "employment": "ACTIVE", "bindingState": "VERIFIED"}
  ]
}
```

- `scope` 对应当前目录用途，`snapshotVersion` 为原发布版本。映射配置摘要、证明来源与类型必须与原企业应用一致。合成证明仅限隔离环境。清单最多 4 MiB、20,000 行，按文件状态重读并核对授权时限。同卷原子替换，撤权时立即更新，禁止原地修改。发布替换后必须核对新版本，旧文件不能继续授予取号。
- 绑定须同时满足在职 `ACTIVE` 和 `VERIFIED`。离职、撤权、未知均不作有效映射。姓名相同不能替换人员键，工号、人员键或目标复用时拒绝。委托模式下 `memberUserId` 必须与应用正式反查结果精确一致。仅在 `VERIFIED_APP_OPENID` 模式且无旧委托对应时可用 null，仍须清单确认原人和当前应用成员核验。无手工报修消息资格时不伪造网页来源。
- 关闭时移除 `selection` 并重启兼容 App，保留检索、已发布快照、手填和原命令处理。没有新表或数据回写。此配置说明不授予现场授权。

## 验证

[人员核实](../../../app/server/src/manual-reporter-selection.mts)与[映射及字段](../../../app/server/src/manual-reporter-members.mts)由[三角色 HTTP](../../../tests/human-workbench-process.browser.test.mts)、[角色配置](../../../tests/human-workbench-configuration.test.mts)、[原会话终检](../../../tests/p2-006-workbench.test.mjs)和[隔离库等待与冲突](../../../tests/helpers/manual-reporter-selection.mts)验证。仅用合成数据与模拟外部响应，真实覆盖率未测。

本地联系资料需显式选择 `selection.contactSource=LOCAL_CACHE` 并配置原获批的缓存范围、字典和密钥。无电话授权时省略来源，凭据与数据表不能授予资料读取权。

## 当前正式入口

按 [ADR-0081](../../../adr/0081_human_workbench_operations.md) 使用 reporter-directory 的 suggestions、selection 及授权的联系资料，核实受理使用 schema_version 2。普通和本人处理表单共用选择控件。不再请求独立旧候选，拒绝以旧 candidate_ref 充当新的身份凭证。无核实授权时保留明确手填，身份归属与真实发送仍分别核实。
