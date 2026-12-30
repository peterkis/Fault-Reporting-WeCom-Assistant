# 新报修桌面本地验收

[验收条件 MRD-38](../../plans/manual-report-directory/tickets/38.md) · [验证分级](../agents/validation.md) · [桌面程序](../../app/pc-admin/desktop/README.md) · [完整业务场景](../../tests/helpers/manual-report-desktop.mts)

## 用途与准备

仅在 Windows、D 盘干净检出、本机隔离 PostgreSQL 18 和项目配置的 Electron 下执行。先完成本次差异的 L2 构建。使用内置合成人员、临时测试库、回环 HTTPS 和独立浏览器配置。外部扫码服务由本机替身回答；实际发起登录、写入 Cookie、会话认证、授权和提交均经过正式实现。测试进程驱动禁止访问非本机的 HTTP 和 HTTPS 业务地址。不要提供医院目录、真实账号、现场库或发送凭据。

先按项目规范准备 Node 和桌面依赖。`PILOT_DATABASE_URL` 仅指向 IPv4 回环地址上的独占 `migration_ci` 管理库，并确认没有其他数据库测试或性能测量。配置好项目指定的可写临时目录。下列命令只做本机测试，启动独立的可见桌面窗口。构建时使用的回环地址在测试副本中替换为当次临时端口。

```powershell
$ErrorActionPreference = 'Stop'
$env:TS_MIGRATION_TEST_SOURCE_ROOT = (Get-Location).Path
$env:TS_MIGRATION_TEST_RUNTIME_ROOT = (Resolve-Path .build/runtime).Path
$env:TS_MIGRATION_TEST_DB_ISOLATED = '1'
$env:WECOM_DESKTOP_INTEGRATION = 'true'
$out = Join-Path $env:TEMP ('report-desktop-' + [guid]::NewGuid())
node .build/tools/verify-artifact.mjs
if ($LASTEXITCODE) { throw '运行树与检出不一致' }
./app/pc-admin/desktop/desktop.ps1 -Action Build -Profile reportAcceptance -ServerOrigin 'https://127.0.0.1:57501'
node .build/runtime/tests/helpers/manual-report-desktop.mjs --verify $out
if ($LASTEXITCODE) { throw "保留原始失败证据 $out" }
Get-Content -LiteralPath (Join-Path $out 'assertions.json')
```

## 可观察结果

- 在 900×650 的原生窗口检查焦点和 Tab。一个字母无请求，模拟组字达到两个字母时预览候选。失焦不默认选择。点选后核对科室、电话、无号码时的焦点。切页回来保持原草稿，不重新取号。
- 两通来电各有独立草稿。第二通选本人办理及处理组，收起到托盘，再通过第二次启动唤回原窗口。1440×960 下验证正常布局及 488 像素宽容器的堆叠、点击和焦点。检查本人已开始、另一通普通受理各一次，继续下一条时清除原人员，另一通仍可办理。
- 核对近 24 小时未结摘要。在已保存草稿上，通过「更多操作 → 退出应用」结束进程。用同一隔离配置重启，确认原稿仍在。通过账号菜单退出工作台后换号，确认旧稿和旧人均不显示。临时输入后再次从应用菜单退出。已有有效会话时，「重新连接 / 登录」会复用当前账号。
- 查看 `identity.json`、`steps.json`、`assertions.json`、`released.json` 和截图。以实库数量、进程退出、对话框和请求计数作为判据。驱动记录原生弹窗调用，原生鼠标点击和 Tab 由 Electron 发送。组字为渲染进程合成事件。另以真实 Chrome 补充 CDP 组字、长按、双窗口、存储故障、丢回执与联网恢复。
- 按输出中的本次随机标识核实进程、测试库和连接已经释放。只核对自己的临时配置，保留失败现场，不操作日常工作台。不得由本机通过推断其他 DPI、实体输入法、真实企微扫码、医院设备、正式安装或用户验收。

本入口只复用现成的进程驱动与原生制品。若修改原生代码、登录导航、下载边界或安装过程，仍按对应桌面门槛验收。
