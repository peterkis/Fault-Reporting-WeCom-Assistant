# 医小修 Windows 测试客户端更新

适用于 [ADR-0068](../../adr/0068_workbench_desktop_updates.md) 批准的内部测试。员工电脑运行 0.1.20 或更早版本时，先保存输入、核对所有提交结果，再从托盘退出应用，手动安装首个支持更新的版本。更新目录允许匿名下载，访问范围由站点网络决定。只放允许公开获取的安装包及更新清单。

## 员工操作

1. 首次试用手装 0.1.21，登录后正常使用。启动就绪后自动检查，运行中每四小时检查，联网恢复后补查。可从「更多」检查更新、查看下载进度或重试。小窗口或较大缩放下使用「更多」。
2. 0.1.22 下载并校验通过后，设置旁显示「重启以更新」。可继续处理工单。点 × 收起到托盘、普通退出或关闭电脑都不会自动安装。
3. 点击「重启以更新」。若提示有未保存或未确认的内容，先回原页面处理，再点更新。若 Windows 要求授权，按院内安装政策处理。系统阻止安装时联系维护人员，不关闭系统防护。
4. 重启后在「更多」确认客户端版本。正常登录和会话有效期规则保持。更新中断时先确认实际版本和原工单结果，避免重复操作。需要时使用获批的手动安装包修复。

## 0.1.25 起的安装窗口

下载进度和后台检查失败仍只出现在「更多」。员工主动点击更新后，由本地独立窗口显示准备、核对、安装和重启阶段，不显示估算百分比。首次手动安装保留安装向导。旧版升级到 0.1.25 仍由旧客户端发起，从 0.1.25 向更高版本升级才能看到完整的新流程。

未保存、正在提交或结果未确认时，返回工作台处理，再主动点击更新。安装前复核失败时原页面保留，从「更多」重试。安装器启动后，若用户取消 Windows 授权或新版未正常出现，先重新打开工作台核对版本，再决定是否重试。系统权限提示仍由 Windows 控制。

验证应涵盖旧版获取新包、交接前拒绝退出、安装包被替换、交接管道中断和更新器独立存活。用隔离程序验证静默参数和新窗口识别后，再在获准的 Windows 试用机验证实际升级。分别记录仅当前用户和所有用户安装、权限确认或取消、升级前后版本与工作台是否成功打开。

## 构建和签署

使用 PowerShell 7。在有权发布的 Windows 用户下执行。测试密钥由 Windows 当前用户的 CNG 软件密钥存储提供程序保管，名称为 Yixiaoxiu.Workbench.InternalUpdates.v1，私钥不可导出。首次初始化后记录公钥指纹，后续用 PublicKey 导出公钥并与上一版 desktop-build.json 核对。不得将私钥或任何账户凭据交给站点。更换电脑前需安排旧密钥签署的过渡版本，丢失密钥时重新分发人工安装包。

在隔离的干净构建目录中，按[桌面说明](../../app/pc-admin/desktop/README.md)准备依赖。将 versions.json 的 application 提升至全新版本。下面的变量由发布人员提供，输出目录须在仓库外且由当前发布用户控制。首次建钥时才使用 Initialize，普通构建不传 TestUpdatePublicKeyFile 时不会启用更新。

~~~powershell
$desktop = './app/pc-admin/desktop'
$public = Join-Path $output 'test-public.txt'
& "$desktop/update-release.ps1" -Action PublicKey -OutputFile $public
& "$desktop/desktop.ps1" -Action Package -ServerOrigin $origin -TestUpdatePublicKeyFile $public
$release = './.local/electron/releases'
$record = Get-Content "$release/desktop-build.json" -Raw | ConvertFrom-Json
$installer = Join-Path $release $record.installer.file
& "$desktop/update-release.ps1" -Action Sign -Installer $installer -ServerOrigin $origin -OutputFile (Join-Path $output 'latest.json')
~~~

运行签署前核实版本、来源、目标站点、包内文件、安装器摘要及实际 Authenticode 签名状态。测试清单采用 ECDSA P-256 和 SHA-256，签名覆盖原始载荷字节，含测试通道、站点、版本、长度与安装器摘要。客户端只接受固定来源和版本化文件名，禁止跨站重定向、降级和同版本替换。测试清单签名不代表 Windows 发布者认证。正式分发前须另行落实发布者证书、客户端发布者校验和正式通道，禁止沿用测试通道作正式放行。

## 发布与撤回

- 本地验证签名错误、安装包损坏、旧版本、重复检查、重启复核和退出保护。用两版真实安装包在隔离站跑通下载和校验。检查手动升级时原程序仍在运行会被拒绝。构建和签署不会发布。
- 取得目标站点发布授权后，在站点静态根之外暂存版本化的 Yixiaoxiu-Workbench-X.Y.Z-x64-Setup.exe 与 latest.json。主机校验每个文件的摘要和清单指向，不上传私钥、构建日志、内部配置或业务附件。首次可通过同一文件系统内的目录改名发布到 /desktop-updates/。后续先发布安装包并复读，再原子替换 /desktop-updates/latest.json。确保代理不缓存旧清单，不进行登录重定向或目录列举。
- 用正常 TLS 从外部验证清单签名、安装包字节、旧版可升级及同版不循环，核对原站点健康与匿名访问边界。记录本次目标、哈希和回退副本。真实 Windows 安装、权限对话框、重启和扫码结果单独验收。
- 撤回时先恢复上一份已核实的签名清单，首发无前版则下线清单。已下载但还未点击安装的客户端会再次检查。已进入安装流程的操作无法保证撤回。已安装新版的电脑需另行发布更高版本的修复包，或经批准手动回退。网页和业务数据库独立维护。
