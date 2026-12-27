<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { bootstrapAuth } from '@/api/bootstrap'
import { request } from '@/api/client'
import { bindOauthWithAccount, exchangeOauthCallback, registerWithVds } from '@/api/oauth'
import { setNativeRefreshToken } from '@/api/token'
import { useDialog } from '@/composables/useDialog'
import { useAuthStore } from '@/stores/auth'
import type {
  MatchedAccountPreview,
  OauthProvidedUser,
  OauthProviderId,
  VdsOauthProfile,
} from '@/types'
import { isNativeApp } from '@/utils/native'
import { handoffOAuthCallbackToOpener } from '@/utils/oauthPopup'

const LEGAL_VERSION = '2026-12-10'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { showToast } = useDialog()

function isSafePath(path: string | undefined | null): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')
}

const provider = computed<OauthProviderId>(() => {
  const metaProvider = route.meta.oauthProvider
  if (metaProvider === 'vds' || metaProvider === 'qq') {
    return metaProvider
  }
  return route.path === '/oauth/vds' ? 'vds' : 'qq'
})
const providerLabel = computed(() => (provider.value === 'vds' ? '兽频道 VDS账户' : 'QQ'))

type CallbackStatus =
  | 'loading'
  | 'app-handoff'
  | 'popup-handoff'
  | 'bind'
  | 'vds-match'
  | 'vds-bind-password'
  | 'vds-conflict'
  | 'vds-register'
  | 'error'

const status = ref<CallbackStatus>('loading')
const error = ref('')
const appDeepLink = ref('')
const nickname = ref('')
const oauthToken = ref('')
const returnTo = ref('')

// 手动/匹配绑定表单
const account = ref('')
const password = ref('')
const bindPending = ref(false)
const matchedAccount = ref<MatchedAccountPreview | null>(null)
const vdsProfile = ref<VdsOauthProfile | null>(null)
const vdsAvatarLoadFailed = ref(false)

// 滑块验证码复用上下文（支持绑定、发邮箱码、发手机码）
const captchaShow = ref(false)
const captchaPurpose = ref<'bind-manual' | 'bind-matched' | 'otp-email' | 'otp-phone'>('bind-manual')

// 4 步 VDS 注册向导状态
const regStep = ref<1 | 2 | 3 | 4>(1)
const regSubmitting = ref(false)
const regForm = reactive({
  use_vds_nickname: true,
  display_name: '',
  use_vds_avatar: true,
  email: '',
  email_code: '',
  phone: '',
  phone_code: '',
  username: '',
  password: '',
  password_confirm: '',
  want_photographer: false,
  application_reason: '',
  application_portfolio: '',
  terms_accepted: false,
  privacy_accepted: false,
})

// 用户名实时查重
const usernameChecking = ref(false)
const usernameAvailable = ref<boolean | null>(null)
const usernameMsg = ref('')
let usernameTimer: ReturnType<typeof setTimeout> | null = null

// 验证码发送冷却
const emailCooldown = ref(0)
const phoneCooldown = ref(0)
const sendingOtp = ref<'email' | 'phone' | null>(null)
let cooldownTimer: ReturnType<typeof setInterval> | null = null
let lastHandledKey = ''

function startCooldownTicker() {
  if (cooldownTimer) return
  cooldownTimer = setInterval(() => {
    if (emailCooldown.value > 0) emailCooldown.value -= 1
    if (phoneCooldown.value > 0) phoneCooldown.value -= 1
    if (emailCooldown.value <= 0 && phoneCooldown.value <= 0 && cooldownTimer) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }, 1000)
}

onBeforeUnmount(() => {
  if (cooldownTimer) clearInterval(cooldownTimer)
  if (usernameTimer) clearTimeout(usernameTimer)
})

const vdsEmailNormalized = computed(() => (vdsProfile.value?.email || '').trim().toLowerCase())
const vdsPhoneNormalized = computed(() => (vdsProfile.value?.phone || '').trim())

const emailUsesVdsVerified = computed(() => {
  const cur = regForm.email.trim().toLowerCase()
  return Boolean(
    cur &&
      vdsProfile.value?.email_verified &&
      !vdsProfile.value?.email_taken &&
      cur === vdsEmailNormalized.value,
  )
})

const phoneUsesVdsVerified = computed(() => {
  const cur = normalizePhoneLocal(regForm.phone)
  return Boolean(
    cur &&
      vdsProfile.value?.phone_verified &&
      !vdsProfile.value?.phone_taken &&
      cur === vdsPhoneNormalized.value,
  )
})

const effectiveNickname = computed(() => {
  if (regForm.use_vds_nickname && vdsProfile.value?.vds_nickname) {
    return vdsProfile.value.vds_nickname
  }
  return regForm.display_name.trim()
})

const effectiveAvatar = computed(() => {
  if (regForm.use_vds_avatar && vdsProfile.value?.vds_avatar_url && !vdsAvatarLoadFailed.value) {
    return vdsProfile.value.vds_avatar_url
  }
  return ''
})

function normalizePhoneLocal(raw: string): string {
  const p = raw.trim().replace(/\s+|-/g, '')
  if (!p) return ''
  if (p.startsWith('0086')) return '+86' + p.slice(4)
  if (p.startsWith('86') && p.length === 13) return '+' + p
  if (!p.startsWith('+') && p.length === 11) return '+86' + p
  return p
}

function initVdsRegisterForm(profile: VdsOauthProfile) {
  vdsAvatarLoadFailed.value = false
  regStep.value = 1
  regForm.use_vds_nickname = Boolean(profile.vds_nickname)
  regForm.display_name = profile.vds_nickname || ''
  regForm.use_vds_avatar = Boolean(profile.vds_avatar_url)
  regForm.email = profile.email && !profile.email_taken ? profile.email : ''
  regForm.email_code = ''
  regForm.phone = profile.phone && !profile.phone_taken ? profile.phone : ''
  regForm.phone_code = ''
  regForm.username =
    profile.vds_username && profile.vds_username.length >= 3 ? profile.vds_username.slice(0, 64) : ''
  regForm.password = ''
  regForm.password_confirm = ''
  regForm.want_photographer = false
  regForm.application_reason = ''
  regForm.application_portfolio = ''
  regForm.terms_accepted = false
  regForm.privacy_accepted = false
  usernameAvailable.value = null
  usernameMsg.value = ''
}

watch(
  () => regForm.username,
  (val) => {
    if (status.value !== 'vds-register') return
    if (usernameTimer) clearTimeout(usernameTimer)
    const cleaned = val.trim()
    usernameAvailable.value = null
    usernameMsg.value = ''
    if (!cleaned) return
    if (cleaned.length < 3 || cleaned.length > 64) {
      usernameAvailable.value = false
      usernameMsg.value = '用户名长度需为 3-64 个字符'
      return
    }
    usernameChecking.value = true
    usernameTimer = setTimeout(async () => {
      try {
        const res = await request<{ available: boolean }>({
          method: 'GET',
          url: '/auth/check-username',
          params: { username: cleaned },
        })
        usernameAvailable.value = res.available
        usernameMsg.value = res.available ? '用户名可用' : '该用户名已被占用'
      } catch {
        usernameAvailable.value = null
      } finally {
        usernameChecking.value = false
      }
    }, 350)
  },
)

async function finishSession(
  accessToken: string,
  user: OauthProvidedUser,
  refreshToken?: string | null,
) {
  if (refreshToken) {
    await setNativeRefreshToken(refreshToken)
  }
  auth.setSession(accessToken, {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role: user.role,
    avatar_url: user.avatar_url,
    bio: user.bio,
  })
}

function buildAppDeepLink(): string {
  const params = new URLSearchParams()
  for (const key of ['code', 'state', 'error', 'error_description'] as const) {
    const val = route.query[key]
    if (typeof val === 'string' && val) {
      params.set(key, val)
    }
  }
  return `furzl://oauth/${provider.value}?${params.toString()}`
}

async function handleCallback() {
  const key = route.fullPath
  if (key === lastHandledKey) return
  lastHandledKey = key

  status.value = 'loading'
  error.value = ''

  const label = providerLabel.value
  const state = route.query.state

  if (!isNativeApp() && typeof state === 'string' && state.startsWith('app_')) {
    const link = buildAppDeepLink()
    appDeepLink.value = link
    status.value = 'app-handoff'
    window.location.href = link
    return
  }

  if (provider.value === 'vds' && (await handoffOAuthCallbackToOpener('vds', route.fullPath))) {
    status.value = 'popup-handoff'
    return
  }

  const queryError = route.query.error
  if (typeof queryError === 'string' && queryError) {
    status.value = 'error'
    if (queryError === 'access_denied') {
      error.value = `已取消 ${label} 授权`
    } else {
      const desc = typeof route.query.error_description === 'string' ? route.query.error_description : ''
      error.value = desc || `${label} 授权失败`
    }
    return
  }

  const code = route.query.code
  if (typeof code !== 'string' || typeof state !== 'string') {
    status.value = 'error'
    error.value = `${label} 回调参数缺失，请重新登录`
    return
  }
  try {
    const data = await exchangeOauthCallback(provider.value, code, state)
    if (data.bound && data.access_token && data.user) {
      await finishSession(data.access_token, data.user, data.refresh_token)
      router.replace(isSafePath(data.return_to) ? data.return_to : '/')
      return
    }
    if (data.bound && data.user) {
      await bootstrapAuth()
      showToast(`${label} 绑定成功`)
      router.replace(isSafePath(data.return_to) ? data.return_to : '/account/settings')
      return
    }
    if (!data.bound && data.oauth_token) {
      oauthToken.value = data.oauth_token
      returnTo.value = data.return_to ?? ''
      nickname.value = data.nickname || `${label}用户`
      if (provider.value === 'vds' && data.vds_profile) {
        vdsProfile.value = data.vds_profile
        matchedAccount.value = data.matched_account ?? null
        initVdsRegisterForm(data.vds_profile)
        if (data.match_status === 'matched' && data.matched_account) {
          status.value = 'vds-match'
        } else if (data.match_status === 'conflict') {
          status.value = 'vds-conflict'
        } else {
          status.value = 'vds-register'
        }
        return
      }
      status.value = 'bind'
      return
    }
    status.value = 'error'
    error.value = `${label} 登录状态无法识别`
  } catch (e) {
    status.value = 'error'
    error.value = e instanceof Error ? e.message : `${label} 登录失败`
  }
}

function enterNewRegistration() {
  error.value = ''
  if (vdsProfile.value) {
    initVdsRegisterForm(vdsProfile.value)
  }
  status.value = 'vds-register'
}

function triggerManualBind() {
  if (!account.value.trim() || !password.value) {
    error.value = '请输入账号和密码'
    return
  }
  error.value = ''
  captchaPurpose.value = 'bind-manual'
  captchaShow.value = true
}

function triggerMatchedBind() {
  if (!password.value) {
    error.value = '请输入本站账号密码以验证身份'
    return
  }
  error.value = ''
  captchaPurpose.value = 'bind-matched'
  captchaShow.value = true
}

function triggerSendOtp(channel: 'email' | 'phone') {
  error.value = ''
  if (channel === 'email') {
    const val = regForm.email.trim()
    if (!val || !val.includes('@')) {
      error.value = '请先填写有效的邮箱地址'
      return
    }
    if (emailCooldown.value > 0) return
    captchaPurpose.value = 'otp-email'
  } else {
    const val = regForm.phone.trim()
    if (!val || val.length < 6) {
      error.value = '请先填写有效的手机号'
      return
    }
    if (phoneCooldown.value > 0) return
    captchaPurpose.value = 'otp-phone'
  }
  captchaShow.value = true
}

function closeCaptcha() {
  captchaShow.value = false
}

async function onCaptchaVerified(token: string) {
  captchaShow.value = false
  if (captchaPurpose.value === 'bind-manual' || captchaPurpose.value === 'bind-matched') {
    bindPending.value = true
    error.value = ''
    try {
      const useMatched = captchaPurpose.value === 'bind-matched'
      const data = await bindOauthWithAccount(
        provider.value,
        oauthToken.value,
        useMatched ? '' : account.value.trim(),
        password.value,
        token,
        useMatched,
      )
      if (data.bound && data.access_token && data.user) {
        await finishSession(data.access_token, data.user, data.refresh_token)
        showToast('绑定成功，欢迎回来')
        router.replace(isSafePath(returnTo.value) ? returnTo.value : '/')
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : '绑定失败'
    } finally {
      bindPending.value = false
    }
    return
  }

  const channel = captchaPurpose.value === 'otp-email' ? 'email' : 'phone'
  sendingOtp.value = channel
  error.value = ''
  try {
    const target = channel === 'email' ? regForm.email.trim() : regForm.phone.trim()
    const res = await request<{ dev_code?: string }>({
      method: 'POST',
      url: channel === 'email' ? '/auth/verify/email' : '/auth/verify/phone',
      data: { target, purpose: 'register', verification_token: token },
    })
    if (channel === 'email') emailCooldown.value = 60
    else phoneCooldown.value = 60
    startCooldownTicker()
    if (res?.dev_code) {
      showToast(`开发模式验证码：${res.dev_code}`)
    } else {
      showToast(channel === 'email' ? '邮箱验证码已发送' : '短信验证码已发送')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '验证码发送失败'
  } finally {
    sendingOtp.value = null
  }
}

function goNextRegStep() {
  error.value = ''
  if (regStep.value === 1) {
    if (!effectiveNickname.value) {
      error.value = '请填写本站昵称'
      return
    }
    regStep.value = 2
    return
  }
  if (regStep.value === 2) {
    const hasEmail = Boolean(regForm.email.trim())
    const hasPhone = Boolean(regForm.phone.trim())
    if (!hasEmail && !hasPhone) {
      error.value = '请至少填写并验证手机号或邮箱其中一种联系方式'
      return
    }
    if (hasEmail && !emailUsesVdsVerified.value && !regForm.email_code.trim()) {
      error.value = '请先完成邮箱验证码验证'
      return
    }
    if (hasPhone && !phoneUsesVdsVerified.value && !regForm.phone_code.trim()) {
      error.value = '请先完成手机短信验证码验证'
      return
    }
    regStep.value = 3
    return
  }
  if (regStep.value === 3) {
    const u = regForm.username.trim()
    if (u.length < 3 || u.length > 64) {
      error.value = '用户名长度需为 3-64 个字符'
      return
    }
    if (usernameAvailable.value === false) {
      error.value = '该用户名已被占用，请更换'
      return
    }
    if (
      regForm.password.length < 8 ||
      !/[A-Z]/.test(regForm.password) ||
      !/[a-z]/.test(regForm.password) ||
      !/[0-9]/.test(regForm.password)
    ) {
      error.value = '密码长度至少 8 位，且需包含大写字母、小写字母和数字'
      return
    }
    if (regForm.password !== regForm.password_confirm) {
      error.value = '两次输入的密码不一致'
      return
    }
    if (!regForm.terms_accepted || !regForm.privacy_accepted) {
      error.value = '请先阅读并同意用户协议和隐私政策'
      return
    }
    regStep.value = 4
  }
}

async function submitVdsRegister() {
  if (regSubmitting.value) return
  regSubmitting.value = true
  error.value = ''
  try {
    const data = await registerWithVds({
      oauth_token: oauthToken.value,
      username: regForm.username.trim(),
      password: regForm.password,
      password_confirm: regForm.password_confirm,
      use_vds_nickname: regForm.use_vds_nickname,
      display_name: effectiveNickname.value,
      use_vds_avatar: regForm.use_vds_avatar,
      email: regForm.email.trim(),
      email_code: regForm.email_code.trim(),
      phone: regForm.phone.trim(),
      phone_code: regForm.phone_code.trim(),
      applied_role: regForm.want_photographer ? 'photographer' : null,
      application_reason: regForm.want_photographer ? regForm.application_reason.trim() || null : null,
      application_portfolio: regForm.want_photographer ? regForm.application_portfolio.trim() || null : null,
      terms_accepted: regForm.terms_accepted,
      privacy_accepted: regForm.privacy_accepted,
      terms_version: LEGAL_VERSION,
      privacy_version: LEGAL_VERSION,
    })
    if (data.bound && data.access_token && data.user) {
      await finishSession(data.access_token, data.user, data.refresh_token)
      showToast('注册成功，欢迎加入啫喱小站')
      router.replace(isSafePath(returnTo.value) ? returnTo.value : '/')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '注册失败，请检查填写内容'
  } finally {
    regSubmitting.value = false
  }
}

onMounted(handleCallback)
watch(() => route.fullPath, () => {
  void handleCallback()
})
</script>

<template>
  <div class="max-w-lg mx-auto px-3 sm:px-4 py-8 sm:py-12">
    <div class="glass-card !rounded-[20px] sm:!rounded-[24px] p-5 sm:p-8">
      <!-- 加载中 -->
      <div v-if="status === 'loading'" class="text-center py-6">
        <div class="spinner mx-auto"></div>
        <p class="mt-3 text-sm text-sub">正在完成 {{ providerLabel }} 授权校验…</p>
      </div>

      <!-- 原生 App 唤回 -->
      <div v-else-if="status === 'app-handoff'" class="text-center py-2">
        <span class="sticker mint mb-3"><span class="dot"></span>授权已完成</span>
        <h1 class="font-display text-lg sm:text-xl font-bold text-ink">正在返回啫喱小站…</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub">若页面未自动唤起应用，请点击下方按钮继续完成 {{ providerLabel }} 登录。</p>
        <a :href="appDeepLink" class="btn-primary mt-5 w-full !py-2.5 text-sm">打开啫喱小站完成登录</a>
      </div>

      <!-- 小窗口授权完成回传主窗口 -->
      <div v-else-if="status === 'popup-handoff'" class="text-center py-4">
        <span class="sticker mint mb-3"><span class="dot"></span>授权已完成</span>
        <h1 class="font-display text-lg sm:text-xl font-bold text-ink">正在返回原页面…</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub">若此小窗口未自动关闭，你可以手动关闭它并返回原页面继续操作。</p>
      </div>

      <!-- 错误状态 -->
      <div v-else-if="status === 'error'" class="text-center py-2">
        <span class="sticker honey mb-4"><span class="dot"></span>授权提示</span>
        <p class="text-xs sm:text-sm font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</p>
        <button class="btn-primary mt-5 !py-2 !px-5 text-sm" @click="router.push('/login')">返回登录</button>
      </div>

      <!-- 情况 B：检测到已有匹配账号 -->
      <div v-else-if="status === 'vds-match' && matchedAccount">
        <div class="mb-4 flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">← 返回登录</RouterLink>
          <span class="sticker honey"><span class="dot"></span>账号识别</span>
        </div>
        <h1 class="font-display text-xl sm:text-2xl font-bold text-ink text-center">检测到已有本站账号</h1>
        <p class="mt-2 text-xs sm:text-sm text-sub text-center">检测到你可能已经拥有本站账号，请确认是否为你本人。</p>

        <div class="mt-5 rounded-2xl border-2 border-ink bg-cream/70 p-4 flex items-center gap-3.5">
          <UserAvatar :name="matchedAccount.display_name" :size="52" :src="matchedAccount.avatar_url" />
          <div class="min-w-0">
            <p class="font-bold text-ink truncate">{{ matchedAccount.display_name }}</p>
            <p class="text-xs text-sub font-mono mt-0.5">UID #{{ matchedAccount.uid }}</p>
          </div>
        </div>

        <div class="mt-6 space-y-2.5">
          <button
            type="button"
            class="btn-primary w-full !py-2.5 text-sm"
            @click="() => { password = ''; error = ''; status = 'vds-bind-password' }"
          >
            是，绑定已有账号
          </button>
          <button
            type="button"
            class="btn-ghost w-full !py-2.5 text-sm"
            @click="enterNewRegistration"
          >
            不是，注册新账号
          </button>
        </div>
      </div>

      <!-- 情况 B-1：绑定匹配账号的密码验证 -->
      <div v-else-if="status === 'vds-bind-password' && matchedAccount">
        <div class="mb-4 flex items-center justify-between gap-2">
          <button type="button" class="link-sticker !text-xs !py-1 !px-3" @click="status = 'vds-match'">← 上一步</button>
          <span class="sticker mint"><span class="dot"></span>密码验证</span>
        </div>
        <h1 class="font-display text-xl font-bold text-ink text-center">验证本站账号密码</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub text-center">为保护账号安全，请输入该本站账号密码完成 VDS 绑定。</p>

        <div class="mt-4 rounded-xl border border-dashed border-[#C4D6D0] bg-cream/70 p-3 flex items-center gap-3">
          <UserAvatar :name="matchedAccount.display_name" :size="40" :src="matchedAccount.avatar_url" />
          <div class="min-w-0">
            <p class="text-sm font-semibold text-ink truncate">{{ matchedAccount.display_name }}</p>
            <p class="text-xs text-sub font-mono">UID #{{ matchedAccount.uid }}</p>
          </div>
        </div>

        <form class="mt-5 space-y-4" @submit.prevent="triggerMatchedBind">
          <div>
            <label class="label">本站账号密码</label>
            <input
              v-model="password"
              type="password"
              class="input"
              autocomplete="current-password"
              placeholder="请输入已有本站账号的密码"
            />
          </div>
          <div v-if="error" class="text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</div>
          <button type="submit" class="btn-primary w-full !py-2.5 text-sm" :disabled="bindPending">
            {{ bindPending ? '验证并绑定中…' : '验证密码并完成绑定' }}
          </button>
        </form>
      </div>

      <!-- 情况 B 冲突：邮箱与手机号匹配到不同本站账号 -->
      <div v-else-if="status === 'vds-conflict'">
        <div class="mb-4 flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">← 返回登录</RouterLink>
          <span class="sticker honey"><span class="dot"></span>账号冲突</span>
        </div>
        <h1 class="font-display text-xl font-bold text-ink text-center">检测到多个匹配账号</h1>
        <p class="mt-2 text-xs sm:text-sm text-sub leading-relaxed">
          你的 VDS 邮箱与手机号分别匹配到了不同的本站账号。为避免误绑，系统已暂停自动关联。你可以选择手动输入要绑定的本站账号密码，或使用其他未占用的联系方式注册新账号。
        </p>
        <div class="mt-6 space-y-2.5">
          <button type="button" class="btn-primary w-full !py-2.5 text-sm" @click="() => { error = ''; status = 'bind' }">
            手动输入账号密码绑定
          </button>
          <button type="button" class="btn-ghost w-full !py-2.5 text-sm" @click="enterNewRegistration">
            使用其他联系方式注册新账号
          </button>
        </div>
      </div>

      <!-- 情况 C / B-2：VDS 4 步辅助注册向导 -->
      <div v-else-if="status === 'vds-register' && vdsProfile">
        <div class="mb-3.5 flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">← 返回登录</RouterLink>
          <span class="sticker mint"><span class="dot"></span>步骤 {{ regStep }} / 4</span>
        </div>

        <!-- 步骤指示条 -->
        <div class="grid grid-cols-4 gap-1.5 mb-5">
          <div
            v-for="s in 4"
            :key="s"
            class="h-1.5 rounded-full transition-colors"
            :class="s <= regStep ? 'bg-primary' : 'bg-[#D6E1DD]'"
          ></div>
        </div>

        <!-- 第一步：VDS 资料使用设置 -->
        <div v-if="regStep === 1" class="space-y-4">
          <div>
            <h1 class="font-display text-xl font-bold text-ink">是否使用 VDS 账号资料？</h1>
            <p class="mt-1 text-xs sm:text-sm text-sub">你可以分别决定是否使用 VDS 的昵称与头像，原始 VDS 头像地址会自动保存，后续随时可在个人资料中切换。</p>
          </div>

          <!-- 1. 昵称选择 -->
          <div class="rounded-xl border border-dashed border-[#C4D6D0] bg-cream/60 p-4 space-y-3">
            <p class="text-sm font-semibold text-ink">1. 本站昵称设置</p>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="rounded-xl border-2 px-3 py-2 text-xs font-semibold transition"
                :class="regForm.use_vds_nickname ? 'border-ink bg-honey-soft text-ink' : 'border-[#C4D6D0] bg-white text-sub'"
                :disabled="!vdsProfile.vds_nickname"
                @click="regForm.use_vds_nickname = true"
              >
                使用 VDS 昵称
              </button>
              <button
                type="button"
                class="rounded-xl border-2 px-3 py-2 text-xs font-semibold transition"
                :class="!regForm.use_vds_nickname ? 'border-ink bg-honey-soft text-ink' : 'border-[#C4D6D0] bg-white text-sub'"
                @click="regForm.use_vds_nickname = false"
              >
                自定义本站昵称
              </button>
            </div>
            <p v-if="regForm.use_vds_nickname && vdsProfile.vds_nickname" class="text-xs text-sub">
              将使用 VDS 昵称：<span class="font-semibold text-ink">{{ vdsProfile.vds_nickname }}</span>
            </p>
            <div v-else>
              <input v-model="regForm.display_name" class="input text-sm" maxlength="64" placeholder="请输入你想在本站展示的昵称" />
            </div>
          </div>

          <!-- 2. 头像选择 -->
          <div class="rounded-xl border border-dashed border-[#C4D6D0] bg-cream/60 p-4 space-y-3">
            <p class="text-sm font-semibold text-ink">2. 本站头像设置</p>
            <div class="flex items-center gap-3">
              <div class="shrink-0">
                <img
                  v-if="vdsProfile.vds_avatar_url && !vdsAvatarLoadFailed"
                  :src="vdsProfile.vds_avatar_url"
                  alt=""
                  class="w-12 h-12 rounded-full object-cover border-2 border-ink"
                  @error="vdsAvatarLoadFailed = true"
                />
                <UserAvatar v-else :name="effectiveNickname || '?'" :size="48" />
              </div>
              <div class="grid grid-cols-2 gap-2 flex-1">
                <button
                  type="button"
                  class="rounded-xl border-2 px-3 py-2 text-xs font-semibold transition"
                  :class="regForm.use_vds_avatar && vdsProfile.vds_avatar_url ? 'border-ink bg-honey-soft text-ink' : 'border-[#C4D6D0] bg-white text-sub'"
                  :disabled="!vdsProfile.vds_avatar_url || vdsAvatarLoadFailed"
                  @click="regForm.use_vds_avatar = true"
                >
                  使用 VDS 头像
                </button>
                <button
                  type="button"
                  class="rounded-xl border-2 px-3 py-2 text-xs font-semibold transition"
                  :class="!regForm.use_vds_avatar || !vdsProfile.vds_avatar_url ? 'border-ink bg-honey-soft text-ink' : 'border-[#C4D6D0] bg-white text-sub'"
                  @click="regForm.use_vds_avatar = false"
                >
                  使用默认头像
                </button>
              </div>
            </div>
            <p v-if="vdsAvatarLoadFailed" class="text-xs text-[#B34A34]">VDS 头像暂时无法加载，将回退使用本站默认头像。</p>
            <p v-else-if="!vdsProfile.vds_avatar_url" class="text-xs text-sub">VDS 未返回头像，注册后可在个人资料页上传自定义头像。</p>
          </div>
        </div>

        <!-- 第二步：联系方式补全与验证 -->
        <div v-else-if="regStep === 2" class="space-y-4">
          <div>
            <h1 class="font-display text-xl font-bold text-ink">联系方式补全与验证</h1>
            <p class="mt-1 text-xs sm:text-sm text-sub">请至少提供并验证邮箱或手机号其中一种；已被其他账号占用或未经 VDS 验证的联系方式需通过本站验证码验证。</p>
          </div>

          <!-- 邮箱 -->
          <div class="rounded-xl border border-dashed border-[#C4D6D0] bg-cream/60 p-4 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <label class="label !mb-0">邮箱</label>
              <span v-if="emailUsesVdsVerified" class="text-[11px] font-semibold text-primary-700 bg-mint-soft px-2 py-0.5 rounded-full">VDS 已验证</span>
              <span v-else-if="vdsProfile.email_taken && !regForm.email" class="text-[11px] font-semibold text-[#B34A34] bg-[#FFF4F2] px-2 py-0.5 rounded-full">原 VDS 邮箱已被占用</span>
              <span v-else class="text-[11px] text-sub">需验证码验证</span>
            </div>
            <input
              v-model="regForm.email"
              type="email"
              class="input text-sm"
              placeholder="填写邮箱（可选，与手机号二选一或都填）"
            />
            <div v-if="regForm.email.trim() && !emailUsesVdsVerified" class="flex gap-2">
              <input v-model="regForm.email_code" class="input text-sm flex-1" maxlength="6" placeholder="6 位邮箱验证码" />
              <button
                type="button"
                class="btn-ghost !px-3 !py-2 text-xs whitespace-nowrap"
                :disabled="emailCooldown > 0 || sendingOtp === 'email'"
                @click="triggerSendOtp('email')"
              >
                {{ emailCooldown > 0 ? `${emailCooldown}s` : sendingOtp === 'email' ? '发送中…' : '获取验证码' }}
              </button>
            </div>
          </div>

          <!-- 手机号 -->
          <div class="rounded-xl border border-dashed border-[#C4D6D0] bg-cream/60 p-4 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <label class="label !mb-0">手机号</label>
              <span v-if="phoneUsesVdsVerified" class="text-[11px] font-semibold text-primary-700 bg-mint-soft px-2 py-0.5 rounded-full">VDS 已验证</span>
              <span v-else-if="vdsProfile.phone_taken && !regForm.phone" class="text-[11px] font-semibold text-[#B34A34] bg-[#FFF4F2] px-2 py-0.5 rounded-full">原 VDS 手机号已被占用</span>
              <span v-else class="text-[11px] text-sub">需短信验证</span>
            </div>
            <input
              v-model="regForm.phone"
              type="tel"
              class="input text-sm"
              placeholder="填写手机号（可选，与邮箱二选一或都填）"
            />
            <div v-if="regForm.phone.trim() && !phoneUsesVdsVerified" class="flex gap-2">
              <input v-model="regForm.phone_code" class="input text-sm flex-1" maxlength="6" placeholder="6 位短信验证码" />
              <button
                type="button"
                class="btn-ghost !px-3 !py-2 text-xs whitespace-nowrap"
                :disabled="phoneCooldown > 0 || sendingOtp === 'phone'"
                @click="triggerSendOtp('phone')"
              >
                {{ phoneCooldown > 0 ? `${phoneCooldown}s` : sendingOtp === 'phone' ? '发送中…' : '获取验证码' }}
              </button>
            </div>
          </div>
        </div>

        <!-- 第三步：补充本站所需信息 -->
        <div v-else-if="regStep === 3" class="space-y-4">
          <div>
            <h1 class="font-display text-xl font-bold text-ink">补充本站账号信息</h1>
            <p class="mt-1 text-xs sm:text-sm text-sub">设置本站登录用户名与密码，之后既可使用 VDS 登录，也可使用账号密码登录。</p>
          </div>

          <div>
            <label class="label">本站用户名（3-64 位）</label>
            <input v-model="regForm.username" class="input text-sm" maxlength="64" placeholder="例如 jelly_fox" autocomplete="username" />
            <p
              v-if="usernameChecking || usernameMsg"
              class="mt-1 text-xs"
              :class="usernameAvailable === false ? 'text-[#B34A34]' : 'text-primary-700'"
            >
              {{ usernameChecking ? '正在检查用户名…' : usernameMsg }}
            </p>
          </div>

          <div class="grid sm:grid-cols-2 gap-3">
            <div>
              <label class="label">设置本站密码</label>
              <input v-model="regForm.password" type="password" class="input text-sm" autocomplete="new-password" placeholder="至少 8 位含大小写与数字" />
            </div>
            <div>
              <label class="label">确认密码</label>
              <input v-model="regForm.password_confirm" type="password" class="input text-sm" autocomplete="new-password" placeholder="再次输入密码" />
            </div>
          </div>

          <label class="flex items-center gap-2.5 text-xs text-ink cursor-pointer">
            <input v-model="regForm.want_photographer" type="checkbox" class="w-4 h-4 rounded border-[#C4D6D0] text-primary" />
            <span>同时申请摄影师身份（需管理员审核作品集）</span>
          </label>
          <div v-if="regForm.want_photographer" class="space-y-2.5 rounded-xl bg-cream/60 p-3 border border-dashed border-[#C4D6D0]">
            <input v-model="regForm.application_portfolio" class="input text-xs" placeholder="作品集链接（选填）" />
            <textarea v-model="regForm.application_reason" class="input text-xs" rows="2" placeholder="申请说明（选填）"></textarea>
          </div>

          <div class="space-y-2 pt-1 text-xs text-sub">
            <label class="flex items-start gap-2 cursor-pointer">
              <input v-model="regForm.terms_accepted" type="checkbox" class="mt-0.5 w-4 h-4 rounded border-[#C4D6D0] text-primary" />
              <span>我已阅读并同意 <RouterLink to="/legal/terms" target="_blank" class="text-primary-700 underline">《用户协议》</RouterLink></span>
            </label>
            <label class="flex items-start gap-2 cursor-pointer">
              <input v-model="regForm.privacy_accepted" type="checkbox" class="mt-0.5 w-4 h-4 rounded border-[#C4D6D0] text-primary" />
              <span>我已阅读并同意 <RouterLink to="/legal/privacy" target="_blank" class="text-primary-700 underline">《隐私政策》</RouterLink></span>
            </label>
          </div>
        </div>

        <!-- 第四步：注册信息最终确认 -->
        <div v-else class="space-y-4">
          <div>
            <h1 class="font-display text-xl font-bold text-ink">确认注册信息</h1>
            <p class="mt-1 text-xs sm:text-sm text-sub">请核对以下信息，点击「确认注册」后正式创建本站账号并自动登录。</p>
          </div>

          <div class="rounded-2xl border-2 border-ink bg-cream/60 p-4 space-y-3 text-xs sm:text-sm">
            <div class="flex items-center justify-between gap-3 pb-3 border-b border-dashed border-[#C4D6D0]">
              <div class="flex items-center gap-3">
                <UserAvatar :name="effectiveNickname || '?'" :size="48" :src="effectiveAvatar" />
                <div>
                  <p class="font-bold text-ink">{{ effectiveNickname }}</p>
                  <p class="text-xs text-sub">@{{ regForm.username.trim() }}</p>
                </div>
              </div>
              <div v-if="vdsProfile.vds_avatar_url" class="text-right">
                <p class="text-[11px] text-sub mb-1">VDS 原始头像</p>
                <img :src="vdsProfile.vds_avatar_url" alt="" class="w-9 h-9 rounded-full object-cover border border-ink/30 ml-auto" />
              </div>
            </div>

            <div class="grid grid-cols-2 gap-y-2 text-xs">
              <span class="text-sub">VDS 账号 ID</span>
              <span class="font-mono text-ink text-right truncate">{{ vdsProfile.vds_uid }}</span>

              <span class="text-sub">使用 VDS 昵称</span>
              <span class="text-ink text-right">{{ regForm.use_vds_nickname ? '是' : '否（自定义）' }}</span>

              <span class="text-sub">使用 VDS 头像</span>
              <span class="text-ink text-right">{{ regForm.use_vds_avatar && vdsProfile.vds_avatar_url ? '是' : '否（默认头像）' }}</span>

              <span class="text-sub">邮箱及状态</span>
              <span class="text-ink text-right">
                {{ regForm.email.trim() || '未填写' }}
                <template v-if="regForm.email.trim()">（{{ emailUsesVdsVerified ? 'VDS 已验证' : '本站验证码校验' }}）</template>
              </span>

              <span class="text-sub">手机号及状态</span>
              <span class="text-ink text-right">
                {{ regForm.phone.trim() || '未填写' }}
                <template v-if="regForm.phone.trim()">（{{ phoneUsesVdsVerified ? 'VDS 已验证' : '本站短信校验' }}）</template>
              </span>

              <span v-if="regForm.want_photographer" class="text-sub">申请身份</span>
              <span v-if="regForm.want_photographer" class="text-ink text-right">摄影师（待审核）</span>
            </div>
          </div>
        </div>

        <div v-if="error" class="mt-4 text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</div>

        <!-- 底部导航按钮 -->
        <div class="mt-6 flex gap-3">
          <button
            v-if="regStep > 1"
            type="button"
            class="btn-ghost flex-1 !py-2.5 text-sm"
            :disabled="regSubmitting"
            @click="() => { error = ''; regStep = (regStep - 1) as 1 | 2 | 3 }"
          >
            {{ regStep === 4 ? '返回修改' : '上一步' }}
          </button>
          <button
            v-else-if="matchedAccount"
            type="button"
            class="btn-ghost flex-1 !py-2.5 text-sm"
            @click="() => { error = ''; status = 'vds-match' }"
          >
            返回绑定
          </button>

          <button
            v-if="regStep < 4"
            type="button"
            class="btn-primary flex-1 !py-2.5 text-sm"
            @click="goNextRegStep"
          >
            下一步
          </button>
          <button
            v-else
            type="button"
            class="btn-primary flex-1 !py-2.5 text-sm"
            :disabled="regSubmitting"
            @click="submitVdsRegister"
          >
            {{ regSubmitting ? '正在创建账号…' : '确认注册' }}
          </button>
        </div>

        <div class="mt-4 text-center text-xs text-sub">
          已有本站账号？
          <button type="button" class="text-primary-700 font-bold hover:underline" @click="() => { error = ''; status = 'bind' }">
            直接绑定已有账号
          </button>
        </div>
      </div>

      <!-- QQ 或手动输入账号密码绑定 -->
      <div v-else>
        <div class="mb-3.5 flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">← 返回登录</RouterLink>
          <span class="sticker mint"><span class="dot"></span>关联账号</span>
        </div>
        <div class="text-center">
          <h1 class="font-display text-xl sm:text-2xl font-bold text-ink">绑定已有账号</h1>
          <p class="mt-1 text-xs sm:text-sm text-sub">{{ providerLabel }}：{{ nickname }}</p>
        </div>

        <form class="mt-5 sm:mt-7 space-y-3 sm:space-y-4" @submit.prevent="triggerManualBind">
          <div>
            <label class="label !text-xs sm:!text-sm !mb-1">用户名 / 邮箱 / 手机号</label>
            <input v-model="account" class="input !py-1.5 !px-3 !text-[13px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm" autocomplete="username" placeholder="请输入本站账号" />
          </div>
          <div>
            <label class="label !text-xs sm:!text-sm !mb-1">密码</label>
            <input v-model="password" type="password" class="input !py-1.5 !px-3 !text-[13px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm" autocomplete="current-password" placeholder="请输入本站密码" />
          </div>
          <div v-if="error" class="text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</div>
          <button type="submit" class="btn-primary w-full !py-2 sm:!py-2.5 text-sm" :disabled="bindPending">
            {{ bindPending ? '绑定中…' : '完成绑定并登录' }}
          </button>
        </form>

        <div class="mt-4 sm:mt-5 text-center text-xs text-sub">
          <template v-if="provider === 'vds' && vdsProfile">
            <p>还没有本站账号？<button type="button" class="text-primary-600 font-bold hover:underline" @click="enterNewRegistration">使用 VDS 快速注册</button></p>
          </template>
          <template v-else>
            <p>还没有本站账号？<RouterLink to="/register" class="text-primary-600 font-bold hover:underline">去注册</RouterLink></p>
            <p class="mt-1.5 text-xs">注册并审批通过后，可在个人主页绑定这个 {{ providerLabel }}</p>
          </template>
        </div>
      </div>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
</template>
