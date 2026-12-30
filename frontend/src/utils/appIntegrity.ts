/**
 * 原生 App Hybrid PQC 完整性状态、官方版本源校验与 Web 热更新（OTA）桥接：
 * - 调用原生 AppIntegrityPlugin 读取启动自检状态（ECDSA P-384 + ML-DSA-65 + SHA3-512）；
 * - 拉取后端 /app/release 清单后，交由原生层使用内置 ML-DSA-65 公钥验签，拒绝任何未通过验签的下载源；
 * - 调用原生 OtaUpdatePlugin 完成启动确认（解除 8 秒防白屏看门狗）、后台静默验签下载与立即生效。
 */
import { registerPlugin } from '@capacitor/core'
import { request } from '@/api/client'
import { isNativeApp } from '@/utils/native'

export interface NativeIntegrityStatus {
  verified: boolean
  isDebug: boolean
  reason: string
  packageName: string
  versionCode: number
  versionName: string
  certSha256: string
  checkedFiles: number
  verifyMs: number
  pqcAlgorithm: string
}

export interface NativeOtaStatus {
  activeWebVersion: string
  activeWebVersionCode: number
  stagedWebVersion: string
  stagedWebVersionCode: number
  nativeVersionCode: number
  nativeVersionName: string
  pendingConfirmation: boolean
  rolledBackFrom: number
}

export interface NativeOtaStageResult {
  status: 'staged' | 'already_active' | 'already_staged' | 'blocked' | 'incompatible_native' | 'no_bundle' | 'invalid' | 'error'
  webVersion: string
  webVersionCode: number
  sizeBytes: number
  reason: string
}

interface AppIntegrityPluginInterface {
  getStatus(): Promise<NativeIntegrityStatus>
  verifyReleaseManifest(options: {
    payload: string
    signature: string
  }): Promise<{ valid: boolean; algorithm: string }>
}

interface OtaUpdatePluginInterface {
  getStatus(): Promise<NativeOtaStatus>
  confirmReady(): Promise<{ confirmed: boolean }>
  downloadAndStage(options: {
    payload: string
    signature: string
  }): Promise<NativeOtaStageResult>
  applyNow(): Promise<{ applied: boolean }>
  resetToBuiltin(): Promise<{ reset: boolean }>
}

const AppIntegrity = registerPlugin<AppIntegrityPluginInterface>('AppIntegrity')
const OtaUpdate = registerPlugin<OtaUpdatePluginInterface>('OtaUpdate')

export interface WebBundleManifest {
  web_version: string
  web_version_code: number
  min_native_version_code: number
  max_native_version_code?: number
  url: string
  size_bytes?: number
  sha3_512: string
  release_notes?: string
}

export interface VerifiedReleaseManifest {
  schema: number
  package_name: string
  latest_version_code: number
  latest_version_name: string
  min_supported_version_code: number
  download_url: string
  apk_sha256: string
  apk_size_bytes?: number
  cert_sha256?: string
  release_notes?: string
  published_at?: string
  web_bundle?: WebBundleManifest
}

interface AppReleaseEnvelope {
  configured: boolean
  algorithm: string
  manifest_json?: string
  signature_b64?: string
  manifest?: VerifiedReleaseManifest
}

export interface AppUpdateCheckResult {
  status: 'up_to_date' | 'optional_update' | 'mandatory_update' | 'unconfigured' | 'signature_invalid' | 'error'
  currentVersionCode?: number
  currentVersionName?: string
  manifest?: VerifiedReleaseManifest
  rawManifestJson?: string
  rawSignatureB64?: string
  integrity?: NativeIntegrityStatus
}

export async function getNativeIntegrityStatus(): Promise<NativeIntegrityStatus | null> {
  if (!isNativeApp()) return null
  try {
    return await AppIntegrity.getStatus()
  } catch {
    return null
  }
}

export async function confirmOtaReady(): Promise<void> {
  if (!isNativeApp()) return
  try {
    await OtaUpdate.confirmReady()
  } catch {
    // 旧版 APK 未注册 OtaUpdate 插件时静默忽略
  }
}

export async function getNativeOtaStatus(): Promise<NativeOtaStatus | null> {
  if (!isNativeApp()) return null
  try {
    return await OtaUpdate.getStatus()
  } catch {
    return null
  }
}

export async function downloadAndStageOta(payload: string, signature: string): Promise<NativeOtaStageResult | null> {
  if (!isNativeApp()) return null
  try {
    return await OtaUpdate.downloadAndStage({ payload, signature })
  } catch {
    return null
  }
}

export async function applyStagedOtaNow(): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    const res = await OtaUpdate.applyNow()
    return Boolean(res?.applied)
  } catch {
    return false
  }
}

export async function resetOtaToBuiltin(): Promise<void> {
  if (!isNativeApp()) return
  try {
    await OtaUpdate.resetToBuiltin()
  } catch {
    // ignore
  }
}

export async function checkAppReleaseUpdate(): Promise<AppUpdateCheckResult> {
  if (!isNativeApp()) {
    return { status: 'unconfigured' }
  }

  try {
    const integrity = await AppIntegrity.getStatus()
    const res = await request<AppReleaseEnvelope>({
      method: 'GET',
      url: '/app/release',
    })

    if (!res.configured || !res.manifest_json || !res.signature_b64 || !res.manifest) {
      return {
        status: 'unconfigured',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        integrity,
      }
    }

    // 关键防线：由原生层使用内置 ML-DSA-65 公钥验签原始 JSON 字符串，未过签一律丢弃
    const verified = await AppIntegrity.verifyReleaseManifest({
      payload: res.manifest_json,
      signature: res.signature_b64,
    })
    if (!verified.valid) {
      return {
        status: 'signature_invalid',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        integrity,
      }
    }

    const manifest = JSON.parse(res.manifest_json) as VerifiedReleaseManifest
    if (
      manifest.package_name !== 'cn.furzl.app' ||
      typeof manifest.download_url !== 'string' ||
      !manifest.download_url.startsWith('https://')
    ) {
      return {
        status: 'signature_invalid',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        integrity,
      }
    }

    // 正式版额外核对官方证书指纹一致性
    if (
      !integrity.isDebug &&
      manifest.cert_sha256 &&
      integrity.certSha256 &&
      manifest.cert_sha256.toLowerCase() !== integrity.certSha256.toLowerCase()
    ) {
      return {
        status: 'signature_invalid',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        integrity,
      }
    }

    if (integrity.versionCode < manifest.min_supported_version_code) {
      return {
        status: 'mandatory_update',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        manifest,
        rawManifestJson: res.manifest_json,
        rawSignatureB64: res.signature_b64,
        integrity,
      }
    }

    if (integrity.versionCode < manifest.latest_version_code) {
      return {
        status: 'optional_update',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        manifest,
        rawManifestJson: res.manifest_json,
        rawSignatureB64: res.signature_b64,
        integrity,
      }
    }

    return {
      status: 'up_to_date',
      currentVersionCode: integrity.versionCode,
      currentVersionName: integrity.versionName,
      manifest,
      rawManifestJson: res.manifest_json,
      rawSignatureB64: res.signature_b64,
      integrity,
    }
  } catch {
    return { status: 'error' }
  }
}
