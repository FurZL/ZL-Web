/**
 * token 内存与原生壳持久化管理：
 * - Web 浏览器：access_token 仅存内存；refresh_token 由后端写入 HttpOnly Cookie，前端不读取不存储。
 * - Capacitor 原生 App：因 WebView 跨源 Cookie 易受限，refresh_token 存入原生 Preferences，
 *   并通过受限原生来源头 X-Auth-Transport: body 与后端安全交换。
 */
import { getStoredValue, isNativeApp, removeStoredValue, setStoredValue } from '@/utils/native'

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
  return getStoredValue(NATIVE_REFRESH_KEY)
}

export async function setNativeRefreshToken(refreshToken: string | undefined | null): Promise<void> {
  if (!isNativeApp() || !refreshToken) return
  await setStoredValue(NATIVE_REFRESH_KEY, refreshToken)
}

export function clearTokens() {
  accessToken = null
  localStorage.removeItem(SESSION_MARKER_KEY)
  if (isNativeApp()) {
    void removeStoredValue(NATIVE_REFRESH_KEY)
  }
}
