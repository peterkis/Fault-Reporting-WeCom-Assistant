# 操作人头像与媒体转换状态

对应 [ADR-0049](../../../adr/0049_workbench_actor_avatars_and_background_media_compression.md)。当前按[来源授权](../../../adr/0079_directory_source_authority.md)配置，现场状态与验证见 [执行记录](../../../plans/pc-admin-electron/detail-media-2026-10-28.md)。

## 操作人头像

配置已批准的 `workbenchActorAvatarRootRef` 时，工单详情的操作事件可返回 `actor_ref`（内部 principal UUID 或 null）。系统/报修原文等没有可核实工作人员身份时为 null；不返回 Bot ID、Provider ID、工号、头像源 URL 或凭据。

`GET /api/workbench/items/ticket/{ticketId}/actor-avatars/{actorRef}`：无 query、无请求体。须当前员工会话及该 Ticket READ，actor 必须实际出现在该 Ticket 操作事件中。最终 SQL 共同核验同一原 Ticket/intake、当前角色与团队、会话和缓存身份。review/intake 路由明确拒绝，前端使用已获权详情中的 canonical Ticket。

- 200：`image/webp`，不超过 32 KiB，同源读取；`Cache-Control: private, no-store`，当前权限核验不被浏览器 HTTP 缓存绕过。
- 204：没有可用/未过期/身份一致的头像，UI 回退姓名首字。
- 401/404：当前会话或 READ 不再成立；不输出旧缓存。

现有 Worker 通过正式目录 Adapter 与显式 Bot raw UID Resolver 获取，详情 user_id/employee_id 与配置医院根节点组织树一致才接受。当前缓存只保存 64px 图片、身份指纹、有效期和安全错误码；最多256个当前工作人员，角色移除清缓存，成功24小时/失败5分钟。组织树仅 Worker 内存一小时；不写操作历史/报修快照，不改变人员和权限事实。

Provider key 只进入启用头像的 Worker。其 `actorAvatars` 配置携带 `validationProfile`；ISOLATED_TEST 必须有模拟 fetch，不能落到真实 Provider。APP 不调用外部目录，只读缓存；页面内同一操作人请求由 Query 合并，退出/撤权清除本地图片。

## 上传与转换

[ADR-0076](../../../adr/0076_h5_visual_ingress.md) 规定 H5 业务启用后，普通文件、相机、相册和原生导入在保存前统一优化。照片和视频不长期或临时保存原始输入，只加密写入成功的展示文件和独立小图。APP 处理图片，经认证的本机 IPC 将视频交给原 Worker 内存处理。无安全可用结果时，提醒报修人重试或重选。语音仍按原流程处理。

工作台沿用 [工单查看权限](employee-media.md)。历史的 `conversion_error` 和已验证播放副本仍可读取。缺少历史副本时可以明确选择下载已留存的旧原件。新上传绝不以保留原件代替成功处理。Worker 后续生成小图或封面失败不影响已验证的成品，也不回滚报修。

## 配置与迁移

- 068：`workbench.actor_avatar_cache` 当前展示缓存。human-v1 JSON 头像开关默认 false、root ref 默认 null；启用时 root ref 来自已有受控协议资料，key 来自 `THIRD_STAFF_INFO_SYNC_KEY`。
- 069：`intake.web_media_upload` 三个可空诊断字段，原媒体字段与原件不迁移、不覆盖。
- 维护入口：编译后的 `app/server/scripts/workbench-display-media-migrate.mjs --target=avatars|media --check|--apply`，要求 `PILOT_DATABASE_URL` 与精确 `WORKBENCH_EXPECTED_DATABASE`。校验前置SQL哈希、事务、具名锁、已有marker和实际列结构。
- 头像开关只控制头像缓存。H5 照片和视频没有独立开关。
