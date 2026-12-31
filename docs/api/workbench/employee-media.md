# 工作台按工单读取媒体

[ADR-0075](../../../adr/0075_workbench_ticket_media.md) 取代 ADR-0050 的员工 UUID 直读规则。PC 网页和 Electron 共用工作台组件、身份验证和服务端授权。已知材料 UUID、相同处理组或普通员工角色本身均不足以读取。当前能看所属工单的人员无需领取，无需额外媒体授权，也能读取该工单全部有效报修材料。跨组权限按实际工单查看结果判断。

## 路径和方法

| 资源 | 路径 | 返回 |
| --- | --- | --- |
| Web 报修和代录补充材料清单 | `GET /api/workbench/items/{kind}/{id}/web-report` | 当前获权材料的受控元数据。人工代录补充使用 `manual_media:true`，不授予公开进度或补充处理能力 |
| Web 报修 | `/api/workbench/items/{kind}/{id}/web-report/media/{ref}` | GET、HEAD、单 Range |
| 人工代录补充 | `/api/workbench/items/ticket/{id}/manual-supplements/media/{ref}` | GET、HEAD、单 Range |
| 旧登记图片清单 | `GET /api/workbench/items/{kind}/{id}/attachments` | 登记、归属、分类和有效期，不提前解密 |
| 旧登记图片 | `/api/attachments/{ref}?kind={kind}&id={id}` | GET、HEAD、单 Range。两个归属参数都必填 |

Web 和代录材料的可选 variant 为 PLAYABLE、ORIGINAL 或 THUMBNAIL，默认 PLAYABLE。旧登记图片默认 ORIGINAL，另支持 THUMBNAIL。文件响应使用 no-store、nosniff、no-referrer 和受限内容安全策略。单区间返回 206 及准确长度，合法身份和归属已核实后才可对不可满足区间返回 416 和总长度。HEAD 返回完整表示的头部，不返回文件正文。每次 Range 重新授权。未登录或会话失效为 401，无查看权、材料不属于该事项、材料未绑定或已清理均拒绝。不会因为知道一个 UUID 就暴露文件类型、长度或有效期。旧的无事项媒体路由不再挂载。

## 权限和范围

服务端从当前登录人员和服务器记录解析事项。Web 材料核对报修来源、Web Request 绑定、Submission、材料状态及留存期限。代录补充必须匹配工单、报修人、原 Intake、关联 Journey、真实补充记录和该记录引用的材料。旧登记图片必须匹配 [原始消息正文及来源关联](attachments.md)，沿用扫描、分类、可信来源与留存保护。引用消息、内部备注、别的工单和过期资料不可借此读取。

存储等待后，发送首个字节之前按同一事项与 Intake 复核当前账号、会话、角色、处理组可见范围、材料绑定与留存。Web 传输在本次请求内使用授权后的已验证字节，新的请求重新验证。旧登记原件沿用逐块检查。H5 报修人本人读取沿原规则，工作台权限不传给 H5。权限和只读能力不等同处理、派工、维护、发送或备注权限。

## 预览、下载和留存

列表只拉取小图或封面，不在浏览器下载完整文件制作预览。Web 小图由既有 Worker 生成。旧登记图片在鉴权、完整性校验后按需从内存生成 JPEG，不另存文件。小图长边至多 960 像素、最大 160 KiB。无小图时保留显式打开入口。最多并发两次 Web 小图读取，旧登记文件独占一次。明确点击优先于尚未开始的预览。

点击图片先放大已获权的小图，成品解码后替换。适应窗口和实际像素之间切换无需再次下载。视频使用封面，音视频点击后用同源原生元素和 Range。切换事项、关闭或失权时释放请求与 URL。便于历史附件兼容，缺少播放副本的历史图片或视频可在用户明确点击时读取原件。

[ADR-0074](../../../adr/0074_h5_compact_visual_uploads.md) 启用后，ORIGINAL 指保存的唯一成品，PLAYABLE 与主文件摘要相同时共享同一文件。历史原件、既有播放副本和到期时间不批量改动。升级及回退见[运行手册](../../runbooks/human-workbench-runtime.md)。
