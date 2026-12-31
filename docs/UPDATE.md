# 更新记录（ZL Furry / 啫喱小站）

> 本文件归档项目的开发进度里程碑与历史变更记录。项目介绍与快速部署请见 [README.md](../README.md)，AI 设计与开发规范请见 [AGENTS.md](../AGENTS.md)。

---

## 当前开发进度

> 图例：✅ 完成　🟡 部分完成　⬜ 未开始

| 阶段 | 内容 | 状态 |
|---|---|---|
| 1 基础工程 | Vue + FastAPI + PostgreSQL + Alembic + Redis + COS | ✅ 完成 |
| 2 认证安全 | 注册 / 登录 / 审批 / 刷新令牌 / 权限 / 服务端滑块人机验证 / 阿里云短信 / Passkeys | ✅ 已落地 HKDF-SHA512 域分离、OAuth 与教务成绩 AEAD 加密、WebAuthn Passkeys、可选管理员 MFA/恢复码与 Redis 强认证 |
| 3 对象存储 | 预签名直传 + 公开读 + 图片处理（缩略图/展示图） | ✅ 完成 |
| 4 核心业务 | Gallery 公开相册 | ✅ 完成 |
| 4 核心业务 | 个人空间私有相册 | ✅ 完成 |
| 4 扩展功能 | 个人主页编辑器 / 草稿发布 / 主题 / 素材 / 访客主页 | ✅ 前后端接口已接通 |
| 4 核心业务 | 课表解析（ICS/TXT/PDF/HTML/CSV）、编辑、课表架、群组逐人对比、多人共同空闲与固定时间邀约、个人日程和分享 | ✅ 群体固定时间邀约已支持；PDF/HTML/CSV 预览导入；旧约饭后端保留但页面不再提供发起入口 |
| Android 教务导入 | 本人登录后选择校方 PDF 预览或本机页面读取，核对后私有保存 | 🟡 开发分支已通过合成页面和隔离设备验证，实际校方导出及预览待验证 |
| 4 扩展功能 | 啫喱教务助手（本机认证、成绩同步、培养计划核查、选课） | 🟡 扩展和安卓已通过真实只读查课与末页验证，申请、退选和回执使用隔离数据回归 |
| 5 运营内容 | 社团介绍 / 公告 / 网站设置 / 页脚 | ✅ 完成 |
| 6 活动系统 | 活动 / 报名 / 候补 / 签到 | ✅ 完成 |
| 7 动态页面 | Schema 编辑器 / 发布 / 回滚 | ✅ 完成 |
| 8 上线加固 | WAF / 备份 / 压测 / 安全检查 | ✅ 已完成 TLS 1.3 `X25519MLKEM768` 源站加固、`age MLKEM768-X25519` 每日自动加密备份与审计日志 `SHA3-256` 防篡改哈希链 |
| 9 移动客户端 | Capacitor Android App（`啫喱小站` / `cn.furzl.app`）+ Hybrid PQC + Keystore + 全站离线优先 + OTA 热更新 | ✅ `v1.0.4`（`versionCode 5`）正式签名包已内置 Hybrid PQC 零变砖 Web 热更新引擎、客户端图片轻度压缩与全端缓存优化，最低支持版本升至 `5`（停用 `1.0.4` 以前旧版）并经 `apksigner` / `ML-DSA-65` 验签与套娃排除验证 |

---

## 变更记录

### 2026-12

- **2026-12-31 · 自定义个人主页编辑器实测修复**：
  - 修复 `PropertyPanel.vue` 与 `ThemePanel.vue` 激活态按钮引用缺失 CSS 变量导致白字白底不可见的问题，统一改为高对比度 `bg-primary text-white` 选中态；
  - 补齐 `html_block` 沙箱 HTML 编写输入框（`maxlength=24576`，保持无同源/禁外网 CSP 沙箱与点击加载隔离）；
  - 修复首次保存草稿后「丢弃草稿」按钮被误禁用的问题（`:disabled="!store.dirty && !store.hasUnpublished"`）；
  - 优化 `profileLayout.ts` 撤销/重做历史：增删改序/切宽度/切主题等离散操作即刻入栈零延迟，连续输入保持 400ms 防抖合批；将旧版「紫罗兰 `#6B5CE7`」预设替换为纸感手账默认「薄荷暖橙 `#2F7D63` / `#E5A45C`」。

- **2026-12-31 · Android App 升级至 `v1.0.4`（`versionCode 5`）并停用 `1.0.4` 以前旧版**：
  - 打包签发正式版 `ZL-FUR-v1.0.4.apk`（`4.28 MB`，ECDSA P-384 v2+v3 + `ML-DSA-65` + `SHA3-512`，无套娃 APK），首次随包集成 `OtaUpdateManager` / `OtaUpdatePlugin` 零变砖热更新引擎、客户端图片轻度压缩与 WebP 派生直传及全端缓存优化。
  - 将 `min_supported_version_code` 提升至 `5`，替换 `frontend/public/downloads/ZL-FUR-v1.0.4.apk`（移除旧版 `v1.0.3`）并同步最新离线签名清单至 `furzl`，强制 `1.0.4` 以前全部旧版升级后方可使用。

- **2026-12-31 · Android App Hybrid PQC（`ML-DSA-65 + SHA3-512`）零变砖 Web 热更新能力（`trans-golang` 分支）**：
  - **原生 OTA 引擎与插件**：新增 `OtaUpdateManager.java` 与 `OtaUpdatePlugin.java`（并在 `MainActivity.java` 注册及 `proguard-rules.pro` 补齐 R8 保留规则），基于 Capacitor 9 `setServerBasePath` / `CAP_SERVER_PATH` 实现免重装 APK 的 Web 资源热更新；下载前原生独立复核外层发布清单 `ML-DSA-65` 签名与官方 HTTPS 白名单（禁重定向、`<= 12 MB`），解压拦截 Zip Slip 与解压炸弹（`<= 25 MB` / `<= 300` 文件），解压后及每次启动前均全量复核包内 `ota-integrity.json` 的 `ML-DSA-65` 签名与逐文件/根 `SHA3-512`。
  - **零变砖双保险与省流量字体回退**：接入「跨启动崩溃计数 + 8 秒首屏挂载看门狗」，前端 `App.vue` 挂载后即刻调用 `confirmOtaReady()`，异常自动原地回滚上一稳定包或 APK 内置 `public/` 并拉黑坏版本号；覆盖安装新版 APK（`versionCode` 变化）自动废弃旧 OTA；原生层拦截 `/fonts/*` 自动从 APK 内置字库回退直出，单次热更包去除 `~1 MB` 字体后仅约 `350–450 KB`。
  - **离线构建脚本与静默无感升级 UI**：扩展 `PqcIntegrityTool.java` 新增 `sign-ota` 与 `sha3-512` 子命令，新增 `frontend/android/scripts/build-ota.ps1` 一键构建并合并重签 `release-manifest.json`（后端与 `zl-edge` 零改动），`vite.config.ts` 在 `--mode app` 下同步排除 `ZL-FUR-ota-*.zip` 防套娃；`AppUpdateDialog.vue` 优先处理强制/可选 APK 更新，APK 已最新时静默拉取并校验热更包，就绪后弹出紧凑手账提示卡支持「立即重启生效」或「下次打开生效」。

- **2026-12-31 · 全端缓存体系升级（Web + App + Edge + COS 七项协同优化）**：
  - **COS 直传强缓存头**：`upload-intent`（Python & Go）返回 `cache_control`，前端直传公开画廊原图/派生图与头像携带 `Cache-Control: public, max-age=31536000, immutable`（私有图保持 `private, no-store`），同时保持预签名头向后兼容旧版 Android APK。
  - **选课大目录 ETag + IndexedDB 零流量复用**：`GET /educlient/preselection/catalog/{term}`（Go & Python 均已支持）输出弱 `ETag` 与 `If-None-Match` → `304 Not Modified`；前端新增 `catalogCache.ts`（IndexedDB 按账号+学期隔离），未变动时 0 字节秒开，登出与清缓存自动清空；CORS 同步放行 `If-None-Match` 并暴露 `ETag`。
  - **公开只读 API HTTP 缓存**：`zl-edge` `publicread` 与 Python 公开端点补齐 `Cache-Control: public, max-age=30, stale-while-revalidate=60`（`/club/*` 60s/120s）及弱 `ETag`/`304`。
  - **Web + App 统一 SWR、并发去重与 0ms 首屏回填**：[client.ts](file:///d:/CODE/ZL-Web/frontend/src/api/client.ts) 将低频公开元数据新鲜直出扩展至网页端（Web 2 分钟 / App 5 分钟）并加入同 URL 并发 GET 去重；`Home` / `Gallery` / `Events` / `About` 首屏 0ms 同步回填本地缓存后后台静默刷新，消灭切页白屏与加载闪烁。
  - **字体 0ms 记忆 + 私有图片会话内存缓存 + 轻量 PWA Service Worker**：`fonts/loader.js` 收紧超时至 1.2s 并 `localStorage` 记忆 Google Fonts 失败 7 天；`privateMediaCache.ts` 为个人空间/主页编辑器私有图提供不落盘的 40 张内存 LRU `ObjectURL` 缓存（登出与 `pagehide` 立刻释放）；新增白名单 `public/sw.js`（仅 Web/iOS PWA 生效，不触碰原生 App、`/api/`、`/downloads/` 与 `/private/`）并接入一键清缓存统计与清理。

- **2026-12-31 · 客户端图片轻度压缩直传、紧凑 WebP 派生图与无损原图角色权限**：
  - **更小体积 + 客户端算力卸载**：新增零依赖前端工具 `frontend/src/utils/imageCompress.ts`，上传时在浏览器/App 本地生成更紧凑的 WebP 缩略图（长边 `640px`、`q=0.74`，约 22–30 KB）与画廊展示图（长边 `1600px`、`q=0.78`，约 110–140 KB），通过 `upload-intent` 一次申请主图与派生图预签名 URL 并行直传 COS（沿用 `thumb_800.webp` / `display_2000.webp` 路径槽位，历史老图零裂图、零数据库迁移）。
  - **角色权限与格式保护**：新增后端 RBAC 权限点 `image.upload.lossless`（仅摄影师、版主与管理员可勾选「保留无损原图」，普通成员请求 `lossless=true` 后端直接返回 `403 LOSSLESS_UPLOAD_FORBIDDEN` 且受 `COMPRESSED_UPLOAD_MAX_BYTES=15MB` 上限约束）；默认轻度压缩模式严格保持原文件格式不变（JPG→JPG、PNG 仅超 2560px 时缩边保持 PNG、WebP→WebP、GIF/AVIF 保持原样）且绝不负优化。
  - **服务端轻量魔数校验 + Go 边缘网关图片闭环 + Worker 兜底**：`CosStorageProvider.get_object_head_bytes()` 与 `go-edge/internal/upload` 均实现 Range 512 字节真实图片魔数核验（拒绝 HTML/SVG 伪装）；`zl-edge` 进一步接管画廊与私有相册的 4 个直传接口（`/images/upload-{intent,complete}`、`/profile/me/images/upload-{intent,complete}`），使用与 `qcloud_cos` 字节级一致的纯 Go `PresignPut` 及并发 goroutine 在单次 RTT 内完成主图与派生图 `HEAD` + 魔数校验并实时失效本地图库缓存；派生图全部通过校验后直接标 `ready` 跳过转码，若缺失或遇老浏览器则无缝回退 Python / Go Worker（同步调优兜底编码规格为 `640px q=74` / `1600px q=78`）。

- **2026-12-31 · Go 边缘网关与独立图片 Worker 阶段 1～5 全部完成（`trans-golang` 分支）**：
  - 新增零 CGO 单模块 `go-edge/`，编译产出两个独立静态二进制（均直接复用 `/etc/furry-zjut/api.env`，服务器零运行期依赖）：
    - **阶段 1（`zl-edge`）**：100% 协议兼容实现 `GET /api/v1/captcha/challenge`、`POST /api/v1/captcha/verify`（纯 Go 滑块拼图渲染 + 共享 Redis 键，与 Python 登录/注册/OTP 互通）、`GET /api/v1/app/release`（`mtime+size` 内存热缓存，原文零改动保 `ML-DSA-65` 验签）及 `/healthz`、`/readyz`。
    - **阶段 2（`zl-edge`）**：实现 `GET /api/v1/profile/media/{image_id}/{variant}` 私有相册 **32 KiB 零缓冲流式代理**（HKDF-SHA512 `jwt:profile_media` 双轨验签 + PostgreSQL 单次 JOIN 权限与公开布局白名单核对 + 纯 Go 腾讯云 COS V5 签名直连流式透传 + 512B 魔数嗅探），替代 Python 整包读入内存模式。
    - **阶段 3（`zl-edge`）**：实现 `GET/PUT/DELETE /api/v1/educlient/preselection/selection/{term}` 选课实时同步长轮询网关，以**单条共享 Redis `PSUBSCRIBE course-selection:*` 连接 + 内存广播扇出**替代每连接 1 条 Redis 连接，支持双向 `AES-256-GCM + AAD` 密文互通、PG 行锁串行与按用户限流/并发保护（单用户 8 / 总计 2000）。
    - **阶段 4（`zl-image-worker`）**：独立图片处理后台 Worker，直接消费 PostgreSQL `image_processing_jobs` 租约队列（`FOR UPDATE SKIP LOCKED` + 30s 心跳续租 + 指数退避重试），解码前校验 `IMAGE_MAX_PIXELS` 防解压炸弹，使用纯 Go `gen2brain/webp`（WASM `libwebp`）生成有损 WebP 展示图/缩略图并 COS V5 签名上传，支持 `systemd` 独立限制 `Nice=10` / `CPUQuota=120%` / `MemoryMax=384M`、内置每 10 分钟常驻孤儿漏单轻量巡检（5 分钟保护期防并发竞态）及 `-reconcile` 手动对账补齐模式。
    - **阶段 5（`zl-edge`）**：实现选课中心 `GET /api/v1/educlient/preselection/catalog/{term}`（按 `(term, revision)` 零拷贝原始 JSON + 预压缩 gzip 内存缓存与 singleflight 防击穿）与 `/notices`（轮次窗口实时计算），并承接全站首屏高频公开只读接口（`/site/{public-config,footer,legal}`、`/club/{intro,stats}`、`/announcements/published`、`/pages/{slug}`、`/images/`、`/images/{id}` 与 `/ready`），Nginx 模板按请求方法分流（仅 `GET/HEAD/OPTIONS` 走 `8081`，写入与后台操作仍走 Python `8000`）。
  - 补充 `deploy/systemd/furry-zjut-edge.service`、`deploy/systemd/furry-zjut-image-worker.service` 与 `deploy/nginx/api.example.com.conf` 灰度切流/回滚模板，通过全部 9 个 Go 测试包、跨语言 HKDF/JWT/AEAD/COS V5（GET & PUT）/轮次解析/公开接口响应一致性与本机 PostgreSQL/Redis 实测，以及 `linux/amd64` 静态交叉编译验证。

- **2026-12-30：Android App 升级至 `v1.0.3`（`versionCode 4`）— 原生选课中心、教务会话与最新主线能力合入**：
  - 集成主线全部最新改动：Android 原生选课中心（`SchoolEnrollmentPlugin`）、独立 `:school` 教务会话管理（`SchoolSessionPlugin`）、原生培养计划执行预览导入（`SchoolAcademicPlugin`）、跨设备已选快照实时同步、兽频道 VDS 完整登录与外链图片上传支持，以及 `tar`/`minimatch` 依赖安全修复。
  - 完成 Hybrid PQC（ECDSA P-384 v2+v3 + `ML-DSA-65` + `SHA3-512`）正式签名构建与离线发布清单签发，将成品置入 `frontend/public/downloads/ZL-FUR-v1.0.3.apk`（移除旧版 `v1.0.2`），并实测验证 `--mode app` 自动排除套娃 APK、Web 模式保留供 EdgeOne Pages CDN 分发。

- **2026-12-29 · 选课中心与教务联动（功能分支）**
  - 课表、选课和学业共用导航。预选可叠加同学期课表、检查时间冲突，并按培养计划推荐课程。
  - 电脑教务助手 0.11.1 和 Android 9 以上支持分类查课、展开教学班、查看已选和逐班确认。第一轮允许超额时仍能申请，待筛选与最终结果分开显示。
  - 通知接口补充轮次和开放时间。本人授权后可按账号和学期同步完整选课记录，包含版本冲突、删除保护及按用户维度的读写与并发长轮询轻量限流。部署后端前执行迁移 `f4b2d6c89031`，详见 [API 说明](API.md)。
  - 安卓交互式选课按连续空闲 12 分钟计时。校方登录与凭据留在设备上。扩展与 App 共用菜单和选课解析器。

- **2026-12-27：公开图库与个人私有相册支持外部 HTTPS URL 添加照片**：
  - 后端新增 `POST /api/v1/images/from-url`（摄影师+）与 `POST /api/v1/profile/me/images/from-url`（已登录成员），使用 `StoredObject(provider="external")` 直接引用外部公网 HTTPS 链接（零数据库迁移、不占 COS 空间）；严格校验仅允许公网 HTTPS，拦截 `http:`/`javascript:`/`data:`、内网/保留 IP、内嵌凭据、控制字符及 `.svg`/`.html`/`.js` 等高风险扩展名；下载、预览、个人主页布局引用与删除均完整兼容外链对象且删除时自动跳过 COS 请求。
  - 前端 `UploadImageDialog.vue` 与 `UploadPrivateDialog.vue` 新增「本地上传 / 外部 URL」双模式切换与实时无 Referrer 预览。

- **2026-12-27：兽频道 VDS 账户全链路登录/注册/绑定体系、桌面端小窗口授权与 PixelSnow WebGL2 性能优化**：
  - **VDS 完整登录、匹配绑定与 4 步辅助注册**：接入 `openid profile email phone` 权限，新增迁移 `8f2c1a9d4e71` 在 `users` 表保存 VDS 原始资料与展示偏好（`vds_uid` / `vds_nickname` / `vds_username` / `vds_avatar_url` / `use_vds_nickname` / `use_vds_avatar`）；`GET /auth/oauth/vds/callback` 支持已绑定直接登录、基于已验证联系方式匹配本站账号（经后端密码验证绑定，连错 5 次作废）、多账号冲突拦截，以及 `POST /auth/oauth/vds/register` 4 步辅助注册向导（独立选择昵称/头像、补全验证联系方式、填写账号密码与协议、最终确认提交）；个人资料编辑弹窗（`EditProfileDialog.vue`）新增「使用 VDS 头像」开关且关闭时不删除原始 `vds_avatar_url`。
  - **注册页 VDS 快捷注册推荐与协议前置确认**：在 `Register.vue` 第 1 步新增「推荐使用 兽频道 VDS账户快捷注册」卡片（清晰标注自动带入昵称头像、免重复验证码、普通成员即刻激活且摄影师仍需人工审核），并在 `VdsLoginButton.vue` 增加 `requireConsent` 前置《用户协议》/《隐私政策》确认弹窗。
  - **桌面端 VDS 居中浏览器小窗口授权**：新增 `frontend/src/utils/oauthPopup.ts`，在桌面端登录、注册与账号绑定时拉起 `520×680` 居中独立小窗口，回调页通过同源 `BroadcastChannel` + `postMessage` 双通道回传 `/oauth/vds?...` 并自动关闭小窗（校验同源、`https:`/`http:` 与 `/oauth/{provider}` 路径白名单；移动端、原生 App 或弹窗被拦截时无缝降级原流程）。
  - **PixelSnow 全局雪花性能优化**：修复 `PixelSnow.vue` 着色器 `ive2` → `ivec2` 拼写错误恢复 WebGL2 GPU 实例化渲染（此前静默退化为 CPU 2D 上万次 `fillRect`）；改用 `gl.bufferSubData` 复用显存、默认 1x 像素倍率、缓存容器坐标消除 `pointermove` 同步回流、包围盒与距离平方裁剪鼠标交互、预计算积雪地形与分级权重表，并为 Canvas2D 兜底增加离屏 Sprite 缓存。

- **2026-12-27：Android App 升级至 `v1.0.2`（`versionCode 3`）— 新功能合入与全站资源本地缓存深化**：
  - 完整整合主线最新功能：Android 原生教务课表 PDF 导入（`:timetable` 隔离进程 + `ScheduleImportPlugin`）、选课通知与预排、超星课表入口、`PixelSnow` 雪花特效与 `axios 1.23.0` 安全升级。
  - 深化 App 端本地缓存减少在线获取：`useSiteConfig.ts` 冷启动 0ms 同步回填上次本地缓存的公开站点配置（含雪花与课表开关）；App 模式下对低频公开元数据（`/site/public-config`、`/site/footer`、`/site/legal`、`/club/intro`、`/club/stats`、`/profile/members`）启用 5 分钟本地新鲜直出并在写操作后自动失效；`CosImageCache.java` 扩展覆盖 `cos.ap-zl.furzl.cn` 与 `www.furzl.cn` 公开静态图片并禁用跨站重定向；`offlineWarmup.ts` 补齐站点配置/页脚/成员墙/群组预热及非省流量模式下至多 24 张公开缩略图与头像后台落盘预缓存（严格排除选课预排与私有图片）。

- **2026-12-26 · 预选清单核对教务**
  - 电脑端教务助手 0.6.0 在本人点击后按课号串行查询。预选清单显示已选、已满、可选、待核对、学校余量及字段变更提示，可随时停止。正式选课保留原有逐班确认。
  - 更新网站与扩展包即可使用本轮新增功能。未增加扩展权限、HTTP 接口或数据库迁移，详见[本机消息约定](API.md#培养计划预览与选课)。学校开放期页面仍待现场验证。

- **2026-12-26 · 执行计划预览自动导入**
  - 教务助手 0.5.2 按年级和专业匹配唯一的执行计划，核对预览编号后自动读取同源 PDF。保留原来的附件和学业明细路径。
  - 网站可直接解析学校无框文字版 PDF，处理跨页课程、换行课程名、学年学期与多方向重复课号。原有表格响应保持兼容，详见[培养计划接口](API.md#培养计划预览与选课)。需同时更新后端和扩展。

- **2026-12-26 · 选课通知、课程试排与跨设备核对**
  - 预选可读取当前账号在本机的培养计划核查结果，按已修状态、必修进度和选修缺口匹配本学期教学班。支持切换校区与计划学期，最多推荐 3 门互不冲突的课。加入草稿后重新计算，不自动保存或向学校提交。
  - 新增服务器独立 WebVPN 采集进程，管理员本人授权后定时检查教务平台，不导出个人登录。已在获授权的浏览器读取本期通知并下载 ZIP，使用原包在隔离环境回放解析和目录读写。服务器部署与持续登录仍需单独验收。
  - 支持附件中“课表信息表”的命名、教学地点、教师名称与表列容量，排除明确不可选的行。一天内不连续的节次分段处理，未排课教学班保留待核对。
  - 教务助手检查校方公开通知，自动定位附件链接、读取 ZIP 中的课程信息表或独立 XLS/XLSX，支持管理员补录预览、按周排课、冲突提示、跨设备保存和逐门带入现有选课工具。学校限制访问时显示检查结果，后续轮次可沿用此前目录。
  - [新增 7 个接口操作](API.md#选课通知与预排)。迁移 `3d41f907a621` 在原有表之外新增目录、同步状态和加密预选。上线前更新依赖和迁移，实际数据可用性取决于教务处公开访问范围及附件格式。

- **2026-12-15 · 课表导入接口与验收文档**
  - [接口文档](API.md#六课表-schedule) 补齐建表请求头、重试冲突、前端请求选项和 [Android 本机交接](API.md#android-教务导入)。对照 OpenAPI，后端仍为 149 个路径、174 个操作，只有 `POST /schedule/manual` 增加可选请求头，现有请求体和响应模型不变。
  - [开发检查清单](../AGENTS.md#课表导入专项检查) 与 [Android 调试手册](../PAYLOAD.md#教务导入回归) 补充共享解析器、模拟数据验证和真实教务验收范围。

- **2026-12-14 · 课表导入改进（开发分支，尚未上线）**
  - 在个人课表中点读取，可确认调用当前页的“输出 PDF”，直接送到小站既有 PDF 预览接口。只读页面时兼容折行表头、星期分组、合并行和节次周次组合。对缺失字段、加载中和多表冲突分别提示。自动导出使用合成页面验收，尚待核实学校真实导出方式。
  - PDF 解析兼容折行星期、全角括号和“上课地点”。同格多课、教师、备注与地点按字段分隔。无效节次或周次会提示，教务自动导出在发生解析警告时停止，避免部分导入。
  - Android 9 及以上支持浙江理工大学独立教务窗口，按网络选择 WebVPN 或校内直连。优先使用学校统一认证，若进入教务独立登录页，可手动选择统一认证继续。本人在校方页面完成登录和查询，点读取后回到小站核对。无法读取时仍可用文件或电脑扩展。
  - 修正分段单双周、跨周换教室、编辑其他课程时丢失原始行和保存后首次重启选表问题。预览支持编辑、补周次、删除和确认重叠，保存始终新建私有课表。扩展更新至 0.5.1。
  - CSV 不再静默截短超出范围的节次或周次。错误节次和多余列会提示行号，周次不完整时需在预览中核对。
  - 建表支持可选 `Idempotency-Key`，并发完成同一上传对象只写入一次。回执中断时先在线核对，阻止跨账号重试。先发布后端，再更新网页、扩展和 App，无数据库迁移。旧数据不会自动改写。

- **2026-12-14：iOS Safari 与主屏 PWA 防双击放大与沉浸式适配**：
  - `index.html` 补齐 iOS 专属 `apple-mobile-web-app-capable`、`apple-mobile-web-app-status-bar-style`、`apple-mobile-web-app-title` 与 `format-detection: telephone=no`，保持非 iOS 浏览器默认 viewport 无障碍缩放不受影响。
  - `main.css` 通过 `@supports (-webkit-touch-callout: none)` 仅针对 iOS 启用 `touch-action: manipulation` 禁用双击缩放与 300ms 点击延迟，并将 `.is-native-app` 的防回弹/防长按选中规则扩展到 `.is-ios-pwa`。
  - `native.ts` 兼容 `navigator.standalone` 识别 iOS 主屏 PWA 并新增 `initIosZoomGuards()`（仅在 iOS 主屏模式下收紧 `viewport` 缩放并拦截 `gesturestart` / `gesturechange` 与非交互区快速双击兜底，放行按钮连点与快速滑动）。

- **2026-12-14：Android App 升级至 `v1.0.1`（`versionCode 2`）— 纯本地字体、GB2312 常用汉字全内置与 COS 图片磁盘缓存**：
  - **0ms 纯本地字体**：`frontend/public/fonts/loader.js` 在 App（`app.furzl.cn`）或离线环境下直接加载 APK 内置字体，彻底取消对 Google Fonts 的 3 秒等待与外网流量开销。
  - **内置常用汉字字库与手账楷体扩充**：将 `HarmonyOS_Sans_SC_{Regular,Bold}.woff2` 由 1,258 字扩充至 **4,549 字形**（完整覆盖 GB2312 一级 3,755 常用简体汉字），并内置开源手账楷体 **霞鹜文楷 `LXGWWenKai_Regular.woff2`（3,920 字形）** 接入 `--font-hand`，安卓拍立得图注与手账批注零流量呈现温润楷体。
  - **公开 COS 图片原生磁盘缓存与一键清除缓存**：新增 `CosImageCache.java`（80 MB LRU 磁盘缓存，离线 ~1ms 直出，绝不缓存 `api.furzl.cn` 私有图）与 `AppCachePlugin.java`，并在 App 侧栏「个人与账号」新增 **「清除缓存」** 入口（显示当前体积、清理图片与离线数据且不退出登录）。
  - **后台静默预热与断网日程离线队列**：新增 `offlineWarmup.ts`（登录后后台自动静默预热课表/日程/公告/活动/图库首屏）与 `offlineQueue.ts`（断网可新增/编辑/删除个人日程并标记「待联网同步」，恢复网络自动静默回放提交）。
  - **发版与清单升级**：`app/build.gradle` 升至 `versionCode 2` / `versionName "1.0.1"`，`build-release.ps1` 支持独立控制 `MinSupportedVersionCode`（默认 `1`，对 `1.0.0` 提供平滑可选升级提示）。

- **2026-12-14：全站离线优先缓存与在线/离线无缝切换（飞行模式冷启动可用课表）**：
  - 新增 `utils/offlineCache.ts` 统一缓存全站安全只读 GET 接口（按公共与用户域隔离，登出/真 401 即清理），并双写持久化非敏感用户档案快照；`api/client.ts` 区分「真实 401 未授权」与「纯断网」，断网绝不误踢本地登录态，离线直出本机缓存零超时卡顿。
  - 升级 `api/bootstrap.ts` 与 `stores/auth.ts`：飞行模式或断网冷启动时 0ms 恢复离线只读态，联网或切回前台时静默调用 `resumeOnlineSession()` 换取真实 JWT 并广播 `furzl-online-resumed` 原地无感刷新各页面数据（不重载页面、不丢失滚动与周次状态）。
  - 扩展 `utils/offlineSchedule.ts` 与 `views/Schedule.vue`：同步缓存课表、个人日程与约定（Stale-While-Revalidate 秒开），确保彻底断网下课表与日程均可完整正常查看。
  - 优化 `Profile.vue` 与 `AccountSettings.vue` 移动端模块比例：个人卡片改为横向头像信息 + 单行 3 列操作胶囊，收紧自由拼贴与私有相册卡片留白，首屏结构更紧凑。

- **2026-12-14：拆分独立「账号设置」页面（`/account/settings`）并分离网页端与 App 端导航形态**：
  - 将原 `Profile.vue` 中的「账号绑定（QQ / VDS）」与「通行密钥（Passkeys）」迁移至独立页面 `AccountSettings.vue`（`/account/settings`），并在顶部账号下拉菜单与移动端抽屉导航新增「账号设置」入口；第三方绑定回调默认跳转至 `/account/settings`。
  - 通过 `isAppMode()` 清晰区分网页端与 App/PWA 端：底部 5-Tab 玻璃底栏（`AppTabBar`）、内容区轻弹性回弹与紧凑双列抽屉仅在原生 App / PWA 启用；普通手机/桌面网页恢复原版完整宽度单列毛玻璃抽屉及对称留白登录/注册页。

- **2026-12-14：Android App 刷新令牌升级 Android Keystore 硬件级 `AES-256-GCM + AAD` 加密存储，并加固线上 Redis 强制认证**：
  - 新增原生插件 `SecureStoragePlugin.java`（优先 StrongBox、自动降级 TEE，12 字节随机 IV + 键名绑定 AAD + 键名 SHA-256 哈希化，零外部依赖），替换原先 `@capacitor/preferences` 明文落盘。
  - 更新 `native.ts` 与 `token.ts`：强制走硬件加密读写且不回退明文，首次读取自动将存量明文 `refresh_token` 迁入加密库并清除旧明文；在 MuMu Android 15 实测验证密文落盘与开机重启持久会话。
  - 线上 `furzl` Redis 8.8.4 启用 48 位高熵随机 `requirepass`（保留 `127.0.0.1` 监听与 `600` 权限）并同步更新 `/etc/furry-zjut/api.env`，实测未认证拒绝（`NOAUTH`）且 `/api/v1/ready` 正常。
  - 教务成绩快照 `edu_grade_snapshots.grades` 升级独立 HKDF 域（`aead:edu_grades:v1`）`AES-256-GCM + AAD(user_id, school_binding)` JSONB 密文信封静态加密（零 DDL 锁表、双轨兼容读取），新增 `services/edu_grades.py` 与幂等存量加密脚本 `scripts/encrypt_edu_grades.py`；`users.email` / `phone_e164` 保持原样未改动。

- **2026-12-14：Android App 与 PWA 展示名统一更名为「啫喱小站」**：
  - 将 `capacitor.config.ts`、`strings.xml`、`site.webmanifest`（`short_name`）以及 App 内退出提示、更新弹窗、OAuth 唤回文案、完整性告警与默认 Passkey 设备名统一更新为 `啫喱小站`（包名保持 `cn.furzl.app` 兼容覆盖升级）。

- **2026-12-14：`age v1.4.0` 后量子加密定时备份（`MLKEM768-X25519`）与审计日志 `SHA3-256` 防篡改哈希链**：
  - **后量子冷备份**：线上安装 `age v1.4.0`，离线生成 `MLKEM768-X25519` 密钥对（私钥仅离线保管，服务器仅部署公开接收者 `age1pq1...`），升级 `deploy/scripts/backup-furry-zjut.sh` 支持公钥文件与 14 天自动清理，配置 `furry-zjut-backup.timer` 每日凌晨自动备份并实测通过离线解密与 `PGDMP` 校验（单份约 96 KB）。
  - **审计日志 `SHA3-256` 哈希链**：新增迁移 `e9c3b7a14f52`、`app/services/audit_chain.py`（PostgreSQL 事务级咨询锁串行封签）、`GET /api/v1/admin/audit/verify` 验链端点（OpenAPI 达 149 路径 / 174 端点）、幂等回填脚本 `scripts/backfill_audit_chain.py` 与管理后台 `AdminAudit.vue` 一键校验状态贴纸；后端 196 passed 并无缝发布至线上完成存量回填验链。

- **2026-12-14：传输层 TLS 1.3 后量子密钥交换（`X25519MLKEM768`）与源站 Nginx 安全加固**：
  - 线上 `api.furzl.cn`（Nginx 1.30.6 + OpenSSL 3.5.4）移除已淘汰的 `TLSv1.1`、弱加密套件（`3DES`/非 PFS `RSA`）与存在 API 重放风险的 `ssl_early_data`，关闭 `ssl_session_tickets` 强化前向保密。
  - 配置 `ssl_ecdh_curve X25519MLKEM768:SecP256r1MLKEM768:X25519:prime256v1:secp384r1` 启用 NIST FIPS 203 混合后量子密钥交换；补齐 `HSTS ... always` 与 `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`，并同步更新仓库模板 `deploy/nginx/api.example.com.conf` 与 `docs/SECURITY.md`。

- **2026-12-14：第二批密码学升级——WebAuthn Passkeys（Web + Android 原生 Credential Manager）与可选管理员 MFA**：
  - **后端 Passkeys 服务与端点**：引入 `webauthn>=2.5`，新增 `user_passkeys` 与 `user_recovery_codes`（迁移 `d4f8c2a19e30`），上线 `/api/v1/auth/passkeys/*` 11 个端点（OpenAPI 达 148 路径 / 173 端点）；支持 `RP_ID=furzl.cn`（本地兼容 `localhost`）及 Android 原生 `android:apk-key-hash:...` Origin 校验；Access Token 附带 `amr` 认证方式声明。默认 `ADMIN_REQUIRE_MFA=false` **不强制任何人绑定**，管理员首次绑定自动签发 8 个一次性应急恢复码。
  - **前端统一适配与手账 UI**：新增 `api/passkeys.ts`、`utils/passkey.ts`（自动分流 Web `navigator.credentials` 与 Android 原生 `PasskeyPlugin`）、个人空间 `PasskeyManagerCard.vue` 设备管理/恢复码弹窗，以及 `Login.vue` 一键免密登录按钮与可选 MFA 二次验证视图。
  - **Android 14/15 原生桥接与跨端信任**：新增 `PasskeyPlugin.java`（直调系统原生 `android.credentials.CredentialManager`，零 GMS 强依赖、无提供商设备优雅降级）与 `frontend/public/.well-known/assetlinks.json`；同步优化 `PqcIntegrityTool.java` 排除 AAPT2 隐藏目录。后端 195 passed 并无缝上线，2.06 MB 正式签名 Release APK 已在 MuMu 覆盖升级实测通过（Hybrid PQC 校验 97ms）。

- **2026-12-14：后端第一批前沿密码学加固（HKDF-SHA512 域分离 + AES-256-GCM/AAD + 盲索引 + Argon2id 自动重哈希）**：
  - 升级 `backend/app/core/security.py`：引入基于 `HKDF-SHA512` 的多域子密钥派生（隔离 Access JWT、私有相册媒体票据 JWT、Refresh Token HMAC、OTP 验证码、OTP 目标盲索引与 OAuth AEAD 密钥）。
  - 为 `UserThirdParty.access_token` / `refresh_token` 落地字段级 **`AES-256-GCM` + AAD（绑定 `user_id + provider + field`）** 加密落库（前缀 `enc:v1:`），新增 PostgreSQL 零锁扩列迁移 `c7a1e9b42d18_widen_third_party_tokens_to_text.py` 与幂等存量加密脚本 `scripts/encrypt_third_party_tokens.py`。
  - 全链路采用“新轨写入 + 双轨平滑校验”确保在线用户零掉线、私有相册零裂图、在途 OTP 零中断，并在密码登录与凭据绑定成功时自动执行 `Argon2id` 透明重哈希升级；新增 `tests/test_crypto_hardening.py`（全套单测 191 passed），已无缝发布至线上并完成存量加密迁移。

- **2026-12-14：`ZL-FUR` Capacitor Android 客户端、移动端交互精修与 Hybrid PQC 完整性体系（`appui`）**：
  - **Capacitor 9 Android 工程与原生壳**：搭建 `frontend/android/`（包名 `cn.furzl.app`、应用名 `ZL-FUR`、`https://app.furzl.cn` 虚拟源、Android 15+ Predictive Back、浅色状态栏、双击返回退出提示、课表离线快照 `offlineSchedule.ts` 与 `EduClient` 桌面扩展提示）。
  - **移动端与 App 原生体验精修**：新增固定底部 5-Tab 玻璃手账底栏（`AppTabBar.vue`）、仅作用于 `<main>` 的轻弹性回弹手势（`useContentBounce.ts` + 原生关闭 WebView 边缘拉伸）、紧凑双列竖屏侧栏与退出置底、通知面板视口防溢出；重做居中固定视口登录页与 4 步分步注册向导（含 `GET /api/v1/auth/check-username` 实时查重），并收紧 App 端卡片与输入框比例。
  - **原生持久登录与 OAuth 应用内授权回跳**：后端隔离开放 `NATIVE_APP_ORIGINS` + `X-Auth-Transport: body` 刷新令牌通道（`/auth/login`、`/auth/refresh`、`/auth/oauth/{provider}/callback`、`/auth/oauth/{provider}/bind`），前端持久化至 `@capacitor/preferences`；VDS / QQ 登录与绑定切至 `@capacitor/browser`（Chrome Custom Tabs），由后端自动附加 `app_` state 前缀并经 `main`（`4a3d6a8`）线上 `OAuthCallback.vue` 自动唤回 `furzl://`。
  - **前沿 Hybrid PQC 完整性保护与官方源校验**：采用 **ECDSA P-384（v2+v3 签名）+ NIST FIPS 204 `ML-DSA-65` + `SHA3-512`** 混合完整性方案（`AppIntegrityGuard.java` + `AppIntegrityPlugin.java` + `PqcIntegrityTool.java` + `build-release.ps1`），启动 78ms 内全量校验证书双指纹、后量子签名与 66 个前端资源哈希；配置 `network_security_config.xml`（禁明文、仅信系统根证书、启用 Certificate Transparency）与 R8 混淆压缩（Release APK 仅 `2.05 MB`）；新增后端 `GET /api/v1/app/release`（离线 ML-DSA-65 签名清单，服务端零私钥）与 `AppUpdateDialog.vue` 验签更新弹窗（OpenAPI 达 138 路径 / 162 端点；后端单测通过并已无缝发布至线上）。

- **2026-12-13：全站 `motion-v2` UI 彻底收尾、弹窗统一、爪子指针与代码异味清理（`feat/motion-v2-ui`）**：
  - 实现桌面端零延迟自定义爪子指针（隐藏系统原生指针，在文本输入、画布、拖拽、iframe 及离开窗口时自动恢复原生指针）。
  - 完成全站 26 个页面视图、`AdminLayout.vue`、移动端毛玻璃手账侧栏、消息通知/账号面板、`DynamicPage.vue`、`ProfileEditor` 及课表/教务/管理端所有子组件的新规范对齐；补齐全局 `.link-sticker` 公共类，修复首页 `390px` 移动端横向溢出，将右侧滚爪 `.scroll-paw` 显示断点提高至 `1340px` 避免压边。
  - 全站弹窗遮罩（`AppDialog`、`ImageLightbox`、`SliderCaptcha`、上传/裁剪/素材选择/课表编辑/用户详情等）统一为 `24px` 模糊 `.dialog-overlay` + `2px` 墨绿描边，`RoleSelect` 下拉框对齐毛玻璃手账风格；同步将后端主页默认主题 `DEFAULT_THEME` 与 `site.webmanifest` 主题色由旧紫粉切换为薄荷暖橙（`#2F7D63 / #E5A45C`）。
  - 重新子集化本地 `HarmonyOS Sans SC`（780 → 1,258 字形，覆盖全站前后端文案并补齐 `?v=20261213` 缓存版本），修正 `Noto Sans SC` 优先字体栈顺序。
  - 清理后端 18 项 Ruff 规则告警（`F401/F841/UP035/UP037`）并将 `club.py` Redis 缓存降级静默异常补充 `logger.debug` 日志；全量验证通过（`vue-tsc` + `vite build`，后端 `pytest` 全部通过，桌面与 390px 移动端浏览器复测通过）。

- **2026-12-13：迁移 `motion-v2` 纸感手账视觉系统与文档整理（`feat/motion-v2-ui`）**：
  - 将 `design/motion-v2` 视觉系统（纸感手账 × 薄荷暖橙配色、圆体/楷体字栈、24px 模糊顶栏、贴纸卡片、胶囊按钮、拍立得与微动效 `useMotion.ts`）正式迁入 `frontend/src/`，并新增 `GET /api/v1/club/stats` 端点（OpenAPI 达到 136 个路径 / 160 个方法端点）。
  - 清理过期部署文档（`DEPLOYMENT.md`、`BT-DEPLOYMENT.md`）及未使用的 `PlaceholderView.vue`，拆分更新记录至 `docs/UPDATE.md`，重定位 `README.md` 与 `AGENTS.md`。

- **2026-12-05：教务助手扩展**：新增成绩快照、培养计划预览和扩展选课。真实 Edge 验证了原有学校会话、成绩快照读写、培养计划明细和选课未开放状态。校方实测记录无 PDF 附件，附件传输和开放期选课已在模拟学校页面验收。

- **2026-12-05：课表导入修复**：ICS 导入统一按北京时间处理时区及重复事件，合并教务导出的同课多条记录。TXT、PDF、HTML 和 CSV 的周次解析分别处理每个区间的单双周。前端汇总旧课表里的重复课程卡。

- **2026-12-03：安全与并发回归加固**：修复 `event.py` 报名幂等键未按活动与用户隔离、`auth.py` `refresh_tokens()` 漏检 `is_active` 及 `reset_password()` 非原子提交、`third_party_auth.py` 缺少 `uid` 及凭据绑定缺少 5 次失败锁定、`schedule_appointment.py` 加锁排序，并清理 `Schedule.vue` 双生命周期、定时器与标准化漏口（新增对应回归测试，后端 `180 passed`）。

- **2026-12-02：个人主页降级与交互修复**：修复头像裁剪弹窗 `128×128` 预览、滑块验证码加载指示居中、`ChangePassword` 样式统一、已登录访问 `/login` `/register` 自动跳转 `/profile`；新增 `GET /api/v1/profile/by-username/{username}` 支持未公开主页正常展示头像与昵称，自己卡片直达个人空间，他人主页增加返回按钮。

- **2026-12-01：QQ 登录按钮规范整改 + VDS Account OAuth 2.0 接入**：采用 QQ 互联官方透明企鹅图标与胶囊按钮重构登录入口，收敛到仅在登录页（`/login`）与个人空间（`/profile`）展示。新增 VDS Account（PKCE `S256`）第三方登录、绑定与回调路由 `/oauth/vds`，后台「网站设置 → 第三方登录」新增 `vds_enabled` 开关；同步更新《用户协议》与《隐私政策》（`2026-12-01`）。

- **2026-12-01：ICS 导入修复、密码修改与后台统一**：带时区的 DTSTART/DTEND 统一换算到北京时间，合并重复课程卡片；新增登录后修改密码并撤销全部刷新会话；统一后台角色选择菜单、统计卡片与复选框样式。

### 2026-11

- **2026-11-30：生产切换兼容准备**：增加旧版会话插入所需数据库默认值、默认关闭的限时旧 Access Token 兼容、新版图片 Worker 开关和切换后的幂等补偿工具。
- **2026-11-29：我的日程头像与课表定位**：日程卡统一青色，已确认约定显示参与人公开头像；整卡可点击跳到目标周网格；新增 HTML/CSV 课表导入（`POST /schedule/text-preview`）。
- **2026-11-26：运行保障与课表运营**：新增 PostgreSQL/Redis 就绪检查、可恢复的持久图片处理任务及管理员重试入口、加密备份与隔离恢复脚本；新增课表运营页与 4 个运营开关及审计。
- **2026-11-25：课表群组 / 固定约定 / 对比页重设计**：新增 `schedule_groups`、`schedule_group_members` 表与群组逐人对比；周网格支持表头日期、列框选、拖动选连续空闲时段、合并课程块与虚拟邀请卡片、顶部消息铃铛。
- **2026-11-24：课表时段边界可调 & PDF 课表导入**：作息支持上午/中午/下午/晚上边界调整；新增 `POST /schedule/pdf-preview` 解析文字层 PDF 课表。
- **2026-11-23：课表架 & 网格内加节/拖动课程**：课表列表升级为可命名、存档、拖动排序的课表架；周网格支持底部加节与鼠标/触控笔拖动调整课程时间。
- **2026-11-20：课表可变节数 & 教务课表浏览器扩展**：支持 1–24 节可变作息；新增 Edge / Chrome Manifest V3 教务课表扩展。
- **2026-11-19：QQ 第三方登录、7 天 Cookie 会话、法律页面与代理域回归**：新增 `user_third_parties` 表与 QQ 授权码登录/绑定；Refresh Token 改由 7 天 HttpOnly Cookie 承载；新增 `/legal/*` 四个法律页面；图片展示/下载统一走 `PUBLIC_ASSET_BASE_URL` 代理域，COS 原生预签名仅用于上传。
- **2026-11-18：安全加固 & 可编辑课表**：修复注册角色注入、越权改角色与未公开图片 IDOR；新增空白课表、手工编辑课程与个人日程。
- **2026-11-16：人机验证 & 阿里云短信**：新增滑块拼图验证与阿里云短信服务接入。
- **2026-11-15：个人主页后端补齐、注册配置与头像上传**：补齐布局发布/丢弃/主题/素材清单与匿名访客主页接口；新增后台注册开关、飞书企业邮箱 SMTP 通知、密码强度与 OTP 冷却、浏览器端 128×128 头像裁剪上传。
- **2026-11-13：个人主页客制化初版**：新增 `/profile/me/edit` 编辑器（8 种模块、12 栅格、sandbox iframe）及开发 mock。

---

## 历史对照：2026-11-19 架构切换总览

| 类别 | 新增 | 修改/替换 | 删除或废弃 |
|---|---|---|---|
| 认证 | 7 天 HttpOnly Refresh Cookie；跨标签页会话恢复；协议同意字段与落库记录 | Access Token 仍为 15 分钟内存令牌；刷新令牌有效期由 14 天改 7 天 | 前端不再把 Refresh Token 写入 `sessionStorage` |
| 第三方登录 | QQ / VDS Provider、OAuth 端点、绑定表、登录/绑定页面、后台开关 | 登录页与个人空间提供第三方入口 | — |
| 图片 | 代理域统一承载公开图、私有缩略图和下载 | `presign_download → public_url` | 展示/下载不再返回 COS 原生预签名 URL |
| 页面 | `/oauth/qq`、`/oauth/vds`、`/legal/:slug` 四个法律页面 | 注册页协议勾选；个人主页绑定；后台设置新增第三方登录 Tab | — |
