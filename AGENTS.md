# 啫喱福瑞圈（ZL Furry / 啫喱小站）— AI 网页设计与工作规范

> 本文件是面向 AI 助手与开发者的**工作总入口**。读取本文件即可了解项目各文档分工、工程边界、以及如何按统一视觉与交互规范设计和修改网页。

---

## 一、项目文档地图（开始工作前必读）

| 文档 | 用途 | 何时读取 / 更新 |
|---|---|---|
| [README.md](README.md) | **项目介绍与部署启动手册**（核心功能、技术栈、本地 Docker/前后端启动、生产部署概览） | 环境搭建、启动服务、查看端口与部署边界时读取 |
| [PAYLOAD.md](PAYLOAD.md) | **Android App 编译、签名与发版手册**（Capacitor 9、Hybrid PQC 签发、`build-release.ps1`、MuMu 验收与防踩雷清单） | 编译、调试、重打或发版 Android APK 时必读 |
| [DESIGN-BRIEF.md](DESIGN-BRIEF.md) | **页面功能与交互说明书**（非技术视角：各角色权限、页面清单与用户操作流程） | 设计新页面或梳理业务交互流程时必读 |
| [docs/API.md](docs/API.md) | **前后端接口与内部函数契约**（`/api/v1`、前端封装、原生插件、服务函数） | 联调前核对。变更路径、参数、请求头、返回值、错误码或重试行为时同步更新，区分 HTTP 和设备本机接口 |
| [docs/SECURITY.md](docs/SECURITY.md) | **安全基线与现网风险台账**（15 项基线、Cookie/OAuth 会话、代理域风险、脱敏与留存） | 涉及认证、上传、隐私、权限或安全加固时必读与同步 |
| [docs/WHATFILE.md](docs/WHATFILE.md) | **全仓库文件用途索引**（前后端/脚本/文档逐文件说明） | 定位文件时读取；**新增、重命名或删除文件时必须同步** |
| [docs/UPDATE.md](docs/UPDATE.md) | **开发进度与版本更新记录**（阶段状态与历史变更归档） | 了解历史改动或完成阶段性功能后追加记录 |

---

## 二、部署边界与工程硬规范

1. **前后端分离架构**：
   - 前端为 Vue 3 + TypeScript + Vite + Tailwind CSS + Pinia + Vue Router，构建后部署至 **腾讯云 EdgeOne Pages**（由 `main` 分支触发）。
   - 后端为 Python 3.11+ + FastAPI + SQLAlchemy 2.x + Alembic，与 PostgreSQL、Redis 共同部署在 **宝塔 2C2G 服务器**（Nginx 反向代理 + systemd）。
   - 文件二进制存放在腾讯云 COS（`public/` 与 `private/` 前缀隔离），数据库仅保存元数据和对象 Key。
2. **代码分层与安全底线**：
   - 后端严格分层：Router 只处理 HTTP 层，Service 处理业务规则，Provider 封装外部服务（COS/SMTP/SMS/OAuth），Model 与 Schema 不混用。
   - 权限必须由后端逐请求校验，不能仅靠前端路由守卫或隐藏按钮；所有管理修改与敏感操作需入审计日志。
   - 前端不得硬编码示例数据替代真实 API 响应；不得绕过滑块人机验证、协议同意或错误信封处理。
3. **分支与发布约定**：
   - 在功能分支（如 `feat/*`）开发与本地验证；**仅在用户明确要求时**才合并并推送到 `main`（避免误触发 EdgeOne Pages 线上发布）。
   - `design/` 目录（若存在于设计分支）仅用于静态高保真视觉对照，**不参与 `frontend` 构建**。

---

## 三、AI 网页设计规范（纸感手账 × 薄荷暖橙）

所有新页面开发与旧页面改造，必须以 **当前线上前端（`frontend/src/`）** 与 **[DESIGN-BRIEF.md](DESIGN-BRIEF.md)** 为蓝本，严格遵守以下视觉与组件规范。

### 3.1 美术气质与设计令牌

- **一句话定位**：**像一本摊在桌上的社团手账**——纸白底、墨绿字、薄荷与暖橙做记号，内容像贴纸和便签一样贴在纸面上，温暖、毛茸茸、有校园日常感，但不过度甜腻。
- **令牌唯一来源**：[frontend/src/assets/main.css](frontend/src/assets/main.css) 顶部的 `:root` 变量与 [frontend/tailwind.config.js](frontend/tailwind.config.js)。**禁止在 `.vue` 文件中另起一套色板或残留紫罗兰旧色（如 `#6B5CE7`、`#F0A6C8`、`#1F1B33`）**。

| 语义 | CSS 变量 / Tailwind Token | 色值 | 用途 |
|---|---|---|---|
| 纸白底 | `--paper` / `bg-canvas` | `#FAFBFA` | 页面主背景（叠加极轻纸张噪点纹理） |
| 浅薄荷灰 | `--paper-deep` / `bg-cream` | `#EFF5F2` | 次级区块底、页脚与浅背景 |
| 卡片白 | `--card` | `#FFFFFF` | 贴纸卡片、表单容器、弹窗底色 |
| 墨绿主文字 | `--ink` / `text-ink` | `#263531` | 正文、标题、描边、按钮文字与硬阴影轮廓 |
| 次文字 | `--sub` / `text-sub` | `#4E625C` | 说明文案、副标题、导航常规态 |
| 弱文字 | `--faint` / `text-faint` | `#5C746E` | 时间戳、辅助提示、占位说明 |
| 薄荷绿 | `--mint` / `--mint-soft` | `#6FC7B1` / `#E2F3EE` | 可用、已通过、自己的状态提示与柔和底纹 |
| 森林绿 | `--sky` / `primary` | `#2F7D63` | 输入框聚焦高亮、强调链接、主色语义 |
| 暖橙 | `--orange` / `--orange-deep` | `#E5A45C` / `#C9853D` | 主行动按钮（`.btn-primary`）与少量视觉重心（单屏建议不超过两处） |
| 蜂蜜黄 | `--honey` / `--honey-soft` | `#F2C983` / `#FBF0DD` | 选中态胶囊、置顶便签、标题荧光笔划线、提示条 |
| 警告/错误红 | `blush` | `#C9605A` | 表单校验错误、危险提示 |
| 贴纸阴影 | `--shadow` | `#D6E1DD` | 卡片硬偏移阴影 |

### 3.2 字体排版

- **标题字体**：`font-display`（`--font-display`：幼圆 / 鸿蒙圆润无衬线），用于页面主标题、区块标题与品牌名。
- **正文字体**：`font-sans`（`--font-body`：HarmonyOS Sans SC / Noto Sans SC / PingFang SC），正文 13–15px，行高 1.7–1.9。
- **手写批注**：`font-hand`（`--font-hand`：楷体），用于拍立得图注、手账批注、印章与小贴士，少量点缀即可。

### 3.3 核心组件与“框”的规范

禁止在 `.vue` 文件中重复手写已有公共类的内联长串 class，优先复用 [main.css](frontend/src/assets/main.css) 的 `@layer components`：

1. **顶部导航栏（`.topbar`）**：
   - 桌面高 `62px`、移动端 `56px`，`position: sticky; top: 0;`。
   - 必须保留 `backdrop-filter: blur(24px) saturate(1.3)` + 半透明纸白底（`rgba(250,251,250,.55)`，滚动加深）+ `::before` 自上而下白色渐变 + `1px` 底部分隔线，**严禁用不透明底色覆盖或降低模糊度**。
   - 下拉账号菜单与消息通知面板通过 `<Teleport to="body">` 脱离导航栏层叠上下文。
2. **卡片（`.glass-card` / `.note-card`）**：
   - `.glass-card`：2px 墨色描边（`--ink`）、圆角 `24px`、硬偏移阴影 `6px 7px 0 var(--shadow)`。
   - `.note-card`：便签卡（圆角 `18px`、hover 轻微上浮微斜），置顶态加 `.pinned`（蜂蜜黄浅底 + 墨色描边）。
   - 拍立得/图片格：白色相框 + 2px 墨色描边 + 轻微歪斜（`-2deg ~ 2deg`）+ 可选条纹胶带装饰。
3. **按钮与贴纸标签**：
   - `.btn-primary`：胶囊 `999px`、2px `--ink` 描边、暖橙底、硬阴影 `3px 4px 0 var(--ink)`，hover 左上微抬并轻微旋转 `-1deg`。用于**确认、提交、保存、报名**等执行动作。
   - `.btn-ghost`：同尺寸纸白胶囊，用于**取消、返回、次要跳转**。
   - `.btn-sm*` / `.btn-xs*`：表格与卡片内紧凑操作按钮；`.sticker` / `.link-sticker` / `.tag-badge*`：手账贴纸与虚线标签；状态徽章统一引用 `frontend/src/utils/statusStyles.ts`。
4. **表单输入框与弹窗**：
   - `.input`：1.5px `--line-strong` 描边、圆角 `12px`、白底；聚焦时描边变 `--sky` 并加 3px 薄荷色外环。移动端 `< 768px` 强制 `16px` 字号防 iOS 自动放大。
   - `.dialog-overlay`：固定全屏遮罩 `rgba(38,53,49,.34)` + `blur(24px)`。
   - 全站提示与确认统一使用 `useDialog()`（`showToast` / `showConfirm`），**禁止使用原生 `alert()` / `confirm()`**。
5. **图形母题与禁止项**：
   - 装饰母题：爪印、条纹胶带、拍立得、便签、虚线框、扇形毛边（`.fur-edge` / `.footer-fur`）。
   - 占位图统一用 `ImagePlaceholder.vue`（几何色块 + 爪印）。
   - **严禁出现**：紫罗兰 SaaS 风、暗色玻璃拟态、高饱和霓虹渐变、AI 生成的“假活动现场图”、任何吉祥物或兽设角色立绘、真实未授权人物照片。

### 3.4 动效与交互细节

- 动效统一通过 [frontend/src/composables/useMotion.ts](frontend/src/composables/useMotion.ts)（滚动揭示、磁吸按钮、3D 轻倾斜、滚动爪印进度）与 CSS 关键帧实现，**不引入 GSAP 等外部重型动画库**。
- 进入动效以 `12–18px` 位移 + 轻微错峰为主，禁止持续呼吸光晕、360° 炫目旋转或过度弹跳。
- 所有动画必须尊重 `@media (prefers-reduced-motion: reduce)`，退化为静态展示。

---

## 四、全站页面与角色规范（对照 `DESIGN-BRIEF.md`）

| 路由 | 页面文件 | 权限 | 视觉与交互要点 |
|---|---|---|---|
| `/` | `Home.vue` | 公开 | 两栏 Hero（荧光笔划线标题 + 拍立得拼贴 + 爪印圆章 + 毛边）、跑马灯、社团简介、便签公告、课表对比预览、精选图库与灯箱 |
| `/about` | `About.vue` | 公开 | 社团故事（`/club/intro`）、社团统计（`/club/stats`）、“可爱的大家”随机成员网格（点击自己直接进 `/profile`）与加入指引 |
| `/gallery` | `Gallery.vue` | 公开浏览；上传需摄影师+ | 标签筛选胶囊、搜索、图片墙、灯箱详情与下载；摄影师/管理员显示上传弹窗入口（支持本地上传与公网 HTTPS 外部 URL 双模式） |
| `/events` | `Events.vue` | 公开 | 活动卡片（报名/候补/取消/签到，含幂等键）与置顶/历史公告列表 |
| `/schedule` | `Schedule.vue` | 成员 | 网站与 App 的「课表」入口。共享 `AcademicNav` 切换我的课表、选课和学业。保留 Android 教务导入 `?import=school`、ICS/TXT/PDF/HTML/CSV 和电脑扩展导入、私有课表架（命名/存档/拖拽排序）、周网格拖拽编辑、作息设置、群组逐人对比与固定时间邀约 |
| `/educlient` | `EduClient.vue` | 成员 | `?system=zstu` 进入学业（成绩快照、培养计划核查）。`?system=zstu&plan=1` 直达选课中心、选课通知、预排与待选清单。预选无需校方登录。连接学校核对与逐班申请使用电脑扩展或 Android 独立教务窗口。 |
| `/login` `/register` `/register/pending` `/forgot-password` `/oauth/qq` `/oauth/vds` | 认证与 OAuth 回调页组 | 公开（已登录访问登录/注册自动跳 `/profile`） | 居中紧凑悬浮贴纸卡片；滑块拼图验证；登录支持密码 / Passkey 一键免密 / QQ / 兽频道 VDS（桌面端独立小窗口授权与已有账号密码验证绑定）及可选管理员 MFA；注册支持 4 步常规向导与 4 步 VDS 快捷注册向导；OAuth 入口仅在登录页与账号设置页展示 |
| `/profile` `/profile/:username` `/profile/me/edit` `/account/settings` `/account/password` | 个人空间与账号设置组 | 成员 / 公开主页 | 本人资料编辑与 128×128 头像裁剪（含 VDS 昵称/头像切换）、私有相册（支持本地上传与外链 HTTPS URL）、12 栅格个人主页编辑器；未公开他人主页仍展示头像与昵称并带返回按钮；独立账号设置页（`/account/settings`）集中管理 QQ/VDS 绑定、Passkeys 通行密钥/恢复码与教务账号管理，`/account/password` 用于登录后修改密码 |
| `/admin/*` | `AdminLayout.vue` + 子页 | 管理员 | 桌面侧栏 + 移动自适应导航：仪表盘、用户审批/详情、图片与举报/任务重试、活动、动态页面、公告、6 Tab 网站设置、课表运营、审计日志 |
| `/p/:slug` `/legal/:slug` `*` | 动态页 / 法律页 / `NotFound.vue` | 公开 | 白名单 Schema 动态页、4 个法律文档页、纸感 404 兜底页 |

---

## 五、开发与验收检查清单

1. **改代码前**：先对照 `DESIGN-BRIEF.md` 与 `docs/API.md` 确认页面职责和接口契约，不要破坏现有 API 参数或校验规则。
2. **改前端后**：运行 `vue-tsc --noEmit` 与 `vite build`（或 `npm run build`），并在浏览器实测桌面端与窄屏（约 390px）排版、毛玻璃顶栏、弹窗遮罩及控制台无报错。
3. **改后端后**：运行 `MEAL_TEST_LOCAL_DB=1 pytest -q` 确保全部用例通过。
4. **改完收尾**：同步更新 [docs/API.md](docs/API.md)、[docs/WHATFILE.md](docs/WHATFILE.md)（如增删文件）和 [docs/UPDATE.md](docs/UPDATE.md)（追加变更记录）。

### 课表导入专项检查

- 修改教务登录先核对 [本机协议](docs/API.md#本机教务登录教务助手-090-和-android-9-起)。Android 9 起只在 `:school` 进程复用同账号同线路的登录，默认临时。教务助手 0.9.0 起依赖本浏览器的学校登录，0.10.0 起支持只读检查四个入口。菜单解析以 `browser-extension/school-menu.js` 为唯一来源，Android 构建时随包复制。修改后核对 APK 中的脚本 并运行 `browser-extension/tests/local-session.e2e.cjs`。禁止导出校方登录凭据、延长学校有效期或隐式开启成绩同步。按 [调试手册](PAYLOAD.md#教务导入回归) 分开验证登录、功能可达性和授权读取。
- 修改[选课预排](docs/API.md#选课通知与预排)时同步检查 `/admin/schedule` 补录、校方来源限制、跨账号与跨学期隔离、版本冲突、课程撤下和手动目录保留。API 只接受公开原文地址。校内通知由[独立采集进程](README.md#通过学校-webvpn-定时同步)在服务器专用浏览器中获取。禁止转移成员登录会话，禁止在日志、仓库、API 中存放校内临时链接或真实附件。
- 验证「我的课表 / 选课 / 学业」切换与旧深链接、窄屏底栏、草稿和跨设备重新读取。叠加仅限本人确认同学期、教学周起点和作息的未存档私有课表。用 `frontend/tests/planOverlay.test.mjs` 检查星期、节次和周次交集，排除个人日程及不完整时段。换班、移除和保存预选不得改动原课表或触发学校操作。
- 「带入选课查询」只预填。整表核对须由本人点击电脑端「核对教务」或 Android 教务窗口的「核对清单」。固定本次有效课号，按当前分类去重串行只读查询，支持停止，未查明保留待核对。禁止定时轮询和批量申请。
- 「核验并同步」按本人点击监听学校「选课信息」的页面变更，不定时访问校方。安卓只从本机观察器读取变化。交互式选课连续空闲 12 分钟后关闭，后台刷新、观察器和恢复前台不得为窗口续时。独立 `syncOnly` 仍为固定时限。已选区与可选目录、待选清单、正式课表互相独立。本人确认后只上传完整记录，不上传学号、登录凭据或原始页面。同一小站账号按学期接收版本更新，Redis 只通知版本。冲突或疑似空表须保留旧记录，身份失效停用。只读演练禁止云端写入和真实选退课。
- 从已保存清单逐班申请需教务助手 0.7.0 起的能力或 Android 独立教务窗口。正方分组页面使用 0.8.0 或更新版本，折叠课程标题不能当作班次，隐藏列变化不能证明查询完成。「核对并申请」重新查询，核对页面身份、学校账号、明确学期、分类和唯一课号班号。不得复用整表查询结果发起申请。只在本人逐班确认后操作一次，校方验证留在学校窗口。仅当校方明确处于第一轮且允许申请时，满额或超容量仍可申请。区分待筛选、已选和结果待核对，回执不明时先查学校记录，禁止自动重试。
- 选课中心用 `GET /educlient/preselection/notices` 的明确时间段提示轮次。个人可选范围、人数与回执来自本人当前的教务连接。不得按公告推断个人资格、自动翻页、自动选退或传递学校凭据。退选只允许从完整且身份核实的本人清单逐班确认。课号、完整班号、学期、轮次、学校控件或账号变化时，旧操作失效。
- 网页与 Android 共用 `browser-extension/enrollment-core.js`。Android 校方脚本运行环境实测 `Array.prototype.filter/some` 行为异常。用模块内遍历，不修改校方原型。复验 `enrollment-live.browser.cjs` 和 `centerSearchApplyAndWithdrawInApp`。只读中心可由本人发起查询、展开与加载更多，禁止写入。
- 改动选课后重建扩展下载包，运行 `browser-extension/tests/enrollment-core.test.cjs`、`local-review.e2e.cjs`、`local-apply.e2e.cjs` 和 `local-enrollment.e2e.cjs`。Android 另测独立窗口、切换身份、取消、过期与异常回执。只在隔离合成页面测试提交，禁止在真实学校页面测试选课或退选提交。
- 培养计划推荐只在当前浏览器核对同一账号的核查结果、预选草稿和目录，不向预选接口发送成绩或计划。只有计划时仅列开课，不推断已修情况。修改时检查跨学期、校区、多班与叠加课表冲突、选修缺口、未同步及清除计划场景。用 `frontend/tests/courseSuggestions.test.mjs`、`frontend/tests/preselection.browser.mjs` 和 `browser-extension/tests/local-curriculum.e2e.cjs` 的合成数据回归。
- 执行计划同步只处理本人从小站启动的教务标签页。按年级、专业和记录编号核对同源预览，不拼接校方临时链接。保留有框 PDF、直接附件和学业明细回退。改动后运行 `backend/tests/test_curriculum_pdf.py` 与隔离 Edge 扩展测试，使用 `python browser-extension/package.py` 重建下载包。不得提交个人 PDF 或会话数据。
- 预选回归使用合成附件。后端安装 `.[webvpn]` 并设置 `ZL_TEST_CHROMIUM` 为测试用 Chromium 可执行文件路径，可覆盖独立浏览器和本地模拟响应。前端在 `frontend` 目录执行 `node --test tests/preselection.browser.mjs`（默认 Chrome，设置 `BROWSER_CHANNEL=msedge` 可用 Edge，需可解析的 Playwright 或指定 `PLAYWRIGHT_PATH`）。模拟 Capacitor 回执的浏览器测试不能代替 Android 原生回归。

- 按 [安全说明](docs/SECURITY.md#浙江理工大学课表导入) 保持教务登录窗口独立。仅在本人选择“发送并预览”后获取并提交校方 PDF。“只读页面”在本机提取课程，关闭 `file_import_enabled` 后仍可使用。测试夹具只用合成数据。
- PDF、HTML、CSV、教务页和扩展先预览，确认后用 `POST /schedule/manual` 新建私有课表。ICS/TXT 走私有上传。模拟回执丢失时要在线核对课表架，重试复用同一 `Idempotency-Key` 或原上传对象，切换账号后停止重试。
- 在仓库根目录运行 `node --test frontend/tests/*.test.mjs browser-extension/tests/*.test.cjs`。修改教务页面读取或 Android 插件时，按 [Android 调试手册](PAYLOAD.md#教务导入回归) 验证浏览器脚本与原生窗口。分别记录合成页面和校方实际页面的验证范围。
