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

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  // iPadOS 13+ 桌面模式 UA 会报 MacIntel，配合多点触控识别
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1
}

export function isAppMode(): boolean {
  if (isNativeApp()) return true
  if (import.meta.env.VITE_APP_MODE === '1') return true
  if (typeof window !== 'undefined') {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true
    if ((window.navigator as Navigator & { standalone?: boolean }).standalone === true) return true
  }
  return false
}

/**
 * 针对 iOS Safari 主屏 PWA 的防缩放守护：
 * - 配合 CSS `@supports (-webkit-touch-callout: none)` 下的 `touch-action: manipulation` 禁用双击放大；
 * - 仅在 iOS 主屏 PWA 模式下收紧 viewport 缩放并拦截 WebKit `gesturestart`/`gesturechange` 与空白区快速双击兜底；
 * - 放行可交互控件与滑动手势，确保连点按钮（如切换课表周次）与快速滚动不被误拦截；
 * - 仅在 iOS 设备生效，不影响桌面端、Android 浏览器或 Android 原生端。
 */
export function initIosZoomGuards(): () => void {
  if (typeof window === 'undefined' || !isIosDevice() || isNativeApp()) return () => {}
  const standalonePwa = isAppMode()
  if (!standalonePwa) return () => {}

  document.documentElement.classList.add('is-ios-pwa')

  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  const prevViewportContent = viewportMeta?.getAttribute('content') ?? null
  if (viewportMeta) {
    viewportMeta.setAttribute(
      'content',
      'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover',
    )
  }

  let lastTouchEnd = 0
  let startX = 0
  let startY = 0
  let moved = false

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      moved = true
      return
    }
    startX = e.touches[0].clientX
    startY = e.touches[0].clientY
    moved = false
  }

  const onTouchMove = (e: TouchEvent) => {
    if (moved || e.touches.length !== 1) return
    const dx = Math.abs(e.touches[0].clientX - startX)
    const dy = Math.abs(e.touches[0].clientY - startY)
    if (dx > 10 || dy > 10) moved = true
  }

  const onTouchEnd = (e: TouchEvent) => {
    if (moved || e.touches.length > 0 || e.changedTouches.length !== 1) return
    const target = e.target as HTMLElement | null
    // 交互元素已由 CSS `touch-action: manipulation` 防双击放大，这里跳过以免吞掉快速连点 click
    if (target?.closest('a, button, label, [role="button"], input, textarea, select, [contenteditable="true"]')) {
      lastTouchEnd = 0
      return
    }
    const now = Date.now()
    if (now - lastTouchEnd <= 300) {
      e.preventDefault()
    }
    lastTouchEnd = now
  }

  const onGesture = (e: Event) => {
    e.preventDefault()
  }

  document.addEventListener('touchstart', onTouchStart, { passive: true })
  document.addEventListener('touchmove', onTouchMove, { passive: true })
  document.addEventListener('touchend', onTouchEnd, { passive: false })
  document.addEventListener('gesturestart', onGesture, { passive: false })
  document.addEventListener('gesturechange', onGesture, { passive: false })

  return () => {
    document.documentElement.classList.remove('is-ios-pwa')
    if (viewportMeta && prevViewportContent !== null) {
      viewportMeta.setAttribute('content', prevViewportContent)
    }
    document.removeEventListener('touchstart', onTouchStart)
    document.removeEventListener('touchmove', onTouchMove)
    document.removeEventListener('touchend', onTouchEnd)
    document.removeEventListener('gesturestart', onGesture)
    document.removeEventListener('gesturechange', onGesture)
  }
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
    if (!window.dispatchEvent(new Event('furzl:native-back', { cancelable: true }))) return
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
