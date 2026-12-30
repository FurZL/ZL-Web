import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { MeResponse, Role, User } from '@/types'
import { request, setUnauthorizedHandler } from '@/api/client'
import { clearTokens, getNativeRefreshToken, setAccessToken, setNativeRefreshToken } from '@/api/token'
import {
  clearOfflineUser,
  clearOfflineUserCache,
  saveOfflineUser,
  setOfflineCacheUserId,
  setOfflineSession,
} from '@/utils/offlineCache'
import { clearOfflineCalendarQueue } from '@/utils/offlineQueue'
import { scheduleOfflineWarmup } from '@/utils/offlineWarmup'
import { clearUnclaimedSchoolSession } from '@/utils/schoolSession'

interface LoginResult {
  mfa_required?: boolean
  mfa_token?: string
  user_hint?: string
  access_token?: string
  refresh_token?: string
  user?: { id: string; username: string; display_name: string; role: string; avatar_url?: string | null; bio?: string }
}

type SessionUser = NonNullable<LoginResult['user']>

export type LoginOutcome =
  | { ok: true }
  | { ok: false; mfaRequired: true; mfaToken: string; userHint?: string }

function toUser(raw: MeResponse | SessionUser): User {
  if ('display_name' in raw) {
    return {
      id: raw.id,
      username: raw.username,
      displayName: (raw as MeResponse).display_name ?? (raw as SessionUser).display_name,
      role: (raw.role as Role) ?? 'member',
      avatar: (raw as MeResponse).avatar_url ?? '',
      bio: (raw as MeResponse).bio ?? '',
    }
  }
  return raw as unknown as User
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<User | null>(null)
  const loading = ref(false)

  const role = computed<Role>(() => (user.value ? user.value.role : 'guest'))
  const isLoggedIn = computed(() => user.value !== null)
  const isAdmin = computed(() => user.value?.role === 'admin' || user.value?.role === 'super_admin')
  const isPhotographer = computed(
    () =>
      user.value?.role === 'photographer' ||
      user.value?.role === 'moderator' ||
      user.value?.role === 'admin' ||
      user.value?.role === 'super_admin',
  )
  const canUploadLossless = computed(() => isPhotographer.value)

  // 注册 401 处理器：令牌真正失效时登出并清理用户离线缓存
  setUnauthorizedHandler(() => {
    if (!user.value) clearUnclaimedSchoolSession()
    user.value = null
    setOfflineCacheUserId(null)
    setOfflineSession(false)
    clearOfflineUserCache()
    void clearOfflineUser()
  })

  async function applySession(accessToken: string, sessionUser: SessionUser, refreshToken?: string | null) {
    setAccessToken(accessToken)
    await setNativeRefreshToken(refreshToken)
    const normalized = toUser(sessionUser)
    user.value = normalized
    setOfflineCacheUserId(normalized.id)
    setOfflineSession(false)
    void saveOfflineUser(normalized)
    scheduleOfflineWarmup(normalized.id, true)
  }

  async function login(account: string, password: string, captchaToken?: string): Promise<LoginOutcome> {
    loading.value = true
    try {
      const data = await request<LoginResult>({
        method: 'POST',
        url: '/auth/login',
        data: { account, password, verification_token: captchaToken || undefined },
      })
      if (data.mfa_required && data.mfa_token) {
        return { ok: false, mfaRequired: true, mfaToken: data.mfa_token, userHint: data.user_hint }
      }
      if (!data.access_token || !data.user) {
        throw new Error('登录响应异常，请重试')
      }
      await applySession(data.access_token, data.user, data.refresh_token)
      return { ok: true }
    } finally {
      loading.value = false
    }
  }

  async function fetchMe() {
    const data = await request<MeResponse>({ method: 'GET', url: '/auth/me' })
    const normalized = toUser(data)
    user.value = normalized
    setOfflineCacheUserId(normalized.id)
    setOfflineSession(false)
    void saveOfflineUser(normalized)
    return user.value
  }

  function setSession(accessToken: string, sessionUser: SessionUser) {
    setAccessToken(accessToken)
    const normalized = toUser(sessionUser)
    user.value = normalized
    setOfflineCacheUserId(normalized.id)
    setOfflineSession(false)
    void saveOfflineUser(normalized)
    scheduleOfflineWarmup(normalized.id, true)
  }

  function restoreOfflineSession(cachedUser: User) {
    user.value = cachedUser
    setOfflineCacheUserId(cachedUser.id)
    setOfflineSession(true)
  }

  async function logout() {
    try {
      const nativeRefresh = await getNativeRefreshToken()
      await request({
        method: 'POST',
        url: '/auth/logout',
        data: nativeRefresh ? { refresh_token: nativeRefresh } : {},
      })
    } catch {
      // 忽略登出错误，本地登录态仍然清除
    }
    clearSession()
  }

  function clearSession() {
    if (!user.value) clearUnclaimedSchoolSession()
    const prevUserId = user.value?.id ?? null
    clearTokens()
    user.value = null
    setOfflineCacheUserId(null)
    setOfflineSession(false)
    clearOfflineUserCache()
    void clearOfflineUser()
    if (prevUserId) {
      void clearOfflineCalendarQueue(prevUserId)
    }
  }

  return {
    user,
    loading,
    role,
    isLoggedIn,
    isAdmin,
    isPhotographer,
    canUploadLossless,
    login,
    applySession,
    fetchMe,
    setSession,
    restoreOfflineSession,
    logout,
    clearSession,
  }
})
