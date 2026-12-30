# 新报修通讯录本地测量

[验收条件](../../plans/manual-report-directory/tickets/37.md) · [三档本地结果](../research/manual-report-directory-performance.md) · [输入与选人](../api/workbench/reporter-suggestions.md) · [测试入口](../../tests/helpers/manual-directory-capacity.mts)

## 准备

用干净检出对应的完整编译产物。仅限有权创建测试库的本机隔离 PostgreSQL 18，管理库名为 `migration_ci`。使用环境变量提供 `PILOT_DATABASE_URL`，主机只允许 IPv4 回环地址。禁止填写现场库或提供真实人员、外发配置、密钥。测试使用临时库和真实 HTTPS 浏览器会话，通讯录和应用成员读操作仅用合成 HTTP 响应，关闭投递。

在 Windows 的 PowerShell 7 使用 Node 24、本机 Chrome、已准备好的测试依赖和专用可写临时目录。先确认 `TEMP`、`TMP`、`TMPDIR` 位于同一可用磁盘，浏览器临时配置不与日常 Chrome 共用。以下调用复用已构建的运行树。输出使用检出之外的新目录。

```powershell
$env:TS_MIGRATION_TEST_SOURCE_ROOT = (Get-Location).Path
$env:TS_MIGRATION_TEST_RUNTIME_ROOT = (Resolve-Path .build/runtime).Path
$env:TS_MIGRATION_TEST_DB_ISOLATED = '1'
$env:TS_MIGRATION_BROWSER_EXECUTABLE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$folder = Join-Path $env:TEMP ('mrd-capacity-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $folder | Out-Null
node .build/tools/verify-artifact.mjs
if ($LASTEXITCODE) { throw '制品与检出不一致' }
foreach ($size in 3000, 4000, 4273) {
    node .build/runtime/tests/helpers/manual-directory-capacity.mjs --measure $size (Join-Path $folder "$size")
    if ($LASTEXITCODE) { throw "保留 $size 的部分结果，排查后另选目录续测" }
}
```

联调可用 `--probe` 检查链路。短样本不作为正式百分位。正式运行每档需十多分钟，包含等候原有查询及单人核验额度的时间。测量期间不要同时运行其他重型用例，不改系统时钟、查询限流、连接上限或安全策略。

## 样本与口径

- 330 个部门，前 409 人同名，每 7 人中 1 人另有一个科室。固定姓名、人员键和科室关系，首字、拼音、混输和无结果由同一名单生成。搜索只用当前发布版本。连续汉字可先在当前版本的规范姓名上作一次匹配，再取实际科室关系。单字仍查预生成键，拼音和混输仍按读音评分。
- 计时使用单调时钟。先单列每个搜索条件的初次调用，再轮换查询顺序。服务层计时包含构造候选和 PostgreSQL 查询，以已授权的合成主体直接调用服务。页面计时另含真实登录、浏览器和回环请求的影响。首次打开指新浏览器会话从点击新报修到姓名框可操作，不含启动浏览器或用户登录时间。初次服务调用不保证操作系统磁盘缓存为空。
- 每个主检索条件在正式运行中分别测量 100 次 80 毫秒与 250 毫秒。参照组在测试页仅将候选防抖计时增加 170 毫秒，不改变授权、组件、服务或查询算法。它反映同一实现的不同等待策略，不能用于声称复现旧版本。普通输入和浏览器模拟中文组字分别计数。以最后有效输入事件到正确候选在连续两个动画帧中具有可见布局为准，不代表物理屏幕像素出现时间。续页从翻页按键、选人从指针按下计时，均不套用输入防抖。
- 轮换普通搜索、续页、改选三个独立登录会话。抽查完整分页，逐次排除重复关系、超过十人、号码泄露等情况。连续提交使用合成账号。8 位工作人员各有单独的目录范围，同时检索时第 9 位完成核实受理与原操作重放。经历发布中、换版、新版、失败和恢复，核对同一响应内的版本、可见部门、失败时间提示及撤权。明确撤权产生的预期拒绝单列。
- 服务样本另列 `preQuery`（请求解析、权限文件检查与查询准备）、`pageSql`（限定权限范围的候选 SQL）和 `recheckSql`（返回前复核主体、快照和可见关系的 SQL）。两条 SQL 均含连接池等候，直接服务测量使用合成的已认证会话，授权检查分布在多个阶段。更新耗时 `publishMs` 从放开组织树读取开始计，不包含人为暂停。
- 浏览器 `http` 为调用到收到响应头，`render` 包括后续正文、解码和布局等待。各阶段百分位不可相加。记录样本量与成功、拒绝、取消、超时和错误，成功样本计算近邻上取整分位。150 / 250 毫秒是 P50 / P95 的试点建议。还需在获准的医院设备、网络和实际输入法中重新判断。

## 证据与收尾

`machine.json` 记录制品和系统信息，`timings.jsonl` 每次追加结果，`summary.json` 汇总时延和进程资源。查看 `plans.json` 的执行节点与读块、`service.json` 的条目数和查询数、`ui.json` 的浏览器指标及 `concurrent.json` 的逐次状态。脚本在隔离库和浏览器完成释放后才写 `released.json`。运行失败要保留已有记录与截图，核实自建库和进程归属再清理。这个入口不开启任何持久能力。
