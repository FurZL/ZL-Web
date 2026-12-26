# 啫喱福瑞圈（ZL Furry / 啫喱小站）

面向啫喱福瑞圈相关 Furry 社群的门户、图片展示、成员空间、课表工具与活动运营平台。

---

## 核心功能

- **门户与社团展示**：首页、社团介绍（动态故事与随机成员墙）、公开公告与活动展示。
- **账号安全与现代认证**：4 步分步注册、服务端滑块人机验证、QQ / VDS OAuth 2.0、WebAuthn Passkeys 一键免密登录与可选管理员 MFA / 应急恢复码；后端采用 HKDF-SHA512 域分离与 OAuth 令牌 `AES-256-GCM + AAD` 加密落库。
- **移动客户端（`啫喱小站` Android App）**：基于 Capacitor 9 的原生 Android 工程（底部 5-Tab 玻璃手账导航、离线课表缓存、Android 14/15 原生 Credential Manager 通行密钥、Hybrid PQC `ECDSA P-384 + ML-DSA-65 + SHA3-512` 启动完整性保护与离线签名更新源校验）。
- **公开图库与个人空间**：摄影师上传/审核/标签筛选/灯箱预览；成员私有相册、头像裁剪、12 栅格个人主页编辑器与访客公开主页。
- **课表工具与教务助手**支持 ICS / TXT / PDF / HTML / CSV 和电脑扩展导入。Android 9 及以上可从“课表 → 从教务导入”进入学校 WebVPN 或校内教务，查询整学期后选择发送校方 PDF 预览或只在手机读取页面。核对后可新建私有课表，管理作息、对比双人或群组忙闲、约定固定时间与添加日程。电脑扩展还支持成绩快照、培养计划与选课。
- **选课通知与预排**从课表页或教务助手进入，按校区、课程、教师和上课日试排，切换教学周查看冲突。保存后可在另一台设备登录同一账号。电脑端使用[教务助手 0.6.0](browser-extension/README.md#用扩展选课) 连接学校选课，在预选清单点「核对教务」查看各教学班的选课状态、余量和变更提示。正式选课须本人逐门确认。
- **培养计划推荐**在电脑端加载[教务助手](browser-extension/README.md#从学校同步培养计划) 并刷新小站，点「培养计划核查 → 从学校同步培养计划」，即可自动读取学校执行计划预览。也可直接导入原始文字版 PDF。同步成绩后点「查看预选推荐」，核对学期和校区，每次最多显示 3 门课。优先未完成的必修，再按选修学分缺口补充。点「加入预选」后仍需「保存预选」才会跨设备同步。
- **活动与管理后台**：活动报名/候补/签到、动态页面（`/p/:slug`）、用户审批与角色权限管理、内容审核、网站设置及操作审计。

---

## 部署边界与技术栈

- **前端**：Vue 3 + TypeScript + Vite + Tailwind CSS + Pinia + Vue Router，构建后部署至 **腾讯云 EdgeOne Pages**。
- **后端**：Python 3.11+ + FastAPI + SQLAlchemy 2.x + Alembic，部署在 **宝塔 2C2G 服务器**，由 Nginx 反向代理 + systemd 管理。
- **数据与缓存**：PostgreSQL（业务数据）与 Redis（缓存/限流/OAuth 状态）本机部署，仅监听 `127.0.0.1`（生产不使用 Docker）。
- **对象存储与外部服务**：腾讯云 COS（通过 `public/` 与 `private/` 前缀隔离，上传预签名直传，展示/代理走后端或 `PUBLIC_ASSET_BASE_URL`）、飞书企业邮箱 SMTP、阿里云短信、QQ / VDS OAuth。

### 仓库目录结构

```text
ZL-Web/
├── frontend/            # Vue 3 SPA 前端
├── backend/             # FastAPI 模块化单体后端（Router → Service → Provider / Model / Schema）
├── browser-extension/   # 啫喱教务课表与成绩浏览器扩展
├── deploy/              # Nginx / EdgeOne / systemd / 备份与验收脚本模板
├── docs/                # API.md / SECURITY.md / WHATFILE.md / UPDATE.md
├── AGENTS.md            # AI 网页设计与工程实施规范（含文档导航）
├── PAYLOAD.md           # Android App 编译、Hybrid PQC 签名与发版手册（AI 协作专用）
├── DESIGN-BRIEF.md      # 页面功能与交互设计说明书
├── .env.example         # 环境变量模板
├── docker-compose.yml   # 仅用于本地开发启动 PostgreSQL + Redis
└── README.md            # 本文件：项目介绍与部署启动指南
```

---

## 如何开始部署项目

### 一、本地开发环境

#### 1. 启动数据库与缓存（Docker）

```bash
docker compose up -d
```

#### 2. 启动后端（FastAPI）

```bash
cd backend
python -m venv venv
# Windows: venv\Scripts\activate   |   Linux/macOS: source venv/bin/activate
pip install -e ".[dev]"
cp ../.env.example .env            # 按需配置 DATABASE_URL / REDIS_URL / COS_* / SMTP_* 等
alembic upgrade head
python scripts/create_admin.py admin admin123456 --reset-password
python run.py --reload             # Windows 须使用 run.py（或 --loop app.loops:selector_loop_factory）
```

> - 本地联调可设 `OTP_DEV_MODE=true`（验证码直接返回在 `dev_code` 字段，不发真实邮件/短信），多人共用测试桶时可设 `COS_DEV_PREFIX`。
> - 仅开发环境开放接口文档：`http://127.0.0.1:8000/docs`。

#### 3. 启动前端（Vite）

建议使用 Node.js 22+ LTS：

```bash
cd frontend
npm install
npm run dev
```

> 本地开发地址：`http://localhost:5173`（或 `http://127.0.0.1:5173`，需确保在后端 `FRONTEND_ORIGINS` 白名单内）。

#### 4. 运行测试与构建检查

```bash
# 后端全量测试（连接本地 Docker PostgreSQL/Redis）
cd backend
MEAL_TEST_LOCAL_DB=1 pytest -q

# 前端类型检查与生产构建（Web）
cd frontend
npm run build

# 构建正式签名 Android Release APK（需本地 keystore.properties 与离线 PQC 私钥）
powershell -ExecutionPolicy Bypass -File frontend/android/scripts/build-release.ps1
```

---

### 二、生产环境部署概览

1. **前端（腾讯云 EdgeOne Pages）**：
   - 连接仓库 `main` 分支，构建目录设为 `frontend`，构建命令 `npm run build`，输出目录 `frontend/dist`。
   - 配置 `VITE_API_BASE_URL` 指向生产 API 域名（如 `https://api.furzl.cn/api/v1`），并确保 `/sitemap.xml`、`/robots.txt` 与 `/.well-known/assetlinks.json` 不被 SPA fallback 覆盖。
2. **后端（宝塔 2C2G + Nginx + systemd）**：
   - 使用独立发布目录（如 `/opt/furry-zjut/releases/<timestamp>/`）与 Python venv，配置 `/etc/furry-zjut/api.env`（务必设置 `APP_ENV=production`、强随机 `SECRET_KEY`、`OTP_DEV_MODE=false`、`FRONTEND_ORIGINS` 等）。
   - 执行 `alembic upgrade head` 后，通过 `uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 --proxy-headers --forwarded-allow-ips=127.0.0.1` 启动，并由 `systemd` 托管。
   - Nginx 反向代理参考 `deploy/nginx/` 模板，备份脚本参考 `deploy/scripts/`。
3. **关键端口与域名对照**：

| 项目 | 本地开发 | 生产/上线 |
|---|---|---|
| 前端 SPA | `http://localhost:5173` | `https://www.furzl.cn`（EdgeOne Pages） |
| 后端 API | `http://127.0.0.1:8000` | `https://api.furzl.cn`（Nginx 反代至 `127.0.0.1:8000`） |
| 就绪检查 | `GET /api/v1/ready` | 同时检查 PostgreSQL 与 Redis，正常返回 200 |
| QQ / VDS 回调 | `/oauth/qq`、`/oauth/vds` | `https://www.furzl.cn/oauth/qq`、`/oauth/vds` |

---

## 部署选课通知与预排

更新后端依赖并执行 `alembic upgrade head`，再部署前端。生产默认每 6 小时检查教务处，开发环境可设置 `PRESELECTION_SYNC_ENABLED=true`。目标列表由 `PRESELECTION_INDEX_URL` 指定，默认教务处首页。默认首页受限时也会检查计算机学院公开发布的本学年通知。服务器不会使用成员的学校账号或 WebVPN 会话。

在服务器的 `backend` 目录用服务运行环境执行 `python scripts/check_preselection.py`，或加 `--url` 指定公开通知。此检查按实际同步流程访问列表、通知详情和附件，从 ZIP 中选择主课程信息表，也接受独立 Excel。退出码 0 表示识别到课程，1 表示取得通知但没有可用表格，2 表示通知不可用。检查不会发布结果或保留文件。

校方限制访问时可从“管理后台 → 课表运营 → 选课通知与课程目录”提交公开通知链接，或将校方的“附件.zip”整包补录。没有公开地址时链接留空。确认样本、轮次与学期后发布。手动目录由管理员维护，后续时间通知可独立更新。详见[接口说明](docs/API.md#选课通知与预排)。

### 通过学校 WebVPN 定时同步

仅在学校授权的 Linux 服务器环境使用。由管理员用专用账号在受控图形会话登录，浏览器配置目录须独立于代码、网站目录和日常浏览器。不要复制成员的登录状态。采集器只读取学生端首页通知、对应详情和指定的附件，不会发起选课操作。

在 `backend` 目录使用已经配置数据库连接和迁移的后端环境，给专用的非 root 运行用户安装浏览器依赖。以下示例假定服务器已具备 Chromium 所需系统库。首次运行不带发布选项，仅做只读检查。

```bash
python -m pip install '.[webvpn]'
python -m playwright install chromium
python scripts/sync_preselection_webvpn.py --profile "$HOME/.zl-preselection" --login
```

在校方窗口本人完成认证，进入可见通知的学生首页，再回到终端按回车。核对学期、轮次、教学班总数和提示。切换到教务平台定时来源时，把 **API 进程** 的 `PRESELECTION_SYNC_ENABLED=false` 写入配置后重启，避免公开轮询和专用采集器竞争同一检查时间。管理后台的“立即同步”始终只查公开来源。

```bash
python scripts/sync_preselection_webvpn.py --profile "$HOME/.zl-preselection" --login --watch
```

保持进程及其图形会话运行。每 15 分钟检查是否已到 6 小时间隔，数据库保证同一时间只有一个任务采集。需要立即发布一次时可单独使用 `--once` 替换 `--watch`。同一个浏览器目录只能运行一个进程。省略 `--login` 时以无界面模式尝试使用专用目录中仍有效的授权，校方会话可能随浏览器退出失效。

授权失效时采集器记录提示、保留已有目录并以状态码 3 退出，需管理员重新登录。只读运行返回 0 表示已解析课程，1 表示只有通知，2 表示检查失败。定时运行遇到一般网络错误会记录检查结果，等下一个周期再试。检查状态见管理后台。停止专用采集进程即可停用该来源。恢复公开轮询需重启启用了 `PRESELECTION_SYNC_ENABLED` 的后端。降级迁移会删除目录及成员预选数据，须先备份。

## 其他文档导航

- **AI 网页设计规范与项目总入口**：[AGENTS.md](AGENTS.md)
- **Android App 编译与发版手册**：[PAYLOAD.md](PAYLOAD.md)
- **页面功能与设计说明**：[DESIGN-BRIEF.md](DESIGN-BRIEF.md)
- **接口与函数契约**：[docs/API.md](docs/API.md)
- **安全基线与风险台账**：[docs/SECURITY.md](docs/SECURITY.md)
- **全仓库文件索引**：[docs/WHATFILE.md](docs/WHATFILE.md)
- **版本更新记录**：[docs/UPDATE.md](docs/UPDATE.md)
