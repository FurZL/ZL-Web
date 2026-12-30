<h1 align="center"><img src="frontend/public/icon-192.png" width="44" height="44" align="absmiddle" alt=""> 啫喱小站</h1>

<p align="center"><strong>先约饭，再来合影。</strong></p>

<p align="center">
  <a href="https://www.furzl.cn/">逛逛小站</a> ·
  <a href="https://www.furzl.cn/about">认识我们</a> ·
  <a href="https://www.furzl.cn/events">近期活动</a> ·
  <a href="https://www.furzl.cn/gallery">翻翻相册</a>
</p>

啫喱小站是啫喱福瑞圈（ZL Furry）的社团网站。我们是一群喜欢毛茸茸角色的校园同好，在这里约饭、办活动，也把每次见面的照片收进相册。

第一次来？不用登录也能看近期活动、翻往期合照。想报名参加活动、布置[个人主页](https://www.furzl.cn/profile)（支持本地上传与外部 HTTPS 链接添加照片）或和朋友对课表，先[申请加入](https://www.furzl.cn/register)（支持兽频道 VDS 快捷注册与 Passkeys 免密登录），等管理员审核通过就能登录了。

Android 用户可直接下载正式签名安装包：[啫喱小站 v1.0.3 APK](https://www.furzl.cn/downloads/ZL-FUR-v1.0.3.apk)（Android 9+ 支持离线课表、原生教务导入、独立选课中心与 Hybrid PQC 启动完整性校验）。

## 周五谁有空一起吃饭？

不用在群里一张张翻课表。让小站帮你找个大家都没课的时间。

1. **各自导入课表。** 打开[我的课表](https://www.furzl.cn/schedule)，导入这学期的课表文件。安卓用户也可以在小站 App 里点「从教务导入」。
2. **找大家都有空的时间。** 点「找课搭子」，在「群组对比」里建群，把邀请码发给朋友。等大家各自共享一张课表后，勾选要来的人，点「查询共同空闲」。
3. **把饭约上。** 选一个合适的时段，填上「食堂二楼碰头」，点「发起群组邀约」。等大家都同意，这顿饭就会出现在各自的日程里。

只约一个人？如果对方已公开课表，点「找课搭子」，输入用户名查找，再点「开始对比」。对方的个人日程只显示「已有安排」，名称和地点都不会显示。

<details>
<summary><strong>课表怎么导？手机和电脑都能用吗？</strong></summary>

- **用文件导入**　PDF、CSV 和 HTML 可以先预览，核对后再保存。ICS 和 TXT 会上传原文件，直接新建一张私有课表。
- **用安卓手机**　在 Android 9 及以上的啫喱小站里打开「课表 → 从教务导入」。校外选 WebVPN，校内可直连。在学校页面登录并查询整学期课表，再选用校方 PDF 或直接在手机上读取页面。保存前记得核对周次和节次。
- **用电脑**　在 Edge 或 Chrome 里按[安装说明](browser-extension/README.md#安装扩展与导入课表)装好教务助手。在学校个人课表页点扩展图标，选「重新读取课表」，预览并发送到小站后再确认保存。要查成绩或核对培养计划，点「课表 → 学业」。

</details>

<details>
<summary><strong>可以直接在小站选课吗？</strong></summary>

打开「课表 → 选课 → 选课中心」。电脑用 [教务助手 0.11.1](browser-extension/README.md#用扩展选课) 连接学校，安卓 App 直接点「进入选课中心」。登录后就能切换课程分类、查课、展开教学班和查看人数。核对学期、老师和班号后逐班确认。需要额外验证时按校方提示完成。

「我的已选」显示本人在学校的实际记录。只有学校明确允许退选的班次才提供退选确认，退选后名额可能无法恢复。第一轮允许超容量申请时，待筛选仍可能落选。

**想先排好时间再选？**

1. **试排。** 打开「课表 → 选课」，看本轮通知，按校区、课程、教师或上课日找课。把想上的教学班加入预选，切换教学周看冲突。已有同学期课表的话，点「叠加我的课表」，确认教学周起点和节次作息一致后就能对照。
2. **保存预选。** 换设备后，用同一小站账号打开同一学期就能接着选。预选不占名额，移除或换班也不会在学校退选。
3. **连接学校。** 在「学业 → 教务账号管理」选择线路。安卓 App 可开启「在此设备保持学校登录」，电脑可关联教务助手。同一设备、账号和线路下，课表、选课、成绩和培养计划可沿用学校登录。学校要求验证时仍需本人完成。成绩自动同步需要另行授权。

4. **核对教务。** 电脑端在「选课中心」点「连接学校选课」。安卓 App 在待选清单点「连接学校核对」，无需扩展。在学校窗口按需验证并选好课程分类后，电脑端点「核对教务」，安卓端点「核对待选课程」再选「核对清单」。整表核对只查询。
5. **逐班申请。** 在已保存的清单里点「核对并申请」，对照学校账号、学期、班号、教师和时间，确定要选才点「确认向学校申请此班」。校方要求的额外验证请在学校窗口完成。无法核对时，请直接去教务系统查看。

**我在学校选的课能同步过来吗？** 在「课表 → 选课 → 学校选课记录」点「核验并同步」，本人登录并进入「自主选课」。小站会跟随学校页面的「选课信息」更新，单独列出预选清单里没有的课。核对是自己的记录后，可以开启跨设备同步。同一小站账号打开同一学期就能看到最近一次保存的完整结果。关闭学校窗口后不会继续读取学校，学校还没显示的变更也不会提前显示。

**第一轮满额了还能选吗？** 学校明确开放第一轮且仍允许申请时可以。超出容量后学校可能随机筛选。「已申请 · 待筛选」还要等学校公布结果。看到「结果待核对」时先查学校记录，别重复申请。最终课表请在「我的课表」里重新导入。

**不确定选什么课？** 在「学业 → 培养计划核查」导入文字版 PDF，或用电脑端教务助手[从学校同步培养计划](browser-extension/README.md#从学校同步培养计划)。回到「选课 → 培养计划推荐」，核对学期和校区，每次最多看 3 门。没有成绩时只列计划内开课，有成绩核查结果时优先看未完成的必修和选修学分缺口。

</details>

## 一起来做小站

我们想邀请更多人一起做啫喱小站，把「改天约饭」变成「周五食堂二楼见」。你可以写代码、画界面、改文案、策划活动，也可以从试用小站开始，告诉我们哪一步让你犯了难。

**如果你也在搭建或运营交友网站，特别欢迎你加入啫喱小站团队。** 怎样让第一次来的朋友更容易打个招呼？怎样让大家找到同好，又能自己决定分享哪些信息？我们想听听你的经验，也想和你一起试试新点子。

想参与？来[讨论区](https://github.com/FurZL/ZL-Web/discussions)打声招呼，或写信给 [contact@furzl.cn](mailto:contact@furzl.cn)，聊聊你在做的项目，或是你想为小站做的一件小事。

遇到问题，可以[提个 Issue](https://github.com/FurZL/ZL-Web/issues/new)，告诉我们你用的设备、点了什么、看到了什么。发截图前，记得遮住姓名、学号和课表。

想改代码或补文档？先看[贡献指南](CONTRIBUTING.md)和[行为准则](CODE_OF_CONDUCT.md)。项目的使用与分发条件见[许可证](LICENSE)。

[网站前端](frontend/) · [后端服务](backend/) · [浏览器扩展](browser-extension/) · [Android 客户端](frontend/android/) · [接口文档](docs/API.md)

<details>
<summary><strong>本地开发 · 在自己的电脑上跑起来</strong></summary>

前端用 Vue 3、TypeScript、Vite、Tailwind CSS 和 Pinia，后端用 FastAPI、SQLAlchemy 和 Alembic。准备好 Git、Python 3.11+、Node.js 24+ 和 Docker Compose v2。

### 1. 启动数据库和缓存

```sh
git clone https://github.com/FurZL/ZL-Web.git
cd ZL-Web
docker compose up -d --wait
```

已下载过仓库的同学，直接在仓库根目录执行最后一条命令即可。Docker 在本地只负责启动 PostgreSQL 和 Redis。

### 2. 启动后端

首次运行时，把根目录的 [`.env.example`](.env.example) 复制为 `backend/.env`。已有配置请保留，确认数据库和 Redis 都指向本机开发环境。

```sh
cd backend
python -m venv .venv
```

激活虚拟环境。Windows PowerShell 用 `.\.venv\Scripts\Activate.ps1`，macOS 或 Linux 用 `source .venv/bin/activate`。然后在同一终端继续。

```sh
python -m pip install -e ".[dev]"
alembic upgrade head
python run.py --reload
```

打开[本地接口文档](http://127.0.0.1:8000/docs)检查后端。需要审批测试账号时，可在本地开发库里按[管理员脚本说明](backend/scripts/create_admin.py)创建管理员。仅限本地调试时，`OTP_DEV_MODE=true` 会把验证码放进响应的 `dev_code` 字段。

### 3. 启动前端

保留后端终端，另开一个终端，从仓库根目录启动前端。

```sh
cd frontend
npm ci
npm run dev
```

打开 [localhost:5173](http://localhost:5173)。如果换了端口，记得同步更新后端的 `FRONTEND_ORIGINS`。

### 4. 验证改动

前端在 `frontend/` 运行 `npm run build`。后端在 `backend/` 激活虚拟环境，确认使用本地测试数据库和 Redis 后，设置环境变量 `MEAL_TEST_LOCAL_DB=1` 并运行 `pytest -q`。Android 构建和签名见[发版手册](PAYLOAD.md)。

</details>

<details>
<summary><strong>上线部署 · 域名、环境变量和服务检查</strong></summary>

- **网站**　[EdgeOne Pages](deploy/edgeone/README.md) 跟踪 `main`，以 `frontend/` 为工作目录，执行 `npm run build` 并发布 `dist/`。设置 `VITE_API_BASE_URL=https://api.furzl.cn/api/v1`。确保 `/sitemap.xml`、`/robots.txt` 和 `/.well-known/assetlinks.json` 直接返回对应文件。
- **接口**　使用独立的发布目录和 Python 虚拟环境。在 `/etc/furry-zjut/api.env` 设置 `APP_ENV=production`、`OTP_DEV_MODE=false`、独立的高强度随机 `SECRET_KEY` 和 `FRONTEND_ORIGINS=https://www.furzl.cn`。载入配置后执行 `alembic upgrade head`，按 [systemd 模板](deploy/systemd/furry-zjut-api.service)以单个 worker 启动服务，由 [Nginx](deploy/nginx/) 把 `api.furzl.cn` 的请求转到 `127.0.0.1:8000`。
- **数据**　生产环境的 PostgreSQL 和 Redis 部署在本机，只监听 `127.0.0.1`。腾讯云 COS 用 `public/` 与 `private/` 区分公开和私有文件。上线前按需配置邮件、短信和第三方登录，检查[备份与恢复脚本](deploy/scripts/)。
- **验收**　访问 `GET /api/v1/ready`，确认 PostgreSQL 和 Redis 均正常，接口返回 200。启用 QQ 或 VDS 登录时，检查网站域名下的 `/oauth/qq` 和 `/oauth/vds` 回调。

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

</details>

<details>
<summary><strong>项目文档 · 设计、安全和更新记录</strong></summary>

- [页面设计](DESIGN-BRIEF.md) · [无障碍说明](ACCESSIBILITY.md) · [更新记录](docs/UPDATE.md)
- [安全说明](docs/SECURITY.md) · [文件索引](docs/WHATFILE.md) · [协作规范](AGENTS.md)

</details>

## 团队与贡献者

谢谢[啫喱小站团队](https://github.com/FurZL)的每一位伙伴。下次约饭见！

<p align="center">
  <a href="https://github.com/RecaEENT" title="Reca (@RecaEENT)"><img src="https://avatars.githubusercontent.com/u/26407944?s=128&amp;v=4" width="64" height="64" alt="Reca"></a>&nbsp;
  <a href="https://github.com/loading-blip" title="Alkali (@loading-blip)"><img src="https://avatars.githubusercontent.com/u/72674614?s=128&amp;v=4" width="64" height="64" alt="Alkali"></a>&nbsp;
  <a href="https://github.com/Furruka" title="霜牙星翼·Furruka (@Furruka)"><img src="https://avatars.githubusercontent.com/u/115134726?s=128&amp;v=4" width="64" height="64" alt="霜牙星翼·Furruka"></a>&nbsp;
  <a href="https://github.com/Tiking-owo" title="皪澄_Tiking (@Tiking-owo)"><img src="https://avatars.githubusercontent.com/u/116478171?s=128&amp;v=4" width="64" height="64" alt="皪澄_Tiking"></a>&nbsp;
  <a href="https://github.com/CoveredEnd" title="CoveredEnd (@CoveredEnd)"><img src="https://avatars.githubusercontent.com/u/239141114?s=128&amp;v=4" width="64" height="64" alt="CoveredEnd"></a>&nbsp;
  <a href="https://github.com/DCHGX" title="DCHGX (@DCHGX)"><img src="https://avatars.githubusercontent.com/u/354482496?s=128&amp;v=4" width="64" height="64" alt="DCHGX"></a>&nbsp;
  <a href="https://github.com/donglanqwq-pixel" title="DongLanQwQ (@donglanqwq-pixel)"><img src="https://avatars.githubusercontent.com/u/356219119?s=128&amp;v=4" width="64" height="64" alt="DongLanQwQ"></a>&nbsp;
  <a href="https://github.com/etao675-blip" title="etao675-blip (@etao675-blip)"><img src="https://avatars.githubusercontent.com/u/366927883?s=128&amp;v=4" width="64" height="64" alt="etao675-blip"></a>
</p>

<p align="center"><a href="https://github.com/RecaEENT">Reca</a> · <a href="https://github.com/loading-blip">Alkali</a> · <a href="https://github.com/Furruka">霜牙星翼·Furruka</a> · <a href="https://github.com/Tiking-owo">皪澄_Tiking</a> · <a href="https://github.com/CoveredEnd">CoveredEnd</a> · <a href="https://github.com/DCHGX">DCHGX</a> · <a href="https://github.com/donglanqwq-pixel">DongLanQwQ</a> · <a href="https://github.com/etao675-blip">etao675-blip</a></p>
