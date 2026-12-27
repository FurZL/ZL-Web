import type { OauthProviderId } from '@/types'
import { isNativeApp } from '@/utils/native'

const OAUTH_POPUP_CHANNEL = 'furzl-oauth-popup'
const POPUP_TS_KEY = 'furzl_oauth_popup_ts'
const POPUP_MAX_AGE_MS = 10 * 60 * 1000

function isSafeCallbackPath(path: unknown, provider: OauthProviderId): path is string {
  if (typeof path !== 'string') return false
  const prefix = `/oauth/${provider}`
  return path === prefix || path.startsWith(`${prefix}?`)
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export function isOAuthPopupEligible(): boolean {
  return typeof window !== 'undefined' && !isNativeApp() && window.innerWidth >= 640
}

export function prepareOAuthPopup(name = 'furzl_vds_oauth'): Window | null {
  if (!isOAuthPopupEligible()) return null
  const width = 520
  const height = 680
  const dualScreenLeft = window.screenLeft ?? window.screenX ?? 0
  const dualScreenTop = window.screenTop ?? window.screenY ?? 0
  const viewportWidth = window.outerWidth || document.documentElement.clientWidth || screen.width
  const viewportHeight = window.outerHeight || document.documentElement.clientHeight || screen.height
  const left = Math.max(0, Math.round(dualScreenLeft + (viewportWidth - width) / 2))
  const top = Math.max(0, Math.round(dualScreenTop + (viewportHeight - height) / 2))
  const features = [
    'popup=yes',
    `width=${width}`,
    `height=${height}`,
    `left=${left}`,
    `top=${top}`,
    'resizable=yes',
    'scrollbars=yes',
    'status=no',
    'toolbar=no',
    'menubar=no',
  ].join(',')
  try {
    const win = window.open('about:blank', name, features)
    if (win) {
      try {
        win.document.title = '正在跳转至 兽频道 VDS 授权…'
      } catch {
        // ignore cross-origin title errors
      }
    }
    return win
  } catch {
    return null
  }
}

let activePopupCleanup: (() => void) | null = null

export interface LaunchOAuthPopupOptions {
  url: string
  provider: OauthProviderId
  popup?: Window | null
  onCallback: (fullPath: string) => void
  onClosed?: () => void
}

/**
 * 在桌面端拉起浏览器小窗口完成 OAuth 授权。
 * 返回 true 表示已成功拉起小窗口；返回 false 表示浏览器拦截或不适用小窗口，调用方应降级整页跳转。
 */
export function launchOAuthPopup(options: LaunchOAuthPopupOptions): boolean {
  if (!isOAuthPopupEligible() || !isHttpUrl(options.url)) {
    try {
      options.popup?.close()
    } catch {
      // ignore
    }
    return false
  }

  const win = options.popup && !options.popup.closed ? options.popup : prepareOAuthPopup()
  if (!win || win.closed) {
    return false
  }

  activePopupCleanup?.()

  try {
    localStorage.setItem(POPUP_TS_KEY, String(Date.now()))
  } catch {
    // ignore storage quota errors
  }

  let settled = false
  let channel: BroadcastChannel | null = null
  let closedPoll: ReturnType<typeof setInterval> | null = null

  const cleanup = (notifyClosed: boolean) => {
    if (settled) return
    settled = true
    if (activePopupCleanup === cleanupWrapper) {
      activePopupCleanup = null
    }
    if (closedPoll) {
      clearInterval(closedPoll)
      closedPoll = null
    }
    window.removeEventListener('message', onWindowMessage)
    if (channel) {
      channel.close()
      channel = null
    }
    if (notifyClosed) {
      options.onClosed?.()
    }
  }
  const cleanupWrapper = () => cleanup(true)
  activePopupCleanup = cleanupWrapper

  const handlePayload = (
    payload: unknown,
    replyAck: (nonce: string) => void,
  ) => {
    if (settled || !payload || typeof payload !== 'object') return
    const data = payload as {
      type?: unknown
      provider?: unknown
      fullPath?: unknown
      nonce?: unknown
    }
    if (data.type !== 'oauth-callback') return
    if (data.provider !== options.provider) return
    if (!isSafeCallbackPath(data.fullPath, options.provider)) return
    const nonce = typeof data.nonce === 'string' ? data.nonce : ''
    replyAck(nonce)
    try {
      localStorage.removeItem(POPUP_TS_KEY)
    } catch {
      // ignore
    }
    cleanup(true)
    options.onCallback(data.fullPath)
  }

  const onWindowMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return
    handlePayload(event.data, (nonce) => {
      try {
        ;(event.source as Window | null)?.postMessage(
          { type: 'oauth-ack', nonce },
          window.location.origin,
        )
      } catch {
        // ignore
      }
      try {
        channel?.postMessage({ type: 'oauth-ack', nonce })
      } catch {
        // ignore
      }
    })
  }

  window.addEventListener('message', onWindowMessage)

  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(OAUTH_POPUP_CHANNEL)
    channel.onmessage = (event) => {
      handlePayload(event.data, (nonce) => {
        try {
          channel?.postMessage({ type: 'oauth-ack', nonce })
        } catch {
          // ignore
        }
      })
    }
  }

  closedPoll = setInterval(() => {
    if (win.closed) {
      cleanup(true)
    }
  }, 400)

  try {
    win.location.href = options.url
    win.focus()
  } catch {
    cleanup(true)
    return false
  }

  return true
}

/**
 * 在 OAuth 回调页尝试将回调路径回传给拉起本窗口的父页面：
 * - 若父页面确认收到，则自动关闭当前小窗口并返回 true；
 * - 若当前页面并非由小窗口拉起（或父页面已关闭），返回 false 继续在本页处理。
 */
export function handoffOAuthCallbackToOpener(
  provider: OauthProviderId,
  fullPath: string,
): Promise<boolean> {
  if (typeof window === 'undefined' || isNativeApp()) {
    return Promise.resolve(false)
  }
  const hasOpener = Boolean(window.opener && window.opener !== window)
  let hasFreshPopupFlag = false
  try {
    const ts = Number(localStorage.getItem(POPUP_TS_KEY) || '0')
    hasFreshPopupFlag = ts > 0 && Date.now() - ts < POPUP_MAX_AGE_MS
  } catch {
    hasFreshPopupFlag = false
  }
  if (!hasOpener && !hasFreshPopupFlag) {
    return Promise.resolve(false)
  }

  return new Promise<boolean>((resolve) => {
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    let done = false
    let channel: BroadcastChannel | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const finish = (acked: boolean) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      window.removeEventListener('message', onAckMessage)
      channel?.close()
      if (acked) {
        try {
          localStorage.removeItem(POPUP_TS_KEY)
        } catch {
          // ignore
        }
        try {
          window.close()
        } catch {
          // ignore
        }
      }
      resolve(acked)
    }

    const handleAck = (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return
      const data = payload as { type?: unknown; nonce?: unknown }
      if (data.type === 'oauth-ack' && data.nonce === nonce) {
        finish(true)
      }
    }

    const onAckMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      handleAck(event.data)
    }

    window.addEventListener('message', onAckMessage)
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(OAUTH_POPUP_CHANNEL)
      channel.onmessage = (event) => handleAck(event.data)
    }

    const message = { type: 'oauth-callback', provider, fullPath, nonce }
    if (hasOpener) {
      try {
        window.opener.postMessage(message, window.location.origin)
      } catch {
        // ignore
      }
    }
    try {
      channel?.postMessage(message)
    } catch {
      // ignore
    }

    timer = setTimeout(() => finish(false), 350)
  })
}
