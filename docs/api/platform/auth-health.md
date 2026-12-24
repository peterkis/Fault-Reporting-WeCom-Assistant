# 认证、页面、健康检查与历史试点

返回 [导航](../README.md) · [路径索引](../endpoint-index.md) · [公共约定](../conventions.md)

本页同时列 JSON、HTML 和重定向入口；必须按响应 Content-Type 使用。具体 profile 决定 handler 挂载，不能把所有路径视为同一运行实例。

## 内部员工登录（W）

[实现](../../../app/server/src/p2-016-workbench-wecom-auth.mts)；[装配](../../../app/server/scripts/p2-016-process-role.mts)。`WORKBENCH_WECOM_LOGIN_ENABLED` 默认关闭；启用还要求应用配置、approved员工列表/映射、内部public origin。其他宿主构造时须显式注入这个认证端口。

| METHOD + PATH | 请求 | 响应 |
| --- | --- | --- |
| `GET /workbench/login` | 无query | 302 到企业微信员工扫码SSO；设置一次性state/浏览器绑定 |
| `GET /workbench/desktop` | 无query，仅GET，错误方法／query返回400 | 新桌面入口；有效员工会话303到 `/workbench/app/`，否则沿原扫码 intent 固定返回该路径；无任意return_to |
| `GET /workbench/desktop/embedded` | 无query，仅GET，错误方法/query返回400 | 已认证303工作台，否则200独立公开登录壳；同一5分钟intent/state及HttpOnly绑定，官方面板回调仍走原callback |
| `GET/HEAD /workbench/desktop/assets/{hashAsset}` | 仅本次登录构建清单的JS/CSS，无query | 独立公开登录资源；未知404、非法400，不放开业务SPA资产 |
| `GET /workbench/callback` | 仅code/state、各一次 | 成功303 return_path，Set-Cookie；失败返回公开认证码 |
| `POST /workbench/logout` | 无query；同源Origin、非cross-site；有session时需当前Cookie与X-CSRF-Token校验；既有UI不带body | 200 `{logged_out:true}`，清员工session/CSRF Cookie |

Cookie：`__Host-wecom_workbench_session`、`__Host-wecom_workbench_csrf`。code/state不可记录到示例、日志或浏览器业务存储。登录成功仍需数据库活动内部角色与对象权限。[测试](../../../tests/p2-016-workbench-wecom-auth.test.mjs)。

PC 员工扫码成功后，数据库会话及两个 Cookie 的有效期均为固定 10 小时，空闲不会提前过期，读写不会续期。到期时工作台按服务端时间复核登录。认证失效 401 后先清空旧界面、关闭提醒并完成恢复副本清理。桌面客户端调用原生扫码入口。挂载企业微信登录的浏览器工作台自动替换为同源 `/workbench/desktop/embedded` 工牌页，后台标签回前台再跳转。未挂载扫码入口的环境保留失效提示。403、网络或服务故障和清理失败不触发自动扫码，业务 POST 不自动重放。

显式退出收到成功回执且恢复副本清理确认后，PC 直接进入固定 `/workbench/desktop` 扫码入口。退出结果未知或清理失败保持关闭并提供核对入口，不自动重放退出或业务命令。

身份bootstrap为 `/api/workbench/bootstrap` 和 `/api/lifecycle/bootstrap`，见 [会话](../workbench/conversations.md)、[工单](../workbench/tickets.md)。没有公开 `/auth/wecom`、`/auth/bootstrap` 或test-auth HTTP登录；测试身份是注入端口/IPC。认证与主体核验按路由与查询阶段区分结果：真实无效/过期会话，或员工账号在 Cookie 会话查询**之前**已停用/失权时，服务端在会话查询阶段提交撤销会话并返回 `401 WORKBENCH_UNAUTHENTICATED`（即使紧随其后的审计写入发生暂态故障，已提交撤销仍保持明确 `401`，不转为 `503`，并单独记录仅包含安全 SQLSTATE 或 `UNKNOWN` 的审计失败日志）；员工账号在 Cookie 会话查询**通过后**才停用或失权，进入主体查询阶段时返回 `403`（`/api/lifecycle/bootstrap` 返回 `403 P2_016_FORBIDDEN`，`/api/workbench/bootstrap` 返回 `403 WORKBENCH_FORBIDDEN`）；对于 `GET /api/realtime/events`，若员工账号在两次 Cookie 会话查询**之间**停用/失权，第二次（SSE 内部）Cookie 查询会提交撤销会话并返回 `401 CONVERSATION_REALTIME_UNAUTHENTICATED`，仅在**第二次** Cookie 查询通过后的主体授权阶段才返回 `403 CONVERSATION_REALTIME_FORBIDDEN`；上述任一查询阶段发生暂态存储故障（`40P01`/`55P03`/`57014`/`40001`/`25P03`）或认证端口返回已分类的 `WORKBENCH_STORAGE_FAILED`（503）时，`/api/*`（含 `/api/lifecycle/bootstrap`、`/api/workbench/bootstrap` 与 `/api/workbench/search` 两阶段事务主体复核）及 `/workbench/app/*` 返回 `503 {"error":{"code":"WORKBENCH_STORAGE_FAILED","retryable":true}}`；工作台 HTTP 边界对显式抛出的 `WorkbenchError`（任意状态码，含身份映射刷新期的 `503 WORKBENCH_AUTH_NOT_READY` 与 `503 WORKBENCH_AUTH_BUSY`）保留自身状态码、错误码与重试语义，不检查诊断 `cause`。`GET /api/realtime/events` 在首次（外层 HTTP）Cookie 校验遵循上述工作台 HTTP 边界规则；在 SSE 内部二次 Cookie 校验与员工主体授权两个阶段同样不检查显式类型化错误（`WorkbenchError`/`RealtimeSseError`）的诊断 `cause`，并将任意显式 503 `WorkbenchError`（如身份映射刷新期间的 `503 WORKBENCH_AUTH_NOT_READY`）、`CONVERSATION_REALTIME_STORAGE_FAILED` 及非类型化暂态故障统一映射为 `503 CONVERSATION_REALTIME_STORAGE_FAILED`（`retryable:true` 且附带 `fallback`），而其余非 503 类型化错误沿既有阶段拒绝映射分别返回 `401 CONVERSATION_REALTIME_UNAUTHENTICATED`（内部 Cookie 校验）与 `403 CONVERSATION_REALTIME_FORBIDDEN`（员工主体授权，`retryable:false`）。

PC当前人员资料：`GET /api/workbench/profile`，只允许现有内部Cookie身份，无query/body，响应 `{name:string|null,department:string|null}`。bootstrap广告 `current_profile_available:boolean`，仅配置原企业微信资料读取Port时为true。读取使用启动时核验的内部principal→应用open_userid映射，经原有有界Provider调度器获取姓名和主部门；等待前后再次核当前会话/内部权限。身份标识、手机号、token、部门ID不返回；核验成功且姓名有效时，仅将该员工的显示姓名同步到既有内部principal，供工单处理人、沟通责任及人员选择统一显示；写入语句再次核验同一会话、当前内部权限及启动时确认的原始人员ID。不会更换principal／企业微信身份、角色、团队或历史操作主体，也不修改目录及报修快照；暂时失败或缺少姓名保留已有名称。未配置返回503，真实会话失效返回401/403，临时资料失败不伪造姓名。前端按当前员工和授权版本使用独立内存Query，staleTime和gcTime均为五分钟，切换标签保留最近成功呈现；权限拒绝和退出仍清空，不加入每5秒业务刷新。

同事部门只读查询：`POST /api/workbench/people/profile`（[handler](../../../app/server/src/workbench-people-profile.mts)、[合同 DTO](../../../contracts/web01_workbench_contracts.d.ts)、[前端调用](../../../app/pc-admin/src/features/hover-cards/PersonHoverCard.tsx)、[测试](../../../tests/pc-admin-card37c-people-profile.integration.test.mts)），由 bootstrap `current_profile_available` 广告同一前置开关。采用纯只读 POST + JSON 请求体 `{"display_name":string}`（修剪后 1..128 字符、不含控制字符、严格精确键，非法输入返回 400 `P2_016_INPUT_INVALID`，使人员姓名不出现在 URL 或访问日志中；请求示例：`{"display_name":"周宁（合成）"}`，响应示例：`{"name":"周宁（合成）","department":"信息科"}`），复用既有 Cookie、`Origin` / `Sec-Fetch-Site`、`X-CSRF-Token` 与读取校验，无 `idempotency-key`，不增加任何写权限、不开放人员枚举、不回写同事 `display_name`。鉴权先解析请求方，再由单条原子 SQL 同时核验请求方当前活跃会话、在岗状态、数据库角色/团队集合与精确匹配 `display_name` 且同属启用处理组（或本人）的唯一在岗工作台成员；0 人匹配、重名超过 1 人（歧义绝不猜测）、跨团队、非在岗或缺少启动期企业微信映射均返回 404（`P2_016_NOT_FOUND`）。随后沿用启动期映射与原有有界 Provider 调度器读取 `departmentName`，并在等待后再次复核请求方会话、角色、团队及目标成员仍在岗且同组；成功结果仅写入按目标成员 `principal_id` 分键的进程内内存缓存（TTL 5 分钟 / `300_000ms`，容量上限 `512` 条；每次缓存命中仍先完成上述请求方会话与同组权限原子核验）。仅返回 `{name:string,department:string|null}`（当前已批准投影无「小组」字段来源，不含人员 ID、手机号、`open_userid` 或头像 URL）；未配置资料读取 Port 返回 503（`P2_016_DISABLED`），Provider 读取超时或异常返回 503（`P2_016_PROVIDER_UNAVAILABLE`）。前端仅在人员悬停卡片打开时按 `['people-profile', principal_id, authorization_revision, display_name]` 触发一次查询，`staleTime`/`gcTime` 均为 5 分钟，不参与轮询；单次 404/503/网络失败后对同一 `(principal_id, authorization_revision, display_name)` 进入 5 分钟客户端冷却（容量上限 `512` 条），冷却或刷新失败时立即省略部门行而不保留过期部门值，401/403 仍走既有会话撤权清理。

T03 的 lifecycle bootstrap 增加 `logout_enabled:boolean`，默认false；实际员工认证端口声明 `supportsLogout:true`、已完成 initialize，且当前 Cookie 身份有 CSRF 时才广告退出。React 调用上述真实 `/workbench/logout`，只有闭合200 JSON `{logged_out:true}` 才显示已退出；请求结果不确定显示“退出结果尚未确认”，清界面与本应用已知主体恢复副本，并要求重新核验，不能宣称服务器session已撤销。同profile其他标签接收无正文／凭据的退出失效信号；实际服务端撤销、旧Cookie401与合成TLS证据见[T03记录](../../../plans/admin-workbench-integration/execution/t03.md)。test-auth不会广告真实退出。

## 企业微信成员OAuth（O/M/W按模式）

[OAuth handler](../../../app/server/src/p2-g2-wecom-oauth-http.mts)、[web OAuth](../../../app/server/src/p2-g2-wecom-web-oauth.mts)。条件：`WECOM_WEB_OAUTH_ENABLED`，member读取/写入另需自身Flag。默认关闭。

| METHOD + PATH | 请求 | 响应 |
| --- | --- | --- |
| `GET /wecom/yixiaoxiu/login` | 旧模式无 query；显式 H5 模式可带唯一 `return_to`，仅白名单 SPA 页面及有界筛选 | 302 到成员 OAuth，scope=snsapi_base；目标只保存在不透明服务端 intent |
| `GET /wecom/yixiaoxiu/callback` | 仅code/state、各一次 | 303合法returnPath，替换成员session并设置Cookie |
| `GET /wecom/yixiaoxiu/` | 无query，或限定 `auth_return=1` | OAuth-only为认证HTML/302；旧 auth_return 成功303清query；新版 H5 为无成员数据的应用壳，由 entry 核验当前成员 |
| `POST /wecom/yixiaoxiu/logout` | OAuth-only：同源Origin、非cross-site；member/native：空JSON `{}` | OAuth-only 200 **HTML**；member/native 200 **JSON** `{logged_out:true}`；不能跨profile假定响应格式 |

Cookie：`__Host-wecom_oauth`、每state的 `__Host-wecom_intent_<state>`、`__Host-wecom_session`；HttpOnly/Secure/SameSite=Lax/Path=/。state 与 code 仍为 5 分钟且一次性。旧模式 session 15 分钟、浏览器绑定 20 分钟。P2-016 显式 H5 装配采用 8 小时空闲／24 小时绝对上限，成功完成 entry 当前资格及等待后终检后续期，保持 SID／CSRF／恢复范围。认证寿命不替代每次业务权限核验。

H5 401 可在无草稿／UNKNOWN 栅栏时单次自动 `snsapi_base` 认证；成功回 `/wecom/yixiaoxiu/?auth_return=1#<白名单页面>`，由 entry 再核验，成功后客户端清标记。H5 callback 失败也回清洁应用壳显示可恢复提示；返回标记防止自动循环。403 不自动换身份重试，503 不视为撤权。没有浏览器 refresh_token；不自动重放业务 POST。白名单和前台恢复细节见 [ADR-0037](../../../adr/0037_h5_session_resume_and_navigation.md)。disabled 时仍为 503 HTML。

成员卡片的continue/tickets入口见 [Reporter](../member/reporter-access.md)。[测试](../../../tests/p2-g2-wecom-oauth-http.test.mjs)、[首页返回](../../../tests/yxx-ss-001-homepage-oauth.test.mjs)。

## 页面与静态资源

下表方法是客户端预期 GET。既有 W/P2 static handler 只接收pathname/response，未统一检查method/query；文档不宣称这部分严格限制GET。成员/Reporter与P1页面由各handler显式检查GET，见源码。

| 页面 / 资源路径 | 宿主 | 用途 / 条件 |
| --- | --- | --- |
| `/workbench`、`/workbench/` | W | 旧页已退役；正式PC宿主302/no-store到/workbench/app/，认证仍沿原流程 |
| `/workbench/lifecycle` | W | 旧页已退役；正式PC宿主302/no-store到/workbench/app/ |
| `/workbench/incidents` | W | 旧页已退役；正式PC宿主302/no-store到/workbench/app/incidents/candidates |
| `/workbench/app`、`/workbench/app/` | W | WEB01 React shell 先验内部身份与 bootstrap。已挂载企业微信登录时，未认证的顶层 GET 文档导航（含下列深链接）303 到固定工牌页，丢弃原查询参数。API、资源和其他未认证读取仍返回 401 |
| `/workbench/app/items/{kind}/{id}`（可尾斜杠） | W | WEB01详情deep link；kind=ticket/review/intake；同样先认证 |
| `/workbench/app/conversations`、`/workbench/app/conversations/{sessionId}`（可尾斜杠） | W | 正式集中会话页与主题deep link；UUID、先验身份，`workbenchConversationsEnabled=false` 默认不挂载；不是任意SPA路径回退 |
| `/workbench/app/assets/{buildAsset}.js` 或 `.css` | W | 仅当前asset-inventory中的编译资源，先认证；不是任意路径文件读取 |
| `/static/workbench/workbench.css`、`workbench.js`、`workbench-state.mjs`、`time-display.mjs` | W | 已退役404，不再打包或提供 |
| `/static/workbench/lifecycle.js`、`lifecycle.css`、`incidents.js` | W | 已退役404，不再打包或提供 |
| `/wecom/yixiaoxiu/reports`、`/reports/new`、`/reports/{requestRef}`（均完整前缀/wecom/yixiaoxiu） | M | 成员自助页面，无query；ref32位opaque；缺Cookie可经有界OAuth首页返回 |
| `/wecom/yixiaoxiu/self-service.js`、`self-service.css` | M | 自助资源，无query |
| `/reporter/`、`/reporter/open`、`/reporter/reporter.js`、`reporter.css` | Reporter | 旧/成员Reporter资源，无query；shell可打开不代表数据授权 |
| `/`、`/static/pilot-workbench.css`、`/static/pilot-workbench.js` | P | 历史Pilot页面/内嵌资源 |

源码：[conversation static](../../../app/server/src/p2-006-workbench-static.mts)、[WEB01 static](../../../app/server/src/web01-workbench-static.mts)、[P2-016 runtime](../../../app/server/src/p2-016-runtime.mts)、[Incident assembly](../../../app/server/src/p2-012-workbench-assembly.mts)。原型/preview不是当前业务REST的新宿主，见 [差异](../design-and-gaps.md)。

## 健康与指标

| METHOD + PATH | 宿主 | 实际结果 |
| --- | --- | --- |
| `GET /health/live` | W，healthProvider存在 | 200/503，G1为 `{ok,service:'P2_G1_HUMAN_ONLY'}` |
| `GET /health/ready` | W，healthProvider存在 | 200/503，完整 readiness 对象（含 `ok`、`base_service_ready`、`checks.*`）；装配扩展可以增加各能力状态（开启 Incident 扩展时暴露 `p2_012_incident_schema`；SS-010 限写目录探针在连接获取阶段遇到已分类暂态故障时上报 `ss010_catalog:false`，其余非暂态获取异常保持既有 HTTP 500 语义）。探针内遇到暂态存储故障时，仅将该依赖项标记为 `false` 并继续返回 `503` 完整 readiness 对象（不以裸工作台错误外壳逸出），确保启动期 `requireWorkbenchSchemas` 仍可读取 `readiness.checks` 并拒绝缺失/失败的 schema 依赖 |
| `GET /health/metrics` | W，metrics provider存在 | 200 **JSON** metrics；不是Prometheus文本 |
| `GET /health/live` | O/M替代OAuth server | 200 `{ok:true,mode,authenticated_callbacks,authenticated_pages}`，无query；Host不匹配421，URL过长414 |
| `GET /healthz` | P1 foundation独立server | 200 `{status:'ok',service:'pilot-foundation',phase:'P1'}` |

W handler通过注入provider返回对象，不能假定所有装配的readiness字段一致。当前G1 provider见 [runtime](../../../app/server/src/p2-g1-runtime.mts)、[observability](../../../app/server/src/p2-g1-observability.mts)；替代OAuth见 [server](../../../app/server/src/p2-g2-wecom-oauth-server.mts)。base_service_ready与ai_enhancement_ready须独立；健康技术结果不是Gate/生产批准。`GET /metrics` 没有当前主宿主handler，正确路径为 `/health/metrics`。

## P1历史Pilot业务API（P）

仍在仓库的独立 [Pilot server](../../../app/server/src/p1-009-pilot-access-workbench.mts)，不是当前W/M同origin API。认证器注入 `{id,type}` actor；读取按REPORTER本人/内部团队权限。内嵌浏览器只调用第一条GET。

| METHOD + PATH | 输入 | 响应 |
| --- | --- | --- |
| `GET /api/pilot/work` | 注入actor，无客户端分页契约 | 200 `{ok:true,items:[公开Ticket投影+reporter_wecom_userid+mobile_summary]}`；拒绝403 |
| `GET /api/pilot/tickets/{ticketId}` | UUID，actor | 200 `{ok:true,ticket,events[]}`；Ticket可加web_report，事件按角色裁剪；拒绝403 |
| `POST /api/pilot/tickets/{ticketId}/actions/{action}` | camelCase body：expectedVersion:number、traceId:string必需；note?、externalVisible?、reasonCode?、attachmentIds?；actor/action/ticketId由server注入 | 200 `{ok:true,ticket,event,side_effects}`；拒绝403，业务失败409，异常400 |

action允许 `queue|accept|start|request-information|resume|wait-vendor|resolve|confirm|reopen|dismiss|add-note`，由领域服务做状态校验；auto-complete显式403。旧HTTP wrapper没有W的Idempotency-Key/If-Match/CSRF协议，不能复用当前工单snake_case body；改建新功能应使用 [当前工单接口](../workbench/tickets.md)。

旧错误外壳 `{ok:false,error:{code,retryable:false}}`；UNAUTHORIZED401、FORBIDDEN403、NOT_FOUND404、VALIDATION_FAILED400等。合成示例 `GET /api/pilot/work` 可返回 `{"ok":true,"items":[]}`；不会创建第二套Ticket事实源。

核对：[P1 unit](../../../tests/p1-009-pilot-access-workbench.test.mjs)、[foundation](../../../tests/p1-001-pilot-foundation.test.mjs)、[operations](../../../tests/p1-011-pilot-operations-baseline.test.mjs)。本轮未启动历史试点或真实OAuth。

2026-10-29内嵌登录实施：新增入口保留原 `/workbench/desktop` 官方302回退；仅登录HTML以窄frame-src允许官方面板，同源打包SDK，Referrer-Policy为origin以供官方来源核验，不发送路径或state。原回调、Cookie、员工准入及session协议不变。先完成原生/真实扫码与等待恢复最小验证，再接入已确认的Lanyard工牌正面官方面板；阶段与实机结果见[实施记录](../../../plans/pc-admin-electron/embedded-login-2026-10-29.md)。

工牌页保留完整官方面板、平面视图和原官方入口。翻面/拖动只改变呈现；切换视图或三维环境失败时换一轮服务端intent，不移动并复用活iframe，不保存认证参数到展示偏好。100%以外的浏览器/显示缩放使用平面面板。公开资源仍严格受本次构建清单约束，动态资源也不放开业务SPA命名空间。
