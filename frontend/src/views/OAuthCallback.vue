<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import { bootstrapAuth } from '@/api/bootstrap'
import { bindOauthWithAccount, exchangeOauthCallback } from '@/api/oauth'
import { setNativeRefreshToken } from '@/api/token'
import { useDialog } from '@/composables/useDialog'
import { useAuthStore } from '@/stores/auth'
import type { OauthProvidedUser, OauthProviderId } from '@/types'
import { isNativeApp } from '@/utils/native'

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
const providerLabel = computed(() => (provider.value === 'vds' ? 'VDS 账户' : 'QQ'))

const status = ref<'loading' | 'app-handoff' | 'bind' | 'error'>('loading')
const error = ref('')
const appDeepLink = ref('')
const nickname = ref('')
const oauthToken = ref('')
const returnTo = ref('')
const account = ref('')
const password = ref('')
const captchaShow = ref(false)
let lastHandledKey = ''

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

  // 由原生 App 发起的授权（state 带 app_ 前缀）落到网页回调页时，不消耗 code/state，直接经 furzl:// 唤回 App
  if (!isNativeApp() && typeof state === 'string' && state.startsWith('app_')) {
    const link = buildAppDeepLink()
    appDeepLink.value = link
    status.value = 'app-handoff'
    window.location.href = link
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

function triggerBind() {
  if (!account.value || !password.value) {
    error.value = '请输入账号和密码'
    return
  }
  error.value = ''
  captchaShow.value = true
}

function closeCaptcha() {
  captchaShow.value = false
}

async function onCaptchaVerified(token: string) {
  captchaShow.value = false
  try {
    const data = await bindOauthWithAccount(provider.value, oauthToken.value, account.value, password.value, token)
    if (data.bound && data.access_token && data.user) {
      await finishSession(data.access_token, data.user, data.refresh_token)
      router.replace(isSafePath(returnTo.value) ? returnTo.value : '/')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '绑定失败'
  }
}

onMounted(handleCallback)
watch(() => route.fullPath, () => {
  void handleCallback()
})
</script>

<template>
  <div class="max-w-[320px] sm:max-w-md mx-auto px-3 sm:px-4 py-10 sm:py-14">
    <div class="glass-card !rounded-[20px] sm:!rounded-[24px] p-5 sm:p-8">
      <div v-if="status === 'loading'" class="text-center py-4">
        <div class="spinner mx-auto"></div>
        <p class="mt-3 text-sm text-sub">正在完成 {{ providerLabel }} 登录…</p>
      </div>

      <div v-else-if="status === 'app-handoff'" class="text-center py-2">
        <span class="sticker mint mb-3"><span class="dot"></span>授权已完成</span>
        <h1 class="font-display text-lg sm:text-xl font-bold text-ink">正在返回啫喱小站…</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub">若页面未自动唤起应用，请点击下方按钮继续完成 {{ providerLabel }} 登录。</p>
        <a :href="appDeepLink" class="btn-primary mt-5 w-full !py-2.5 text-sm">打开啫喱小站完成登录</a>
      </div>

      <div v-else-if="status === 'error'" class="text-center py-2">
        <span class="sticker honey mb-4"><span class="dot"></span>授权提示</span>
        <p class="text-xs sm:text-sm font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</p>
        <button class="btn-primary mt-5 !py-2 !px-5 text-sm" @click="router.push('/login')">返回登录</button>
      </div>

      <div v-else>
        <div class="mb-3.5 flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">← 返回登录</RouterLink>
          <span class="sticker mint"><span class="dot"></span>关联账号</span>
        </div>
        <div class="text-center">
          <h1 class="font-display text-xl sm:text-2xl font-bold text-ink">绑定已有账号</h1>
          <p class="mt-1 text-xs sm:text-sm text-sub">{{ providerLabel }} 账号：{{ nickname }}</p>
        </div>

        <form class="mt-5 sm:mt-7 space-y-3 sm:space-y-4" @submit.prevent="triggerBind">
          <div>
            <label class="label !text-xs sm:!text-sm !mb-1">用户名 / 邮箱 / 手机号</label>
            <input v-model="account" class="input !py-1.5 !px-3 !text-[13px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm" autocomplete="username" placeholder="请输入本站账号" />
          </div>
          <div>
            <label class="label !text-xs sm:!text-sm !mb-1">密码</label>
            <input v-model="password" type="password" class="input !py-1.5 !px-3 !text-[13px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm" autocomplete="current-password" placeholder="请输入本站密码" />
          </div>
          <div v-if="error" class="text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</div>
          <button type="submit" class="btn-primary w-full !py-2 sm:!py-2.5 text-sm">完成绑定并登录</button>
        </form>

        <div class="mt-4 sm:mt-5 text-center text-xs text-sub">
          <p>还没有本站账号？<RouterLink to="/register" class="text-primary-600 font-bold hover:underline">去注册</RouterLink></p>
          <p class="mt-1.5 text-xs">注册并审批通过后，可在个人主页绑定这个 {{ providerLabel }}</p>
        </div>
      </div>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
</template>
