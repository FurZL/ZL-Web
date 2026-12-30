<#
.SYNOPSIS
  一键构建并签发 ZL-FUR Hybrid PQC（ML-DSA-65 + SHA3-512）Web 资源热更新包（OTA ZIP），
  并自动将 web_bundle 区块合入 release-manifest.json 并重新离线签发。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File frontend\android\scripts\build-ota.ps1 `
    -WebVersion "2026.12.31-1" -WebVersionCode 1 -MinNativeVersionCode 5 `
    -OtaReleaseNotes "优化图片上传本地压缩与全端缓存" -StageEdgeOne
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$WebVersion,
  [Parameter(Mandatory = $true)]
  [int]$WebVersionCode,
  [int]$MinNativeVersionCode = 5,
  [string]$OtaReleaseNotes = "前端体验与性能优化",
  [string]$BaseManifestPath = "",
  [string]$BundleDownloadUrl = "",
  [switch]$SkipWebBuild,
  [switch]$IncludeFonts,
  [switch]$StageEdgeOne
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$androidDir = Split-Path -Parent $scriptDir
$frontendDir = Split-Path -Parent $androidDir

$env:JAVA_HOME = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { "C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot" }
$env:Path = "$env:JAVA_HOME\bin;$env:Path"

$bcJar = "$env:LOCALAPPDATA\ZL-FUR-Tools\bcprov-jdk18on-1.87.jar"
if (-not (Test-Path $bcJar)) { throw "Missing Bouncy Castle jar: $bcJar" }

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
if (-not (Test-Path $ksPropsPath)) { throw "Missing $ksPropsPath" }
if (-not (Test-Path $pubPropsPath)) { throw "Missing $pubPropsPath" }

$ks = Read-Props $ksPropsPath
$pub = Read-Props $pubPropsPath
$pqcPrivFile = $ks["pqcPrivateKeyFile"]
if (-not $pqcPrivFile -or -not (Test-Path $pqcPrivFile)) { throw "Missing ML-DSA-65 private key: $pqcPrivFile" }
$pqcPubFile = Join-Path (Split-Path -Parent $pqcPrivFile) "mldsa65-public.spki.b64"
$toolJava = Join-Path $scriptDir "PqcIntegrityTool.java"

if (-not $SkipWebBuild) {
  Write-Host "==> [1/4] Building App-mode frontend bundle (vite build --mode app)..."
  Push-Location $frontendDir
  try {
    npx vue-tsc --noEmit
    if ($LASTEXITCODE -ne 0) { throw "vue-tsc failed" }
    npx vite build --mode app
    if ($LASTEXITCODE -ne 0) { throw "vite build --mode app failed" }
  } finally {
    Pop-Location
  }
}

$distDir = Join-Path $frontendDir "dist"
if (-not (Test-Path (Join-Path $distDir "index.html"))) {
  throw "dist/index.html not found; build frontend first."
}

$otaOutDir = Join-Path $androidDir "app\build\outputs\ota"
$stageDir = Join-Path $otaOutDir "stage-$WebVersionCode"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Write-Host "==> [2/4] Preparing compact OTA bundle (excluding downloads, sw.js, and built-in woff2 fonts)..."
Copy-Item -Path (Join-Path $distDir "*") -Destination $stageDir -Recurse -Force

# 移除无需进入 App 热更包的静态文件（字体由原生 OtaUpdateManager 自动回退 APK 内置）
foreach ($rel in @("downloads", "sw.js", "sitemap.xml", "robots.txt", ".well-known")) {
  $p = Join-Path $stageDir $rel
  if (Test-Path $p) { Remove-Item -Recurse -Force $p }
}
if (-not $IncludeFonts) {
  $fontsDir = Join-Path $stageDir "fonts"
  if (Test-Path $fontsDir) {
    Get-ChildItem -Path $fontsDir -Filter "*.woff2" -ErrorAction SilentlyContinue | Remove-Item -Force
  }
}

Write-Host "==> [3/4] Signing OTA bundle with NIST FIPS 204 ML-DSA-65 + SHA3-512..."
java -cp $bcJar $toolJava sign-ota `
  $stageDir `
  $pqcPrivFile `
  "cn.furzl.app" `
  $WebVersionCode `
  $WebVersion `
  $MinNativeVersionCode `
  $pub["certSha256"] `
  $pub["certSha512"]
if ($LASTEXITCODE -ne 0) { throw "PQC OTA signing failed" }

java -cp $bcJar $toolJava verify `
  (Join-Path $stageDir "ota-integrity.json") `
  (Join-Path $stageDir "ota-integrity.pqc.sig") `
  $pqcPubFile
if ($LASTEXITCODE -ne 0) { throw "PQC OTA verification failed" }

$safeVer = ($WebVersion -replace '[^0-9A-Za-z._-]', '-')
$zipName = "ZL-FUR-ota-$safeVer.zip"
$zipPath = Join-Path $otaOutDir $zipName
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

# 使用 .NET ZipArchive 显式写入 POSIX 正斜杠相对路径，跨平台兼容 Android ZipInputStream
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stageFull = (Resolve-Path $stageDir).Path.TrimEnd('\', '/')
$zipStream = [System.IO.File]::Open($zipPath, [System.IO.FileMode]::Create)
try {
  $archive = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
  try {
    Get-ChildItem -Path $stageFull -Recurse -File | Sort-Object FullName | ForEach-Object {
      $rel = $_.FullName.Substring($stageFull.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive,
        $_.FullName,
        $rel,
        [System.IO.Compression.CompressionLevel]::Optimal
      ) | Out-Null
    }
  } finally {
    $archive.Dispose()
  }
} finally {
  $zipStream.Dispose()
}

$zipSize = (Get-Item $zipPath).Length
$zipSha3 = (java -cp $bcJar $toolJava sha3-512 $zipPath | Select-Object -Last 1).Trim().ToLower()
if ($zipSha3.Length -ne 128) { throw "Failed to compute SHA3-512 for $zipPath" }

if ($StageEdgeOne) {
  $downloadsDir = Join-Path $frontendDir "public\downloads"
  New-Item -ItemType Directory -Force -Path $downloadsDir | Out-Null
  # 清理旧热更包，保留最新一份
  Get-ChildItem -Path $downloadsDir -Filter "ZL-FUR-ota-*.zip" -ErrorAction SilentlyContinue | Remove-Item -Force
  Copy-Item -Path $zipPath -Destination (Join-Path $downloadsDir $zipName) -Force
  Write-Host "Staged EdgeOne OTA zip: frontend/public/downloads/$zipName"
}

if (-not $BundleDownloadUrl) {
  $BundleDownloadUrl = "https://www.furzl.cn/downloads/$zipName"
}

Write-Host "==> [4/4] Merging web_bundle into release-manifest.json and signing with ML-DSA-65..."
$releaseOutDir = Join-Path $androidDir "app\build\outputs\apk\release"
if (-not $BaseManifestPath) {
  $BaseManifestPath = Join-Path $releaseOutDir "release-manifest.json"
}

$webBundleObj = [ordered]@{
  web_version = $WebVersion
  web_version_code = [int]$WebVersionCode
  min_native_version_code = [int]$MinNativeVersionCode
  url = $BundleDownloadUrl
  size_bytes = [int64]$zipSize
  sha3_512 = $zipSha3
  release_notes = $OtaReleaseNotes
}

$outManifestPath = Join-Path $otaOutDir "release-manifest.json"
$outManifestSigPath = Join-Path $otaOutDir "release-manifest.pqc.sig"

if (Test-Path $BaseManifestPath) {
  $baseObj = Get-Content $BaseManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $baseObj | Add-Member -MemberType NoteProperty -Name "web_bundle" -Value $webBundleObj -Force
  $mergedJson = ($baseObj | ConvertTo-Json -Depth 6 -Compress)
  [System.IO.File]::WriteAllText($outManifestPath, $mergedJson, (New-Object System.Text.UTF8Encoding($false)))
  java -cp $bcJar $toolJava sign-payload $outManifestPath $pqcPrivFile $outManifestSigPath
  if ($LASTEXITCODE -ne 0) { throw "Release manifest signing failed" }
  java -cp $bcJar $toolJava verify $outManifestPath $outManifestSigPath $pqcPubFile
  if ($LASTEXITCODE -ne 0) { throw "Release manifest verify failed" }
} else {
  $standalonePath = Join-Path $otaOutDir "web-bundle-snippet.json"
  [System.IO.File]::WriteAllText($standalonePath, ($webBundleObj | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "NOTE: Base release-manifest.json not found at $BaseManifestPath; wrote snippet to $standalonePath"
}

Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "OTA_BUILD_SUCCESS"
Write-Host "OTA_ZIP=$zipPath"
Write-Host "OTA_SIZE_KB=$([math]::Round($zipSize / 1KB, 1))"
Write-Host "OTA_SHA3_512=$zipSha3"
Write-Host "OTA_URL=$BundleDownloadUrl"
if (Test-Path $outManifestPath) {
  Write-Host "MERGED_MANIFEST=$outManifestPath"
  Write-Host "MERGED_MANIFEST_SIG=$outManifestSigPath"
}
