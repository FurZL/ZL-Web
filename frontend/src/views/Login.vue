<script setup lang="ts">
import { ref } from 'vue'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import QqLoginButton from '@/components/QqLoginButton.vue'
import VdsLoginButton from '@/components/VdsLoginButton.vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useSiteConfig } from '@/composables/useSiteConfig'

const router = useRouter()
const route = useRoute()
const auth = useAuthStore()
const { siteName, registrationConfig, oauthConfig, configLoaded } = useSiteConfig()

const account = ref('')
const password = ref('')
const error = ref('')
const submitting = ref(false)
const captchaShow = ref(false)
let captchaToken = ''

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
    await auth.login(account.value, password.value, captchaToken)
    const redirect = (route.query.redirect as string) || '/'
    router.push(redirect)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '登录失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div
    data-no-bounce
    class="hero-gradient-animated h-[calc(100dvh-56px)] lg:h-auto lg:min-h-[calc(100vh-140px)] overflow-y-auto lg:overflow-visible pt-3 pb-[calc(72px+env(safe-area-inset-bottom,0px))] sm:pt-8 lg:py-12 px-4 sm:px-5 flex items-center justify-center"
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
            支持 QQ / VDS 账号快捷关联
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

          <form class="mt-3.5 sm:mt-7 space-y-2.5 sm:space-y-4" @submit.prevent="triggerLogin">
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1 sm:!mb-1.5">用户名 / 邮箱 / 手机号</label>
              <input v-model="account" class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]" placeholder="请输入账号" autocomplete="username" />
            </div>
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1 sm:!mb-1.5">密码</label>
              <input v-model="password" type="password" class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]" placeholder="请输入密码" autocomplete="current-password" />
            </div>
            <div v-if="error" class="text-[11.5px] sm:text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3 py-2">{{ error }}</div>
            <button type="submit" class="btn-primary w-full !py-2 !text-[13px] sm:!py-2.5 sm:!text-sm" :disabled="submitting">
              {{ submitting ? '登录中…' : '登录' }}
            </button>
          </form>

          <div
            v-if="configLoaded && oauthConfig.enabled && (oauthConfig.qq_enabled || oauthConfig.vds_enabled)"
            class="mt-3.5 sm:mt-6 space-y-2 sm:space-y-4"
          >
            <div class="flex items-center gap-2.5">
              <div class="h-px flex-1 bg-ink/10" />
              <span class="text-[10.5px] sm:text-xs text-faint whitespace-nowrap">使用第三方账号登录</span>
              <div class="h-px flex-1 bg-ink/10" />
            </div>
            <div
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

          <div class="mt-3.5 sm:mt-6 flex items-center justify-between gap-2 text-[11.5px] sm:text-xs text-sub sm:block sm:text-center sm:space-y-2">
            <p><RouterLink to="/forgot-password" class="text-primary-600 font-bold hover:underline">忘记密码？</RouterLink></p>
            <p v-if="registrationConfig.registration_enabled">还没有账号？<RouterLink to="/register" class="text-primary-600 font-bold hover:underline">去注册</RouterLink></p>
          </div>
        </div>
      </div>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
</template>
