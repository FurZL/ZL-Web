import axios, { AxiosError, type AxiosRequestConfig } from 'axios'
import type { ApiResponse } from '@/types'
import {
  clearTokens,
  getAccessToken,
  getNativeRefreshToken,
  setAccessToken,
  setNativeRefreshToken,
} from './token'
import { isAppMode, isNativeApp } from '@/utils/native'
import {
  getFreshCacheTtlMs,
  getOfflineCacheUserId,
  invalidateApiCacheForMutation,
  isCacheableGet,
  markOfflineFallback,
  markOnline,
  readApiCache,
  useOfflineState,
  writeApiCache,
} from '@/utils/offlineCache'

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

const validationFieldLabels: Record<string, string> = {
  username: '用户名',
  display_name: '昵称',
  email: '邮箱',
  phone: '手机号',
  password: '密码',
  password_confirm: '确认密码',
  current_password: '当前密码',
  new_password: '新密码',
  new_password_confirm: '确认新密码',
  email_code: '邮箱验证码',
  phone_code: '手机验证码',
}

function formatValidationDetail(detail: unknown): string | null {
  if (!Array.isArray(detail) || detail.length === 0) return null
  const issue = detail[0]
  if (!issue || typeof issue !== 'object' || !('msg' in issue)) return null

  const rawMessage = (issue as { msg?: unknown }).msg
  if (typeof rawMessage !== 'string') return null
  const location = (issue as { loc?: unknown }).loc
  const segments = Array.isArray(location)
    ? location.filter((part): part is string => typeof part === 'string' && part !== 'body')
    : []
  const field = segments[segments.length - 1]
  const label = field ? validationFieldLabels[field] : undefined

  let message = rawMessage
  const minLength = message.match(/^String should have at least (\d+) characters$/)
  const maxLength = message.match(/^String should have at most (\d+) characters$/)
  if (message === 'Field required') message = '不能为空'
  else if (message === 'Input should be a valid string') message = '格式不正确'
  else if (minLength) message = `至少需要 ${minLength[1]} 个字符`
  else if (maxLength) message = `不能超过 ${maxLength[1]} 个字符`
  else if (message.startsWith('Value error, ')) message = message.slice('Value error, '.length)

  return label ? `${label}：${message}` : message
}

// 多标签页共用刷新 Cookie。401 后不能把旧账号的导入请求重放到新账号。
// 仅做本机一致性检查；鉴权和权限仍由服务端验签后决定。
function sameSubject(token: string, owner: string) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(payload)).sub === owner
  } catch {
    return false
  }
}

// 请求拦截：注入 access token（原生 App 仅在登录/刷新端点声明显式 body 刷新通道，避免 GET 额外预检）
api.interceptors.request.use((config) => {
  const token = getAccessToken()
  const url = config.url ?? ''
  if (/^\/schedule\/(manual|upload-intent|upload-complete|pdf-preview|text-preview|mine)$/.test(url)
    || /^\/(educlient|admin)\/preselection\//.test(url)) {
    const bound = config as typeof config & { scheduleOwner?: string }
    const current = getOfflineCacheUserId()
    bound.scheduleOwner ??= current ?? undefined
    if (bound.scheduleOwner && (bound.scheduleOwner !== current || (token && !sameSubject(token, bound.scheduleOwner)))) {
      if (url.includes('/preselection/')) throw new Error('小站登录账号已变化，请刷新后重新打开预选。')
      throw new Error('小站登录账号已变化，已停止本次课表操作。请刷新页面后重新导入。')
    }
  }
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  const needsBodyRefresh =
    url.includes('/auth/login') ||
    url.includes('/auth/refresh') ||
    (url.includes('/auth/oauth/') && (url.endsWith('/callback') || url.endsWith('/bind'))) ||
    (url.includes('/auth/passkeys/') &&
      (url.endsWith('/login/verify') || url.endsWith('/mfa/verify') || url.endsWith('/mfa/recovery')))
  if (isNativeApp() && needsBodyRefresh) {
    config.headers['X-Auth-Transport'] = 'body'
  }
  return config
})

// 登出/刷新重定向回调（由 auth store 注册，避免循环依赖）
let onUnauthorized: (() => void) | null = null
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn
}

export type RefreshOutcome =
  | { status: 'ok'; token: string }
  | { status: 'unauthorized' }
  | { status: 'network-error' }

// 正在刷新中的 Promise，避免并发多次刷新
let refreshing: Promise<RefreshOutcome> | null = null

async function doRefresh(): Promise<RefreshOutcome> {
  if (navigator.locks) {
    return navigator.locks.request('auth-refresh', () => performRefresh())
  }
  return performRefresh()
}

async function performRefresh(): Promise<RefreshOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'network-error' }
  }
  try {
    const nativeRefresh = await getNativeRefreshToken()
    const payload = nativeRefresh ? { refresh_token: nativeRefresh } : {}
    const res = await api.post('/auth/refresh', payload, {
      timeout: isAppMode() ? 8000 : 15000,
    })
    const data = res.data as ApiResponse<{ access_token: string; refresh_token?: string }>
    if (data.success && data.data) {
      setAccessToken(data.data.access_token)
      if (data.data.refresh_token) {
        await setNativeRefreshToken(data.data.refresh_token)
      }
      markOnline()
      return { status: 'ok', token: data.data.access_token }
    }
    return { status: 'unauthorized' }
  } catch (e) {
    if (e instanceof AxiosError && !e.response) {
      markOfflineFallback()
      return { status: 'network-error' }
    }
    return { status: 'unauthorized' }
  }
}

export class ApiDetailError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

/** 写请求可能已提交，调用方需要先以在线读取结果核对。 */
export class CommitUnknownError extends Error {}

// 响应拦截：统一解包 + 401 自动刷新重试一次
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as AxiosRequestConfig & { _retried?: boolean }
    const status = error.response?.status

    // 401 且未重试过且不是刷新请求本身
    if (status === 401 && !original._retried && original.url && !original.url.includes('/auth/refresh')) {
      original._retried = true
      refreshing = refreshing ?? doRefresh()
      const outcome = await refreshing
      refreshing = null
      if (outcome.status === 'ok') {
        original.headers = original.headers ?? {}
        original.headers.Authorization = `Bearer ${outcome.token}`
        return api.request(original)
      }
      // 仅在服务端明确返回未授权时清除登录态；纯断网不踢出本地会话
      if (outcome.status === 'unauthorized') {
        clearTokens()
        onUnauthorized?.()
      }
    }
    return Promise.reject(error)
  },
)

// 并发 GET 请求去重表（相同用户域 + URL + params 同时发起时共享 1 次网络请求）
const inflightGets = new Map<string, Promise<unknown>>()

function buildInflightKey(url: string, params: unknown): string {
  const user = getOfflineCacheUserId() || 'anon'
  let serialized = ''
  if (params && typeof params === 'object') {
    try {
      const entries = Object.entries(params as Record<string, unknown>)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .sort(([a], [b]) => a.localeCompare(b))
      serialized = entries.length ? JSON.stringify(entries) : ''
    } catch {
      serialized = ''
    }
  }
  return `${user}:${url}${serialized ? `?${serialized}` : ''}`
}

function toFriendlyAxiosError(e: AxiosError, method: string): Error {
  const data = e.response?.data as Record<string, unknown> | undefined
  // 业务校验失败返回 422 + 信封 { success:false, error:{ code, message } }
  const envelope = data?.error
  if (envelope && typeof envelope === 'object' && 'message' in envelope) {
    return new Error((envelope as { message: string }).message)
  }
  const detail = data?.detail
  // 后端 HTTPException 返回 { detail: { code, message } }
  if (detail && typeof detail === 'object' && 'message' in detail) {
    const obj = detail as { code?: unknown; message: unknown }
    return new ApiDetailError(String(obj.code ?? ''), String(obj.message))
  }
  if (typeof detail === 'string') {
    return new Error(detail)
  }
  const validationMessage = formatValidationDetail(detail)
  if (validationMessage) return new Error(validationMessage)
  if (!e.response) {
    return new Error(
      method === 'GET'
        ? '当前暂无网络，该内容尚无本机缓存，联网后会自动加载'
        : '当前暂无网络，联网后重试即可',
    )
  }
  return new Error(e.message || '网络请求失败')
}

// 统一 API 调用封装：自动解包 { success, data, error }，支持短时新鲜缓存、并发去重与断网无缝回退
export async function request<T>(
  config: AxiosRequestConfig,
  options: { networkOnly?: boolean; verifyCommit?: boolean } = {},
): Promise<T> {
  const method = (config.method ?? 'GET').toUpperCase()
  const url = config.url ?? ''
  const cacheable = !options.networkOnly && method === 'GET' && isCacheableGet(url)
  const { isOfflineSession } = useOfflineState()
  const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false

  // 明确离线或处于离线冷启动态且尚未拿到 JWT 时，直接 0ms 返回本机缓存，不卡超时
  if (cacheable && (browserOffline || (isOfflineSession.value && !getAccessToken()))) {
    const cached = readApiCache<T>(url, config.params)
    if (cached) {
      markOfflineFallback()
      return cached.data
    }
    if (browserOffline) {
      markOfflineFallback()
      throw new Error('当前暂无网络，该页面尚无本机缓存，联网后会自动加载')
    }
  }

  // 对低频公开元数据命中短时新鲜缓存直接本地返回（Web 2 分钟 / App 5 分钟），减少切页重复在线拉取
  if (cacheable) {
    const freshTtl = getFreshCacheTtlMs(url, isAppMode())
    if (freshTtl > 0) {
      const cached = readApiCache<T>(url, config.params)
      if (cached && Date.now() - cached.savedAt < freshTtl) {
        return cached.data
      }
    }
  }

  const dedupKey = cacheable && !config.signal ? buildInflightKey(url, config.params) : null
  if (dedupKey) {
    const existing = inflightGets.get(dedupKey)
    if (existing) {
      return existing as Promise<T>
    }
  }

  const execute = (async (): Promise<T> => {
    try {
      const effectiveConfig: AxiosRequestConfig =
        cacheable && isAppMode() && config.timeout === undefined
          ? { ...config, timeout: 8000 }
          : config
      const res = await api.request<ApiResponse<T>>(effectiveConfig)
      const body = res.data
      if (!body.success) {
        throw new Error(body.error?.message ?? '请求失败')
      }
      if (cacheable) {
        writeApiCache(url, config.params, body.data)
      } else if (method !== 'GET' && method !== 'HEAD') {
        invalidateApiCacheForMutation(url)
      }
      markOnline()
      return body.data as T
    } catch (e) {
      if (e instanceof AxiosError) {
        if (axios.isCancel(e)) throw e
        const duplicateUpload = e.response?.status === 409 &&
          (e.response.data?.error?.code ?? e.response.data?.detail?.code) === 'DUPLICATE_UPLOAD'
        if (options.verifyCommit && (!e.response || e.response.status >= 500 || e.response.status === 408 || duplicateUpload)) {
          if (!e.response) markOfflineFallback()
          throw new CommitUnknownError('尚未收到保存结果，请先核对课表架')
        }
        if (!e.response) {
          markOfflineFallback()
          if (cacheable) {
            const cached = readApiCache<T>(url, config.params)
            if (cached) {
              return cached.data
            }
          }
        }
        throw toFriendlyAxiosError(e, method)
      }
      throw e
    }
  })()

  if (dedupKey) {
    inflightGets.set(dedupKey, execute)
    void execute.finally(() => {
      if (inflightGets.get(dedupKey) === execute) {
        inflightGets.delete(dedupKey)
      }
    })
  }
  return execute
}

/**
 * 带 ETag 条件校验的在线请求（用于选课大目录等支持 304 Not Modified 的接口）。
 * 命中 304 时 0 字节复用调用方本地 IndexedDB 缓存；返回 200 时同步回传最新 ETag。
 */
export async function requestConditional<T>(
  config: AxiosRequestConfig,
  options: { etag?: string; cachedData?: T } = {},
): Promise<{ data: T; etag: string | null; notModified: boolean }> {
  const headers: Record<string, string> = {
    ...(config.headers as Record<string, string> | undefined),
  }
  if (options.etag && options.cachedData !== undefined) {
    headers['If-None-Match'] = options.etag
  }
  try {
    const res = await api.request<ApiResponse<T>>({
      ...config,
      headers,
      validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
    })
    const respEtag =
      (typeof res.headers?.etag === 'string' && res.headers.etag) ||
      (typeof res.headers?.ETag === 'string' && res.headers.ETag) ||
      options.etag ||
      null
    if (res.status === 304 && options.cachedData !== undefined) {
      markOnline()
      return { data: options.cachedData, etag: respEtag, notModified: true }
    }
    const body = res.data
    if (!body?.success) {
      throw new Error(body?.error?.message ?? '请求失败')
    }
    markOnline()
    return { data: body.data as T, etag: respEtag, notModified: false }
  } catch (e) {
    if (e instanceof AxiosError) {
      if (axios.isCancel(e)) throw e
      if (!e.response) markOfflineFallback()
      throw toFriendlyAxiosError(e, 'GET')
    }
    throw e
  }
}

/**
 * 确保内存中有有效的 access token，并区分「未授权」与「断网」。
 */
export async function ensureAccessTokenDetailed(): Promise<RefreshOutcome> {
  const existing = getAccessToken()
  if (existing) return { status: 'ok', token: existing }
  refreshing = refreshing ?? doRefresh()
  const outcome = await refreshing
  refreshing = null
  return outcome
}

/**
 * 确保内存中有有效的 access token。
 * 页面刷新后 access token 丢失，此函数用 refresh token 静默换取新 token，
 * 避免首次请求因缺少凭证而产生 401 噪音。
 */
export async function ensureAccessToken(): Promise<string | null> {
  const outcome = await ensureAccessTokenDetailed()
  return outcome.status === 'ok' ? outcome.token : null
}

/** 以 multipart/form-data 提交固定路径（如 PDF 预览），复用统一错误解包。 */
export function requestForm<T>(url: string, form: FormData): Promise<T> {
  return request<T>({
    method: 'POST',
    url,
    data: form,
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

export default api
