# 卡 42D · Windows 目标机性能复采手册

本文件供执行者使用，人或 agent 都可以。按顺序执行，每一步都有通过条件；不满足就按「失败处理」处理，不要跳步。最后按「交付物」打包交回。

## 0. 目标与范围

在部署目标同类的 Windows 10/11 机器上（Intel 9–12 代 i3/i5），对提交 `e1437deaaa95416541b405a406052bfdcc924386` 采集以下两项，并与 Mac 代理结果 `c1ba42da` 对照：

1. **新旧 SQL 对拍**：`tests/card42a-board-query-parity.integration.test.mts`，预期 2/2 通过。
2. **看板静默性能**：`perf:board`，每场景预热 3 次、计时 100 次，产出 P50/P95 和 9 份 `EXPLAIN (ANALYZE, BUFFERS)`。

完成后交回一个 zip（见第 8 节），由编排者写入 [README](README.md)。

## 1. 硬性约束（不得违反）

- **只用一次性的本地 PostgreSQL 18 实例**：用本手册第 4 步新建，监听 `127.0.0.1:55432`。不得连接任何已有数据库，包括本机已装的 5432 实例、测试服、生产库；不得修改它们的角色、JIT 或超时设置。
- **数据全部合成**：脚本自建 `p2_015_*` 临时库，数据标注「（合成）」；结束后连同整个实例删除。
- **不改仓库**：不执行 `git commit`、`git push`、`git stash`、`git reset`，也不修改源码或测试。
- **不放宽结果**：不调整迭代次数、阈值或断言。失败如实记录，不要为了通过反复重跑。
- **出现本手册没有覆盖的情况就停下**：记录现象，交回已有产物，不要即兴变通。

## 2. 环境要求

| 项 | 要求 | 检查命令（PowerShell 7） |
| --- | --- | --- |
| 系统 | Windows 10 或 11，x64 | `(Get-CimInstance Win32_OperatingSystem).Caption` |
| Shell | PowerShell 7（`pwsh`），不用 Windows PowerShell 5.1 | `$PSVersionTable.PSVersion` 主版本应为 7 |
| Node.js | 24.x | `node --version` |
| Git | 任意近期版本 | `git --version` |
| PostgreSQL | 18.x，默认装在 `C:\Program Files\PostgreSQL\18\bin` | `& 'C:\Program Files\PostgreSQL\18\bin\postgres.exe' --version` |
| 磁盘 | 可用空间 ≥ 10 GB | `Get-PSDrive C` |
| 网络 | 能访问 GitHub 和 npm（克隆与 `npm ci` 需要） | — |

如果缺 PostgreSQL 18，可以用 EDB 安装包安装，只装 server 和命令行工具，不必启用安装包自带的服务。也可以用 `choco install postgresql18`。装好后，本手册不使用那个默认服务。

## 3. 静默条件

计时前确认以下几点，并在报告里注明：

- 接通电源，电源计划设为「高性能」或「平衡」，记录 `powercfg /getactivescheme` 的输出。
- 关闭浏览器、IDE、杀毒全盘扫描、Windows 更新下载和同步盘。
- 不要在计时期间操作这台机器。

## 4. 执行

把下面整段脚本保存为 `run-42d-windows.ps1`，放在一个**空的工作目录**里，例如 `D:\card42d`，然后用 `pwsh -NoProfile -File .\run-42d-windows.ps1` 执行。

脚本每一步都会检查退出码；出错立即停止，并把已有产物留在 `$Work\deliver`。

```powershell
#Requires -Version 7
$ErrorActionPreference = 'Continue'
Set-StrictMode -Version Latest

$Work    = (Get-Location).Path
$Commit  = 'e1437deaaa95416541b405a406052bfdcc924386'
$RepoUrl = 'https://github.com/peterkis/Fault-Reporting-WeCom-Assistant.git'
$PgBin   = 'C:/Program Files/PostgreSQL/18/bin'
$PgData  = Join-Path $Work 'pg18-data'          # 不要预先创建，initdb 会自己建
$PgLog   = Join-Path $Work 'pg18.log'
$Deliver = Join-Path $Work 'deliver'
New-Item -ItemType Directory -Force $Deliver | Out-Null
$Log = Join-Path $Deliver 'run.log'

function Step($name) { "`n=== $name  $(Get-Date -Format o)" | Tee-Object -Append $Log }
function Must($what) { if ($LASTEXITCODE -ne 0) { "FAIL: $what (exit $LASTEXITCODE)" | Tee-Object -Append $Log; throw "STOP: $what" } }

try {
  Step '4.1 环境信息'
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $env_info = [ordered]@{
    os          = (Get-CimInstance Win32_OperatingSystem).Caption + ' ' + (Get-CimInstance Win32_OperatingSystem).Version
    cpu         = $cpu.Name.Trim()
    cores       = $cpu.NumberOfCores
    threads     = $cpu.NumberOfLogicalProcessors
    ram_gb      = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
    disk        = (Get-PhysicalDisk | Select-Object -First 1 | ForEach-Object { "$($_.MediaType) $($_.BusType)" })
    power       = (powercfg /getactivescheme) -join ' '
    node        = (node --version)
    pwsh        = $PSVersionTable.PSVersion.ToString()
    postgres    = (& "$PgBin/postgres.exe" --version)
    commit      = $Commit
    started_at  = (Get-Date -Format o)
  }
  $env_info | ConvertTo-Json | Out-File -Encoding utf8 (Join-Path $Deliver 'env.json')
  $env_info | Format-List | Out-String | Tee-Object -Append $Log

  Step '4.2 克隆并固定到目标提交'
  git clone --quiet $RepoUrl repo 2>&1 | Tee-Object -Append $Log; Must 'git clone'
  Set-Location repo
  git checkout --quiet --detach $Commit 2>&1 | Tee-Object -Append $Log; Must 'git checkout'
  $head = git rev-parse HEAD
  if ($head -ne $Commit) { throw "STOP: HEAD $head != $Commit" }

  Step '4.3 安装依赖'
  npm ci --no-audit --no-fund 2>&1 | Out-File -Encoding utf8 (Join-Path $Deliver 'npm-ci.log'); Must 'npm ci'

  Step '4.4 启动一次性 PostgreSQL 18 实例（127.0.0.1:55432）'
  & "$PgBin/initdb.exe" -U postgres -A trust -D $PgData --encoding=UTF8 2>&1 | Tee-Object -Append $Log; Must 'initdb'
  & "$PgBin/pg_ctl.exe" -D $PgData -l $PgLog -o '-h 127.0.0.1 -p 55432' -w start 2>&1 | Tee-Object -Append $Log; Must 'pg_ctl start'
  & "$PgBin/psql.exe" -h 127.0.0.1 -p 55432 -U postgres -Atc 'select version()' 2>&1 | Tee-Object -Append $Log; Must 'psql version'

  $env:PILOT_DATABASE_URL            = 'postgresql://postgres@127.0.0.1:55432/postgres'
  $env:TS_MIGRATION_TEST_DB_ISOLATED = '1'
  $env:TS_MIGRATION_TEST_SOURCE_ROOT = (Get-Location).Path
  $env:TS_MIGRATION_TEST_RUNTIME_ROOT = Join-Path (Get-Location).Path '.build/runtime'
  Remove-Item Env:AI_AGENT -ErrorAction SilentlyContinue

  Step '4.5 构建'
  npm run migration:build 2>&1 | Out-File -Encoding utf8 (Join-Path $Deliver 'build.log'); Must 'migration:build'

  Step '4.6 SQL 对拍'
  Push-Location $env:TS_MIGRATION_TEST_RUNTIME_ROOT
  node --test tests/card42a-board-query-parity.integration.test.mjs 2>&1 | Out-File -Encoding utf8 (Join-Path $Deliver '42d-parity-windows.tap')
  $parityExit = $LASTEXITCODE
  Pop-Location
  "PARITY_EXIT=$parityExit" | Tee-Object -Append $Log
  # 对拍失败不阻止性能采集，但必须如实报告

  Step '4.7 静默性能（预计 15–60 分钟，期间不要操作机器）'
  $out = 'docs/db/evidence/v232-card42/42d-perf-win-' + (Get-Date -Format yyyyMMddHHmm)
  New-Item -ItemType Directory $out | Out-Null
  npm run perf:board -- --warmup 3 --iterations 100 --write-evidence $out 2>&1 | Out-File -Encoding utf8 (Join-Path $Deliver 'perf.log')
  $perfExit = $LASTEXITCODE
  "PERF_EXIT=$perfExit" | Tee-Object -Append $Log
  node .build/runtime/app/server/scripts/perf-board.mjs --check-evidence $out 2>&1 | Tee-Object -Append $Log
  $checkExit = $LASTEXITCODE
  "CHECK_EXIT=$checkExit" | Tee-Object -Append $Log
  Copy-Item -Recurse $out (Join-Path $Deliver (Split-Path $out -Leaf))
}
finally {
  Set-Location $Work
  Step '4.8 清理一次性实例'
  if (Test-Path $PgData) {
    & "$PgBin/pg_ctl.exe" -D $PgData -m fast -w stop 2>&1 | Tee-Object -Append $Log
    Copy-Item $PgLog (Join-Path $Deliver 'pg18.log') -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $PgData
  }
  "finished_at=$(Get-Date -Format o)" | Tee-Object -Append $Log
}
```

## 5. 通过条件

逐项核对，结果写进报告：

| # | 检查 | 通过条件 | 在哪看 |
| --- | --- | --- | --- |
| 1 | 实例版本 | `PostgreSQL 18.x` | `deliver/run.log` 中 4.4 一段 |
| 2 | 构建 | `migration:build` 退出 0 | `deliver/build.log` |
| 3 | SQL 对拍 | `PARITY_EXIT=0`，TAP 中 `pass 2`、`fail 0` | `deliver/42d-parity-windows.tap` |
| 4 | 性能脚本 | `PERF_EXIT=0`，并且 `42a-perf-board.txt` 第 2 行是 `Gated outcome: PASS` | `deliver/perf.log` 和性能目录 |
| 5 | 证据校验 | `CHECK_EXIT=0`，输出含 `PERF_BOARD_EVIDENCE_VERIFIED` | `deliver/run.log` |
| 6 | 8 个受控场景 | 每个 P95 ≤ 75 ms，仓库硬上限是 100 ms | `42a-perf-board.txt` 的表格 |
| 7 | JIT | 表头写 `jit=off`，末行写 `ZERO JIT functions` | `42a-perf-board.txt` |

`search_text_all` 是观察项，不参与是否通过的判断，但要照实记录（Mac 上约 576 ms）。

## 6. 失败处理

| 现象 | 处理 |
| --- | --- |
| 2.x 某项检查不满足 | 停止，在报告里写明缺哪一项，不要换别的方式代替。 |
| `initdb` 或 `pg_ctl start` 失败 | 确认 55432 端口没被占用（`Get-NetTCPConnection -LocalPort 55432`），并且 `pg18-data` 目录不存在。修正后**从头**再跑一次；仍失败就交回 `run.log` 和 `pg18.log`。 |
| `npm ci` 或构建失败 | 交回对应日志，不要改源码。 |
| 对拍失败 | 继续完成性能采集，在报告里贴第一个 `not ok` 及其 `error` 字段。 |
| 性能未通过（第 4 或第 6 项） | 先确认静默条件，然后**最多再跑一次**。两次结果都交回，不要挑好看的那次。 |
| 运行超过 2 小时没结束 | 按 Ctrl+C 中断（`finally` 段仍会清理实例），交回已有产物并注明。 |
| 第 4.8 步之后 `pg18-data` 仍然存在 | 先手动执行 `pg_ctl -D <路径> stop`，再删除该目录，并在报告里注明。 |

## 7. 报告模板

在 `deliver/REPORT.md` 按下面的模板填写：

```markdown
# 42D Windows 复采报告（合成数据）

- 执行人 / 执行方式：<人工 | agent 名称>
- 时间：<started_at> → <finished_at>
- 机器：<cpu>，<cores>C/<threads>T，<ram_gb> GB，<disk>，<os>
- 电源计划：<power>；静默条件是否满足：<是/否，说明>
- 软件：Node <node>，PostgreSQL <版本>，pwsh <pwsh>
- 提交：e1437deaaa95416541b405a406052bfdcc924386

## 结果

| 检查 | 结果 |
| --- | --- |
| SQL 对拍 | <pass x / fail y> |
| 性能门 | <PASS/FAIL>，run_id=<...> |
| 证据校验 | <VERIFIED/失败> |

| 场景 | P50 (ms) | P95 (ms) | Mac 代理 P95 (ms) |
| --- | --- | --- | --- |
| pending_p1 | | | 32.25 |
| active_p1 | | | 23.01 |
| handled_recent_p1 | | | 45.80 |
| handled_all_p1 | | | 59.81 |
| handled_all_p2 | | | 60.04 |
| item_ticket | | | 9.67 |
| search_handled_recent | | | 56.33 |
| search_text_recent | | | 72.47 |
| search_text_all（观察项） | | | 576.11 |

## 偏差与问题
<失败、重跑、中断、与本手册不同的任何操作；没有就写「无」>
```

## 8. 交付物

把 `deliver` 目录打成 `card42d-windows-<机器名>-<yyyyMMdd>.zip` 交回。里面应当有：

- `REPORT.md`
- `env.json`
- `run.log`、`npm-ci.log`、`build.log`、`perf.log`、`pg18.log`
- `42d-parity-windows.tap`
- `42d-perf-win-<时间戳>/`：一份 `42a-perf-board.txt` 和 9 份 `42a-explain-*.txt`

交回前检查一遍，zip 中不应包含任何真实账号、口令或内网地址；按本手册执行时只会出现 `postgres@127.0.0.1:55432`。
