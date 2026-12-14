/**
 * 原生 App Hybrid PQC 完整性状态与官方版本源校验桥接：
 * - 调用原生 AppIntegrityPlugin 读取启动自检状态（ECDSA P-384 + ML-DSA-65 + SHA3-512）；
 * - 拉取后端 /app/release 清单后，交由原生层使用内置 ML-DSA-65 公钥验签，拒绝任何未通过验签的下载源。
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

interface AppIntegrityPluginInterface {
  getStatus(): Promise<NativeIntegrityStatus>
  verifyReleaseManifest(options: {
    payload: string
    signature: string
  }): Promise<{ valid: boolean; algorithm: string }>
}

const AppIntegrity = registerPlugin<AppIntegrityPluginInterface>('AppIntegrity')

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
        integrity,
      }
    }

    if (integrity.versionCode < manifest.latest_version_code) {
      return {
        status: 'optional_update',
        currentVersionCode: integrity.versionCode,
        currentVersionName: integrity.versionName,
        manifest,
        integrity,
      }
    }

    return {
      status: 'up_to_date',
      currentVersionCode: integrity.versionCode,
      currentVersionName: integrity.versionName,
      manifest,
      integrity,
    }
  } catch {
    return { status: 'error' }
  }
}
