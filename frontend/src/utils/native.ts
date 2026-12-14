/**
 * Capacitor 原生 App 壳桥接层：
 * - 在 Android/iOS 原生容器中启用状态栏、硬件返回键、触觉反馈、深链与 Preferences 存储；
 * - 在普通 Web 浏览器中安全降级，无运行时副作用。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { Preferences } from '@capacitor/preferences'
import { StatusBar, Style } from '@capacitor/status-bar'
import type { Router } from 'vue-router'
import { useDialog } from '@/composables/useDialog'

interface SecureStoragePluginInterface {
  get(options: { key: string }): Promise<{ value: string | null }>
  set(options: { key: string; value: string }): Promise<void>
  remove(options: { key: string }): Promise<void>
}

interface AppCachePluginInterface {
  getCacheSize(): Promise<{ imageBytes: number }>
  clearImageCache(): Promise<{ clearedBytes: number }>
}

const SecureStorage = registerPlugin<SecureStoragePluginInterface>('SecureStorage')
const AppCache = registerPlugin<AppCachePluginInterface>('AppCache')

export const ROOT_TAB_PATHS = new Set(['/', '/schedule', '/events', '/gallery', '/profile'])

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

export function isAppMode(): boolean {
  if (isNativeApp()) return true
  if (import.meta.env.VITE_APP_MODE === '1') return true
  if (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches) {
    return true
  }
  return false
}

export function hapticTap(level: 'light' | 'medium' = 'light'): void {
  if (!isNativeApp()) return
  const style = level === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light
  void Haptics.impact({ style }).catch(() => {})
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isNativeApp()) {
    await Browser.open({ url, toolbarColor: '#FAFBFA' })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

let oauthCleanup: (() => void) | null = null

/**
 * 发起第三方 OAuth 授权跳转：
 * - Web 浏览器：直接整页跳转到授权地址；
 * - 原生 App：在应用内 Chrome Custom Tab 打开，用户关闭标签页或切回 App 时自动回调 onClosed 恢复按钮状态。
 */
export async function openOAuthAuthorizeUrl(url: string, onClosed?: () => void): Promise<void> {
  if (!isNativeApp()) {
    window.location.href = url
    return
  }

  oauthCleanup?.()
  let finished = false
  let sawInactive = false

  const finishHandlePromise = Browser.addListener('browserFinished', () => {
    cleanup()
  })
  const stateHandlePromise = CapApp.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) {
      sawInactive = true
      return
    }
    if (sawInactive) {
      cleanup()
    }
  })

  const cleanup = () => {
    if (finished) return
    finished = true
    if (oauthCleanup === cleanup) {
      oauthCleanup = null
    }
    void finishHandlePromise.then((h) => h.remove()).catch(() => {})
    void stateHandlePromise.then((h) => h.remove()).catch(() => {})
    onClosed?.()
  }
  oauthCleanup = cleanup

  try {
    await Browser.open({ url, toolbarColor: '#FAFBFA', presentationStyle: 'popover' })
  } catch (err) {
    cleanup()
    throw err
  }
}

export async function getStoredValue(key: string): Promise<string | null> {
  if (isNativeApp()) {
    try {
      const { value } = await Preferences.get({ key })
      return value
    } catch {
      return null
    }
  }
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export async function setStoredValue(key: string, value: string): Promise<void> {
  if (isNativeApp()) {
    try {
      await Preferences.set({ key, value })
      return
    } catch {
      // fallback below
    }
  }
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore quota errors
  }
}

export async function removeStoredValue(key: string): Promise<void> {
  if (isNativeApp()) {
    try {
      await Preferences.remove({ key })
      return
    } catch {
      // fallback below
    }
  }
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/**
 * 硬件级安全存储（Android Keystore StrongBox / TEE + AES-256-GCM + AAD）：
 * - 专用于原生 App 的高敏会话凭据（如 refresh_token），绝不回退到明文 SharedPreferences / localStorage。
 */
export async function getSecureValue(key: string): Promise<string | null> {
  if (!isNativeApp()) return null
  try {
    const { value } = await SecureStorage.get({ key })
    return value ?? null
  } catch {
    return null
  }
}

export async function setSecureValue(key: string, value: string): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    await SecureStorage.set({ key, value })
    return true
  } catch {
    return false
  }
}

export async function removeSecureValue(key: string): Promise<void> {
  if (!isNativeApp()) return
  try {
    await SecureStorage.remove({ key })
  } catch {
    // ignore
  }
}

/** 获取原生 COS 图片磁盘缓存字节数（仅 Android 原生 App 生效）。 */
export async function getNativeImageCacheBytes(): Promise<number> {
  if (!isNativeApp()) return 0
  try {
    const { imageBytes } = await AppCache.getCacheSize()
    return typeof imageBytes === 'number' && Number.isFinite(imageBytes) ? imageBytes : 0
  } catch {
    return 0
  }
}

/** 清理原生 COS 图片磁盘缓存与 WebView 临时 HTTP 缓存（绝不清除登录态）。 */
export async function clearNativeImageCache(): Promise<number> {
  if (!isNativeApp()) return 0
  try {
    const { clearedBytes } = await AppCache.clearImageCache()
    return typeof clearedBytes === 'number' && Number.isFinite(clearedBytes) ? clearedBytes : 0
  } catch {
    return 0
  }
}

let initialized = false

/** 初始化原生 App 壳（状态栏、硬件返回键、深链回跳），返回清理函数。 */
export function initNativeShell(router: Router): () => void {
  if (!isNativeApp() || initialized) return () => {}
  initialized = true
  document.documentElement.classList.add('is-native-app')

  // 纸白底 + 深色状态栏图标
  void StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {})
  void StatusBar.setStyle({ style: Style.Light }).catch(() => {})
  void StatusBar.setBackgroundColor({ color: '#FAFBFA' }).catch(() => {})

  let lastBackAt = 0
  const { showToast } = useDialog()

  const backHandle = CapApp.addListener('backButton', ({ canGoBack }) => {
    const path = router.currentRoute.value.path
    if (!ROOT_TAB_PATHS.has(path) && (canGoBack || window.history.length > 1)) {
      router.back()
      return
    }
    if (path !== '/') {
      void router.push('/')
      return
    }
    const now = Date.now()
    if (now - lastBackAt < 2000) {
      void CapApp.exitApp()
      return
    }
    lastBackAt = now
    showToast('再按一次退出啫喱小站')
  })

  // 处理 furzl:// 深度链接（如第三方 OAuth 回调）
  const urlHandle = CapApp.addListener('appUrlOpen', ({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'furzl:') {
        const targetPath = `/${parsed.host}${parsed.pathname}`.replace(/\/+/g, '/')
        oauthCleanup?.()
        void Browser.close().catch(() => {})
        void router.push(`${targetPath}${parsed.search}${parsed.hash}`)
      }
    } catch {
      // 忽略非法 URL
    }
  })

  return () => {
    initialized = false
    document.documentElement.classList.remove('is-native-app')
    void backHandle.then((h) => h.remove())
    void urlHandle.then((h) => h.remove())
  }
}
