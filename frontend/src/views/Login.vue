<script setup lang="ts">
import { onMounted, ref } from 'vue'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import QqLoginButton from '@/components/QqLoginButton.vue'
import VdsLoginButton from '@/components/VdsLoginButton.vue'
import { useRoute, useRouter } from 'vue-router'
import {
  beginMfaPasskey,
  beginPasskeyLogin,
  finishMfaPasskey,
  finishMfaRecovery,
  finishPasskeyLogin,
} from '@/api/passkeys'
import { useAuthStore } from '@/stores/auth'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { isAppMode } from '@/utils/native'
import { getPasskeyAssertion, isPasskeySupported } from '@/utils/passkey'

const router = useRouter()
const route = useRoute()
const auth = useAuthStore()
const appMode = isAppMode()
const { siteName, registrationConfig, oauthConfig, configLoaded } = useSiteConfig()

const account = ref('')
const password = ref('')
const error = ref('')
const submitting = ref(false)
const passkeySupported = ref(false)
const passkeyPending = ref(false)
const captchaShow = ref(false)
let captchaToken = ''

// 可选管理员 MFA 二次验证状态（仅服务端显式启用 ADMIN_REQUIRE_MFA 时触发）
const mfaToken = ref('')
const mfaUserHint = ref('')
const mfaUseRecovery = ref(false)
const mfaRecoveryCode = ref('')

onMounted(async () => {
  passkeySupported.value = await isPasskeySupported()
})

function redirectAfterLogin() {
  const redirect = (route.query.redirect as string) || '/'
  router.push(redirect)
}

function triggerLogin() {
  if (!account.value || !password.value) {
    error.value = '请输入账号和密码'
    return
  }
  error.value = ''
  captchaShow.value = true
}

async function onCaptchaVerified(token: string) {
  captchaShow.value = false
  captchaToken = token
  await doLogin()
}

function closeCaptcha() {
  captchaShow.value = false
}

async function doLogin() {
  submitting.value = true
  try {
    const res = await auth.login(account.value, password.value, captchaToken)
    if (!res.ok && res.mfaRequired) {
      mfaToken.value = res.mfaToken
      mfaUserHint.value = res.userHint || account.value
      mfaUseRecovery.value = false
      mfaRecoveryCode.value = ''
      error.value = ''
      return
    }
    redirectAfterLogin()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '登录失败，请重试'
  } finally {
    submitting.value = false
  }
}

async function handlePasskeyLogin() {
  if (passkeyPending.value || submitting.value) return
  error.value = ''
  passkeyPending.value = true
  try {
    const { challenge_id, options } = await beginPasskeyLogin(account.value || undefined)
    const credential = await getPasskeyAssertion(options)
    const session = await finishPasskeyLogin(challenge_id, credential)
    await auth.applySession(session.access_token, session.user, session.refresh_token)
    redirectAfterLogin()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '通行密钥登录失败'
  } finally {
    passkeyPending.value = false
  }
}

async function handleMfaPasskeyVerify() {
  if (!mfaToken.value || passkeyPending.value) return
  error.value = ''
  passkeyPending.value = true
  try {
    const { challenge_id, options } = await beginMfaPasskey(mfaToken.value)
    const credential = await getPasskeyAssertion(options)
    const session = await finishMfaPasskey(mfaToken.value, challenge_id, credential)
    await auth.applySession(session.access_token, session.user, session.refresh_token)
    redirectAfterLogin()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '通行密钥二次验证失败'
  } finally {
    passkeyPending.value = false
  }
}

async function handleMfaRecoverySubmit() {
  if (!mfaToken.value || !mfaRecoveryCode.value.trim() || submitting.value) return
  error.value = ''
  submitting.value = true
  try {
    const session = await finishMfaRecovery(mfaToken.value, mfaRecoveryCode.value.trim())
    await auth.applySession(session.access_token, session.user, session.refresh_token)
    redirectAfterLogin()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '恢复码验证失败'
  } finally {
    submitting.value = false
  }
}

function resetMfa() {
  mfaToken.value = ''
  mfaRecoveryCode.value = ''
  mfaUseRecovery.value = false
  error.value = ''
}
</script>

<template>
  <div
    data-no-bounce
    class="hero-gradient-animated px-4 sm:px-5 flex items-center justify-center"
    :class="
      appMode
        ? 'h-[calc(100dvh-56px)] lg:h-auto lg:min-h-[calc(100vh-140px)] overflow-y-auto lg:overflow-visible pt-3 pb-[calc(72px+env(safe-area-inset-bottom,0px))] sm:pt-8 lg:py-12'
        : 'min-h-[calc(100vh-140px)] py-8 sm:py-10 lg:py-12'
    "
  >
    <div class="max-w-[1000px] mx-auto w-full grid lg:grid-cols-12 gap-8 lg:gap-12 items-center">
      <!-- 左侧社团导语 -->
      <div class="hidden lg:block lg:col-span-5 space-y-4">
        <span class="sticker mint"><span class="dot"></span>成员入口</span>
        <h1 class="font-display text-4xl font-bold leading-snug text-ink">
          回到{{ siteName }}<br />继续这一页手账
        </h1>
        <p class="text-sm text-sub leading-[1.9] max-w-[32ch]">
          登录后可以查看社团课表、对齐空闲时间、报名线下活动，也能进入自己的个人空间。
        </p>
        <ul class="space-y-2.5 pt-2 text-[13px] text-sub">
          <li class="flex items-center gap-2.5">
            <span class="w-5 h-5 rounded-full bg-mint-soft border border-[#C4D6D0] grid place-items-center text-primary-600 text-xs font-bold">✓</span>
            支持用户名、邮箱或手机号登录
          </li>
          <li class="flex items-center gap-2.5">
            <span class="w-5 h-5 rounded-full bg-mint-soft border border-[#C4D6D0] grid place-items-center text-primary-600 text-xs font-bold">✓</span>
            支持 QQ / 兽频道 VDS 与 Passkey 通行密钥一键登录
          </li>
        </ul>
      </div>

      <!-- 右侧登录卡片 -->
      <div class="lg:col-span-7 max-w-[310px] sm:max-w-md w-full mx-auto">
        <div class="glass-card !rounded-[20px] sm:!rounded-[24px] p-4 sm:p-7 lg:p-8">
          <div class="flex items-center justify-center gap-2.5 sm:block sm:text-center">
            <img
              src="/logo-m.png"
              :alt="siteName"
              width="64"
              height="64"
              class="w-10 h-10 sm:w-16 sm:h-16 shrink-0 rounded-xl sm:rounded-2xl object-contain bg-white border-2 border-[#C4D6D0] shadow-[2px_3px_0_#D6E1DD] sm:shadow-[3px_4px_0_#D6E1DD] sm:mx-auto -rotate-3"
            />
            <div class="text-left sm:text-center">
              <h2 class="sm:mt-4 font-display text-lg sm:text-2xl font-bold text-ink leading-tight">欢迎回来</h2>
              <p class="mt-0.5 sm:mt-1 text-[11px] sm:text-xs text-faint">登录{{ siteName }}</p>
            </div>
          </div>

          <!-- 管理员可选二次验证卡片 -->
          <div v-if="mfaToken" class="mt-4 space-y-3">
            <div class="rounded-xl bg-mint-soft/70 border border-[#C4D6D0] px-3 py-2 text-xs text-ink">
              正在验证管理员 <strong>{{ mfaUserHint }}</strong> 的安全凭证
            </div>
            <div v-if="!mfaUseRecovery" class="space-y-2.5">
              <button
                type="button"
                class="btn-primary w-full !py-2 text-sm"
                :disabled="passkeyPending"
                @click="handleMfaPasskeyVerify"
              >
                {{ passkeyPending ? '请按系统提示验证…' : '使用通行密钥完成验证' }}
              </button>
              <button type="button" class="btn-ghost w-full !py-1.5 text-xs" @click="mfaUseRecovery = true">
                设备不在身边？使用应急恢复码
              </button>
            </div>
            <form v-else class="space-y-2.5" @submit.prevent="handleMfaRecoverySubmit">
              <input
                v-model="mfaRecoveryCode"
                class="input !py-1.5 !px-3 !text-[13px] font-mono uppercase tracking-wider"
                placeholder="输入 8 位恢复码（如 ABCD-EFGH）"
                autocomplete="one-time-code"
              />
              <button type="submit" class="btn-primary w-full !py-2 text-sm" :disabled="submitting">
                {{ submitting ? '验证中…' : '确认恢复码登录' }}
              </button>
              <button type="button" class="btn-ghost w-full !py-1.5 text-xs" @click="mfaUseRecovery = false">
                返回通行密钥验证
              </button>
            </form>
            <div v-if="error" class="text-[11.5px] sm:text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3 py-2">{{ error }}</div>
            <button type="button" class="w-full text-center text-xs text-faint hover:text-ink" @click="resetMfa">
              ← 返回账号密码登录
            </button>
          </div>

          <template v-else>
            <form class="mt-3.5 sm:mt-7 space-y-2.5 sm:space-y-4" @submit.prevent="triggerLogin">
              <div>
                <label class="label !text-[11.5px] sm:!text-sm !mb-1 sm:!mb-1.5">用户名 / 邮箱 / 手机号</label>
                <input v-model="account" class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]" placeholder="请输入账号" autocomplete="username webauthn" />
              </div>
              <div>
                <label class="label !text-[11.5px] sm:!text-sm !mb-1 sm:!mb-1.5">密码</label>
                <input v-model="password" type="password" class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]" placeholder="请输入密码" autocomplete="current-password" />
              </div>
              <div v-if="error" class="text-[11.5px] sm:text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3 py-2">{{ error }}</div>
              <button type="submit" class="btn-primary w-full !py-2 !text-[13px] sm:!py-2.5 sm:!text-sm" :disabled="submitting || passkeyPending">
                {{ submitting ? '登录中…' : '登录' }}
              </button>
            </form>

            <div
              v-if="passkeySupported || (configLoaded && oauthConfig.enabled && (oauthConfig.qq_enabled || oauthConfig.vds_enabled))"
              class="mt-3 sm:mt-6 space-y-2 sm:space-y-3.5"
            >
              <div class="flex items-center gap-2.5">
                <div class="h-px flex-1 bg-ink/10" />
                <span class="text-[10.5px] sm:text-xs text-faint whitespace-nowrap">快捷登录</span>
                <div class="h-px flex-1 bg-ink/10" />
              </div>
              <button
                v-if="passkeySupported"
                type="button"
                :disabled="passkeyPending || submitting"
                class="w-full inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-full border-2 border-ink bg-mint-soft/75 px-3 sm:px-5 py-1.5 sm:py-2 text-[12px] sm:text-sm font-bold text-ink shadow-[2px_3px_0_#D6E1DD] transition hover:bg-mint-soft active:scale-[0.98] disabled:opacity-60"
                @click="handlePasskeyLogin"
              >
                <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0 text-primary-700" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4z" />
                  <path d="M4 20a6 6 0 0 1 9.5-4.8" />
                  <circle cx="17.5" cy="16.5" r="2.5" />
                  <path d="M19.5 18.5L22 21" />
                </svg>
                <span>{{ passkeyPending ? '正在验证通行密钥…' : '使用通行密钥（Passkey）登录' }}</span>
              </button>
              <div
                v-if="configLoaded && oauthConfig.enabled && (oauthConfig.qq_enabled || oauthConfig.vds_enabled)"
                class="grid gap-2 sm:grid-cols-1 sm:gap-3"
                :class="oauthConfig.qq_enabled && oauthConfig.vds_enabled ? 'grid-cols-2' : 'grid-cols-1'"
              >
                <QqLoginButton
                  size="large"
                  block
                  :return-to="(route.query.redirect as string) || ''"
                  :toast-on-error="false"
                  @error="error = $event"
                />
                <VdsLoginButton
                  block
                  :return-to="(route.query.redirect as string) || ''"
                  :toast-on-error="false"
                  @error="error = $event"
                />
              </div>
            </div>

            <div class="mt-3 sm:mt-6 flex items-center justify-between gap-2 text-[11.5px] sm:text-xs text-sub sm:block sm:text-center sm:space-y-2">
              <p><RouterLink to="/forgot-password" class="text-primary-600 font-bold hover:underline">忘记密码？</RouterLink></p>
              <p v-if="registrationConfig.registration_enabled">还没有账号？<RouterLink to="/register" class="text-primary-600 font-bold hover:underline">去注册</RouterLink></p>
            </div>
          </template>
        </div>
      </div>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
</template>
