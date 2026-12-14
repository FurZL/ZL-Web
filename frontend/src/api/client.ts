import axios, { AxiosError, type AxiosRequestConfig } from 'axios'
import type { ApiResponse } from '@/types'
import {
  clearTokens,
  getAccessToken,
  getNativeRefreshToken,
  setAccessToken,
  setNativeRefreshToken,
} from './token'
import { isNativeApp } from '@/utils/native'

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

// 请求拦截：注入 access token（原生 App 仅在登录/刷新端点声明显式 body 刷新通道，避免 GET 额外预检）
api.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  const url = config.url ?? ''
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

// 正在刷新中的 Promise，避免并发多次刷新
let refreshing: Promise<string | null> | null = null

async function doRefresh(): Promise<string | null> {
  if (navigator.locks) {
    return navigator.locks.request('auth-refresh', () => performRefresh())
  }
  return performRefresh()
}

async function performRefresh(): Promise<string | null> {
  try {
    const nativeRefresh = await getNativeRefreshToken()
    const payload = nativeRefresh ? { refresh_token: nativeRefresh } : {}
    const res = await api.post('/auth/refresh', payload)
    const data = res.data as ApiResponse<{ access_token: string; refresh_token?: string }>
    if (data.success && data.data) {
      setAccessToken(data.data.access_token)
      if (data.data.refresh_token) {
        await setNativeRefreshToken(data.data.refresh_token)
      }
      return data.data.access_token
    }
    return null
  } catch {
    return null
  }
}

export class ApiDetailError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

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
      const newToken = await refreshing
      refreshing = null
      if (newToken) {
        original.headers = original.headers ?? {}
        original.headers.Authorization = `Bearer ${newToken}`
        return api.request(original)
      }
      clearTokens()
      onUnauthorized?.()
    }
    return Promise.reject(error)
  },
)

// 统一 API 调用封装：自动解包 { success, data, error }
export async function request<T>(config: AxiosRequestConfig): Promise<T> {
  try {
    const res = await api.request<ApiResponse<T>>(config)
    const body = res.data
    if (!body.success) {
      throw new Error(body.error?.message ?? '请求失败')
    }
    return body.data as T
  } catch (e) {
    if (e instanceof AxiosError) {
      const data = e.response?.data
      // 业务校验失败返回 422 + 信封 { success:false, error:{ code, message } }
      const envelope = data?.error
      if (envelope && typeof envelope === 'object' && 'message' in envelope) {
        throw new Error((envelope as { message: string }).message)
      }
      const detail = data?.detail
      // 后端 HTTPException 返回 { detail: { code, message } }
      if (detail && typeof detail === 'object' && 'message' in detail) {
        throw new ApiDetailError(String(detail.code ?? ''), String(detail.message))
      }
      if (typeof detail === 'string') {
        throw new Error(detail)
      }
      const validationMessage = formatValidationDetail(detail)
      if (validationMessage) throw new Error(validationMessage)
      throw new Error(e.message || '网络请求失败')
    }
    throw e
  }
}

/**
 * 确保内存中有有效的 access token。
 * 页面刷新后 access token 丢失，此函数用 refresh token 静默换取新 token，
 * 避免首次请求因缺少凭证而产生 401 噪音。
 */
export async function ensureAccessToken(): Promise<string | null> {
  if (getAccessToken()) return getAccessToken()
  refreshing = refreshing ?? doRefresh()
  const token = await refreshing
  refreshing = null
  return token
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
