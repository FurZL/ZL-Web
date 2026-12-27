<#
.SYNOPSIS
  一键构建 ZL-FUR 正式签名 Release APK（Hybrid PQC: ECDSA P-384 v2+v3 + NIST FIPS 204 ML-DSA-65 + SHA3-512）。
#>
param(
  [switch]$SkipWebBuild,
  [int]$MinSupportedVersionCode = 1,
  [string]$DownloadUrl = "",
  [string]$ReleaseNotes = "v1.0.2：支持 Android 原生教务课表 PDF 导入、选课通知与预排、PixelSnow 雪花特效、全站静态资源与公开图片本地磁盘缓存优化及 axios 安全升级"
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$androidDir = Split-Path -Parent $scriptDir
$frontendDir = Split-Path -Parent $androidDir

$env:JAVA_HOME = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { "C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot" }
$env:ANDROID_HOME = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$env:Path = "$env:JAVA_HOME\bin;$env:Path"

$bcJar = "$env:LOCALAPPDATA\ZL-FUR-Tools\bcprov-jdk18on-1.87.jar"
if (-not (Test-Path $bcJar)) {
  throw "Missing Bouncy Castle jar: $bcJar"
}

function Read-Props([string]$path) {
  $map = @{}
  foreach ($line in Get-Content $path -Encoding UTF8) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith("#")) { continue }
    $idx = $t.IndexOf("=")
    if ($idx -gt 0) {
      $map[$t.Substring(0, $idx).Trim()] = $t.Substring($idx + 1).Trim()
    }
  }
  return $map
}

$ksPropsPath = Join-Path $androidDir "keystore.properties"
$pubPropsPath = Join-Path $androidDir "integrity-public.properties"
if (-not (Test-Path $ksPropsPath)) { throw "Missing $ksPropsPath (private release keystore config)" }
if (-not (Test-Path $pubPropsPath)) { throw "Missing $pubPropsPath (public integrity anchors)" }

$ks = Read-Props $ksPropsPath
$pub = Read-Props $pubPropsPath
$pqcPrivFile = $ks["pqcPrivateKeyFile"]
if (-not $pqcPrivFile -or -not (Test-Path $pqcPrivFile)) {
  throw "Missing ML-DSA-65 private key: $pqcPrivFile"
}
$pqcPubFile = Join-Path (Split-Path -Parent $pqcPrivFile) "mldsa65-public.spki.b64"

if (-not $SkipWebBuild) {
  Write-Host "==> [1/5] Building & syncing Capacitor web assets..."
  Push-Location $frontendDir
  try {
    npm run cap:sync
    if ($LASTEXITCODE -ne 0) { throw "npm run cap:sync failed" }
  } finally {
    Pop-Location
  }
}

# 解析 app/build.gradle 中的 versionCode 与 versionName
$buildGradle = Get-Content (Join-Path $androidDir "app\build.gradle") -Raw
$versionCode = [regex]::Match($buildGradle, 'versionCode\s+(\d+)').Groups[1].Value
$versionName = [regex]::Match($buildGradle, 'versionName\s+"([^"]+)"').Groups[1].Value
if (-not $versionCode -or -not $versionName) {
  throw "Failed to parse versionCode / versionName from app/build.gradle"
}

Write-Host "==> [2/5] Signing assets/public with NIST FIPS 204 ML-DSA-65 + SHA3-512 (v$versionName / code $versionCode)..."
$assetsDir = Join-Path $androidDir "app\src\main\assets"
$publicDir = Join-Path $assetsDir "public"
$toolJava = Join-Path $scriptDir "PqcIntegrityTool.java"

java -cp $bcJar $toolJava sign-assets `
  $publicDir `
  $assetsDir `
  $pqcPrivFile `
  "cn.furzl.app" `
  $versionCode `
  $versionName `
  $pub["certSha256"] `
  $pub["certSha512"]
if ($LASTEXITCODE -ne 0) { throw "PQC asset signing failed" }

java -cp $bcJar $toolJava verify `
  (Join-Path $assetsDir "integrity.json") `
  (Join-Path $assetsDir "integrity.pqc.sig") `
  $pqcPubFile
if ($LASTEXITCODE -ne 0) { throw "PQC asset verification failed" }

Write-Host "==> [3/5] Building signed Release APK (ECDSA P-384 v2+v3 + R8)..."
$gradleProxyArgs = @()
$proxy = (Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue).ProxyServer
if ($proxy -and $proxy -match "^(?:https?://)?([^:]+):(\d+)$") {
  $gradleProxyArgs += "-Dhttp.proxyHost=$($Matches[1])"
  $gradleProxyArgs += "-Dhttp.proxyPort=$($Matches[2])"
  $gradleProxyArgs += "-Dhttps.proxyHost=$($Matches[1])"
  $gradleProxyArgs += "-Dhttps.proxyPort=$($Matches[2])"
}

Push-Location $androidDir
try {
  & .\gradlew.bat assembleRelease --no-daemon @gradleProxyArgs
  if ($LASTEXITCODE -ne 0) { throw "gradlew assembleRelease failed" }
} finally {
  Pop-Location
}

$apkPath = Join-Path $androidDir "app\build\outputs\apk\release\app-release.apk"
if (-not (Test-Path $apkPath)) { throw "Release APK not found: $apkPath" }

Write-Host "==> [4/5] Verifying APK signature via apksigner..."
$apksigner = Join-Path $env:ANDROID_HOME "build-tools\37.0.0\apksigner.bat"
if (-not (Test-Path $apksigner)) { $apksigner = Join-Path $env:ANDROID_HOME "build-tools\36.0.0\apksigner.bat" }
& $apksigner verify --verbose --print-certs $apkPath
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

$apkSha256 = (Get-FileHash -Algorithm SHA256 $apkPath).Hash.ToLower()
$apkSize = (Get-Item $apkPath).Length

Write-Host "==> [5/5] Generating offline ML-DSA-65 signed release manifest for backend..."
if (-not $DownloadUrl) {
  $DownloadUrl = "https://github.com/FurZL/ZL-Web/releases/download/app-v$versionName/ZL-FUR-v$versionName.apk"
}
$releaseOutDir = Join-Path $androidDir "app\build\outputs\apk\release"
$manifestObj = [ordered]@{
  schema = 1
  package_name = "cn.furzl.app"
  latest_version_code = [int]$versionCode
  latest_version_name = $versionName
  min_supported_version_code = [int]$MinSupportedVersionCode
  download_url = $DownloadUrl
  apk_sha256 = $apkSha256
  apk_size_bytes = $apkSize
  cert_sha256 = $pub["certSha256"]
  release_notes = $ReleaseNotes
  published_at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$manifestJson = ($manifestObj | ConvertTo-Json -Compress)
$manifestPath = Join-Path $releaseOutDir "release-manifest.json"
$manifestSigPath = Join-Path $releaseOutDir "release-manifest.pqc.sig"
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, (New-Object System.Text.UTF8Encoding($false)))

java -cp $bcJar $toolJava sign-payload $manifestPath $pqcPrivFile $manifestSigPath
if ($LASTEXITCODE -ne 0) { throw "Release manifest PQC signing failed" }
java -cp $bcJar $toolJava verify $manifestPath $manifestSigPath $pqcPubFile
if ($LASTEXITCODE -ne 0) { throw "Release manifest PQC verification failed" }

Write-Host ""
Write-Host "RELEASE_BUILD_SUCCESS"
Write-Host "APK_PATH=$apkPath"
Write-Host "APK_SIZE=$apkSize"
Write-Host "APK_SHA256=$apkSha256"
Write-Host "MANIFEST_PATH=$manifestPath"
Write-Host "MANIFEST_SIG_PATH=$manifestSigPath"
