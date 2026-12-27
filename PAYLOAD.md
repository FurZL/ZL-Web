# 啫喱小站 Android App 编译与发版手册（AI 协作专用）

> 本文档面向 **AI 助手与开发者**，完整记录「啫喱小站」Android 客户端（Capacitor 9）从环境核对、Web 资源打包、混合后量子（Hybrid PQC）完整性签发、正式版 Release APK 编译验签、模拟器实测到线上发布清单同步的全部步骤与防踩雷规范。读取本文件即可直接完成一次完整的 App 编译与验收。

---

## 一、应用核心参数速查

| 项目 | 当前值 | 说明 |
|---|---|---|
| 应用展示名 | `啫喱小站` | 配置于 `frontend/capacitor.config.ts` 与 `frontend/android/app/src/main/res/values/strings.xml` |
| Android 包名（`applicationId`） | `cn.furzl.app` | **严禁随意修改**（绑定覆盖升级、Android Keystore、`assetlinks.json` 与 Passkey Origin） |
| 虚拟运行源 | `https://app.furzl.cn` | Capacitor WebView 源，受后端 `NATIVE_APP_ORIGINS` 白名单信任 |
| 深度链接 Scheme | `furzl://` | 用于第三方 OAuth（QQ / VDS）Chrome Custom Tabs 授权后唤回 App |
| SDK 版本 | `minSdk 26` / `compileSdk 37` / `targetSdk 37` | 见 `frontend/android/variables.gradle` |
| Release 签名方案 | **ECDSA P-384（`secp384r1`）v2 + v3** | 显式禁用陈旧 v1 JAR 签名，启用 R8 混淆与资源压缩（含 4549 字常用鸿蒙字库，成品约 `3.4 MB`） |
| 启动完整性自检 | **NIST FIPS 204 `ML-DSA-65` + `SHA3-512`** | Release 启动强制校验证书双指纹 + 后量子签名 + 全量 `assets/public` 哈希；Debug 自动放行 |
| App 构建环境变量 | `frontend/.env.app` | `VITE_API_BASE_URL=https://api.furzl.cn/api/v1`、`VITE_APP_MODE=1` |

---

## 二、编译前置环境与密钥位置

### 2.1 本机开发工具（Windows 工作站）

| 工具 | 要求 / 本机默认路径 | 备注 |
|---|---|---|
| Node.js | 22+ LTS（含 npm） | 在 `frontend/` 执行 `npm install` |
| JDK | **Eclipse Temurin JDK 21**（脚本默认 `C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot`） | 若本机已设 `JAVA_HOME` 则优先使用环境变量 |
| Android SDK | `%LOCALAPPDATA%\Android\Sdk`（需含 `build-tools\37.0.0` 或 `36.0.0` 与 `platform-tools\adb.exe`） | `build-release.ps1` 自动读取 `ANDROID_HOME` |
| Bouncy Castle 1.87 | `%LOCALAPPDATA%\ZL-FUR-Tools\bcprov-jdk18on-1.87.jar` | 供 `PqcIntegrityTool.java` 与 Gradle 离线优先加载，避免代理/TLS 波动 |
| Clash 代理（可选） | Windows 系统代理 `HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings` | `build-release.ps1` 会自动读取并仅作为当次 Gradle 临时参数传递 |

### 2.2 密钥与公开锚点分工（安全红线）

> **绝不将任何私钥、Keystore 或密码提交至 Git，也不要在终端日志中打印密码/私钥原文。**

| 文件 / 目录 | 是否进 Git | 用途 |
|---|---|---|
| `frontend/android/integrity-public.properties` | ✅ 进 Git | 公开完整性锚点：ECDSA P-384 证书 SHA-256 / SHA-512 指纹与 `ML-DSA-65` 公钥 SPKI |
| `frontend/public/.well-known/assetlinks.json` | ✅ 进 Git | Android Digital Asset Links，声明 `cn.furzl.app` 与正式签名指纹，供 Passkeys 跨端信任 |
| `frontend/android/keystore.properties` | ❌ **已 gitignore** | 本机私有构建配置，指向 Keystore 与 `ML-DSA-65` 私钥路径 |
| `D:\CODE\CR\zl-fur-release\` | ❌ **离线目录（仓外）** | 离线备份：`zl-fur-release.p12`（ECDSA P-384 签名证书）、`mldsa65-private.pkcs8.b64`、`mldsa65-public.spki.b64`、`keystore.properties` 备份 |

若在新机器恢复编译环境，只需从 `D:\CODE\CR\zl-fur-release\` 拷贝 `keystore.properties` 到 `frontend/android/keystore.properties`，并确保其中路径指向本机私钥文件（格式示例，勿填真实密钥进文档）：

```properties
storeFile=D:/CODE/CR/zl-fur-release/zl-fur-release.p12
storeType=PKCS12
storePassword=<实际密码>
keyAlias=<实际别名>
keyPassword=<实际密码>
pqcPrivateKeyFile=D:/CODE/CR/zl-fur-release/mldsa65-private.pkcs8.b64
```

---

## 三、标准一键编译：正式签名 Release APK（推荐）

### 3.1 升级版本号（仅在正式对外发新版本时需要）

修改 [frontend/android/app/build.gradle](frontend/android/app/build.gradle) 中的 `defaultConfig`：
- `versionCode`：严格递增整数（例如 `1` → `2`）
- `versionName`：语义化版本号（例如 `"1.0.0"` → `"1.1.0"`）

> 注意：`build-release.ps1` 会自动从 `app/build.gradle` 解析 `versionCode` 和 `versionName` 写入后量子资源清单与后端发布清单，无需手动改其他地方。

### 3.2 执行一键构建脚本（Windows PowerShell 5.1）

在仓库根目录 `d:\CODE\ZL-Web` 下执行：

```powershell
powershell -ExecutionPolicy Bypass -File frontend\android\scripts\build-release.ps1
```

可选参数：
- `-SkipWebBuild`：跳过 `npm run cap:sync`，仅重签资源与重打 APK（适合只改了 Java 原生代码时加速）
- `-ReleaseNotes "本次更新说明"`：写入后端发布清单的更新文案
- `-DownloadUrl "https://www.furzl.cn/downloads/ZL-FUR-v1.0.2.apk"`：安装包下载地址（默认按当前 `versionName` 指向 EdgeOne Pages `frontend/public/downloads/ZL-FUR-v<versionName>.apk`；`vite.config.ts` 在 `--mode app` 下会自动排除 `dist/downloads/*.apk` 防止套娃打包，发新版时删除旧版本 APK 文件再提交推 `main` 即可）

### 3.3 一键脚本内部的 5 个阶段

1. **`[1/5] npm run cap:sync`**（位于 `frontend/`）：
   - 运行 `vue-tsc --noEmit && vite build --mode app`（加载 `frontend/.env.app`，开启 `VITE_APP_MODE=1`）；
   - 运行 `cap sync android`，将 `frontend/dist` 同步到 `frontend/android/app/src/main/assets/public` 并刷新原生插件配置。
2. **`[2/5] ML-DSA-65 + SHA3-512 资源签发与自检`**：
   - 调用 `PqcIntegrityTool.java sign-assets` 扫描 `assets/public`（自动跳过点前缀目录以对齐 AAPT2 打包规则），生成 `assets/integrity.json` 与 `assets/integrity.pqc.sig`（二者均已 gitignore）；
   - 立即用公钥执行 `verify` 确认签名有效。
3. **`[3/5] Gradle Release 构建`**：
   - 执行 `.\gradlew.bat assembleRelease --no-daemon`，启用 R8 混淆与资源压缩、ECDSA P-384 v2+v3 签名，并将公开锚点注入 `BuildConfig`。
4. **`[4/5] apksigner 签名校验`**：
   - 调用 Android SDK `apksigner.bat verify --verbose --print-certs`，确认 `v1: false`、`v2: true`、`v3: true`、证书算法 `EC 384-bit` 且 SHA-256 指纹匹配 `ccc6a835...dc21b12`。
5. **`[5/5] 生成后端离线签名发布清单`**：
   - 计算 APK 真实大小与 SHA-256，生成 `release-manifest.json` 并用离线 `ML-DSA-65` 私钥签发 `release-manifest.pqc.sig` 后即刻公钥验签。

### 3.4 构建产物路径

全部产物输出在 `frontend/android/app/build/outputs/apk/release/`（均已 gitignore）：
- `app-release.apk`：可直接分发的正式签名 APK
- `release-manifest.json`：后端 `GET /api/v1/app/release` 所需的版本清单
- `release-manifest.pqc.sig`：对应清单的离线 `ML-DSA-65` Base64 签名

---

## 四、仅调试构建（Debug APK，无需私钥）

如仅做本地 UI/插件联调、没有正式签名私钥时：

```powershell
Set-Location frontend
npm run cap:sync
Set-Location android
.\gradlew.bat assembleDebug --no-daemon
```

产物位于 `frontend/android/app/build/outputs/apk/debug/app-debug.apk`。
- Debug 包在 `AppIntegrityGuard.java` 中会检测到 `FLAG_DEBUGGABLE` 自动放行完整性校验；
- `network_security_config.xml` 在 Debug 下允许信任用户抓包证书，但仍保持禁止明文 HTTP。

### 教务导入回归

Android 9（API 28）起注册 `ScheduleImport`。Gradle 以 `browser-extension/portal-parser.js` 为输入，构建时复制到 APK 的 assets。保留该文件与 `frontend/` 在仓库内的相对位置，修改共享解析器后重新构建 APK 并同步电脑扩展分发包。

1. 在仓库根目录运行 `node --test frontend/tests/school-page.browser.mjs`。需安装 Chrome 和 Playwright，后者可通过 `PLAYWRIGHT_PATH` 指向本地模块。测试用合成课表覆盖网格、列表、导出和拒绝异常响应。
2. 同步 App 资源后，在 `frontend/android/` 运行 `.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:lintDebug`。仅调试时无需发布签名清单。
3. 按下节选择隔离设备。验证“课表 → 从教务导入”及教务助手入口，覆盖校外 WebVPN、校内直连、取消与返回。选择“只读页面”不会触发 PDF 请求。文件导入关闭时不提供 PDF 选项。
4. 用测试数据验证“发送并预览”、学期不符、单周、解析警告及回执丢失后的重复提交。确认保存前课表架应保持不变。真实教务登录由本人完成，验收记录中不保留个人课表、凭据或校方页面截图。详见 [教务导入安全说明](docs/SECURITY.md#浙江理工大学课表导入)。

---

## 五、构建后必做的 3 项收尾与验收

### 5.1 还原 `cap sync` 产生的 CRLF 噪音

`cap sync android` 在 Windows 上可能改写这两个自动生成文件的换行符，提交 Git 前先清理：

```powershell
git checkout -- frontend/android/app/capacitor.build.gradle frontend/android/capacitor.settings.gradle
```

### 5.2 MuMu Android 15 模拟器（或真机）ADB 实测验收

MuMu 默认 ADB 端口为 `127.0.0.1:16384`：

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb connect 127.0.0.1:16384
& $adb -s 127.0.0.1:16384 install -r frontend\android\app\build\outputs\apk\release\app-release.apk
& $adb -s 127.0.0.1:16384 logcat -c
& $adb -s 127.0.0.1:16384 shell am force-stop cn.furzl.app
& $adb -s 127.0.0.1:16384 shell am start -n cn.furzl.app/.MainActivity
Start-Sleep -Seconds 4
& $adb -s 127.0.0.1:16384 logcat -d | Select-String "ZLFurIntegrity|ZLFurSecureStorage|AndroidRuntime"
```

验收通过标准：
- `ZLFurIntegrity: Hybrid PQC integrity PASSED (ML-DSA-65+SHA3-512, files=..., ...ms)`
- 无 `AndroidRuntime` 崩溃日志；
- 如需截图检查画面，**必须先在设备端落盘再拉取**（严禁 PowerShell `>` 重定向 `adb exec-out` 二进制流导致 PNG 损坏）：
  ```powershell
  & $adb -s 127.0.0.1:16384 shell screencap -p /sdcard/check.png
  & $adb -s 127.0.0.1:16384 pull /sdcard/check.png .\check.png
  & $adb -s 127.0.0.1:16384 shell rm -f /sdcard/check.png
  ```

### 5.3 同步最新离线签名清单到线上服务器（`furzl`）

每次更新正式 APK 后，清理线上旧清单并替换为本次生成的新清单（服务端始终**零私钥**）：

```powershell
scp frontend\android\app\build\outputs\apk\release\release-manifest.json furzl:/tmp/app-release.json
scp frontend\android\app\build\outputs\apk\release\release-manifest.pqc.sig furzl:/tmp/app-release.pqc.sig
ssh furzl "rm -f /opt/furry-zjut/shared/app-release* && install -o furry -g furry -m 0644 /tmp/app-release.json /opt/furry-zjut/shared/app-release.json && install -o furry -g furry -m 0644 /tmp/app-release.pqc.sig /opt/furry-zjut/shared/app-release.pqc.sig && rm -f /tmp/app-release.json /tmp/app-release.pqc.sig"
curl.exe -sS https://api.furzl.cn/api/v1/app/release
```

确认返回的 `apk_sha256`、`apk_size_bytes` 与本次 `RELEASE_BUILD_SUCCESS` 输出完全一致。

---

## 六、Android 原生工程关键文件索引

| 文件 | 作用 |
|---|---|
| `frontend/android/app/src/main/java/cn/furzl/app/MainActivity.java` | 原生入口 Activity：注册全部自定义插件、接入 `CosImageCache` 拦截缓存公开 COS 图片、执行启动完整性自检并阻断篡改包、关闭 WebView 边缘拉伸与原生滚动条 |
| `frontend/android/app/src/main/java/cn/furzl/app/CosImageCache.java` | 公开 COS 图片（`https://cos.ap-zl.furzl.cn/`）原生磁盘缓存（单图 8MB、总上限 80MB LRU 自动清理、30 天 TTL，不缓存 `api.furzl.cn` 私有图） |
| `frontend/android/app/src/main/java/cn/furzl/app/AppIntegrityGuard.java` | Hybrid PQC 启动守护（`SigningInfo` 双指纹常量时间比对 + `ML-DSA-65` 验签 + `assets/public` 全量 `SHA3-512` 校验） |
| `frontend/android/app/src/main/java/cn/furzl/app/AppIntegrityPlugin.java` | 向 Vue 暴露 `getStatus()` 与离线发布清单 `verifyReleaseManifest()` |
| `frontend/android/app/src/main/java/cn/furzl/app/PasskeyPlugin.java` | 原生 Android 14/15 `android.credentials.CredentialManager` 通行密钥桥接（零 GMS 强依赖） |
| `frontend/android/app/src/main/java/cn/furzl/app/SecureStoragePlugin.java` | Android Keystore（优先 StrongBox / 降级 TEE）硬件级 `AES-256-GCM + AAD` 安全存储，加密保存 `refresh_token` |
| `frontend/android/app/src/main/java/cn/furzl/app/AppCachePlugin.java` | 原生缓存统计与一键清理插件（清理 `CosImageCache` 与 WebView HTTP 缓存，绝不清除登录态） |
| `frontend/android/app/proguard-rules.pro` | R8 混淆保留规则（保留全部自定义 `@CapacitorPlugin` 与 Bouncy Castle `ML-DSA-65` / `SHA3` 类） |
| `frontend/android/app/src/main/res/xml/network_security_config.xml` | 禁明文 HTTP、Release 仅信系统根证书并启用 Certificate Transparency |
| `frontend/android/scripts/PqcIntegrityTool.java` | Java 21 离线后量子签名与验签工具 |
| `frontend/android/scripts/build-release.ps1` | Windows 一键正式版打包脚本 |

---

## 七、AI 开发与编译防踩雷清单（必读）

1. **新增自定义 Capacitor 原生插件必须同步改两处**：
   - 在 `MainActivity.java` 的 `onCreate()` 中 `super.onCreate(savedInstanceState)` **之前** 调用 `registerPlugin(YourPlugin.class);`；
   - 在 `frontend/android/app/proguard-rules.pro` 追加 `-keep class cn.furzl.app.YourPlugin { *; }`，否则 Release 包 R8 混淆会裁掉插件反射方法导致前端调用静默失败。
2. **严禁修改 `applicationId` 或更换 Release Keystore**：
   - 否则老用户无法覆盖安装、已存 Android Keystore 的 `refresh_token` 密钥无法解密、且 `www.furzl.cn/.well-known/assetlinks.json` 与后端 `WEBAUTHN_EXTRA_ORIGINS` 中的 APK 证书哈希会立刻失效。
3. **Web 与 App 布局分离原则**：
   - 普通网页构建用 `npm run build`（`VITE_APP_MODE` 未设置，不显示底部 `AppTabBar`，窄屏使用完整单列抽屉）；
   - App 构建用 `npm run build:app`（加载 `.env.app` 中 `VITE_APP_MODE=1`，启用底部 5-Tab 玻璃底栏、内容区轻弹性回弹与紧凑双列抽屉）。
4. **Java 21 编译兼容性**：
   - 修改原生 Java 代码时注意避免在 multi-catch 中同时捕获存在继承关系的异常（例如 `StrongBoxUnavailableException` 本身是 `RuntimeException` 子类）。
5. **分支与发布边界**：
   - 日常 App 开发留在 `appui` 分支；仅在用户明确要求时才合并并推送到 `main`（推送 `main` 会自动触发腾讯云 EdgeOne Pages 线上前端构建）。
   - Git 推送如需走代理，仅使用单次临时参数 `git -c http.proxy=... -c https.proxy=... push`，不要写入全局或仓库 `.git/config`。
6. **严禁使用 `adb shell cmd connectivity airplane-mode` 测试 MuMu**：
   - MuMu 模拟器通过 TCP 连接 `127.0.0.1:16384`，执行 `cmd connectivity airplane-mode` 会直接断开/卡死 ADB 通道；如需重连执行 `adb disconnect 127.0.0.1:16384; adb connect 127.0.0.1:16384`。
