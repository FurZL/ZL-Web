/**
 * token 内存与原生壳硬件加密持久化管理：
 * - Web 浏览器：access_token 仅存内存；refresh_token 由后端写入 HttpOnly Cookie，前端不读取不存储。
 * - Capacitor 原生 App：refresh_token 由原生 SecureStoragePlugin 通过 Android Keystore（StrongBox/TEE）
 *   AES-256-GCM + AAD 加密落盘，并通过受限原生来源头 X-Auth-Transport: body 与后端安全交换；
 *   首次读取若检测到旧版明文 Preferences 令牌会自动迁移入加密库并清除明文。
 */
import {
  getSecureValue,
  getStoredValue,
  isNativeApp,
  removeSecureValue,
  removeStoredValue,
  setSecureValue,
} from '@/utils/native'

let accessToken: string | null = null
const SESSION_MARKER_KEY = 'auth_session'
const NATIVE_REFRESH_KEY = 'native_refresh_token'

export function getAccessToken(): string | null {
  return accessToken
}

export function hasSessionMarker(): boolean {
  return localStorage.getItem(SESSION_MARKER_KEY) === '1'
}

export function setAccessToken(access: string) {
  accessToken = access
  localStorage.setItem(SESSION_MARKER_KEY, '1')
}

export async function getNativeRefreshToken(): Promise<string | null> {
  if (!isNativeApp()) return null
  const encrypted = await getSecureValue(NATIVE_REFRESH_KEY)
  if (encrypted) {
    return encrypted
  }
  // 兼容平滑迁移：若存在旧版未加密 Preferences 令牌，立即加密写入 Keystore 并删除明文
  const legacy = await getStoredValue(NATIVE_REFRESH_KEY)
  if (legacy) {
    const migrated = await setSecureValue(NATIVE_REFRESH_KEY, legacy)
    if (migrated) {
      await removeStoredValue(NATIVE_REFRESH_KEY)
    }
    return legacy
  }
  return null
}

export async function setNativeRefreshToken(refreshToken: string | undefined | null): Promise<void> {
  if (!isNativeApp() || !refreshToken) return
  await setSecureValue(NATIVE_REFRESH_KEY, refreshToken)
  // 确保清理任何历史遗留明文副本
  await removeStoredValue(NATIVE_REFRESH_KEY)
}

export function clearTokens() {
  accessToken = null
  localStorage.removeItem(SESSION_MARKER_KEY)
  if (isNativeApp()) {
    void removeSecureValue(NATIVE_REFRESH_KEY)
    void removeStoredValue(NATIVE_REFRESH_KEY)
  }
}
