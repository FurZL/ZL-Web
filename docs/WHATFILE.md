# WHATFILE.md — 项目文件用途索引

> 本文件登记 `furry-zjut/` 项目中**每一个文件**的用途，方便快速定位。
> 修改/新增文件时请同步更新本文件。

---

## 项目根目录

| 文件 | 用途 |
|---|---|
| `README.md` | 项目总览：核心功能、技术栈与部署边界、本地开发与生产部署指南 |
| `AGENTS.md` | AI 网页设计与工程规范（视觉令牌、组件/框规范、页面清单与文档地图） |
| `PAYLOAD.md` | Android App 编译、Hybrid PQC 签名、MuMu 验收与线上发布清单同步手册（面向 AI 与开发者） |
| `DESIGN-BRIEF.md` | 页面设计说明书（各页面布局、用户角色、导航规则、色彩语义、移动端要求） |
| `.env.example` | 环境变量模板（DATABASE_URL、REDIS_URL、COS_*、SMTP_*、OTP_*、认证 Cookie、QQ/VDS OAuth、`NATIVE_APP_ORIGINS`、`APP_RELEASE_*`、`WEBAUTHN_*`、`ADMIN_REQUIRE_MFA`、`COS_DEV_PREFIX`、`SECRET_KEY`、`PROFILE_LAYOUT_MAX_BLOCKS` 等占位值，不含真实密钥） |
| `.gitignore` | 项目根 Git 忽略规则（.env、__pycache__、node_modules、venv 等） |
| `LICENSE` | 开源许可协议文件 |
| `docker-compose.yml` | 本地开发用 PostgreSQL 16 + Redis 7 容器编排（生产不使用 Docker） |

---

## frontend/ — Vue 3 + TypeScript + Vite 前端

### 根配置文件

| 文件 | 用途 |
|---|---|
| `package.json` | npm 依赖声明与脚本（dev 真实 API、dev:mock 个人主页演示模式；build = vue-tsc 类型检查 + vite 打包 + 生成 sitemap/robots） |
| `package-lock.json` | npm 依赖版本锁定文件 |
| `vite.config.ts` | Vite 配置（strictPort: 5173、别名 @ → src/、`/api` 代理到 `127.0.0.1:8000`；`--mode app` 构建时自动排除 `dist/downloads/*.apk` 与 `ZL-FUR-ota-*.zip` 防套娃；显式 VITE_PROFILE_MOCK=1 时启用开发 mock） |
| `tsconfig.json` | TypeScript 编译选项（路径别名、严格模式） |
| `tailwind.config.js` | Tailwind CSS 配置（纸感手账 × 薄荷暖橙色板、圆角、字体与硬阴影） |
| `postcss.config.js` | PostCSS 配置（Tailwind CSS 集成） |
| `index.html` | SPA HTML 入口模板（挂载 #app；声明 favicon / apple-touch-icon / site.webmanifest） |
| `env.d.ts` | TypeScript 环境声明（Vite import.meta.env 类型 + *.vue 模块声明） |
| `.env.development` | 开发环境变量（VITE_API_BASE_URL → http://localhost:8000/api/v1） |
| `.env.production` | 生产环境变量（VITE_API_BASE_URL） |
| `.env.app` | 原生 App 构建环境变量（`VITE_API_BASE_URL=https://api.furzl.cn/api/v1`、`VITE_APP_MODE=1`） |
| `capacitor.config.ts` | Capacitor 9 原生工程配置（包名 `cn.furzl.app`、应用名 `啫喱小站`、`https://app.furzl.cn` 虚拟源与浅色状态栏配置） |
| `.gitignore` | 前端 Git 忽略规则（dist、node_modules 等；显式放行 `.env.app`） |
| `scripts/generate-sitemap.mjs` | 构建后生成 `dist/sitemap.xml` 与 `dist/robots.txt`；只收录首页、社团介绍、图片展示、活动和四个法律页面，排除登录、管理后台、个人主页等私密路由 |

### frontend/public/ — 静态资源（原样输出到 dist/）

| 文件 | 用途 |
|---|---|
| `favicon.ico` | 多尺寸站点图标（16/24/32/48/64，由蓝绿 M 形 logo 生成），浏览器标签页 |
| `favicon-32x32.png` | PNG 版 favicon（32×32），现代浏览器备用 |
| `favicon.png` | PNG 版 favicon 同尺寸副本（兼容部分旧引用） |
| `apple-touch-icon.png` | iOS 主屏图标（180×180） |
| `icon-192.png` | PWA / manifest 图标（192×192） |
| `icon-512.png` | PWA / manifest 图标（512×512） |
| `site.webmanifest` | Web App Manifest（图标、主题色 `#2F7D63`、纸白底 `#FAFBFA`、standalone 显示） |
| `logo-m.png` | M 形 logo 大图（512×512，顶栏/页脚等 UI 共用源图） |
| `logo-m-96.png` | M 形 logo 小图（96×96），顶栏与页脚品牌位实际引用 |
| `fonts/loader.js` | 字体加载器：App/离线 0ms 直载内置鸿蒙字体；网页端探测 Google Fonts（1.2s 超时）并在失败后 `localStorage` 记忆 7 天，回退 EdgeOne 强缓存的本地鸿蒙与霞鹜文楷字体 |
| `sw.js` | Web / iOS 主屏 PWA 轻量 Service Worker（白名单缓存外壳、Vite hash 资源、本地字体、图标与公开 COS 图上限 120 张；严禁拦截 `/api/`、`api.*`、`/downloads/`、`/private/`） |
| `fonts/fonts.css` | 本地字体 `@font-face` 声明（HarmonyOS Sans SC，子集化 woff2） |
| `fonts/HarmonyOS_Sans_SC_Regular.woff2` | 鸿蒙简体中文 Regular（子集化 295KB / 1,258 字形，覆盖项目前后端文案字符） |
| `fonts/HarmonyOS_Sans_SC_Bold.woff2` | 鸿蒙简体中文 Bold（子集化 292KB / 1,258 字形） |
| `oauth/qq-symbol.png` | QQ 互联官方透明扁平企鹅图标（250×300 RGBA，用于登录页与个人空间绑定按钮） |
| `.well-known/assetlinks.json` | Android Digital Asset Links 声明（绑定 `cn.furzl.app` 与正式 ECDSA P-384 签名指纹，用于网页与 App 共享 Passkeys 及 App Links） |

### dev/ — 开发演示

| 文件 | 用途 |
|---|---|
| `profileMock.ts` | 个人主页 mock：示例模块、图片和会话恢复；覆盖草稿/发布/丢弃/主题/素材/访客页契约，仅在显式开启的 Vite 开发模式生效，数据不持久化 |

### src/ — 源代码

#### src/ 入口与全局

| 文件 | 用途 |
|---|---|
| `main.ts` | Vue 应用入口（创建 app、安装 Pinia / Router、导入全局样式） |
| `App.vue` | 根组件（`AppHeader` + 弹性 `<main>` + `AppFooter` + `AppTabBar` + `AppDialog` + `AppUpdateDialog`，初始化原生壳 `initNativeShell` 与 `bootstrapAuth`） |
| `assets/main.css` | 全局样式（Tailwind 导入、CSS 变量、统一复选框及其焦点/禁用/高对比度状态、glass-card、按钮、输入框等基础类） |

#### src/api/ — API 请求层

| 文件 | 用途 |
|---|---|
| `client.ts` | Axios 请求封装（Bearer、Cookie、原生受限端点的 `X-Auth-Transport: body`、GET 离线缓存、401 刷新、响应解包与 422 中文化）。校验课表请求账号，支持 `networkOnly`、`verifyCommit` 与 `CommitUnknownError` |
| `token.ts` | Token 管理（access_token 仅存内存；Web 端 refresh_token 由后端 HttpOnly Cookie 承载，原生 App 通过 Android Keystore `AES-256-GCM + AAD` 加密持久化并自动迁移清理旧明文） |
| `bootstrap.ts` | 登录态初始化与离线无缝回连（`bootstrapAuth` 共享 Promise 支持飞行模式 0ms 离线恢复，`resumeOnlineSession` 联网后静默换取真实 JWT 并广播页面刷新） |
| `oauth.ts` | QQ / VDS 登录与绑定（含通用 `startOauthLogin`/`startOauthBind`/`exchangeOauthCallback`/`bindOauthWithAccount` 与 Provider 快捷封装）、本人第三方绑定查询/解绑 API 封装 |
| `passkeys.ts` | WebAuthn / Passkeys API 封装（绑定、列举、重命名、移除、免密登录、恢复码重置与可选管理员 MFA 二次验证） |
| `profile.ts` | 个人主页 API 封装（布局读写、发布/丢弃、主题、素材清单、匿名公开页、图片展示授权） |
| `schedule.ts` | 课表 API（上传、带可选 `Idempotency-Key` 的私有创建、联网核对、编辑保存、课表架管理、PDF/HTML/CSV 预览、群组协作、固定时间约定、按周对比、可见性与删除） |
| `site.ts` | 站点/公告 API（公开配置/页脚/法律/社团介绍/公告 CRUD/管理设置读写） |
| `events.ts` | 活动 API（列表/详情/报名/取消/签到 + 管理 CRUD/报名列表/管理员签到） |
| `index.ts` | API 模块统一导出（re-export client / token / schedule / site / events / pages / adminImages / profile / oauth） |
| `pages.ts` | 动态页面 API（公开读取 + 管理 CRUD/发布/下线/版本列表/回滚） |
| `adminImages.ts` | 图片管理 API（统计/列表/审核/公开/标签/删除） |
| `educlient.ts` | 读取与保存本人教务成绩快照，声明快照和七列成绩类型 |
| `preselection.ts` | 在线读取通知、教学班目录和本人预选，按版本保存清单，长轮询、替换或删除本人选课记录 |
| `curriculum.ts` | 将培养计划 PDF 以 multipart 交给预览接口 |

#### src/types/ — 类型定义

| 文件 | 用途 |
|---|---|
| `index.ts` | 全部 TypeScript 接口（含 ProfileBlock/Theme/Media/LayoutResponse/PageResponse、RegistrationConfig、OauthProviderId/OauthConfig/OauthResolveResult/ThirdPartyBinding、模块类型与栅格宽度类型） |

#### src/stores/ — Pinia 状态管理

| 文件 | 用途 |
|---|---|
| `auth.ts` | 认证状态（login 支持可选 captchaToken 与可选管理员 MFA / applySession 同步原生加密刷新令牌与离线用户快照 / restoreOfflineSession / setSession / logout 清理离线缓存 / fetchMe、角色判断与真 401 登出回调） |
| `profileLayout.ts` | 主页编辑器状态（模块/主题/素材、撤销重做、草稿读写、发布/丢弃；页面可见且数据过期时刷新统计和代理域素材，不覆盖未保存布局） |

#### src/router/ — 路由

| 文件 | 用途 |
|---|---|
| `index.ts` | Vue Router 配置（含 `/profile/me/edit`、`/oauth/qq`、`/oauth/vds`、`/legal/:slug`；requiresAuth/guestOnly 守卫先等待 bootstrapAuth，已登录访问 `/login`/`/register` 自动跳转 `/profile`，另有 requiresAdmin 校验） |

#### src/composables/ — 组合式函数

| 文件 | 用途 |
|---|---|
| `index.ts` | 组合式函数统一导出入口（预留） |
| `useDialog.ts` | 全局对话框（`showToast` 轻量提示 3 秒消失 + `showConfirm` 确认弹窗 Promise 化，替代 alert/confirm） |
| `useContentBounce.ts` | 原生 App / 移动端内容区轻弹性回弹手势（仅作用于 `<main>`，顶栏与底栏固定不拉伸） |
| `useMotion.ts` | 动效钩子（滚动揭示 `[data-reveal]` / `.reveal-img`、3D 倾斜 `data-tilt`、磁吸 `data-magnetic`、视差与异步 DOM 监听） |
| `useSiteConfig.ts` | 站点配置 composable（从 /site/public-config 拉取站点名称/副标题/注册门控/第三方登录开关，同步 document.title） |

#### src/utils/ — 工具函数

| 文件 | 用途 |
|---|---|
| `index.ts` | 工具函数统一导出入口（预留） |
| `statusStyles.ts` | 全站状态徽章配色共享常量（MODERATION/EVENT/PAGE/REG/ANNOUNCEMENT_STATUS），替代各组件重复 statusMap 定义 |
| `native.ts` | Capacitor 原生桥接（状态栏、Android 硬件返回键双击退出、触觉反馈、Chrome Custom Tabs OAuth 授权、`furzl://` 深链路由与 Preferences 存储封装） |
| `oauthPopup.ts` | 桌面浏览器 OAuth 居中弹窗授权封装（支持 VDS 登录/注册/绑定小窗口拉起、同源 `BroadcastChannel` + `postMessage` 回调回传、自动关闭与弹窗被拦截降级整页跳转） |
| `schoolSession.ts` / `schoolAcademic.ts` | 教务登录的账号隔离、线路与清理状态，安卓成绩、培养计划入口 |
| `schoolSchedule.ts` | 声明 Android `ScheduleImport` 插件参数与结果类型，校验手机和扩展交回的课程，通过 `takeSchoolPdf` 领取一次性 PDF |
| `appIntegrity.ts` | 原生 `AppIntegrityPlugin` 与 `OtaUpdatePlugin` 前端桥接（读取 Hybrid PQC 启动校验状态、拉取 `/app/release` 经原生 ML-DSA-65 验签核对 APK 与 `web_bundle` 热更包、调用 `confirmOtaReady` / `downloadAndStageOta` / `applyStagedOtaNow` / `resetOtaToBuiltin`） |
| `offlineCache.ts` | 全站离线优先缓存与网络状态中心（安全 GET 响应缓存、公共/用户域隔离、非敏感用户离线冷启动快照、在线自动恢复状态与一键清缓存统计/清理） |
| `offlineQueue.ts` | 断网个人日程离线暂存队列（离线新增/编辑/删除乐观展示与联网自动顺序回放同步） |
| `offlineWarmup.ts` | 静默后台预热中心（App 联网登录/恢复在线/清缓存后静默预拉课表、日程、公告、活动与图库首屏） |
| `offlineSchedule.ts` | 课表、个人日程与约定双写离线快照缓存工具（Preferences + localStorage 双写，支持飞行模式冷启动 0ms 秒开与联网无感同步） |
| `passkey.ts` | 统一 Passkey 适配层（Web 端调用 `navigator.credentials`，Android App 端桥接原生 `PasskeyPlugin` / Credential Manager） |
| `imageCompress.ts` | 客户端零依赖图片轻度压缩（严格保持原文件格式、绝不负优化）与小体积 WebP 缩略图（640px q=74）/画廊展示图（1600px q=78）生成工具 |
| `catalogCache.ts` | 选课大目录 IndexedDB 持久化缓存（按 `(ownerId, term)` 隔离并绑定服务端 ETag，配合 `If-None-Match` 命中 304 时 0 字节秒开，登出/清缓存自动清空） |
| `privateMediaCache.ts` | 私有相册 `/profile/media/{id}/{variant}` 单次会话内存 LRU Blob URL 缓存（上限 40 张，绝不落盘；登出/切号/清缓存/`pagehide` 立即 `revokeObjectURL`） |
| `webSw.ts` | Web / iOS PWA Service Worker 注册、缓存估算与一键清理封装（原生 Capacitor App 自动跳过） |

#### src/layouts/ — 布局组件

| 文件 | 用途 |
|---|---|
| `AdminLayout.vue` | 管理后台布局（桌面左侧导航；移动端等宽菜单按宽度切换一行或两行，不显示 emoji） |

#### src/components/ — 公共组件

| 文件 | 用途 |
|---|---|
| `SliderCaptcha.vue` | 滑块拼图人机验证组件（Bing 壁纸背景、自适应窄屏尺寸、Pointer Events + 触摸拖拽、打开时收起软键盘、CSS background-image 拼图块） |
| `AppDialog.vue` | 全局对话框 UI（Toast 滑入提示 + Confirm 玻璃卡片弹窗，挂载于 App.vue） |
| `PixelSnow.vue` | 全站 WebGL2 GPU 实例化像素雪花背景组件（支持雪花/方块/圆粒样式、颜色、底部积雪、鼠标交互与 `prefers-reduced-motion` 适配；默认 1x 倍率、`gl.bufferSubData` 显存复用、预计算积雪曲线与缓存坐标防回流，含离屏 Sprite 缓存的 Canvas2D 兜底，由后台 `snow_config` 控制） |
| `AppTabBar.vue` | 仅原生 App / PWA（`isAppMode()`）显示的固定底部 5-Tab 玻璃手账导航栏（首页 / 课表 / 活动 / 图库 / 我的或登录，支持触觉反馈） |
| `AppUpdateDialog.vue` | 原生 App 经 ML-DSA-65 验签的官方版本更新与热更新提示组件（优先处理强制/可选 APK 升级；APK 已是最新且存在兼容 `web_bundle` 时静默后台下载校验，完成后弹出轻量底部热更就绪卡片支持「立即重启生效」或「下次打开生效」） |
| `PasskeyManagerCard.vue` | 个人空间通行密钥（Passkeys）手账管理卡片（添加设备、重命名、移除及管理员一次性应急恢复码查看/重置） |
| `AppHeader.vue` | 顶部导航栏（桌面横向导航与账号下拉菜单[含「账号设置」]；网页端窄屏保留原版完整单列毛玻璃手账抽屉，App 端自动切换紧凑双列不滚动抽屉、个人与账号区含「清除缓存」并置底退出按钮；消息铃铛与通知面板防溢出） |
| `AppFooter.vue` | 页脚（从 /site/footer API 拉取版权/备案/协议链接；请求失败或链接为空时回退到四个法律页面） |
| `UserAvatar.vue` | 用户头像组件（支持真实头像图片 + 首字母圆形回退、可调尺寸、渐变背景、加载失败自动回退） |
| `ImageLightbox.vue` | 图片详情弹窗（大图展示、描述、拍摄者、下载按钮，Gallery 与私有相册共用） |
| `ImagePlaceholder.vue` | 图片占位符（加载/缺图时的渐变背景 + 首字母占位） |
| `QqLoginButton.vue` | QQ 互联官方透明图标胶囊登录按钮（使用 `/oauth/qq-symbol.png`，点击先触发滑块验证再发起 `/auth/oauth/qq/start`） |
| `VdsLoginButton.vue` | 兽频道 VDS 账户胶囊登录/快捷注册按钮（支持 `requireConsent` 前置协议弹窗、滑块验证、桌面端 `520×680` 居中授权小窗口拉起与移动端/拦截自动降级） |

#### src/components/schedule/ — 课表对比子组件

| 文件 | 用途 |
|---|---|
| `Step1Upload.vue` | 课表架容器、可编辑周网格、上传、分享与切换。提供 Android 教务入口、五类文件选择和保存结果核对，转发拖动、加节、课表架和约定邀请事件 |
| `ScheduleGroupPanel.vue` | 群组对比面板：创建/加入/审批、共享课表、逐人对比及多人协作入口 |
| `GroupAvailability.vue` | 选择群成员、查询单周共同空闲并发起群组固定时间邀约 |
| `ScheduleShelf.vue` | 课表架：卡片式列出在用课表与历史课表，支持内联命名、拖动/方向键排序、存档/恢复、公开开关、切换与删除；新建空白课表入口 |
| `ScheduleMiniPreview.vue` | 课表架卡片的迷你周网格缩略图：按星期/节次比例绘制课程与日程色块 |
| `ScheduleWeekPicker.vue` | 周次选择器；完整模式为学期总览 + 横向周次胶囊，`compact` 模式压缩为「‹ / 全学期下拉 / ›」单行 |
| `ScheduleWeekGrid.vue` | 单人/双人周网格；表头在星期下显示对应日期（具体周取该周，全学期按当前教学周并标注第 N 周）；对比模式把双方课程合并成低饱和共享块（左紫/右粉侧条、同课只显示一次、不同课补 TA 行、同教室琥珀圆点），空闲格平面化，表头可选中整列并浮起绿框；绿色空闲格支持按住拖动选择连续节次（实时高亮、遇忙碌截断），松手抛 freePin；悬停抛 freeHover；同格条目分列，点击空白新增/卡片编辑，日程虚线样式；待处理约定以虚线邀请卡片显示在对应周/节次；按作息时间显示上午/中午/下午/晚上分段（边界来自 timing.segments）；底部内嵌“添加一节”，鼠标/触控笔拖动卡片换星期与节次、拖卡片底部调整结束节次（带落点幽灵与失败回滚）；一次性日期日程以青色块显示在对应周网格并标记占用 |
| `ScheduleSlotEditor.vue` | 课程/日程编辑弹窗；星期、节次、单周/多周、地点、隐私提示、保存与删除确认 |
| `SchoolImportDialog.vue` | 浙江理工大学登录入口，选择 WebVPN 或校园网直连，说明读取和文件回退方式 |
| `SchoolSessionCard.vue` | 账号设置及教务页的登录线路、上次验证、关联与退出 |
| `ScheduleImportDialog.vue` | 手机教务、扩展、PDF、HTML 与 CSV 共享课程核对、补周次、冲突确认、作息设置与私有保存 |
| `ScheduleTimingEditor.vue` | 课表作息二级窗格；1–24 节动态增删、第一节开始时间、统一课时/间隔、学期第一周、时段边界（中午/下午/晚上开始）、逐节时间预览与特殊间隔调整；追加一节与网格共用 `nextSchedulePeriod` 规则 |
| `calendar.ts` | 作息与时段边界规范化、下一节时间、节次常量、周次解析和单双周展示。`mergeScheduleSlots` 按包含地点和周次的完整记录去重，`conflictingWeeks` 计算冲突周，`calendarEntryGridPosition` 把日期日程换算成周次、星期和节次 |
| `Step2Partner.vue` | Step 2：搜索圈友用户名、查看对方课表预览 |
| `Step3Result.vue` | Step 3：对比结果周课表网格；顶部用一行小标签显示共同空闲/同教室/冲突；课程按双方占用合并成共享块，推荐空闲/同教室/冲突全部在网格内呈现，表头可选中整列并浮起绿框；悬停空闲格出邀约二级浮窗，拖动连续空闲格选择多节、松手固定浮窗后发送（单击 1 节）；周次选择用紧凑模式，网格上方放约定周次与邀请状态 |
| `ScheduleInvitationDialog.vue` | 课表网格邀请卡片的接受/婉拒弹窗：展示具体时间、选择参与课表、错误提示 |
| `ScheduleInvitePopover.vue` | 对比页空闲格的二级邀约浮窗：显示邀约名称、参与人、拖动选择后的时间段、邀请按钮，支持悬停预览与点击固定 |
| `CXScheduleImportManual.vue`| 超星获取日程表手册，没有任何js逻辑|


#### 啫喱教务助手

| 项目内路径 | 用途 |
|---|---|
| `frontend/src/components/schedule/AcademicNav.vue` | 「课表」下的我的课表、选课和学业导航，保留 `/schedule` 与 `/educlient` 入口 |
| `frontend/src/views/EduClient.vue` | `/educlient?system=zstu` 进入学业，追加 `&plan=1` 直达选课。切换学业和选课时保留预选草稿 |
| `frontend/src/components/EduGrades.vue` | 本机同步授权、成绩学期筛选、汇总和 CSV 导出 |
| `frontend/src/components/EduCurriculum.vue` | 扩展同步或 PDF 导入、学分进度、修读状态、建议以及按账号缓存 |
| `frontend/src/components/EduEnrollment.vue` | 选课中心、学校轮次、分类查询与加载更多、重新核对、本人确认和当次回执 |
| `frontend/src/components/preselection/CourseMark.vue` | 选课中心日历图标与动效 |
| `frontend/src/components/preselection/SchoolCourseList.vue` | 校方课程列表、本地筛选、容量显示、加载更多及末页判断 |
| `frontend/src/components/preselection/CenterRoster.vue` | 查看学校已选、逐班退选确认和按需授权账号同步 |
| `frontend/src/components/EduPreselection.vue` | 通知与学期切换、筛课、按空档找课、换班、试排网格、保存清单与逐班核对入口 |
| `frontend/src/components/AdminPreselection.vue` | 课表运营中的来源检查、补录表单、解析预览与发布确认 |
| `frontend/src/components/preselection/ListedCapacity.vue` | 管理预览与预选清单共用的教学班表列容量，兼容未提供和零容量 |
| `frontend/src/components/preselection/CourseSuggestions.vue` | 在预选中展示培养计划推荐、校区与学期选择、推荐理由和加课入口 |
| `frontend/src/components/preselection/ReferenceSchedule.vue` | 选择同学期私有课表，确认教学周起点和作息后叠加对照 |
| `frontend/src/components/preselection/EnrollmentReview.vue` | 整表核对、学期检查、进度、停止与本页结果，衔接 Android 教务窗口 |
| `frontend/src/components/preselection/LiveSelection.vue` | 核验学校已选记录、对照待选清单、授权或暂停跨设备同步、清除本机或删除云端记录 |
| `frontend/src/composables/useLiveSelection.ts` | 接收扩展或 Android 的本机会话快照，账号、学期或连接变化时丢弃旧结果 |
| `frontend/src/composables/usePrivateSelection.ts` | 读取当前账号和学期的最新版本，合并上传、处理版本冲突并在页面隐藏时取消等待 |
| `frontend/src/utils/liveSelection.ts` | 校验选课快照的展示字段，按学期、课号和完整班号对照待选清单 |
| `frontend/src/utils/schoolEnrollment.ts` | Capacitor 选课窗口桥接，定义 `center`、`syncOnly` 和 `selectionChanged`，限定班次字段并校验本次会话和回执 |
| `frontend/src/utils/enrollmentReview.ts` | 去重有效课号，按课号和教学班唯一匹配教务状态及字段差异 |
| `frontend/src/utils/courseSuggestions.ts` | 换算计划学期，按核查结果、预选学分与时间冲突挑选本期教学班 |
| `frontend/tests/courseSuggestions.test.mjs` | 用合成计划核对必修优先级、选修缺口、目录匹配、分班和冲突 |
| `frontend/src/utils/preselection.ts` | 课程过滤、清单校验、有效时段和冲突周次计算、失效课程核对 |
| `frontend/tests/preselection.test.mjs` | 合成课程的筛选、冲突、来源与所有权测试 |
| `frontend/tests/liveSelection.test.mjs` | 本机选课记录校验和待选班次对照测试 |
| `frontend/tests/planOverlay.test.mjs` | 课表叠加、冲突周次与培养计划推荐回归 |
| `frontend/tests/preselection.browser.mjs` | 使用本地合成接口回归桌面和窄屏预排、跨设备恢复、叠加与换班、刷新冲突及模拟 Android 回执 |
| `frontend/tests/enrollmentNative.test.mjs` / `frontend/tests/enrollmentNative.browser.mjs` | 原生选课脚本的会话、只读限制、课号去重、末页和班次核对测试 |
| `frontend/tests/schoolAcademic.browser.mjs` | 在隔离页面验证安卓执行计划的读取和校验 |
| `frontend/tests/build-enrollment-fixture.mjs` | 为 Android 隔离测试构建模拟清单页面，区分离线模式和校方只读模式 |
| `frontend/src/utils/curriculum.ts` | 校方修读状态和成绩快照匹配、学分统计、建议排序 |
| `frontend/src/utils/chaoxingPlug.ts` | 超星的课表解决方案，里面仅有一个 export 函数 |
| `frontend/src/stores/gradeSync.ts` | 成绩同步授权桥接、快照读写和跨标签页更新 |
| `frontend/public/downloads/furzl-school-helper.zip` | 静态分发的 0.11.1 教务助手浏览器扩展安装包 |
| `frontend/public/downloads/ZL-FUR-v1.0.4.apk` | 供 EdgeOne Pages CDN 缓存分发的 `v1.0.4`（`versionCode 5`）Android 正式签名 APK（App 构建 `--mode app` 自动排除，防止套娃打包） |
| `frontend/public/downloads/ZL-FUR-ota-*.zip` | 供 EdgeOne Pages CDN 缓存分发的 Hybrid PQC（`ML-DSA-65 + SHA3-512`）Android Web 资源热更新包（自动排除内置字体与套娃文件，`--mode app` 构建时排除） |
| `frontend/tests/schedule-import.test.mjs` | Node 回归测试，覆盖周次、换教室、时间冲突与导入数据校验 |
| `frontend/tests/school-page.browser.mjs` | 在本地 Chrome 中用 Playwright 验证合成教务页面提取、PDF 导出、学期匹配及异常拦截 |
| `frontend/tests/fixtures/school-grid.html`、`school-list.html`、`school-grouped.html` | 合成个人课表网格、逐列列表和按星期分组的列表，供页面和 PDF 导出测试使用 |

#### browser-extension/ — Edge / Chrome 教务助手

| 项目内路径 | 用途 |
|---|---|
| `browser-extension/manifest.json` | Manifest V3 扩展配置及教务、本站站点权限 |
| `browser-extension/background.js` | 加载课表导入和教务同步后台逻辑 |
| `browser-extension/grades-worker.js` | 教务专用标签页、认证衔接以及成绩、选课和培养计划请求隔离 |
| `browser-extension/school-menu.js` | 扩展和 Android 共用的菜单解析器，Gradle 原样复制到 APK |
| `browser-extension/session-site.js` / `browser-extension/tests/local-session.e2e.cjs` | 同源登录关联、用户点击校验及隔离的 Edge 登录复用回归 |
| `browser-extension/grades-site.js` / `browser-extension/grades-school.js` | 小站成绩桥接、识别真实学校验证步骤及查询本人成绩 |
| `browser-extension/enrollment-site.js` / `browser-extension/enrollment-school.js` | 教务助手 0.11.1 的选课中心桥接、`ready.live` 能力声明、已选快照转发开关及本人触发的选退课操作与回执 |
| `browser-extension/enrollment-core.js` | 扩展和 Android 共用的学校选课页适配逻辑，读取个人已选记录、判断列表完整性，核对教学班、第一轮状态与可用操作 |
| `browser-extension/curriculum-site.js` | 培养计划小站桥接、将文件解析结果反馈给扩展 |
| `browser-extension/curriculum-teaching.js` / `browser-extension/curriculum-pdf.js` | 以年级和专业定位唯一执行计划，核对预览编号，限量读取同源预览 PDF 或附件 |
| `browser-extension/curriculum-school.js` | 从学校个人学业情况页读取课程状态与学分要求 |
| `browser-extension/package.py` | 生成前端静态下载的扩展 ZIP |
| `browser-extension/portal-hook.js` | 仅在用户显式授权后捕获一次教务课表 JSON 响应；不改写请求、不读取凭据 |
| `browser-extension/portal-bridge.js` | 检查本次读取授权、解析响应并转发规范化课程 |
| `browser-extension/portal-parser.js` | 教务返回字段到 `ScheduleSlot` 的映射和单双周解析 |
| `browser-extension/service-worker.js` | 校验读取授权、管理会话暂存与有效期、投递本站标签页和清理确认数据 |
| `browser-extension/site-bridge.js` | 扩展与本站课表页之间的消息桥接 |
| `browser-extension/popup.html` / `popup.js` / `popup.css` | 扩展弹窗、读取结果预览、站点选择与发送 |
| `browser-extension/tests/portal-parser.test.cjs` | 教务响应映射、单双周和无效数据拒绝测试 |
| `browser-extension/tests/capture-consent.test.cjs` | 验证未授权不读取、扩展后台拒绝未授权捕获及授权只能使用一次 |
| `browser-extension/tests/local-grades.e2e.cjs` | 模拟学校页面，验证成绩同步、认证跳转、失败保留和账号隔离 |
| `browser-extension/tests/local-enrollment.e2e.cjs` | 模拟学校页面，验证分类、搜索、单班确认、结果回显和过期目标 |
| `browser-extension/tests/local-review.e2e.cjs` | 用隔离 Edge 验证整表串行核对、学期保护、旧表、停止、提示框及零提交 |
| `browser-extension/tests/enrollment-readonly.test.cjs` | 验证只读核验在页面刷新前后均拒绝选退课 |
| `browser-extension/tests/enrollment-core.test.cjs` / `local-apply.e2e.cjs` | 用合成页面验证选课状态、逐班核对与确认、回执及防重复操作 |
| `browser-extension/tests/enrollment-live.browser.cjs` | 用隔离的浏览器验证已选记录表头与内容分离、合表、页面更新和列表完整性判断 |
| `browser-extension/tests/local-curriculum.e2e.cjs` | Edge 扩展的预览框、同源及编号校验、附件与学业明细回退、预选草稿和刷新恢复测试，可接本机 PDF 解析接口 |
| `browser-extension/README.md` | Edge / Chrome 本地安装、授权范围、使用步骤和格式兼容说明 |

#### src/components/admin/ — 管理后台子组件

| 文件 | 用途 |
|---|---|
| `EventFormDialog.vue` | 活动创建/编辑弹窗（标题/描述/地点/时间/容量） |
| `EventRegistrationsDialog.vue` | 活动报名管理弹窗（报名列表/候补/代签到） |
| `ImageCard.vue` | 图片管理卡片（缩略图/状态角标/审核/标签/删除操作） |
| `ImageTagDialog.vue` | 图片标签编辑弹窗 |
| `ImageReports.vue` | 图片举报列表、筛选、分页、预览、驳回/处理/下架 |
| `RoleSelect.vue` | 用户角色选择菜单，支持键盘操作及后台统一浮层样式 |
| `ImageProcessingJobs.vue` | 管理员查看图片处理任务、筛选分页与重试失败任务 |
| `PageFormDialog.vue` | 动态页面创建/编辑弹窗（slug/标题/JSON Schema 编辑器） |
| `PageVersionsDialog.vue` | 页面版本历史弹窗（版本列表/回滚） |

#### src/components/gallery/ — 图片展示子组件

| 文件 | 用途 |
|---|---|
| `UploadImageDialog.vue` | Gallery 图片上传弹窗（文件选择/预览/描述/标签/预签名直传） |

#### src/components/profile/ — 个人空间子组件

| 文件 | 用途 |
|---|---|
| `UploadPrivateDialog.vue` | 私有图片上传弹窗（文件选择/预览/描述/预签名直传） |
| `EditProfileDialog.vue` | 编辑资料弹窗（昵称/简介/头像上传：选择图片→裁剪弹窗→保存时上传 COS→实时预览；已绑定 VDS 且保存有 `vds_avatar_url` 时支持一键切换是否使用 VDS 头像） |
| `ProfileRenderer.vue` | 主页白名单模块渲染器（响应式栅格、主题变量、背景及素材） |
| `ProfileMediaPickerDialog.vue` | 主页图片展示授权管理弹窗（调用已实现的本人素材清单与 PATCH 授权接口） |
| `AvatarCropDialog.vue` | 头像裁剪弹窗（拖拽/缩放正方形选区、网格辅助线、128×128 Canvas 预览、两步高质量缩放输出 JPEG） |
| `theme.ts` | 默认主题、5 套主题预设及颜色混合、背景、卡片表面样式函数 |

#### src/components/profile/blocks/ — 主页模块

| 文件 | 用途 |
|---|---|
| `registry.ts` | 8 种模块白名单、组件/名称/图标映射、允许宽度、字面量栅格样式及新模块生成函数 |
| `types.ts` | 模块组件通用 Props 和属性读取辅助函数 |
| `BioBlock.vue` | 个人简介模块 |
| `QuoteBlock.vue` | 一句话与署名模块 |
| `FeaturedPhotoBlock.vue` | 单张主图与说明模块 |
| `PhotoWallBlock.vue` | 照片墙模块（2/3 列瀑布排布，按素材宽高比自适应图片高度） |
| `GalleryLinkBlock.vue` | 按标签跳转图库的入口模块 |
| `LinksBlock.vue` | 外部链接组模块 |
| `StatsBlock.vue` | 入圈天数、公开图库图片数模块 |
| `SandboxBlock.vue` | 点击加载自定义 HTML，使用 iframe sandbox 与 CSP 隔离 |

### frontend/android/ — Capacitor Android 原生工程（`啫喱小站` / `cn.furzl.app`）

| 文件 | 用途 |
|---|---|
| `frontend/android/app/build.gradle` | Android 应用模块构建配置（compileSdk 37、v2+v3 Release 签名、R8 混淆压缩、Bouncy Castle 1.87 依赖与 `BuildConfig` 公开安全锚点注入） |
| `frontend/android/app/proguard-rules.pro` | R8 / ProGuard 规则（保留 Capacitor 插件注解与 Bouncy Castle ML-DSA-65 / SHA3-512 轻量类，裁切未用算法） |
| `frontend/android/integrity-public.properties` | 公开完整性锚点（ECDSA P-384 证书 SHA-256/512 指纹与 ML-DSA-65 公钥 SPKI，不含任何私钥） |
| `frontend/android/app/src/main/AndroidManifest.xml` | Android 清单（`furzl://` 深链 Intent Filter、Android 15+ Predictive Back、禁明文、禁备份与网络安全配置引用） |
| `frontend/android/app/src/main/java/cn/furzl/app/SchoolSession.java` / `SchoolSessionPlugin.java` / `SchoolSessionActivity.java` / `SchoolSessionService.java` | 独立教务目录、认证状态与清理、校方功能入口检查 |
| `frontend/android/app/src/main/java/cn/furzl/app/SchoolAcademicPlugin.java` / `frontend/android/app/src/main/res/raw/school_curriculum.js` | 原生学业入口和执行计划 PDF 交接 |
| `frontend/android/app/src/main/java/cn/furzl/app/ScheduleImportPlugin.java` | 仅接受小站发起的单个校方窗口，校验来源和一次性会话 |
| `frontend/android/app/src/main/java/cn/furzl/app/SchoolEnrollmentPlugin.java` / `SchoolEnrollmentActivity.java` | 独立教务窗口的启动、登录、只读同步与快照事件、整表核对、逐班确认和返回 |
| `frontend/android/app/src/main/java/cn/furzl/app/SchoolMenu.java` | 读取随包菜单脚本并校验校方功能路径 |
| `frontend/android/app/src/main/java/cn/furzl/app/EnrollmentDeadline.java` | 计算选课窗口剩余时间，已过期的窗口无法通过新输入恢复 |
| `frontend/android/app/src/main/java/cn/furzl/app/EnrollmentStyle.java` / `frontend/android/app/src/main/res/drawable/course_notebook.xml` | 原生选课中心样式、动画和日历图标 |
| `frontend/android/app/src/main/res/values/school.xml` / `values-v28/school.xml` | 按安卓版本启用独立教务窗口 |
| `frontend/android/app/src/main/res/values/academic_strings.xml` / `enrollment_strings.xml` / `school_session_strings.xml` | 学业、选课与教务登录的本地提示 |
| `frontend/android/app/src/main/java/cn/furzl/app/EnrollmentCenter.java` | 原生选课中心，展示学校课程、当前已选和逐班确认弹窗 |
| `frontend/android/app/src/main/java/cn/furzl/app/EnrollmentSyncIssue.java` | 把同步中断原因映射为固定错误码和提示，不回传校方原文 |
| `frontend/android/app/src/main/java/cn/furzl/app/EnrollmentPlan.java` / `EnrollmentPage.java` | 校验清单与回执字段，限定当前校方页面可执行的核对与申请操作 |
| `frontend/android/app/src/main/res/raw/school_enrollment.js` | 原生窗口与构建时打包的 `enrollment-core.js` 之间的页面适配 |
| `frontend/android/app/src/test/java/cn/furzl/app/EnrollmentDeadlineTest.java` | 持续输入、后台空闲与失效边界测试 |
| `frontend/android/app/src/enrollmentFixture/assets/enrollment-fixture.html` / `school-session-fixture.html` | 隔离演练用合成选课页和学校登录页 |
| `frontend/android/app/src/enrollmentFixture/res/values/strings.xml` / `frontend/android/app/src/enrollmentReadOnly/res/values/strings.xml` | 区分离线演练与只读核对应用的显示名 |
| `frontend/android/app/src/androidTest/java/cn/furzl/app/SchoolEnrollmentInstrumentedTest.java` | Android 选课原生窗口测试，使用隔离合成数据 |
| `frontend/android/app/src/main/java/cn/furzl/app/ScheduleImportActivity.java` | 受限独立进程 WebView，处理校方导航、用户主动读取、超时与清理 |
| `frontend/android/app/src/main/java/cn/furzl/app/SchedulePdfReader.java` | 在本人确认后分块读取校方导出，处理页面切换、限长、取消及超时 |
| `frontend/android/app/src/main/java/cn/furzl/app/SchedulePdfTransfer.java` | 进程间只读共享内存传输，主窗口在本机领取一次后释放文件 |
| `frontend/android/app/src/main/java/cn/furzl/app/ScheduleOrigins.java` | 校方 HTTPS 域名和可读个人课表路径 |
| `frontend/android/app/src/main/java/cn/furzl/app/ScheduleDraft.java` | 原生课表字段与数量校验 |
| `frontend/android/app/src/main/res/layout/activity_schedule_import.xml` | 校方来源、窗口控制、课程读取按钮与状态提示 |
| `frontend/android/app/src/main/res/raw/school_schedule.js` | 在个人课表文档中提取网格或列表，复用构建时打包的 `browser-extension/portal-parser.js` |
| `frontend/android/app/src/main/res/raw/school_pdf.js` | 从本学期可见的校方导出入口取得同源 PDF，校验范围、文件和学期 |
| `frontend/android/app/src/test/java/cn/furzl/app/ScheduleOriginsTest.java` | 入口、主机、端口和路径隔离测试 |
| `frontend/android/app/src/main/res/xml/network_security_config.xml` | 网络安全配置（全局禁 HTTP 明文、Release 仅信任系统根证书并启用 Certificate Transparency，Debug 允许抓包调试） |
| `frontend/android/app/src/main/java/cn/furzl/app/MainActivity.java` | 原生主 Activity（注册 `AppIntegrityPlugin`、`OtaUpdatePlugin`、`PasskeyPlugin`、`SecureStoragePlugin`、`AppCachePlugin` 与教务插件、启动前运行 `OtaUpdateManager.prepareAtStartup()` 并托管 8 秒防白屏看门狗、拦截内置 `/fonts/*` 回退与 `CosImageCache` 公开图片缓存、执行 Hybrid PQC 自检并在异常时阻断 WebView、禁用边缘拉伸与原生滚动条） |
| `frontend/android/app/src/main/java/cn/furzl/app/OtaUpdateManager.java` | Hybrid PQC（`ML-DSA-65 + SHA3-512`）零变砖 Web 资源热更新引擎（外层/内层双验签、白名单禁重定向直下、防 Zip Slip/炸弹、崩溃计数+8 秒看门狗自动回滚、APK 升级自清与内置字体回退） |
| `frontend/android/app/src/main/java/cn/furzl/app/OtaUpdatePlugin.java` | Capacitor 自定义原生插件（向 Vue 暴露 `getStatus()`、`confirmReady()`、`downloadAndStage()`、`applyNow()` 与 `resetToBuiltin()`） |
| `frontend/android/app/src/test/java/cn/furzl/app/OtaUpdateManagerTest.java` | 原生 OTA 热更新安全单元测试（HTTPS 域名白名单、Zip Slip 路径穿越阻断、确定性 `SHA3-512` 根哈希与回滚版本黑名单 CSV） |
| `frontend/android/app/src/main/java/cn/furzl/app/CosImageCache.java` | 公开 COS 图片（`https://cos.ap-zl.furzl.cn/`）原生持久化磁盘缓存（80 MB LRU、30 天 TTL、离线直出、仅缓存公开不可变图片） |
| `frontend/android/app/src/main/java/cn/furzl/app/AppIntegrityGuard.java` | Hybrid PQC 原生完整性守护（`SigningInfo` ECDSA P-384 双指纹常量时间校验 + NIST FIPS 204 ML-DSA-65 验签 + `assets/public` 全量 SHA3-512 校验） |
| `frontend/android/app/src/main/java/cn/furzl/app/AppIntegrityPlugin.java` | Capacitor 自定义原生插件（向 Vue 暴露 `getStatus()` 与离线发布清单 `verifyReleaseManifest()` ML-DSA-65 验签能力） |
| `frontend/android/app/src/main/java/cn/furzl/app/PasskeyPlugin.java` | Capacitor 自定义原生插件（直接调用 Android 14/15 原生 `android.credentials.CredentialManager`，零 GMS 强依赖支持系统/第三方 Passkey 提供商） |
| `frontend/android/app/src/main/java/cn/furzl/app/SecureStoragePlugin.java` | Capacitor 自定义原生插件（基于 Android Keystore StrongBox/TEE 硬件级 `AES-256-GCM + AAD` 加密存储原生 `refresh_token`，键名 SHA-256 哈希化，零外部依赖） |
| `frontend/android/app/src/main/java/cn/furzl/app/AppCachePlugin.java` | Capacitor 自定义原生插件（向 Vue 暴露 `getCacheSize()` 与 `clearImageCache()`，清理 COS 图片磁盘缓存与 WebView HTTP 缓存且保留登录态） |
| `frontend/android/scripts/PqcIntegrityTool.java` | Java 21 构建与离线签名工具（生成 ML-DSA-65 密钥对、对 `assets/public` 与 OTA 包生成 SHA3-512 清单并签发 `.pqc.sig`、离线签发/校验 `release-manifest` 与计算文件 `sha3-512`） |
| `frontend/android/scripts/build-release.ps1` | 一键打包脚本（自动同步前端、ML-DSA-65 签发资源清单、构建 ECDSA P-384 v2+v3 Release APK、`apksigner` 验签并生成后端签名发布清单） |
| `frontend/android/scripts/build-ota.ps1` | 一键 Hybrid PQC Web 热更新包构建脚本（打包 `--mode app`、剥离内置字体与套娃文件、ML-DSA-65 签发 `ota-integrity`、生成 POSIX ZIP 并自动合并重签 `release-manifest`） |
| `frontend/android/build.gradle` / `settings.gradle` / `variables.gradle` / `gradle.properties` / `capacitor.settings.gradle` / `app/capacitor.build.gradle` / `gradlew` / `gradlew.bat` | Gradle 根构建脚本、Capacitor 插件自动装配、Android SDK 版本变量（compileSdk 37）与 Wrapper 启动脚本 |
| `frontend/android/app/src/main/res/values/{strings,styles,colors,ic_launcher_background}.xml` / `layout/activity_main.xml` / `xml/file_paths.xml` / `drawable/splash.png` / `drawable/ic_launcher_background.xml` / `mipmap-*` | `啫喱小站` 应用名、纸白底浅色状态栏主题、启动图、FileProvider 路径声明与自适应桌面图标资源 |

#### src/components/profile/editor/ — 主页编辑器面板

| 文件 | 用途 |
|---|---|
| `ModuleLibrary.vue` | 模块库与剩余数量提示 |
| `PreviewCanvas.vue` | 编辑画布（选中、排序、复制、删除） |
| `PropertyPanel.vue` | 按模块类型编辑内容及栅格宽度 |
| `ThemePanel.vue` | 主题预设、颜色、背景与卡片样式面板 |
| `MediaPicker.vue` | 编辑器素材选择与展示授权开关（使用已实现的本人素材清单接口） |

#### src/views/ — 页面组件

| 文件 | 用途 |
|---|---|
| `Home.vue` | 首页（Hero 横幅、社团简介、最新公告卡片[真实 API]、精选图片瀑布流预览[真实 API]） |
| `About.vue` | 社团介绍（社团故事[从 /club/intro API 拉取，可后台编辑]、成员展示网格[头像悬停放大并可进入成员公开主页]、加入方式） |
| `Gallery.vue` | 公开图片展示（标签筛选、瀑布流图片列表、图片详情弹窗、上传入口 [摄影师/管理员]） |
| `Schedule.vue` | 统筹手机教务、五类文件与扩展导入，管理预览、私有保存、在线核对及切换账号时的清理。负责课表架、作息与网格编辑、群组对比、固定邀约和 App 离线快照 |
| `Profile.vue` | 个人空间（本人布局与私有相册、128×128 头像裁剪、公开主页链接分享；访客可读取已发布主页，未公开主页仍显示头像与昵称并带返回按钮） |
| `ProfileEditor.vue` | 个人主页编辑页（/profile/me/edit，模块库/画布/属性/主题/预览、快捷键、离开前未保存提示、统计在前台每分钟刷新） |
| `AccountSettings.vue` | 账号设置页（`/account/settings`，集中管理 QQ / 兽频道 VDS 第三方账号绑定解绑[桌面端 VDS 支持小窗口授权]、`PasskeyManagerCard.vue` 通行密钥/应急恢复码及 `SchoolSessionCard.vue` 教务账号管理，由顶栏账号菜单与移动端抽屉进入） |
| `Login.vue` | 登录页（居中紧凑手账卡片，桌面与 App 均不溢出视口；支持密码登录[滑块人机验证]、Passkey 一键免密登录、可选管理员 MFA 二次验证/应急恢复码，以及第三方登录开关下的 `QqLoginButton` / `VdsLoginButton`；注册关闭时隐藏去注册链接） |
| `Register.vue` | 4 步分步注册向导（① 用户名实时查重 `/auth/check-username` + 昵称 + 用户协议/隐私政策独立勾选[版本 `2026-12-10`] → ② 邮箱/手机 OTP 验证[120s 冷却，随后台注册配置动态显隐] → ③ 密码设置与强度确认 → ④ 普通成员/摄影师身份与作品集提交） |
| `RegisterPending.vue` | 注册成功等待审批提示页 |
| `ForgotPassword.vue` | 找回密码页（邮箱/手机验证、密码确认+强度校验、验证码倒计时、重置密码） |
| `ChangePassword.vue` | 登录后修改密码页（验证当前密码、新密码强度与确认；成功后清除本地登录态） |
| `Events.vue` | 活动页（活动列表、筛选 Tab、报名/取消/签到、候补状态显示） |
| `DynamicPage.vue` | 动态页面渲染器（白名单 Schema 组件：hero/rich_text/image/countdown/button/notice/event_info/card/divider，未知组件忽略） |
| `LegalPage.vue` | 法律页面（`/legal/:slug`：用户协议、隐私政策、版权声明、联系我们；含 EdgeOne/COS/QQ/VDS Account（`account.vds.pub`）/阿里云短信/飞书/Bing/Google Fonts 服务清单与官方链接、依法配合条款；联系邮箱 contact@furzl.cn） |
| `OAuthCallback.vue` | 第三方 OAuth 回调页（`/oauth/qq` 与 `/oauth/vds`；原生 App 来源 `app_` state 自动中转唤回 `furzl://oauth/{provider}`；桌面端 VDS 小窗口授权优先经同源握手回传父页面并自动关闭小窗；支持已绑定直接登录、已有账号匹配确认与密码验证绑定、多账号冲突分流及 4 步 VDS 辅助注册向导） |
| `NotFound.vue` | 404 页面 |

#### src/views/admin/ — 管理后台页面

| 文件 | 用途 |
|---|---|
| `AdminDashboard.vue` | 仪表盘：真实聚合统计及图片举报、用户审批、网站设置快捷入口 |
| `AdminUsers.vue` | 用户审批、角色与账号状态管理，角色选择使用统一浮层菜单 |
| `AdminImages.vue` | 图片审核管理、举报和处理任务视图入口 |
| `AdminEvents.vue` | 活动管理（活动 CRUD、发布/取消、报名列表/签到管理弹窗） |
| `AdminPages.vue` | 页面管理（页面列表、JSON Schema 编辑器、发布/下线、版本历史/回滚） |
| `AdminAnnouncements.vue` | 公告管理（公告列表、新建/编辑弹窗、置顶/发布/删除操作） |
| `AdminSettings.vue` | 网站设置（六个 Tab；注册及第三方登录[总开关 + QQ 登录 + VDS 账户登录]选项使用统一边框和复选框） |
| `AdminSchedule.vue` | 课表运营：脱敏聚合概况、功能开关、最近设置变更记录及稳定加载占位 |
| `AdminAudit.vue` | 管理操作审计：按对象、动作、操作者、时间筛选及分页查看，顶部集成 `SHA3-256` 哈希链状态贴纸与一键完整性校验（`/admin/audit/verify`） |

---

## backend/ — FastAPI 后端

### 根配置文件

| 文件 | 用途 |
|---|---|
| `pyproject.toml` | Python 项目配置（依赖声明、pytest 配置、项目元数据；含 pdfplumber、lxml、python-multipart） |
| `alembic.ini` | Alembic 数据库迁移工具配置（迁移脚本目录、日志级别） |
| `run.py` | 启动入口（解决 Windows 上 uvicorn ProactorEventLoop 与 psycopg SelectorEventLoop 冲突；--host 参数支持监听所有接口） |
| `.env` | 本地开发环境变量（真实密钥：DATABASE_URL、COS_SECRET_* 等；已 gitignore，勿提交） |

### app/ — 应用主体

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `main.py` | FastAPI 应用工厂（CORS 中间件、路由注册、lifespan 启停 worker/Redis、生产关闭 docs） |
| `loops.py` | 自定义事件循环工厂（SelectorEventLoop，修复 Windows + psycopg 兼容问题） |

### app/api/ — HTTP 层

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `deps.py` | FastAPI 依赖注入（get_current_user / get_optional_user：从 Bearer Token 解析当前用户或可选用户） |
| `response.py` | 统一响应封装（ok() / err()：生成 {success, data, error, request_id} JSON） |

### app/api/v1/ — API v1 路由

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `router.py` | v1 路由总注册（include_router 挂载所有 endpoints 子路由到 /api/v1 前缀） |

### app/api/v1/endpoints/ — 各业务模块端点

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `health.py` | 存活检查及 PostgreSQL/Redis 就绪检查（失败或超时返回 503） |
| `app_release.py` | 原生 App 官方版本清单端点（`GET /app/release`，返回离线 ML-DSA-65 签名的最新版本元数据与安装包 SHA-256，服务端零私钥） |
| `auth.py` | 认证端点（`GET /auth/check-username` 实时查重、POST /auth/register[注册门控+密码强度+协议同意]、verify/email、verify/phone、login/refresh/logout 写入或清除 HttpOnly Refresh Cookie 且对受信任原生 App 来源支持 `X-Auth-Transport: body`、logout-all、password/forgot、password/reset、password/change、GET /me） |
| `passkeys.py` | WebAuthn / Passkeys 端点（设备绑定/列举/重命名/移除、成员免密登录、可选管理员 MFA 二次验证与一次性应急恢复码） |
| `oauth.py` | QQ / VDS OAuth 端点（providers、start/bind-start 按原生来源附加 `app_` state 前缀、callback/bind 写入 Refresh Cookie 并对受信任原生 App 来源支持 `X-Auth-Transport: body`） |
| `images.py` | 公开图片端点（GET /images 列表、GET /images/{id} 详情、POST upload-intent、upload-complete、DELETE 删除、POST 举报、GET 下载） |
| `profile.py` | 个人空间端点（资料/相册/头像、布局 GET/PUT/publish/discard、主题 PUT、素材 GET、图片展示授权 PATCH、匿名公开主页 GET、本人第三方绑定 GET/DELETE） |
| `schedule.py` | 课表、约饭与日期日程端点（手工创建、本人编辑保存、上传、读取、按周对比、可见性、公开查询、删除）；课表架重命名/存档/排序（PATCH、PUT /order）；PDF/HTML/CSV 预览（POST /pdf-preview、POST /text-preview，内存解析、不落库） |
| `schedule_groups.py` | 课表群组端点：列表/创建/邀请码加入/详情/改名/解散/共享课表/审批/移除（前缀 `/schedule/groups`） |
| `admin_schedule.py` | 管理员课表配置、脱敏聚合概况及设置变更审计接口 |
| `admin_audit.py` | 管理员审计记录查询，支持筛选和分页 |
| `admin_dashboard.py` | 仪表盘聚合统计，不返回用户详情 |
| `pages.py` | 动态页面端点（GET /{slug} 公开读取、/admin CRUD/发布/下线/版本列表/回滚） |
| `events.py` | 活动端点（列表/详情/报名/取消/签到，含候补、幂等键、容量控制） |
| `site.py` | 站点公开信息端点（GET /public-config[含 registration_config 与 oauth_config]、/footer、/legal，从 SiteSetting 读取并返回默认值） |
| `club.py` | 社团端点（`GET /intro`、`GET /stats` 公开聚合统计含限流与 60s Redis 缓存、`PUT /intro` 管理员更新并校验长度） |
| `admin_users.py` | 用户管理端点（GET 列表、GET /pending、GET /{id}、POST approve、reject、PATCH role、status） |
| `admin_settings.py` | 网站设置管理端点（GET/PUT 读写 SiteSetting、Storage/Email/SMS/Captcha/QQ Provider 测试） |
| `announcements.py` | 公告端点（GET /published 公开列表、/admin CRUD：创建/编辑/置顶/发布/删除） |
| `admin_events.py` | 活动管理端点（创建/编辑/发布/取消/删除/报名列表/管理员签到） |
| `captcha.py` | 人机验证端点（滑块挑战/校验，Redis 存储，token 一次性消耗） |
| `admin_images.py` | 图片管理端点（列表/统计/审核/公开/标签/删除） |
| `grade_snapshot.py` | 读取、写入本人私有成绩快照，校验账号、绑定和修订版本 |
| `preselection.py` | 选课通知和预选读写、本人选课记录读取与替换或删除、管理员检查、预览与审计发布接口 |
| `curriculum.py` | 接收已登录用户提交的培养计划 PDF，返回解析预览 |

### app/core/ — 核心基础设施

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `config.py` | Pydantic Settings 配置（环境变量、连接与第三方服务；含认证 Cookie、QQ OAuth 与 VDS OAuth 配置项、COS_DEV_PREFIX、SMTP_*、OTP_*；PROFILE_LAYOUT_MAX_BLOCKS 默认 16） |
| `database.py` | SQLAlchemy 2.x 异步引擎 / Base / get_db 依赖（AsyncSession 工厂） |
| `redis.py` | Redis 连接池（异步 redis.asyncio，限流/缓存用，含 close_redis） |
| `security.py` | 密码学核心：HKDF-SHA512 域分离、AES-256-GCM + AAD 字段级加解密、Argon2id 密码哈希与透明重哈希、带域密钥 HMAC 刷新令牌哈希与 OTP 盲索引（含双轨平滑兼容） |
| `permissions.py` | RBAC 权限定义与校验（角色 → 权限映射、逐请求校验函数） |
| `logging.py` | 结构化日志配置（日志格式、脱敏过滤器：密码/OTP/Cookie/Token 等） |

### app/middleware/ — 中间件

| 文件 | 用途 |
|---|---|
| `__init__.py` | 中间件装配（setup_middleware：注册 request_id 等中间件） |
| `request_id.py` | 请求 ID 中间件（生成/透传 X-Request-ID、注入到 request.state） |

### app/models/ — 数据库模型（SQLAlchemy ORM）

| 文件 | 用途 |
|---|---|
| `__init__.py` | 统一导出业务模型供应用及 Alembic 加载（含 `CourseSelection`、`ProfileLayout`、`UserThirdParty`） |
| `base.py` | 通用字段混入（TimestampMixin：created_at / updated_at） |
| `user.py` | User（用户名/邮箱/手机/密码/bio/avatar/角色/状态/摄影师申请、terms_version/privacy_version/legal_accepted_at）、UserSession（刷新令牌会话）、VerificationChallenge（验证码挑战） |
| `third_party.py` | UserThirdParty（用户与 QQ / VDS 等第三方账号的绑定关系、OpenID/UnionID/sub、第三方令牌与原始资料、时间戳） |
| `passkey.py` | UserPasskey（WebAuthn 公钥凭证、`sign_count`、`aaguid`、同步标志与设备名）与 UserRecoveryCode（一次性应急恢复码盲哈希） |
| `image.py` | StoredObject（对象存储元数据）、Image（公开图片）、ProfileImage（私有相册图片，新增默认 false 的 is_displayable 展示授权） |
| `image_job.py` | 图片处理任务、重试状态与租约 |
| `edu_grades.py` | 每个小站账号唯一的私有成绩快照、学校绑定摘要和修订版本 |
| `preselection.py` | 学期课程目录、用户加密预选快照、同步状态和按账号与学期隔离的 `CourseSelection` 选课记录模型 |
| `profile_layout.py` | ProfileLayout 模型（JSONB 草稿、已发布块、主题、公开开关及时间戳，按用户唯一） |
| `schedule.py` | Schedule（课表：stored_object_id、original_name、format、parsed_json、is_public、is_archived、sort_order、expires_at） |
| `schedule_group.py` | ScheduleGroup（群组：名称、8 位邀请码、群主、open/approval）与 ScheduleGroupMember（角色、pending/active、成员共享课表 id） |
| `content.py` | DynamicPage（动态页面：slug/schema_json/发布状态）、DynamicPageVersion（版本快照）、Announcement（公告） |
| `event.py` | Event（活动：标题/时间/地点/容量/报名截止）、EventRegistration（报名记录：状态/签到/幂等键） |
| `setting.py` | SiteSetting（网站配置：key/value_json/category/is_public；敏感密钥不入此表） |
| `audit.py` | AuditLog（审计日志：操作者/动作/目标/IP/元数据） |
| `report.py` | Report（内容举报：举报人/目标/原因/处理状态） |

### app/schemas/ — Pydantic Schema（API 输入输出校验）

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `auth.py` | 认证 Schema（注册请求[密码强度+password_confirm+terms/privacy 同意与版本]/登录请求/Token 响应/用户信息响应/密码重置与修改确认） |
| `image.py` | 图片 Schema（上传意图请求、上传完成请求、ProfileUploadIntentRequest 等） |
| `profile_layout.py` | ProfileImageDisplayPatch（严格布尔 is_displayable，拒绝额外字段） |
| `selection.py` | 私密选课快照、教学班展示字段、本人确认和写入或删除的版本校验 |
| `schedule.py` | 课表 Schema（CourseSlot/EditableSlot、手工创建、版本化保存、选周对比、上传、可见性、课表架元数据重命名/存档、完整顺序排序、时段边界 ScheduleSegments） |
| `page.py` | 动态页面 Schema（页面创建/更新/响应、PageSchema/Theme） |
| `event.py` | 活动 Schema（活动创建/报名请求/响应） |
| `setting.py` | 网站设置 Schema（设置读写请求/响应） |
| `common.py` | 通用响应结构 Schema（ApiResponse 泛型、分页结构） |

### app/services/ — 业务逻辑层

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `auth.py` | 认证服务（注册、登录、会话族刷新轮换和重放撤销、审批；Argon2id + JWT） |
| `audit.py` | 管理操作的同事务审计，白名单记录状态变化并隐藏正文与敏感值，写入前自动经 `audit_chain.py` 串行封签 |
| `audit_chain.py` | 审计日志 `SHA3-256` 防篡改哈希链（PostgreSQL 咨询锁串行封签与全链完整性验证 `verify_audit_chain`） |
| `edu_grades.py` | 教务成绩快照字段级 AEAD 加密（独立 HKDF 域 `aead:edu_grades:v1` + `user_id/school_binding` AAD 封装 JSONB 密文信封，透明兼容存量明文） |
| `preselection.py` | 按学期维护目录和轮次，校验预选归属、版本与教学班，保存加密快照 |
| `selection.py` | 加密保存完整选课记录，处理版本冲突、删除后旧请求、Redis 唤醒与故障回退 |
| `course_center.py` | 读取通知中能明确识别的时间窗口，计算当前或下一轮提示 |
| `preselection_source.py` | 读取限定校方公开列表、通知和课程信息表，识别学年学期和轮次 |
| `preselection_portal_html.py` | 解析教务平台通知可见字段，校验学期、日期、校内下载地址和文件名 |
| `preselection_portal.py` | 通过专用浏览器访问教务通知和同源附件，识别登录失效并生成目录草稿 |
| `preselection_archive.py` | 核对 ZIP 条目、中文文件名与学期，只在内存中读取唯一主课表 |
| `preselection_sheet.py` | 限量读取 XLS、XLSX，归并教学班并转换节次和周次 |
| `reports.py` | 图片举报分页查询、处理与下架，同事务更新状态并记录审计 |
| `third_party_auth.py` | QQ / VDS 第三方登录与绑定服务（Redis state / PKCE code_verifier 与 pending 凭证、身份解析、绑定关系查询/解绑、OAuth 开关校验、会话签发） |
| `passkey.py` | WebAuthn / Passkeys 业务服务（`py_webauthn` 注册/登录验签、Redis 一次性挑战、Android `apk-key-hash` Origin 校验、可选管理员 MFA 与恢复码管理） |
| `otp.py` | OTP 验证码服务（生成/发送/校验；哈希存储、短时效、单次使用、用途隔离、OTP_DEV_MODE 开发模式） |
| `image.py` | 图片服务（上传意图：MIME 白名单/随机 Object Key/预签名 URL；上传完成：HEAD 复核/落库；列表/删除） |
| `image_processing.py` | 图片处理服务（下载原图 → 解码校验/防解压炸弹 → 生成 2000px 展示图 + 800px 缩略图 WebP → 上传派生图） |
| `profile_image.py` | 私有相册服务（本人前缀和存储桶校验、短期素材票据） |
| `profile_media.py` | 私有图片短期票据生成与验证，公开图片实时检查发布状态和授权 |
| `profile_layout.py` | 布局草稿服务（模块校验、素材授权、短期票据及统计） |
| `schedule.py` | 课表解析与对比算法（CourseSlot 数据类、ICS 解析、ZJUT TXT 解析、compare 对比：周次交集/同教室/冲突/空闲时段）；PDF 文件走 `schedule_pdf.py`，HTML/CSV 走 `schedule_text_import.py`，上传接口提示使用预览导入 |
| `schedule_pdf.py` | 教务 PDF 文字层解析，支持折行表头、同格多课、合并节次、跨页课程名、字段分隔和周次核验。返回 slots、warnings 和建议名称 |
| `schedule_text_import.py` | HTML/CSV 课表解析：识别「星期 × 节次」HTML 表格（含 rowspan/colspan、单双周、教室/校区），或按中英文表头别名解析 CSV；只内存解析，不保存原文 |
| `schedule_service.py` | 按用户与请求标识去重建表，防止并发完成同一上传对象。负责本人编辑与版本冲突保护、课表架管理、上传、查询、可见性与删除，公开读取时脱敏个人日程并排除存档课表 |
| `curriculum_pdf.py` | 解析培养计划文字层、跨页课程表、选修学分汇总及模块说明 |
| `curriculum_execution.py` | 无框执行计划跨页识别、学期换算、方向模块合并及完整性核查 |
| `schedule_group.py` | 课表群组服务：创建/邀请码加入/审批/退群/移除/解散、成员共享课表、逐人共同空闲/共同忙碌/单方忙碌/同教室统计，群内事件脱敏 |
| `schedule_group_meeting.py` | 多成员真实日期/作息共同空闲计算与固定时间群组邀约 |
| `schedule_config.py` | 课表功能开关默认值、严格输入校验及后端功能门控 |
| `rate_limit.py` | 限流服务（Redis 分布式计数器、原子递增+TTL、分层限流规则） |
| `site_setting.py` | 网站设置服务（SiteSetting 读写、公开配置/页脚/法律/社团介绍/注册门控/第三方登录开关聚合，敏感密钥不入此表） |
| `announcement.py` | 公告服务（公开列表：已发布+未过期+置顶在前；管理 CRUD：创建/更新/置顶/发布/删除） |
| `event.py` | 活动服务（活动 CRUD、报名/候补/取消/签到，容量控制、幂等键、候补自动递补、批量统计防 N+1） |
| `page.py` | 动态页面服务（页面 CRUD、版本快照、发布/下线、版本回滚） |
| `admin_image.py` | 图片管理服务（列表/审核/公开/标签/删除/统计，含派生图清理） |
| `avatar.py` | 头像上传服务（预签名直传/上传完成验证/旧头像清理/公开 URL 生成；头像存 public/avatars/{user_id}/ 前缀，限 5MB） |

### app/providers/ — 外部服务适配层

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `sms/aliyun.py` | 阿里云短信 Provider（SMS_PROVIDER=aliyun 时启用） |
| `qq.py` | QQ 互联 OAuth Provider（授权地址、code 换 token、OpenID/UnionID 和用户资料解析；导出 `OAuthError` 兼容别名 `QqOAuthError`） |
| `vds.py` | VDS 账户 OAuth 2.0 (PKCE S256) Provider（`account.vds.pub/authorize` 授权跳转、`open-global.vdsentnet.com/api/proxy/account/sso/{token,userinfo}` 令牌交换与用户信息解析） |
| `factory.py` | Provider 工厂（get_storage_provider / get_email_provider[EMAIL_PROVIDER=smtp→SmtpEmailProvider] / get_sms_provider / get_captcha_provider / get_human_verification_provider，按配置选择实现） |
| `storage/base.py` | 存储 Provider 抽象基类（presign_upload / presign_download / head_object / delete_object / get_object_bytes / put_object_bytes / public_url） |
| `storage/cos.py` | 腾讯云 COS 实现（单桶 public/private 前缀隔离、asyncio.to_thread 包装同步 SDK） |
| `storage/__init__.py` | Python 包标记（空文件） |
| `email/base.py` | 邮件 Provider 抽象 + LogEmailProvider（开发模式：打印不真发） |
| `email/smtp.py` | SMTP 邮件 Provider（飞书企业邮箱 SSL，HTML 模板：OTP/注册待审批/审批通过/审批拒绝/测试） |
| `email/__init__.py` | Python 包标记（空文件） |
| `sms/base.py` | 短信 Provider 抽象 + LogSmsProvider（开发模式：打印不真发） |
| `sms/__init__.py` | Python 包标记（空文件） |
| `captcha/base.py` | 验证码 Provider 抽象 + NoopCaptchaProvider（占位，未接入真实验证码服务） |
| `captcha/__init__.py` | Python 包标记（空文件） |
| `human_verification/base.py` | 人机验证 Provider 抽象 + NoopHumanVerificationProvider（占位，未接入真实人机验证） |
| `human_verification/__init__.py` | Python 包标记（空文件） |

### app/workers/ — 后台任务

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `image_worker.py` | PostgreSQL 持久任务领取、租约续期、有限重试与 worker 生命周期 |
| `preselection.py` | 按配置启动、停止选课通知定时检查 |
| `README.md` | 图片 worker 的持久任务、租约、重试与资源约束说明 |

### app/utils/ — 工具函数

| 文件 | 用途 |
|---|---|
| `__init__.py` | 通用工具（请求 ID 生成、日志脱敏：邮箱/手机号/IP 脱敏函数） |

### migrations/ — Alembic 数据库迁移

| 文件 | 用途 |
|---|---|
| `env.py` | Alembic 迁移环境配置（数据库连接、target_metadata、迁移模式） |
| `script.py.mako` | 迁移脚本自动生成模板 |
| `versions/81c6d451559a_init_tables.py` | 初始建表迁移（15 张业务表 + alembic_version） |
| `versions/64b8838cd73c_add_profile_image_fields.py` | 迁移：添加私有相册图片字段 |
| `versions/9394e2a89de2_add_photographer_application_fields.py` | 迁移：添加摄影师申请字段（applied_role/application_reason/application_portfolio） |
| `versions/131029fbb8f9_add_schedule_name_and_format.py` | 迁移：添加课表 original_name / format 字段 |
| `versions/0addd5ed14cc_add_user_bio_avatar.py` | 迁移：添加用户 bio / avatar_url 字段 |
| `versions/4f8a2c7d91b3_add_profile_layout.py` | 新增 profile_layouts 表及 profile_images.is_displayable 列/索引，承接 0addd5ed14cc |
| `versions/e7f3a91b2d44_add_user_third_party.py` | 新增 user_third_parties 表及 provider 身份/UnionID/用户索引，承接 4f8a2c7d91b3 |
| `versions/2b7e4c9d1a60_add_user_legal_consent.py` | users 新增 terms_version / privacy_version / legal_accepted_at，承接 e7f3a91b2d44 |
| `versions/7b3d1c8a4f20_add_schedule_appointments.py` | 节次预约原型的建表迁移（后续由 af1c280b769e 汇合/升级） |
| `versions/af1c280b769e_dated_meals.py` | 汇合 main 迁移，升级到日期日程；遇到非空的旧原型预约会停止 |
| `versions/c4a91e7d2b60_add_schedule_archive.py` | 课表架：schedules.is_archived（默认 false），存档课表不参与公开查询 |
| `versions/e9b2f7c4a1d0_add_schedule_sort_order.py` | 课表架拖动顺序 schedules.sort_order（默认 0），GET /schedule/mine 按此排序 |
| `versions/a7d2e9c14b83_add_schedule_groups.py` | 课表群组 schedule_groups / schedule_group_members（邀请码、审批、成员共享课表） |
| `versions/b81e6a24f903_refresh_token_family.py` | 为已有和新会话添加会话族及索引，支持刷新令牌重放检测 |
| `versions/d34a81e7b9c2_image_processing_jobs.py` | 图片任务表与旧的未完成图片任务恢复 |
| `versions/f28c7d34a901_legacy_session_default.py` | 旧版实例写入会话时提供数据库端会话族默认值 |
| `versions/a8c4e2f19b03_add_user_uid.py` | 为用户表新增按创建时间递增的唯一短编号 `uid`（序列 `users_uid_seq`，从 1 开始） |
| `versions/b9d5f3a21c04_add_user_ip_fields.py` | 为用户表新增 `register_ip`（注册 IP）与 `last_login_ip`（最后登录 IP） |
| `versions/88e5c3214afd_private_grade_snapshots.py` | 新增按用户唯一的 `edu_grade_snapshots` |
| `versions/c7a1e9b42d18_widen_third_party_tokens_to_text.py` | 将 `user_third_parties.access_token` 与 `refresh_token` 由 `VARCHAR(512)` 无锁扩列为 `TEXT` 以承载 AES-256-GCM AEAD 密文 |
| `versions/d4f8c2a19e30_add_passkeys_and_recovery_codes.py` | 新建 `user_passkeys` 与 `user_recovery_codes` 表支撑 WebAuthn Passkeys 与可选管理员 MFA |
| `versions/e9c3b7a14f52_add_audit_hash_chain.py` | 为 `audit_logs` 增加 `chain_seq`、`prev_hash`、`entry_hash` 支撑 `SHA3-256` 防篡改哈希链 |
| `versions/3d41f907a621_course_preselection.py` | 增加课程目录、私有预选、同步状态三表与初始检查状态 |
| `versions/8f2c1a9d4e71_add_vds_profile_fields_to_users.py` | 在 `users` 表新增 VDS 原始资料与展示偏好字段（`vds_uid` / `vds_nickname` / `vds_username` / `vds_avatar_url` / `use_vds_nickname` / `use_vds_avatar`） |
| `versions/f4b2d6c89031_private_course_selections.py` | 在 `8f2c1a9d4e71` 后新增 `course_selections`，按账号与学期保存密文、版本和同步时间 |

### scripts/ — 生产运维与配置脚本

| 文件 | 用途 |
|---|---|
| `create_admin.py` | 管理员初始化脚本：账号不存在时创建；账号已存在时确保 `admin` 角色、`active` 状态和 `is_active=true`；仅传入 `--reset-password` 时重置密码 |
| `reconcile_image_jobs.py` | 默认只统计未入队图片；旧 Worker 完全停止后可显式执行幂等补偿 |
| `encrypt_third_party_tokens.py` | 幂等回填脚本：将存量 `user_third_parties` 中的明文 OAuth 令牌加密升级为 `enc:v1:`（AES-256-GCM + AAD） |
| `encrypt_edu_grades.py` | 幂等回填脚本：将存量 `edu_grade_snapshots.grades` 明文 JSONB 数组加密升级为 `AES-256-GCM + AAD` 密文信封 |
| `check_preselection.py` | 只读试跑校方通知发现、附件链接下载和实际课程表解析，输出结果摘要 |
| `sync_preselection_webvpn.py` | 专用教务浏览器登录、只读验收、单次发布和定时同步入口 |
| `backfill_audit_chain.py` | 幂等回填脚本：按 `(created_at, id)` 顺序为存量 `audit_logs` 补齐 `SHA3-256` 哈希链并即刻验链 |
| `setup_cos_cors.py` | 配置 COS 桶 CORS 规则（允许前端直传 PUT/POST，前端上传必需） |
| `setup_cos_public_read.py` | 配置 COS public/ 前缀公有读策略（公开图片可匿名访问） |

#### scripts/dev/ — 手工联调与冒烟脚本（仅开发/测试环境使用）

| 文件 | 用途 |
|---|---|
| `dev/cos_smoke_test.py` | COS 连通性冒烟测试（验证 SecretId/SecretKey/Bucket 配置正确） |
| `dev/verify_cos_cors.py` | 验证 COS CORS 配置是否正确生效 |
| `dev/e2e_auth_test.py` | 认证端到端测试（含每步滑块验证、协议同意字段；注册 → 邮箱/手机验证 → 管理员审批 → 登录 → 刷新令牌） |
| `dev/e2e_upload_test.py` | 图片上传端到端测试（预签名直传 → upload-complete → 列表验证） |
| `dev/e2e_processing_test.py` | 图片处理端到端测试（上传 → worker 生成缩略图/展示图 → 派生图验证） |
| `dev/e2e_profile_album_test.py` | 私有相册端到端测试脚本；执行前需核对是否与当前短期票据接口一致 |
| `dev/e2e_profile_real_test.py` | 个人空间真实链路端到端测试（完整 Profile 流程验证） |

### tests/ — 单元测试

| 文件 | 用途 |
|---|---|
| `__init__.py` | Python 包标记（空文件） |
| `test_auth.py` | 认证测试（注册/登录/Token 刷新/权限） |
| `test_schedule.py` | 课表对比算法测试（周次交集/同教室检测/时间冲突判定） |
| `test_schedule_editing.py` | 编辑 API 契约测试：保存/重读/删除、版本冲突、本人权限、公开日程隐私、字段边界、旧数据兼容、按周占用，以及课表架重命名/存档/恢复、存档排除公开查询、拖动排序完整顺序校验和时段边界默认/乱序校验 |
| `test_schedule_pdf.py` | PDF 解析测试：同格多课、跨页名称拼接、列映射、缺周次告警、PDF 预览接口响应与错误码 |
| `test_schedule_groups.py` | 群组测试：逐人忙闲统计、真实 PostgreSQL 上的创建/加入/审批/共享/移除/解散流程与隐私脱敏 |
| `test_group_meeting.py` | 多人空闲、隐私、逐人接受、冲突复核、取消和婉拒的 PostgreSQL 事务测试 |
| `test_admin_schedule.py` | 本地 PostgreSQL 事务回滚集成测试：配置权限、功能门控、公开配置、聚合概况与审计 |
| `test_admin_audit.py` | 审计权限、管理操作覆盖、分页筛选、敏感字段保护与写入失败回滚集成测试 |
| `test_admin_dashboard_reports.py` | 仪表盘、举报处理、账号权限和审计 PostgreSQL 集成测试 |
| `test_schedule_parser.py` | 课表解析测试：ICS 时区/整日事件/COUNT/UNTIL/INTERVAL/重复单次事件合并/全局周基准/地点变体/无有效事件，以及 ZJUT TXT、HTML 表格 rowspan、CSV 表头别名与节次映射 |
| `test_curriculum_pdf.py` | 有框与无框计划的列匹配、跨页、学年学期、方向去重、异常拒绝和鉴权预览接口契约 |
| `test_grade_snapshot.py` | 本地 PostgreSQL 成绩快照测试，验证读写隔离、版本冲突和原子替换 |
| `test_course_center.py` | 验证轮次、开放时间边界和通知时间歧义处理 |
| `test_selection.py` | 合成选课快照校验和隔离 PostgreSQL、Redis 测试，验证密文归属、账号及学期隔离、删除与版本保护、双设备通知及故障回退 |
| `test_preselection.py` | PostgreSQL 回滚测试，覆盖管理权限与审计、预览发布、账号隔离、轮次更新与目录保留 |
| `test_preselection_source.py` | 模拟校方网页和下载响应，验证来源限制、通知时间及异常 |
| `test_preselection_portal_html.py` | 教务系统标题截断、学期、选课轮次和下载地址验证 |
| `test_preselection_portal.py` | 专用目录、登录过期停机、Chromium 离线回放与同源附件解析测试 |
| `test_preselection_archive.py` | 合成选课 ZIP 验证中文名称、主表选择、路径、压缩包损坏和限制 |
| `test_preselection_sheet.py` | 合成 Excel 的多表头、时间、空值、隐私和大小边界回归 |
| `test_image_processing.py` | 图片处理测试（WebP 生成/尺寸裁剪/防解压炸弹/非法文件拒绝） |
| `test_client_image_compression.py` | 客户端压缩直传、摄影师/管理员无损原图 RBAC 守卫、512B 魔数校验与服务端 Worker 兜底回归测试 |
| `test_image_jobs.py` | 图片任务事务、租约恢复、重试、权限和审计测试 |
| `test_runtime_readiness.py` | PostgreSQL/Redis 就绪与失败响应测试 |
| `test_permissions.py` | 权限矩阵测试（各角色操作权限验证） |
| `test_profile_layout.py` | 个人主页布局路由/service 契约测试（发布/丢弃、主题范围与素材授权、本人素材清单、匿名公开页隐私与统一 404；DB/存储为测试替身） |
| `test_security_controls.py` | Cookie 来源校验及 PostgreSQL 会话族重放回归测试 |
| `test_vds_oauth.py` | VDS 账户 OAuth Provider 纯单元测试（PKCE S256、授权跳转参数、`httpx.MockTransport` 换取令牌与用户信息解析、未配置 503 与异常分支） |
| `test_external_images.py` | 外部 HTTPS 图片 URL 安全校验、公开图库与个人私有相册外链解析及删除跳过 COS 测试 |
| `test_events.py` | 活动列表与详情可选认证测试（未登录公开浏览、草稿 404、无效 Token 401、已登录报名状态与未登录报名拦截） |
| `test_user_uid.py` | 用户自增短编号 `uid` 顺序分配与 `UserOut` / `/auth/me` 序列化测试 |
| `test_user_ip.py` | 可信代理 IP 提取（`get_client_ip`）、注册 IP 与最后登录 IP/时间记录测试 |
| `test_captcha.py` | 滑块验证码服务端渲染测试（挑战不泄露 `gap_x`、正确位置通过与重放拦截、错误消费、限流 429） |
| `test_security_fixes.py` | 安全加固回归测试（反代限流 IP、找回密码人机校验与防枚举、OAuth 原子消费与绑定失败锁定、OTP 行锁、生产密钥守卫、审计 IP、活动幂等键隔离、停用账号刷新拦截） |
| `test_input_guards.py` | 输入安全校验测试（动态页 URL 协议白名单、上传完成服务端桶与大小校验、头像 URL 协议校验） |
| `test_bugfixes_batch1.py` | 异常与并发稳定性回归测试（`parse_weeks` 上限、SMTP HTML 转义、`busy_intervals` 越界保护、QQ OAuth 502 包装、OTP 发送失败不误锁冷却） |
| `test_change_password.py` | 修改密码测试（当前密码校验、强度/一致性检查及仅撤销本人其他会话） |
| `test_image_delete.py` | 图片删除权限与对象存储清理测试（本人可删、他人禁止越权删除） |
| `test_native_auth.py` | 原生 App 认证与安全测试（`NATIVE_APP_ORIGINS` + `X-Auth-Transport: body` 隔离、`/auth/check-username`、OAuth `app_` state 标记与刷新令牌隔离、`/app/release` 离线签名清单读取） |
| `test_crypto_hardening.py` | 后端密码学加固单元测试（HKDF-SHA512 域分离、AES-256-GCM + AAD 防替换/防篡改、盲索引与刷新/OTP/JWT 双轨平滑兼容、Argon2id 重哈希检测） |
| `test_passkeys.py` | WebAuthn / Passkeys 与可选管理员 MFA 单元测试（RP ID / Android APK Hash Origin、注册/免密登录/防重放、一次性恢复码消费与原生刷新令牌隔离） |
| `test_audit_chain.py` | 审计日志 `SHA3-256` 哈希链单元测试（正常验链、字段篡改检出、中间删行序号断裂检出、未入链行告警） |

### furry_zjut_backend.egg-info/ — 本地 pip 可编辑安装元数据（自动生成，已 gitignore）

| 文件 | 用途 |
|---|---|
| `PKG-INFO` | 包元数据（pip install -e . 自动生成，描述/版本/依赖） |
| `requires.txt` | 依赖列表（从 pyproject.toml 提取的运行时依赖） |
| `SOURCES.txt` | 源文件清单（pip 收集的全部源文件路径） |
| `top_level.txt` | 顶层模块名（标识包名） |
| `dependency_links.txt` | 依赖链接（通常为空） |

---

## deploy/ — 部署配置

| 文件 | 用途 |
|---|---|
| `nginx/api.example.com.conf` | Nginx API 站点配置模板（TLS 1.2/1.3、`X25519MLKEM768` 后量子密钥交换、关闭 0-RTT 与 Session Tickets、HSTS/API CSP 安全头、支持 `captcha`/`app/release` 分流至 Go 边缘网关 `127.0.0.1:8081`，其余反代 `127.0.0.1:8000`） |
| `nginx/www.example.com.conf` | Nginx 前端站点配置模板（SPA fallback try_files、静态资源缓存） |
| `systemd/furry-zjut-api.service` | systemd 服务单元（uvicorn 1 Worker、User=furry、NoNewPrivileges、PrivateTmp 等安全加固） |
| `systemd/furry-zjut-edge.service` | Go 边缘网关 `zl-edge` systemd 单元（复用 `/etc/furry-zjut/api.env`、监听 `127.0.0.1:8081`、`MemoryMax=128M`、`ProtectSystem=strict`） |
| `systemd/furry-zjut-image-worker.service` | Go 独立图片处理 Worker `zl-image-worker` systemd 单元（`Nice=10`、`CPUQuota=120%`、`MemoryMax=384M`，独立消费 `image_processing_jobs`） |
| `systemd/furry-zjut-backup.service` | systemd 一次性备份单元（调用 `backup-furry-zjut.sh` 执行 `age MLKEM768-X25519` 加密备份，保留 14 天） |
| `systemd/furry-zjut-backup.timer` | systemd 定时备份触发器（每日凌晨 03:30 + 15 分钟随机抖动，Persistent 补跑） |
| `scripts/backup-furry-zjut.sh` | `pg_dump` 流式 `age`（支持 `MLKEM768-X25519` 后量子公钥文件）加密备份、SHA-256 校验、14 天滚动清理与可选异地上传钩子 |
| `scripts/verify-backup-furry-zjut.sh` | 校验备份并恢复到预先创建的空验证数据库 |
| `edgeone/README.md` | EdgeOne Pages 部署说明（SPA fallback 配置、构建发布流程） |

---

## go-edge/ — Go 轻量边缘网关（`zl-edge`）

| 文件 | 用途 |
|---|---|
| `go-edge/go.mod` / `go-edge/go.sum` | Go 模块定义与纯 Go 依赖锁（`go-redis/v9`、`pgx/v5`、`golang.org/x/image`、`gen2brain/webp`，零 CGO） |
| `go-edge/README.md` | Go 边缘网关与独立图片 Worker 构建、交叉编译（`linux/amd64`）与灰度切流/回滚说明 |
| `go-edge/cmd/zl-edge/main.go` | 边缘网关入口：载入共享环境配置、初始化 Redis/PostgreSQL 池与 COS 客户端、挂载阶段 1–3 与 5 路由并优雅停机（SIGINT/SIGTERM） |
| `go-edge/cmd/zl-image-worker/main.go` | 独立图片处理 Worker 入口：消费 PostgreSQL `image_processing_jobs` 租约队列，内置定时孤儿任务轻量巡检（默认 10 分钟/5 分钟保护期）与 `-reconcile`（`-apply -old-workers-stopped`）手动漏单补齐 |
| `go-edge/internal/imgworker/processor.go` / `store.go` / `worker.go` / `worker_test.go` | 零 CGO WebP 派生图生成器（解码前防解压炸弹、Catmull-Rom 缩放、有损 WebP `quality=85/method=6`）、PG `SKIP LOCKED` 租约心跳队列、漏单对账与单元测试 |
| `go-edge/internal/config/config.go` | 读取与 Python 共用的 `/etc/furry-zjut/api.env` 环境变量（含 `DATABASE_URL` 协议归一化、`REDIS_URL`、`COS_*`、`PUBLIC_ASSET_BASE_URL`、`EDGE_*`、`SECRET_KEY` 等） |
| `go-edge/internal/crypto/hkdf.go` / `aead.go` | 与 Python `core/security.py` 字节级一致的 `HKDF-SHA512` 域分离派生与 `enc:v1:` `AES-256-GCM + AAD` 双向加解密 |
| `go-edge/internal/auth/access.go` | 与 Python `services/auth.py` 一致的 `jwt:access` HS256 双轨 Access Token 校验器（含灰度截止时间兼容） |
| `go-edge/internal/cos/client.go` / `keys.go` / `client_test.go` | 纯 Go 腾讯云 COS V5 签名流式 GET / PUT 上传 / `PresignPut` 预签名 / `HeadObject` / `Range 0-511` 魔数读取、派生 Key 规则与公开 CDN URL 拼接（支持 `COS_DEV_PREFIX`）及测试 |
| `go-edge/internal/media/ticket.go` / `layout.go` / `store.go` / `handler.go` / `handler_test.go` | 私有相册 `/api/v1/profile/media/{id}/{variant}` 32 KiB 零缓冲流式代理（HS256 双轨验签、PG 单次 JOIN 权限与公开布局校验、512B 图片魔数嗅探）及测试 |
| `go-edge/internal/selection/hub.go` / `schema.go` / `store.go` / `handler.go` / `handler_test.go` | 选课实时同步单连接 Redis `PSUBSCRIBE` 扇出中心、严格字段校验、PG 行锁加密读写、按用户限流与并发等待上限及测试 |
| `go-edge/internal/preselection/round_window.go` / `store.go` / `handler.go` / `handler_test.go` | 选课中心只读网关：`/educlient/preselection/catalog/{term}` 按 `(term, revision)` 零拷贝原始 JSON + 预压缩 gzip 缓存（singleflight 合并并发击穿）与 `/notices` 轮次窗口实时计算及测试 |
| `go-edge/internal/publicread/cache.go` / `store.go` / `handler.go` / `handler_test.go` | 首屏高频公开只读网关（`/site/*`、`/club/{intro,stats}`、`/announcements/published`、`/pages/{slug}`、`/images/` 与 `/images/{id}`）：有界短 TTL 内存缓存、共享 Redis `club:stats:v1` 与单次 JOIN 画廊查询及测试 |
| `go-edge/internal/upload/magic.go` / `store.go` / `handler.go` / `handler_test.go` | 图片直传签发与核验落库（`/images/upload-{intent,complete}`、`/profile/me/images/upload-{intent,complete}`）：摄影师/管理无损权限守卫、并发 COS `HEAD` + `Range` 魔数核验、原子写库、实时缓存失效与 Worker 兜底及测试 |
| `go-edge/internal/httpx/response.go` / `middleware.go` | FastAPI 兼容 JSON 信封、严格 CORS 白名单、环回反代真实 IP 提取、`X-Request-ID` 与耗时响应头 |
| `go-edge/internal/ratelimit/limiter.go` | 与 Python 共用 `ratelimit:{scope}:{ip|user}:{bucket}` 键格式的 Redis 固定窗口限流器（故障失败开放） |
| `go-edge/internal/captcha/puzzle.go` / `handler.go` / `handler_test.go` | 纯 Go 滑块拼图渲染、Redis `GETDEL` 原子一次校验、Bing 背景内存缓存及单元测试 |
| `go-edge/internal/apprelease/handler.go` / `handler_test.go` | `/api/v1/app/release` 离线 `ML-DSA-65` 签名清单读取与 `mtime+size` 零重启热缓存及测试 |
| `go-edge/internal/server/server.go` / `server_test.go` | HTTP 路由装配（`/healthz`、`/readyz`、`/api/v1/{health,ready}`、阶段 1–3 与 5 全量路由，精确匹配 `{$}` 防越权截获）与中间件测试 |

---

## docs/ — 项目文档

| 文件 | 用途 |
|---|---|
| `API.md` | 默认 OpenAPI 的 159 个路径 / 187 个方法端点及函数索引，包括审计 SHA3-256 验链、WebAuthn Passkeys、原生 App 发布清单、用户名查重、社团统计、成绩快照、培养计划 PDF 预览、课表导入、选课预排与本人选课记录同步、外链 HTTPS 图片添加 |
| `WHATFILE.md` | 本文件 — 项目全部文件用途索引 |
| `SECURITY.md` | 安全基线与加固台账（上线前 15 项检查清单、HKDF/AEAD、WebAuthn Passkeys、TLS 1.3 PQC、`age` 后量子备份、审计 `SHA3-256` 哈希链与 Android App Hybrid PQC） |
| `UPDATE.md` | 开发进度与历史版本更新记录 |

---

## design/ — 静态视觉参考稿（不参与构建）

| 目录 | 用途 |
|---|---|
| `design/motion-v2/` | 纸感手账 × 薄荷暖橙视觉系统静态高保真参考稿与 `设计说明-v2.md`（不参与 `frontend` 构建） |

### docs/ 文档变更记录（2026-11-19，历史）

| 文档 | 当次更新内容 |
|---|---|
| `README.md` | 新增第三方登录/法律页面/图片代理说明、端口与 URL 对照、2026-11-19 变更总览；修正迁移 head 与 API 数量 |
| `API.md` | 新增 QQ OAuth、第三方绑定、后台 OAuth 测试接口；更新 Cookie 会话、协议同意、代理域 URL、前端函数与服务索引 |
| `WHATFILE.md` | 登记 9 个新增文件、6 个新增环境变量、2 个迁移、6 个 Tab 设置页及 QQ/法律页文件 |
| `SECURITY.md` | 补充 7 天 Cookie、CSRF/CORS、QQ state、回调域名白名单、私有图片代理访问策略 |

后续变更以 `docs/UPDATE.md` 和 `docs/API.md` 为准；本表仅保留 2026-11-19 的历史记录。

### 课表约定（旧约饭后端保留）

| 项目内路径 | 用途 |
|---|---|
| backend/app/models/schedule_appointment.py | 预约、参与者（本人课表、选择、最终确认、站内提醒）、账号级日期日程 |
| backend/app/services/meal_times.py | 教学周转日期、合并课程与日程占用、缓冲计算和候选排序 |
| backend/app/services/schedule_appointment.py | 邀约授权与流转、确认写入、取消清理、日程与提醒查询；对比页固定时间约定（按周/星期/节次换算、接受即写双方日程） |
| backend/migrations/versions/7b3d1c8a4f20_add_schedule_appointments.py | 本地节次原型的建表历史 |
| backend/migrations/versions/af1c280b769e_dated_meals.py | 汇合 main 迁移，升级到日期日程；遇到非空的旧原型预约会停止 |
| backend/tests/test_meal_planner.py | 分钟边界、真实 PostgreSQL 上的 API 流程、隐私、失效与回滚验证 |
| backend/tests/test_schedule_meetup.py | 对比页固定时间约定的真实 PostgreSQL 流程：创建、接受即写双方日程、取消清理 |
| frontend/src/components/schedule/CalendarAgenda.vue | 本人按日期查看、新增、编辑、删除一次性日程；日程卡统一青色并可点击定位到对应周次课表，已确认约定显示参与人头像，悬浮上浮 |
| backend/app/services/schedule_timing.py | 课表作息 1–24 节的生成/校验、默认 12 节兼容、时段边界默认/规范化，以及给约饭匹配使用的教学日历转换 |
