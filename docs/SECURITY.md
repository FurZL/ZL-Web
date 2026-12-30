# 安全基线

以下为上线与持续运维安全基线检查清单（当前已落地项与剩余待办见「待完成的安全工作」）：

1. 全站 HTTPS，HSTS 按部署情况启用。
2. CORS 只允许正式前端来源，生产禁用 `*` 搭配凭证。
3. Cookie 认证启用 CSRF 防护；JWT 刷新令牌可撤销、轮换。
4. 密码使用 Argon2id/bcrypt；管理员强制 MFA。
5. 邮箱/手机验证码哈希存储、短时效、单次使用、用途隔离。
6. CDN/WAF + API 层 + Redis 应用层多层限流。
7. 文件类型、大小、内容解码校验；对象存储默认私有。
8. SQL 使用 ORM 参数化查询；输出上下文安全转义。
9. 动态页面采用白名单 Schema；禁止任意脚本执行。
10. 管理操作、登录失败、权限变更、配置修改有审计日志。
11. `.env`、Secret、私钥、备份文件不进入 Git。
12. 数据库和对象存储有备份、恢复演练和生命周期策略。
13. 依赖定期更新，生产镜像固定版本并扫描漏洞。
14. 生产关闭 debug、限制 API 文档访问、隐藏内部异常。
15. 个人信息最小化收集、访问控制、脱敏、保留和删除。

## 当前会话与 OAuth 实现

- Access Token 默认 15 分钟，仅保存在前端内存；Refresh Token 默认 7 天，由后端写入 `HttpOnly` Cookie（`Path=/api/v1/auth`，生产 `Secure`，默认 `SameSite=Lax`），前端不读取、不持久化令牌。
- **HKDF-SHA512 域分离与盲索引（2026-12-14）**：主密钥 `SECRET_KEY` 通过 `HKDF-SHA512` 派生彼此隔离的独立业务子密钥，分别用于 Access Token JWT（`jwt:access`）、私有相册媒体票据 JWT（`jwt:profile_media`）、刷新令牌哈希（`hmac:refresh_token`）、OTP 验证码哈希（`hmac:otp_code`）、OTP 目标盲索引（`hmac:otp_target`）及 OAuth 令牌字段加密（`aead:oauth_token:v1`）；各链路支持新旧双轨平滑校验，确保发版零掉线、零裂图、零在途验证码失效。
- **第三方 OAuth 令牌与教务成绩快照字段级 AEAD 加密（2026-12-14）**：`user_third_parties` 表的 `access_token` / `refresh_token` 扩列为 `TEXT` 并使用 **`AES-256-GCM` + AAD（绑定 `user_id + provider + field`，域 `aead:oauth_token:v1`）** 加密落库（前缀 `enc:v1:`）；`edu_grade_snapshots.grades`（JSONB）使用独立域密钥 `aead:edu_grades:v1` + AAD（绑定 `user_id + school_binding`）封装为 `{"__enc":"v1","ciphertext":"enc:v1:..."}` 静态加密落库并透明兼容读取存量明文，防止数据库泄露后 OAuth 令牌或成绩单明文外泄及跨账号密文替换；登录与凭据绑定成功后同时检测 `Argon2id` 参数并透明重哈希升级旧密码哈希。
- 前端只保存 `localStorage.auth_session=1` 作为“可能已登录”的标记；退出登录、刷新失败或服务端撤销会话后清除。
- Cookie 刷新和登出按 `FRONTEND_ORIGINS` 严格校验 Origin，缺失时检查 Referer；登录请求带 Origin 时也校验。无 Cookie 的显式 refresh body 客户端不依赖此校验。CORS 必须限定来源并允许凭据，禁止 `* + credentials`。
- 每次刷新轮换令牌；重放已撤销令牌会撤销同一会话族，PostgreSQL 事务锁串行化同族刷新。浏览器支持 Web Locks 时跨标签页串行刷新；不支持时并发可能触发重放保护，需要重新登录。已签发 Access Token 在过期前仍有效。
- 旧版灰度兼容默认关闭；启用时只接受满足时间边界的无 `purpose` 旧 Access Token，截止点加原 TTL 后自动失效。旧版实例刷新不会传递会话族，过渡期不能保证跨版本重放检测；过渡后应移除兼容配置。
- 第三方登录（QQ OAuth 与兽频道 VDS Account PKCE `S256`，默认 scope `openid profile email phone`）使用 Redis 保存 10 分钟有效、一次性消费的 `state` 和未绑定临时凭证；回调地址分别为 `https://www.furzl.cn/oauth/qq` 与 `https://www.furzl.cn/oauth/vds`，`return_to` 只接受站内绝对路径。未绑定凭据登录绑定时，同一 `oauth_token` 连续输错密码 5 次即作废。
- **VDS 账号识别、绑定与注册安全边界（2026-12-27）**：仅使用 VDS 已验证的邮箱/手机号与本站已验证联系方式匹配已有账号；若邮箱与手机号分别命中不同本站账号，则暂停自动绑定进入冲突处理；绑定已有账号必须经后端密码校验，日志不输出明文密码、OTP 或 Access Token；4 步辅助注册服务端校验 `terms_accepted` / `privacy_accepted`、联系方式唯一性与验证码并在数据库事务内原子落库防并发重放。桌面端小窗口授权（`utils/oauthPopup.ts`）严格校验 `event.origin === window.location.origin`、限定回传路径仅为 `/oauth/{provider}`、限定授权地址仅允许 `https:`/`http:`，且不通过消息通道传输会话令牌。
- `QQ_APP_ID` / `QQ_APP_KEY` 与 `VDS_APP_ID` / `VDS_APP_SECRET` 只从环境变量或 Secret 注入，不写入 `site_settings`、不返回前端；后台 Provider 测试只返回是否配置与回调地址。
- 登录、刷新令牌（校验 `status == "active" and is_active`）、绑定、解绑和 OAuth 开始/完成均校验账号状态；未审批/禁用账号不能绕过审批。

## 选课通知与预排

- 本人点击「核验并同步」后才把学校已选记录送到小站页面。学校页面不接受小站凭据。扩展和安卓只在当前指定校方窗口观察变化，不上传学校密码、Cookie、验证码、学号或原始页面。未核实学校账号的记录明确标记来源，不能作为申请授权。仅本人明确确认后，才允许将完整课程记录同步到自己的小站账号。
- 云端记录按小站账号和学期隔离，只存最新一版。正文加密，账号、学期和版本参与校验。Redis 只发版本通知。读取不进入离线缓存，写入核对本人及版本，删除保留版本号以拦截旧客户端覆盖。同步接口不用于录取证明，不写正式课表或预选。接口附加按登录用户 ID 计数的轻量应用层限流（避免校园网同 IP 误伤：读 60 次/分钟、写与删共享 30 次/分钟，Redis 故障失败开放）及进程内并发长轮询上限（单用户最多 4、单进程总计最多 120），超限返回 429 `RATE_LIMITED`。关闭安卓桥的调试日志，防止课程详情进入控制台。

- ZIP 仅处理常规单卷包（最多 50 MiB、128 个条目），拒绝加密、特殊路径、软链接、重复名称或多份候选。按学期和文件名筛选后，在内存中读取唯一课程信息表（最多 12 MiB），不释放到服务器目录，不打开其余文档。教务系统内部通知补录时原文链接留空。

- 公开来源限定在 `preselection_source.py` 的教务处和学院 HTTPS 页面。仅按固定路径与参数下载教务处附件，不跟随重定向，不接收校方账号、Cookie 或任意下载地址。公开源受限时保留可用目录，禁止将成员 WebVPN 会话接到后台。
- 专用 WebVPN 采集进程须经学校授权，管理员本人在服务器浏览器登录。配置目录为独立非 root 用户所有，设为 0700，不放入代码仓库、站点目录或共享备份。不要开启浏览器调试端口或录制会话。浏览器可能保留登录信息，停用时退出校方账号并由管理员撤销授权。仅同步允许向站内成员提供的课程信息。
- 只选教务首页的学生选课通知，校验详情参数、学期和日期。下载限同源的指定附件路径，文件名需与可见标签一致。拒绝跳转、超限或非表格响应。授权异常时退出，保留有效目录。校内原文地址、下载标识、发布人及个人主页内容不得进入小站数据、日志和自动测试样本。
- 管理发布需要 `site_config.manage`。只补传可供成员查阅的教学班目录，禁止上传学生个人记录。解析限制文件大小、工作表、行列、解压体积和教学班数量，拒绝识别到的学生记录表，仅提取课程列。原始上传不写入业务库或对象存储。预览和发布分别解析，核对内容摘要与版本。同步和发布写入审计，不记录原件、课程内容或成员清单。
- 私有预选用现有字段加密服务，独立域 `aead:course_plans:v1`，附加认证数据绑定小站账号、学期和修订号。密钥轮换前须纳入预选数据重加密。只按当前登录主体读取，写入同时核对账号、清单和目录版本。浏览器禁用离线缓存，切换账号不重放请求。已有课表按本人选择读取，叠加预览不覆盖课表。
- 整表核对由本人在小站点击启动。扩展限定当前小站标签、账号、学校文档和查询控件。按课号去重，串行读取当前分类，遇到登录验证、学期冲突、异常或超时停止。学校未显示明确学期时先由本人核对。核对结果仅留在页面内存，断开连接或更换清单即清除。不需要成绩授权，不在后台轮询或批量选退课。

### 逐班申请与校方确认

- 桌面扩展只处理本人点击的班次。从清单申请时重新核对账号、学期、分类、课号和班号。学校回显的班次发生变化时须再次核对。仅在第一轮明确且学校允许操作时允许超容量申请，申请成功仍可能被筛选。禁止根据名额、点击或学校弹窗推断已录取。
- 扩展对活动连接中的同一班次先占用再点击。回执丢失、页面重载或校方要求验证时不自动重发。会话防重不跨设备或永久保留。关闭窗口、换设备或重新连接前请先在学校查申请记录。
- 教务助手 0.9.0 仅在本浏览器关联小站账号、线路、验证时间和可取得的学校身份摘要。不复制 Cookie，不额外请求学号。断开助手会停止当前站点的任务及成绩授权，其他校方标签须本人退出。学校登录和教务操作授权独立，禁止因已登录自动发起申请或传送个人数据。
- Android 9 起，`SchoolEnrollment` 从小站教务页打开不导出的 `:school` 窗口，使用独立 WebView 数据目录。交互式窗口在连续 12 分钟无操作后关闭，独立同步保留 12 分钟总时限。校方凭据的有效期由学校决定。登录、验证码与学校二次确认留在校方窗口。仅在指定线路的自主选课顶层文档运行随包适配器，不向校方暴露原生桥。临时窗口关闭时清理会话，回到清单只传授权的课程状态，不回传账号、会话凭据或按钮标识。
- 演练包只加载合成课表和离线校方页。联网只读包和扩展只读连接仅识别页面，禁止小站发起查询及申请。**校方网页自己的按钮仍然有效**，现场核验仅登录、选分类、读取提示，禁止点击学校的选课和退选按钮。测试包不得作为正式包分发。

## 执行计划预览

- 只允许从本人点击同步所创建的教务标签页读取执行计划。扩展匹配年级和专业，在读取预览前后都核对同源路径和唯一的计划编号。不接管其他学校标签页，不将预览地址或登录凭据交给小站。
- 读取限同源 HTTPS，禁止自动重定向，校验响应状态、文件头和 10 MiB 上限。小站鉴权后解析 PDF，不写入业务库或对象存储。计划保存在当前小站账号的浏览器空间，原始文件和个人登录信息不得进入测试样本。

## 原生 Android App（啫喱小站 / cn.furzl.app）安全基线（2026-12-14）

### 浙江理工大学课表导入

- App 内的 `ScheduleImport.open({ id, owner, route, allowPdf })` 接受本次会话标识、小站账号 ID、`webvpn` 或 `campus` 和是否提供 PDF 选项。入口由客户端固定，校外默认使用[校方建议的 WebVPN](https://one.zstu.edu.cn/zjlg_portal/guide.do?id=5C37A202-EC7A-4087-A2F2-90219DD1890C)。校方登录只在未导出的 `:school` 进程中打开。Android 9 以下不注册插件。使用 [WebView 独立数据目录](https://developer.android.com/reference/android/webkit/WebView#setDataDirectorySuffix(java.lang.String))，无法隔离时停止。
- 首次打开教务时走[校方统一认证入口](https://gjy.zstu.edu.cn/info/1042/2309.htm)的 HTTPS 路径 `/sso/jasiglogin`。WebVPN 登录后若仍落到教务独立登录页 `/jwglxt/xtgl/login_slogin.html`，可由本人选择同一教务来源的统一认证一次，不携带原查询和片段，不自动重试或检查表单内容。网络访问提示页不开放读取。
- [严格校验 HTTPS 来源](https://developer.android.com/privacy-and-security/risks/unsafe-uri-loading)。仅接受 `ScheduleOrigins` 列出的教务、WebVPN、统一认证主机，端口为默认或 443，拒绝用户信息和未知跳转。关闭本地文件、内容 URI、定位、混合内容、第三方 Cookie、校方窗口调试和截屏。遇到证书错误即取消。应用不代填校方登录信息、不代理认证、不读取 Cookie 或请求体。
- 登录核验只在预期线路和教务首页路径检查菜单标记，只有地址匹配不能当作已登录。手机导航折叠时，需同时看到「退出」和「功能菜单」控件才按折叠菜单识别。校方通知由本人阅读，应用不会代点「已阅读」。菜单未渲染时保留当前窗口，允许「重新核验当前页面」。证书异常始终取消，未确认的跳转不得标为成功。
- 安卓使用随包的 `school-menu.js` 读取对应菜单项的静态属性，不执行菜单中的脚本。`SchoolMenu.resolve` 校验功能路径并按当前线路重建入口，仅允许规定格式的功能号和固定布局。重名课表在「信息查询」中仍不唯一时不自动打开。只读检查遮挡校方功能页并阻止触摸，四个功能目录只允许加载目标页面的顶层 GET，不执行查询、导出或选退课。
- 校方网站需要 JavaScript。该 WebView [不暴露原生桥](https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges)。仅在点击读取时对个人课表页或教务首页的唯一可见同源个人课表框架执行 APK 内固定脚本。“只读页面”仅提取课表与学期，不向小站回传网页、原始响应、教师或身份信息。单周、缺字段、多个可见候选或超出 500 条时停止。若页面缺少明确的周次筛选器，须本人另行确认整学期范围。
- 在文件导入开放且个人课表页提供唯一可见“输出 PDF”时，先提示完整文件可能含姓名、学号及教师。本人点“发送并预览”后才触发当次导出，使用该页提供的同源个人课表链接、同步打开的窗口地址或表单。对于直接跳转的按钮，仅在发起后的 1.5 秒内接收一次符合个人课表导出路径的同源 GET 导航。导出表单字段只在学校同源内使用。拒绝其他来源、服务器重定向、非 PDF、超过 10 MB 或学期发生变化的结果。取消或选择本机读取不请求 PDF。
- 安卓进程间用[只读共享内存](https://developer.android.com/reference/android/os/SharedMemory)和[结果回调](https://developer.android.com/reference/android/os/ResultReceiver)交接文件。主窗口内的 `/_schedule/export.pdf` 是本机拦截的单次响应，要求该会话的随机标识，过期、重复或错误请求返回 404。文件用固定名称提交给小站已鉴权的 `/schedule/pdf-preview`，不附带学校链接、Cookie 或表单。该 API 不把原件写入数据库或对象存储。保存私有课表另需确认。
- 12 分钟超时、退出或返回预览后销毁校方 WebView。默认临时模式在进出时清理。支持批量清理时使用 `deleteBrowsingData`，否则清除 Web 存储和 Cookie。本人开启保持登录后，课表、选课、成绩和培养计划共用本机独立教务存储。校方 Cookie 由 WebView 管理，不改变到期时间。换线路、关闭保持、退出小站或切换小站账号时撤销复用资格并清理。旧窗口销毁和清理完成后才允许新的登录。确认清理失败时不得继续。用户若需在学校服务端注销会话，仍应使用校方退出功能。
- 原生和页面分别检查会话、来源与允许的字段。账号变更时丢弃旧草稿。课表导入和列表请求绑定当前账号，发送及 401 重试前检查令牌主体是否一致。该本机检查只用于拒绝错配请求，授权仍由服务端执行。禁止将口令、验证码、Cookie、原始网页、个人课表或令牌写入诊断日志。

### App 会话与完整性

- **原生刷新令牌严格隔离与硬件级静态加密**：仅当请求 `Origin` 命中后端白名单 `NATIVE_APP_ORIGINS`（默认 `https://app.furzl.cn,capacitor://localhost`）且显式携带请求头 `X-Auth-Transport: body` 时，`/auth/login`、`/auth/refresh`、`/auth/oauth/{provider}/callback` 与 `/auth/oauth/{provider}/bind` 才在响应体下发 `refresh_token`；原生端通过 `SecureStoragePlugin.java` 调用 **Android Keystore（优先 StrongBox，自动降级 TEE）硬件级 `AES-256-GCM + AAD`** 加密落盘（`cn_furzl_secure_vault`，前缀 `ks:v1:`，键名 SHA-256 哈希化，不回退明文 `Preferences`），并在首次读取时自动将历史明文令牌无缝迁入加密库后清除；普通 Web 浏览器（`www.furzl.cn`）无论是否伪造请求头均强制保持 HttpOnly Cookie 模式，JSON 永不暴露 `refresh_token`。
- **Hybrid PQC 启动完整性自检（ECDSA P-384 + NIST FIPS 204 ML-DSA-65 + SHA3-512）**：
  - 正式 APK 使用高熵随机生成的 **ECDSA P-384（`secp384r1`）** 密钥签名，启用 **APK Signature Scheme v2 + v3**（禁用陈旧 v1 JAR 签名）；构建期同时使用离线 **ML-DSA-65** 私钥对全量 `assets/public` Web 产物的 **SHA3-512** 清单（含包名、版本号、APK 证书双指纹与根摘要）签发 `assets/integrity.pqc.sig`。
  - 原生启动守护（`AppIntegrityGuard.java`）在 Release 构建下强制执行常量时间双指纹校验（`SigningInfo` SHA-256 + SHA-512）、ML-DSA-65 后量子验签与全量 Web 文件哈希/注入校验；任一失败立即阻断 WebView 加载并提示从官网重新下载（Debug 构建自动放行便于开发）。
- **离线签名版本与官方源校验**：`GET /api/v1/app/release` 仅分发离线 ML-DSA-65 私钥预先签名的公开清单文件（`/opt/furry-zjut/shared/app-release.json` + `.pqc.sig`），**生产服务器不存放任何签名私钥**；App 启动后经原生 `AppIntegrityPlugin.verifyReleaseManifest()` 验签通过且核对证书指纹一致后才展示官方更新提示与安装包 SHA-256；当客户端 `versionCode < min_supported_version_code`（当前为 `3`，已停用 `v1.0.0`/`v1.0.1`）时弹出不可关闭的强制升级拦截。
- **Web 热更新双阶段后量子验签与零变砖回滚（OTA）**：`OtaUpdateManager.java` 在下载前由原生层独立复核外层发布清单 `ML-DSA-65` 签名、包名与正式证书指纹，严格校验 `web_bundle.url` 仅限官方 HTTPS 白名单域名（`www.furzl.cn` / `furzl.cn` / `cos.ap-zl.furzl.cn`，禁用重定向、单包上限 `12 MB`），流式校验整包 `SHA3-512`，解压时阻断 Zip Slip 路径穿越与解压炸弹（`<= 25 MB` / `<= 300` 文件），解压后与每次冷启动前均全量核对包内 `ota-integrity.json` + `ota-integrity.pqc.sig` 的 `ML-DSA-65` 签名与逐文件/根 `SHA3-512`；新包激活同时受跨启动崩溃计数与 8 秒首屏挂载看门狗保护，失败自动回滚并拉黑坏版本，覆盖安装新版 APK（`versionCode` 变更）自动清空旧 OTA。
- **网络安全配置与构建加固**：`network_security_config.xml` 全局禁用明文 HTTP（`cleartextTrafficPermitted="false"`）、关闭系统备份（`allowBackup="false"`）、Release 仅信任系统根证书（阻断用户自装 MITM 抓包证书）并启用 Android 原生 **Certificate Transparency（CT）**；Release 启用 R8 代码混淆与资源压缩（`minifyEnabled` / `shrinkResources`）。
- **私钥隔离**：Release Keystore（`*.p12`）、`mldsa65-private.pkcs8.b64` 与 `frontend/android/keystore.properties` 严格排除在 Git 外，由本地离线备份目录保管；仓库内 `integrity-public.properties` 仅保存公开证书指纹与 ML-DSA-65 公钥。
- **WebAuthn Passkeys 跨端信任**：`frontend/public/.well-known/assetlinks.json` 声明 `cn.furzl.app` 与正式 ECDSA P-384 证书指纹，后端 `WEBAUTHN_EXTRA_ORIGINS` 白名单同时允许 Web 正式源与 `android:apk-key-hash:...` 原生源；所有挑战均由 Redis 5 分钟 TTL + `GETDEL` 一次性消费，恢复码采用 HKDF `"hmac:recovery_code"` 盲哈希存储。

## 待完成的安全工作（2026-12-14）

- ~~滑块挑战响应包含用于校验的 `gap_x`~~（已修复：服务端 Pillow 渲染拼图，`gap_x` 仅存 Redis 不下发，并补充 `/captcha/challenge` 限流）。
- ~~活动报名幂等键未限定活动与用户、停用账号刷新绕过、OAuth 绑定无失败锁定~~（已于 2026-12-03 修复并补齐回归测试）。
- ~~管理员 MFA 尚未实现~~（已于 2026-12-14 上线 **WebAuthn Passkeys + 一次性应急恢复码**，默认 `ADMIN_REQUIRE_MFA=false` 不强制绑定，支持管理员绑好设备后按需开启；成员亦可免密登录）。
- ~~Android App 本地刷新令牌明文存储 / 本机 Redis 无认证 / 教务成绩快照明文落库~~（均已于 2026-12-14 加固：原生 `SecureStoragePlugin` Keystore `AES-256-GCM + AAD`、Redis 8.8.4 48 位高熵 `requirepass`、成绩单独立域 `aead:edu_grades:v1` 加密落库）。
- **前端站点（`https://www.furzl.cn`，EdgeOne）HTTP 安全响应头**：需在 EdgeOne 控制台为前端域名补齐 `Strict-Transport-Security`、`Content-Security-Policy`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy` 与 `Permissions-Policy`（`api.furzl.cn` 已在源站 Nginx 全部补齐）。
- **用户级安全事件审计与通知**：管理员操作已完整写入带 `SHA3-256` 哈希链的 PostgreSQL 审计表（支持 `GET /api/v1/admin/audit/verify` 一键验链）；连续登录失败锁定、改密、Passkey 增删与 OAuth 绑定解绑尚未纳入审计日志与本人邮件提醒。
- **对象存储与原图隐私**：派生展示图/缩略图（WebP）会自动丢弃 EXIF，但公开图库直传原图仍保留拍摄 EXIF；需在 COS 控制台复核默认 **SSE-COS 服务端加密** 与 `private/` 前缀禁止匿名公开读，并按需增加原图 GPS EXIF 清洗。
- **异地容灾与链头锚定**：线上已部署 `age v1.4.0` **`MLKEM768-X25519`** 后量子混合加密每日自动备份（`furry-zjut-backup.timer`，保留 14 天滚动清理，私钥仅离线保管），后续可接入脚本异地上传钩子，并每日归档审计链头 `head_seq + head_hash` 抵御极端情况下的整链重算。
- 图片任务已持久化并有限重试，但对象存储与数据库不是原子事务；需持续监控失败任务和孤儿文件。

## 图片代理域风险

- 公开图和头像使用 `PUBLIC_ASSET_BASE_URL`；个人相册原图与缩略图使用短期后端票据并由 API 代理，不暴露 COS 原生下载地址。
- 必须在 COS 和 CDN 上禁止 `private/`（含开发前缀）直接公开读，否则历史链接和已知对象路径仍可绕过 API；需要实际部署验收，应用不能保证云端策略。
- COS 原生预签名 URL 只用于浏览器上传直传；展示/下载接口不应把 COS 原生地址返回给前端。
- 本人票据是可转交的短期 bearer 凭证，直到过期、账号禁用或图片删除前均可使用；公开票据每次还检查发布引用与展示授权。代理响应禁止缓存，访问日志和监控不得记录票据或查询字符串。
- **外部 HTTPS 图片 URL 校验（`POST /images/from-url`、`POST /profile/me/images/from-url`）**：仅接受公网 `https://` 链接，拒绝 `http:`/`javascript:`/`data:`、内嵌凭据、控制字符、内网/环回/保留 IP 与 `.svg`/`.html`/`.js` 等高风险扩展名；元数据落库为 `StoredObject(provider="external")` 不占 COS 空间，删除时跳过 COS 对象请求，前端预览带 `referrerpolicy="no-referrer"`。

## 法律与数据留存

- 注册必须分别同意《用户协议》和《隐私政策》，后端记录 `terms_version`、`privacy_version` 与 `legal_accepted_at`，不能只依赖前端勾选。
- 涉嫌违法、侵权、危害网络安全或社区安全的内容，可依法删除、下架、限制功能或封禁账号，并保存必要记录。
- 公安机关、检察院、法院、网信、市场监管等有权机关依法定程序提出要求时，依法保存并提供必要的账号信息、联系方式、登录日志、发布记录和文件元数据；无关第三方不得获取。
- 第三方服务（EdgeOne、腾讯云 COS、QQ 互联、VDS Account `account.vds.pub`、阿里云短信、飞书企业邮箱、Microsoft Bing）的处理目的和官方隐私政策链接必须与实际接入保持一致，服务变更时同步更新法律页面（全站字体已改为本地自托管，不再引用外部 Google Fonts）。

## 敏感信息脱敏

- 应用日志过滤包含 ticket 的访问记录；部署侧的反向代理、CDN、监控仍须独立配置，确保不记录密码、OTP、Cookie、Authorization、Refresh Token、QQ App Key、图片票据、完整预签名 URL 与 Secret。
- 邮箱/手机号/IP 输出前脱敏（见 `app/utils/__init__.py`）。

## 认证选择

- 登录用户修改密码需验证当前密码；密码更新与撤销其所有刷新会话在同一数据库事务中完成，接口按 IP 限流。已签发的 Access Token 不会立即撤销，在剩余有效期内仍可使用。

默认采用「短时 Access Token + HttpOnly Refresh Cookie」组合（原生 App 经受限白名单来源头走硬件加密 `refresh_token` 通道），接口契约详见 [API.md](API.md)。

## 信任代理与传输层加固（2026-12-14）

- 只信任来自本机 Nginx 的 `X-Forwarded-For`，无条件信任客户端转发头会被利用。
- 源站 `api.furzl.cn`（Nginx 1.30.6 + OpenSSL 3.5.4）已移除 `TLSv1.1`、弱套件 `3DES`/非 PFS `RSA` 与 `ssl_early_data`（0-RTT 重放风险），启用 `TLSv1.2 TLSv1.3`、现代 AEAD 套件、关闭 `ssl_session_tickets` 强化前向保密，配置 `ssl_ecdh_curve X25519MLKEM768:SecP256r1MLKEM768:X25519:prime256v1:secp384r1` 启用 NIST FIPS 203 后量子混合密钥交换，并补齐 `Strict-Transport-Security ... always` 与 API 严格 `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`。
- 本机 Redis（`127.0.0.1:6379`，Redis 8.8.4）已启用 48 位高熵随机 `requirepass` 强制认证（`protected-mode yes`、配置文件 `600 redis:redis`、`/etc/furry-zjut/api.env` `600 root:root` 由 systemd 启动前读取并降权至 `furry` 运行），未认证本地连接一律拒绝（`NOAUTH`）。
