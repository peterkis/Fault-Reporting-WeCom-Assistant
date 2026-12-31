# 桌面登录与验证导航

桌面扫码、准备态、工牌/背景、原生恢复及安装包任务从这里进入。业务与权限边界继续按[开发规则](development.md)，验证选择按[验证规则](validation.md)，交付与保全按[会话运行](session-operations.md)。

## 先选宿主和生命周期

| 目标 | 实现入口 | 对应验证 |
| --- | --- | --- |
| 扫码后提示无权限、已开通但不能接单 | [员工授权](../api/workbench/staff.md)和[扫码回调](../../app/server/src/p2-016-workbench-wecom-auth.mts) | [现场只读核查](../runbooks/human-workbench-runtime.md#员工扫码与处理权限核查) · [预授权与首次扫码集成测试](../../tests/p2-016-workbench-auth.integration.test.mjs) |
| 本地启动帧动画与播放器故障 | [startup.html](../../app/pc-admin/desktop/startup.html)、[startup.mts](../../app/pc-admin/desktop/startup.mts)、[startup.css](../../app/pc-admin/desktop/startup.css) | [原生导航回归](../../app/pc-admin/desktop/navigation-errors.test.mts)中的真实图片解码、顺序绘制与首屏断言 |
| 启动双条件与导航代际 | [startup-state.mts](../../app/pc-admin/desktop/startup-state.mts)、[主进程](../../app/pc-admin/desktop/main.mts) | [状态转换回归](../../app/pc-admin/desktop/startup-state.test.mts)及原生交接 |
| 帧调度与有界解码池 | [frame-playback.mts](../../app/pc-admin/desktop/frame-playback.mts) | 全68帧顺序、末帧停留、暂停时钟、迟到解码与位图释放 |
| 网页准备态、扫码场景整体出现 | [服务端HTML](../../app/server/src/workbench-embedded-login.mts)、[login.css](../../app/pc-admin/src/login/login.css)、[main.ts](../../app/pc-admin/src/login/main.ts) | [正式编译登录浏览器回归](../../tests/workbench-desktop-session.browser.test.mts) |
| 工牌、官方面板与提示投影 | [Lanyard.tsx](../../app/pc-admin/src/login/Lanyard.tsx)、[Lanyard.css](../../app/pc-admin/src/login/Lanyard.css) | 同一活iframe、拖动/翻面/缩放回退和提示朝向 |
| 背景生成器与帧率/像素预算 | [LoginBackdrop.tsx](../../app/pc-admin/src/login/LoginBackdrop.tsx)、[backdrop-renderer.ts](../../app/pc-admin/src/login/backdrop-renderer.ts) | 隐藏/离线暂停、销毁、背景提交与页面rAF分别测量 |
| 会话续期、网络/渲染恢复和可信窗口 | [main.mts](../../app/pc-admin/desktop/main.mts)、[policy.mts](../../app/pc-admin/desktop/policy.mts)、[preload.cts](../../app/pc-admin/desktop/preload.cts) | 原生导航、安全边界及[Electron编译集成](../../tests/pc-admin-electron.browser.test.mts) |
| 标题栏断层、下载数字停住、恢复截图空白 | [本地窗口](../../app/pc-admin/desktop/chrome.mts)、[进程驱动](../../app/pc-admin/desktop/process-driver.mts) | [按窗口和状态取证](#按窗口和状态取证) |
| 安装进度、升级后图标变小 | [更新窗口](../../app/pc-admin/desktop/Updater.cs)、[安装脚本](../../app/pc-admin/desktop/installer.nsh) | [升级两端的验证](#升级两端的验证) |
| 打包与版本 | [desktop.ps1](../../app/pc-admin/desktop/desktop.ps1)、[versions.json](../../app/pc-admin/desktop/versions.json)、[verify-package.mts](../../app/pc-admin/desktop/verify-package.mts) | ASAR白名单、实际包版本、源码字节与安装器哈希 |

网页发布与安装包独立生效；先确认用户看到的是本地覆盖层、网页准备态还是恢复界面，再选择更新方式。命令和版本以[桌面README](../../app/pc-admin/desktop/README.md)及实际脚本为准。

## 启动交接合同

沿用单个默认1440×960、最小900×650的BrowserWindow，不创建小启动窗或展开窗口。本地启动WebContentsView位于远端内容之上；本地标题栏保持可操作。远端登录按目标窗口尺寸加载并保持真实可见性，不能先隐藏远端再等待依赖可见性的背景或挂绳ready。覆盖期间远端输入和焦点由原生层拦截，网页CSS的z-index不承担原生子视图遮挡。

Electron45本机原生探针证明：即使远端getVisible=true，本地覆盖仍可令其document.hidden=true。因此仅在窗口活跃、覆盖尚在且当前登录scene=loading时临时关闭远端backgroundThrottling，让可见性驱动的资源准备执行；prepared、兼容/错误、最小化/隐藏/锁屏/挂起和交接均恢复登录节流，资源准备仍受20秒有效可见预算约束。任一WebContents关闭节流会影响整窗绘制，因此不把它当常驻预热方案；本地覆盖自身保留节流，视频仍明确按原生状态暂停，首播不靠后台计时。业务文档交接后的原策略保持。

首次about:blank目标初始化沿原不节流方式完成主进程私有媒体偏好设置，并有独立10秒故障期限；失败停止该次加载，进入现有可重试恢复，不让导航代际0无限等待。该空白文档阶段没有登录控件或业务能力，视频仍独立服从原生可见性；完成或失败即撤销初始化豁免。主进程与renderer的故障时钟均不能设置完整首播标记。

启动状态分别记录当前导航代际、播放状态、首帧、`firstPlaybackComplete`、当前场景、窗口活动状态和`covering/releasing/released`阶段。0.1.18正常交接须当前场景可呈现、窗口可见且未最小化/锁定/休眠、真实首遍`first-cycle-complete`三者同时成立。首遍先结束则继续同一帧序列循环；之后当前场景准备完成可在循环中途交接。播放器从创建到交接始终是同一个Canvas实例，不在远端dom-ready重建。二维码续期、OAuth回调、页内导航、重试和二次启动唤醒均不重新要求首遍。新的完整文档导航只失效旧场景代际，保留已完成首播；旧代际ready或淡出完成不能交接新文档。

本地Canvas使用原片派生的540×540、30fps、68帧无损WebP，按原比例contain展示。沿原HTML图片加载与decode，再以原生VideoFrame.copyTo把完整RGBA/sRGB像素复制到最多三个复用ImageData槽，显示Canvas只执行完整putImageData。3槽合计3,499,200字节，顺序执行一个解码/拷贝任务；复制后先close原生VideoFrame并清除图片src/回调，再发布帧句柄。句柄close幂等归还槽位，旧句柄重复close不能释放已复用的新帧；退出或失败后到达的结果不再发布或返还槽位。不预解码整段、不使用巨型图集、不播放原MP4，不新增fetch、Node权限或CSP范围。显示路径请求alpha:false、willReadFrequently:false、desynchronized:true，实际画面仍须独立验证。播放器时钟和原信号保持：正常首遍来自全部68帧按序实际输出、末帧至少1000/30ms及首遍至少68/30s；资源不足时停留并延长，不跳帧追赶。8秒有效可见故障预算、原生可见性/最小化/锁屏/挂起暂停及真实完成信号不变。

播放异常保留明确原因并允许进入已准备的登录场景或现有可操作恢复界面。所有桌面层默认完整动效，不因系统媒体查询自动减动；仅显式`--wecom-reduced-motion`使用静态备用并以独立`reduced-motion`退出播放约束，保留`firstPlaybackComplete=false`，不修改Windows全局设置。资源错误、场景超时与正常播完分开报告。交接只发生一次，淡出后释放覆盖视图、位图及其监听器，不常驻额外播放器进程。

缓存会话若直接进入业务文档，覆盖期间的DesktopState.visible/focused仍为false，释放覆盖后才反映真实窗口状态。业务前端会使用该原生信号驱动“正在查看”、传输与阅读判断，不能把“窗口已显示”当成“被覆盖的业务内容已呈现”；准备信号仍不授予认证或业务权限。

0.1.18将启动可见性与焦点分开：可见但失焦仍播放、准备并交接，不暂停故障预算。最小化、隐藏、锁屏和挂起仍暂停；媒体IPC和释放回执重新读取当下原生状态，不能因临时关闭节流产生的合成Page Visibility而绕过这些条件。业务focused及覆盖期间visible=false不变，底层点击/Tab隔离保持。启动日志仅记录版本、启动标识、单调耗时、文档阶段、可见/焦点/电源布尔及关键转换，禁止记录OAuth query、Cookie或私有lease。

## 登录准备、呈现与兼容

2026-12-20 工作台走查修订：短桌面窗口中，登录状态和二维码恢复入口保持在视口内、与左侧登录文案对齐且避开页脚；工牌场景和官方面板尺寸不为此缩小。平面视图与工牌视图都保留原认证回调、续期和明确重试规则；真实 Electron 最小窗口与各 DPI 仍需独立验收。

### 现场出现兼容提示或旧 Logo

分别核对安装版、服务器登录页和客户端本次启动。原生图标来自安装包，登录页标志来自站点。看到蓝色加号时，先查当前活动制品的页面模板，再比对站点实际返回的资源。

1. 记录安装版本与包内图标摘要。启动日志只读事件、相对耗时、场景和文档阶段。若出现 `compatibility-dom-ready-only`，检查本次文档有没有协商启动协议。
2. 用冻结 manifest 定位登录 JS、CSS 与 SVG。走正常 TLS 比较公网状态、MIME、内容编码、字节摘要和原始素材，区分旧服务、代理缓存和资源加载失败。只读预检使用公开资产。直接请求登录入口可能创建登录意图和审计记录。
3. 更新后让已安装客户端重新加载，按同一文档代际核对握手和画面。资源一致、出现二维码、本人扫码进入工作台分别记录。缺实机证据时保留待验收状态。

见[现场复盘](../retrospectives/2026-12-17.md#实际部署)。

### 启动协议

显式减动备用模式的工牌采用直接操纵：静止时只按需重绘，拖动时跟手，松手立即按已选正反面挂稳，点击即时翻面；隐藏或取消抓取后也挂稳，恢复只重绘静态姿态。迟到版本、纹理及窗口尺寸仍须产生真实重绘，静态尺寸变化不能把背面强制翻回正面或重建iframe。此备用分支不等待物理自然收敛，不以定时器强停运动；默认完整动效继续原物理与入场规则。

挂绳使用从原固定八平面灯光、256 cubeSize、0.035 sigma生成的环境贴图缓存，保留原材质、几何、纹理和最终实际首绘。缓存为880178字节gzip应用数据，解压后6291456字节768×1024 RGBA半浮点位串；并非图片降采样。读取仅限同源固定构建URL，拒绝重定向、非200、错误MIME、HTTP Content-Encoding、超限及压缩/原始双哈希不符；Three版本或recipe变化必须重烘焙。原生解压不可用、资源错误沿原asset-failed切换全新平面扫码意图并给出原因，不在finally伪造成功。CPU数据、DataTexture和WebGL对象沿同一生命周期释放；清理时先解绑renderer状态再销毁，不能把库级共享DFG_LUT误认作应用贴图泄漏。

主场景保留shader诊断及`KHR_parallel_shader_compile`取消等待；完成最终参数的compile与完成状态确认后，在任何真实纹理上传/绘制前通过公开program接口缓存uniform/attribute反射，避免首用查询排在GPU工作之后。只有实际WebGL/CSS3D首帧成功、host连接且context/生命周期仍有效时，才调用原onFrontReady创建官方面板。无扩展保留同步兼容路径；原15秒回退、context loss和取消规则不变。

固定Shaders 4.0.5背景沿库原有同步管线准备，完整三层、30fps和550000像素预算不变；只把真实首帧作为onReady。曾采用的native异步pipeline探针虽有功能阳性，但普通候选对旧loader仍有暖启动残差，正常首遍draw门槛也失败；该实验的源码、测试与结果保留，不将API选择当作用户就绪合同。恢复原准备路径后，实际配对验收和生命周期回归分别执行，不靠跨批数字推定收益。

背景在初始化前使用公开frame lock。真实隐藏、离线或窄屏到达时，未完成的初始化或管线准备会取消本代；恢复后按最新尺寸重新准备背景，已创建的官方iframe和本地视频进度不变。已准备代使用公开锁和stop阻断按需绘制。尺寸确认后先异步准备同一管线，再恢复原startAnimation，由成功的真实绘制产生onReady；准备Promise本身不能报告ready。覆盖下旧代的ready hold与替换代首次准备分开，不能等待presented形成死锁。原三次device-loss恢复上限保留，隐藏取消不计作device loss。原生设备/管线创建不可取消；迟到结果只能清理本代，不能绘制或释放新代资源。

登录专用[构建适配](../../app/pc-admin/desktop-login-prepare-plugin.ts)仅由vite.login.config.ts注入，锁定Shaders 4.0.5及原core/std文件SHA，不修改共享node_modules。它为原PassManager和renderer增加版本1 prepareAsync：复用原composition/cache/pipeline，等待真实initAsync，不执行draw、markReady、渲染回调或帧统计。页面先检查能力，再准备和正常绘制，不使用会触发pending异常的渲染探针。版本/源码漂移、错误入口、重复或缺失变换必须拒绝构建；升级须重新核对适配，不能删除哈希检查。该入口仅支持已构建登录产物，直接加载未适配源码会明确缺少能力。新增插件是独立构建输入，原20项私有清单必须前向纳入为21项。真实编译错误保留日志与拒绝；渲染失败仍沿原连续5次上限恢复，测试在真实setPipeline后注入而非已弃用的同步创建调用，旧构造器计数与新渲染失败计数分开。

公开锁会重置装饰性Blob背景的时钟，因此隐藏/离线恢复后背景可从起始相位继续；不宣称背景相位连续。本地68帧播放器继续当前帧，Lanyard姿态和官方iframe不由此模块重置。该语义不启用系统减动、不改变默认完整动效或降低画面标准。测试在真实GPUAdapter.requestDevice已经fulfil后暂缓同一device的交付，确保inactive和销毁断言确实跨过初始化await；同步/异步管线调用只记录实际，不伪造device或ready。精确“新代ready后旧cleanup才运行”的人为反序未覆盖时保持NOT_RUN。

启动速度与稳态资源测量分开：性能夹具人为挂起首响应10秒、首帧后采样，不能用来推断点击到登录时延。时延对照必须包含建立工作树之前的旧客户端+旧页面，首响应不延迟，从进程spawn开始分别记录窗口、GET、DOM、prepared、真实首遍、presented及可见页面；fresh profile与同origin/profile热缓存单列。正常视频路径仍至少播放完整一遍，不能用缩短时长或补帧伪造消除GPU空档。

网页将资源准备与实际呈现分开。面板创建成功或可操作失败、背景生成或静态降级均完成后发送`prepared`；它只表示可呈现场景，不证明二维码已显示或可扫码。覆盖层淡出完成并释放后发送`presented`，此时才启动挂绳入场等可见动画；淡出期间仍保持远端不可交互，隐藏/锁定可取消尚未完成的淡出。保留已创建的官方iframe及其WebContents，不因交接重新创建、迁移或导航iframe。背景及挂绳原有隐藏暂停规则保持；背景超时须能形成静态降级，不能阻塞整个登录。

新桥接通过contextBridge只增加版本化的`workbenchLogin.startup.connect`、`prepared`和`onPresented`，不授予认证或业务权限。主进程核对所属WebContents、主框架、允许HTTPS origin、精确embedded登录path、消息形状和当前文档代际/私有nonce；拒绝子帧、非登录页、旧文档及畸形消息。主进程在当前文档dom-ready建立私有文档lease，preload在握手前排队。准备回执中的panel为`created/failed`，backdrop为`shader/fallback`。

旧桌面客户端没有startup能力时，新网页保持原有自主展示。新客户端面对旧网页，在当前文档dom-ready后1秒有效可见时间内未协商connect或prepared，进入有日志的兼容回退；dom-ready在此路径不能证明场景或二维码完整。原生控制栏显示兼容提示，且仅在此模式开放原有“更多”固定恢复菜单，允许重试或使用官方登录页，即使远端脚本未运行也有恢复操作。已协商的新网页适用20秒有效可见资源预算，超时进入可操作恢复，不能被1秒旧页回退抢先呈现。预算使用单调时钟，授权callback与已交接的业务文档不受此资源期限中断。新网页遇到桥接拒绝或准备回执8秒未确认时恢复自主呈现；已确认prepared但presented=false可等待最小化期间首播续播。网络连接恢复与场景准备分别记录：embedded文档dom-ready停止网络重载循环，并保持覆盖下远端可见，资源准备仍须自己的条件。不能因一方未部署而无限循环启动动画。

仓库使用的`@wecom/jssdk`版本以锁文件为准。[createWWLoginPanel官方合同](https://developer.work.weixin.qq.com/document/path/98622)中，返回实例只说明创建调用完成；SDK没有文档化的二维码渲染完成回调，iframe load也不证明二维码可用。`onLoginSuccess`是用户授权成功，继续既有code/state回调流程，不用于启动ready。同步初始化抛错和onLoginFail须呈现准确原因、重新获取和官方页恢复；跨域iframe内部状态不可读时，局部提示保持“等待企业微信面板”语义，不宣称扫码已验证。

[自建应用Web登录](https://developer.work.weixin.qq.com/document/path/98152)和[Chrome142+适配说明](https://developer.work.weixin.qq.com/document/60094)要求分别核对扫码、桌面企业微信版本、SDK版本和用户本地网络许可。[Electron权限合同](https://www.electronjs.org/docs/latest/api/session)支持相应权限类型，不证明实际快捷登录可用。快捷登录依赖Electron/Chromium、系统权限及企业微信版本；本地网络访问许可沿默认拒绝策略，不无条件批准，拒绝与恢复需独立验收。

## 媒体与打包边界

原件为`glass-reveal-1x (5).mp4`，桌面内命名为[startup-video.mp4](../../app/pc-admin/desktop/startup-video.mp4)，350437字节，SHA-256为`0b52ad1a40dc473a6e6adce5b4ea2297f1ecf62ce73ec87e69d7e15eb5fea65b`。原片为972×972不透明浅灰背景，Electron实际解码边缘采样为`#e9e9eb`，展示上限360 CSS px且contain。按用户确认的0.1.18方案，构建期派生68帧540×540无损WebP，保持30fps及源周期；原片仍保留且不参与运行时播放。清单记录工具、生成参数、源哈希及每帧哈希。播放器、原片和帧资源只进入桌面staging/ASAR，不加入远端登录静态资源目录；FFmpeg不进入安装包。

同步维护desktop.ps1的源码/编译复制和builder清单、verify-package.mts的精确ASAR白名单、原生与Electron集成fixture的显式复制列表。原片、帧清单、68张图片的源文件及ASAR内字节逐项核对哈希，拒绝缺失、额外文件和编译漂移。正式包内播放须用该包的本地资源验证；源码浏览器播放通过不能替代安装包验证。本地CSP仅允许所需`img-src 'self'`，不增加远程媒体、通用文件读取IPC或Node权限；覆盖层维持sandbox/contextIsolation/webSecurity及导航/弹窗/权限限制。

需要重建派生素材时，先编译桌面工具，再调用[生成器](../../app/pc-admin/desktop/generate-startup-frames.mts)，显式传入`--ffmpeg`、`--ffprobe`和`--attachment`绝对路径。它只接受清单约定的9.0.2工具版本及固定原片哈希，核对附件与仓库原片后生成帧；普通构建只校验已有帧，不默认转码，不把开发工具打包。源哈希或资源清单不符必须停止接入。

播放器最多每秒报告一次真实drawCount增长，主进程只以当前可见且单调增长的计数续期无进展故障预算，不写逐帧日志、不触发场景准备或首播完成。这允许低速但持续推进的首遍超过8秒，仍能检测脚本失联和真正卡死；心跳不能代替全部68帧与末帧停留的完成信号。

软件backing曾用于控制这个小Canvas的图片纹理缓存，不关闭整个Electron窗口的GPU能力。三槽位图即使全部正确close，仍须测Chromium实际缓存与进程资源，不能把JS池上限当作浏览器内存上限。2026-11-07同源私有诊断中，`willReadFrequently:true`与`desynchronized:true`组合的draw计数、源周期和数值门槛通过，但后续Windows.Graphics.Capture连续多时点只见灰色；CPU像素有原图，原hint对照能显示人物。因此`f274691f`及该组合按可视失败拒收，不能依据此前34.1/34.0/34.5ms数值宣称交付通过。后续仅去掉软件请求虽恢复实际呈现，却未通过原私有内存增量门槛；这些失败与原件保持。所有候选必须同时证明实际画面、同540×540原像素、完整68帧、原时钟和资源门槛；context属性与draw调用计数本身不能替代呈现证明。context选项都是实现提示，须读回实际属性，其他硬件收益与屏幕扫描级无撕裂不作预先保证。接口边界见[Canvas context属性](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext)与[Chrome低延迟Canvas说明](https://developer.chrome.com/blog/desynchronized/)。

2026-11-07用户最新明确将本次三轮Canvas draw间隔p95上限前向调整为`55/55/55ms`：每轮独立以原始数值判断是否不超过55ms，不把实测值写成55，也不取三轮平均来替代逐轮判定。旧50ms配方、报告、FAIL和被测身份保持不变，新配方单独记录授权与继承关系。CPU比率不超过MP4的110%、相对CSS的私有内存增量不超过MP4对应增量的50%、rAF p95中位差不超过2ms均不变；68帧顺序、末帧至少`1000/30ms`、首遍至少`68/30s`、默认完整动效、画质、可视与资源清理合同均不变。此调整不适用于播放器的时钟、50/16ms案例或其他同值常量，也不表示当前候选已达标。

rAF时间戳存在有限精度。正常换帧deadline允许0.2ms量化容差，并以1纳秒算术裕量包含二进制舍入后的相等边界；保留提前绘制后的微小负相位，避免把约33.3ms误判成不足一帧而形成50/16ms交替。这不扩大0.2ms展示容差，不放宽末帧实际驻留或首遍源最短时长。暂停、解码等待与长回调间隔仍不产生快进债。实际native时钟回放覆盖相等边界与真实不足，不能替代原生绘制间隔测量。诊断DOM只在绘制/播放状态变化时发布，预解码完成不重复写13个属性；测试同时读取单调峰值，不能因少一次DOM发布漏检三帧/单任务限制。

性能样本须检查profile路径。Windows本轮长路径已真实导致DawnGraphiteCache打开失败；短profile仅修正测试环境，不能据此抹去旧卡顿。采样进度输出会增加同机应用活动，安静输出到原件的附加控制与旧轮次分别记账，不扣observer成本。固定CSS/MP4/Canvas三组、相同Electron/窗口/场景、至少三轮交替；控制等待与正常准备/交接分开测量，保留所有超100ms停顿和原门槛FAIL。功能fixture使用明确无二维码的neutral provider Document隔离背景结果，受控SDK失败与真实扫码分别记录。

## 几何与准备态取样

逻辑尺寸取`offsetWidth/offsetHeight`或对应CSS值，变换后的外接矩形用于居中/边界检查。帧播放器记录源尺寸、Canvas内尺寸、展示尺寸、首绘、帧序号、循环次数及活跃首遍时长；以真实画面判断主体完整与浅灰衔接。记录实际viewport、DPI和动画相位；截图文件名只是目标标签，不能替代运行时尺寸。

原生首屏可在合成首响应等待时取样。分别验证登录先准备、视频先结束、多次循环后中途准备、代际失效、异常降级和交接一次。网页用正式编译浏览器检查prepared/presented分离、SDK失败、静态背景及旧桥接兼容；阻断企业微信域名仍scene-ready只证明可呈现及降级，不证明二维码可扫码。原生宿主下挂起defer模块的历史探针曾得到超时/0×0视口，这类结果只记探针失败。先确认`document.readyState`、实际视口和可见性，再解释截图。

原生视图层级、点击/Tab隔离、默认尺寸、窗口控制、离线/DNS/HTTP错误、重试、崩溃、二维码续期和认证安全沿原生用例验证。测试驱动emit的powerMonitor事件只是原生事件模拟；实体锁屏/休眠、100%/125%/150%DPI、正式安装包首帧与交接另列结果。CPU/内存/卡顿须记录硬件、采样方法及原CSS loader可比基线。SDK初始化、真实二维码、手机扫码、授权回调、快捷登录、权限拒绝与恢复分别记账；没有账号/手机/网络的项目标NOT_RUN。

首屏/组件的低成本检查先行，源码、版本及测试稳定后冻结候选。新指令改变目标时保留已运行/未运行结果，再绑定新候选；现有输入指纹和制品检查承担漂移检测，完整命令见[验证规则](validation.md)。原生模拟、正式编译浏览器、真实域名、实体手机/合盖及用户接受分别报告。

## 按窗口和状态取证

| 现象 | 先定位 | 如何验收 |
| --- | --- | --- |
| 断网时标题栏像另一块面板 | 在本地父窗口检查 `[data-recovery]`、背景图和可拖动区域。远端页面不可用时，背景应仍能从安装包解码。 | 在默认窗口和 900 × 650 最小窗口，背景从顶边连续铺满，标题栏无分隔线，窗口按钮、重连按钮能命中。恢复后检查原有页头与拖动区。 |
| 展开「更多」后数字不变 | 在同一次展开期间记录下载字节、主进程的 `menuUpdate`、菜单可见性、状态行文字和焦点。失焦会关菜单，缺少当时的状态就保留原因未明。 | 用[原生导航测试](../../app/pc-admin/desktop/navigation-errors.test.mts)控制分段返回。状态行与键盘焦点保持，进度随下载推进，校验通过才出现安装入口。不要用反复开关菜单来取样。 |
| 恢复后截图为空或仍有骨架 | `BrowserWindow.capturePage` 只能拍到本地父窗口。离线场景等图片解码和绘制，业务内容取可见的 `WebContentsView`。 | [集成测试](../../tests/pc-admin-electron.browser.test.mts)暂缓原路径 GET，检查重连期间按钮禁用，再放行。等路径恢复、三列就绪且骨架消失。业务层截图未包含独立的窗口按钮，另核原生视图可见性和边界。 |

首次超时保留窗口尺寸、焦点、可见性、最小化状态及最后一个生命周期事件。启动首帧与登录场景准备分开记录。单独重跑时让窗口自行关闭，避免压缩安装包或另一组 GUI 测试争用宿主。证据中标明模拟断网、物理断网以及是否关闭测试进程的遮挡判断。

## 升级两端的验证

- 下载菜单和独立安装窗口由**发起升级的版本**提供。要验新版进度条，从已安装新版向更高的测试版本升级。菜单显示下载字节比例，安装窗口按阶段推进。等待时允许停住，验证快速切换能承接当前帧、关闭系统动画时直接到达目标、确认新版窗口后才填满。Windows 授权提示按实际安装范围单列。
- 图标刷新由**收到的安装包**执行。比较同一安装路径升级前后的任务栏原尺寸像素，同时核对 EXE、窗口大小图标、开始菜单目标及应用 ID。若原路径仍小、同一文件换路径正常，检查缓存。另测托盘图标，不用托盘放大图替代任务栏实拍。见[桌面更新手册](../runbooks/desktop-updates.md)及[这次升级的对照](../retrospectives/2026-12-25-desktop.md#安装与界面)。

## 记录与发布消费端

### 站点升级后，同版本安装包摘要变了

1. 先按[运行手册](../runbooks/human-workbench-runtime.md#发布前只读预检与失败后续作)核实活动服务，再从实际更新地址读取清单与完整安装包。用已信任的测试公钥验签，核对来源、版本、长度和文件摘要。把这份原包与重打包输出分目录保存，避免同名覆盖。
2. 分别从两个安装器提取 EXE 和 `resources/app.asar`。核对 EXE 版本、各自的 `desktop-build.json` 和 ASAR 摘要，再逐项比较两包的文件集合、配置与资源。若两份 JSON 原始字节不同，保留摘要并比较解析结果。若更新程序不同，核对源码、工具链、嵌入资源和实际差异字节。仅凭方法数量或文件时间不能判为等价。安装范围、快捷方式和缓存刷新还要单独核对 [NSIS 脚本](../../app/pc-admin/desktop/installer.nsh)。
3. 所有差异都有依据且行为一致时，保留线上签名清单。确有客户端行为变化时按[发布与撤回](../runbooks/desktop-updates.md#发布与撤回)提升版本。先完整回读新包，再切清单。带上次 ETag 复查新清单，分别用旧版和同版更新模块验证「可更新」和「已是最新」。若用了隔离缓存，在回执中写清哪些字节来自公网、哪些步骤没有实际执行安装。

### 保留验证证据

构建输入、Git树、编译manifest、当前PR head和已部署源head各自绑定原始结果。后继文档提交保留被测祖先，不改写旧`tested_head`。SQL兼容profile的规范化等价、原字节差异及程序/web输出相同必须分别证明。

临时profile优先放在隔离的发布工作区。需要还原开发树的既有操作，应预先保存原字节/哈希及普通runtime的manifest/proof，分别记录“发布包冻结”和“普通树还原”结果；还原异常按已存哈希恢复后调用现有制品校验。当前没有新增通用发布框架或假定文件写入永不失败的检查。

消费报告前读取当前producer的字段：连接器可能把数据放在`structuredContent`，控制台可能只是摘要投影。摘要缺字段时追溯完整原件，例如发布`activation/result.json`；媒体文件数与原件数取本轮快照，数据库行数另记单位。原始缺失/失败保持显式状态，不能从历史常数或绿色健康检查补造结论。

## 合并与退役

合并、清理与证据保全按[会话运行](session-operations.md#审查与合并)执行。平台的自动审查回执可能出现在可信机器人的摘要评论中，仅凭正式 review 列表为空无法判定是否审查过。桌面侧原始材料和安装器按发布身份归档，保留[历史复盘](../retrospectives/2026-10-31.md)。

### 历史交付记录

本轮收口：用户选择“整合当前候选，做必要验证后交付”，停止继续性能调优。采用F有界像素复制与E2同文档设备准备：轻量原生adapter/device请求先于大shader模块等待，renderer通过公开gpu参数消费同一设备；首次失败保持，隐藏仅取消renderer并保留设备供恢复，终端fallback及pagehide在卸载后退役，晚成功设备立即销毁。新增helper明确进入登录构建输入（22项）。F+E2私有controlled三轮p95为50.5/34.5/35ms，私有内存增量比20.3072%，但CPU比率117.6371%仍超过110%，此FAIL原样保留；用户接受收口不等于CPU门槛改为通过。F+E2组合normal/warm未执行，不能借E2旧播放器结果补齐。最终只按本次选择执行编译/strict、原生与直接登录/GPU回归、制品和包身份检查；广泛业务/工具全套的未执行范围如实记录。实际执行结果与当前包身份以交付回执为准，不代表安装、部署、真实扫码或Gate批准。capturePage对有效低延迟Canvas也可能返回灰图，WGC实际可视证据与自动像素/来源检查分别报告。
