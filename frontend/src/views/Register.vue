<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { request } from '@/api/client'
import { useSiteConfig } from '@/composables/useSiteConfig'
import type { RegistrationConfig } from '@/types'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import VdsLoginButton from '@/components/VdsLoginButton.vue'
import { hapticTap, isAppMode } from '@/utils/native'

const LEGAL_VERSION = '2026-12-10'

const router = useRouter()
const appMode = isAppMode()
const { registrationConfig, oauthConfig, configLoaded } = useSiteConfig()

const step = ref<1 | 2 | 3 | 4>(1)
const checkingUsername = ref(false)
const type = ref<'member' | 'photographer'>('member')
const form = ref({
  username: '',
  displayName: '',
  email: '',
  phone: '',
  password: '',
  passwordConfirm: '',
  emailCode: '',
  phoneCode: '',
  reason: '',
  portfolio: '',
})

const error = ref('')
const submitting = ref(false)
const phoneRaw = ref('')

const emailCooldown = ref(0)
const phoneCooldown = ref(0)
const sendingEmail = ref(false)
const sendingPhone = ref(false)
const captchaShow = ref(false)
const captchaKind = ref<'email' | 'phone'>('email')
const agreementAccepted = ref(false)
const privacyAccepted = ref(false)

const regCfg = ref<RegistrationConfig>(registrationConfig.value)

const needsVerificationStep = computed(
  () => regCfg.value.require_email_verification || regCfg.value.require_phone_verification,
)

const stepMeta = [
  { num: 1 as const, label: '账号' },
  { num: 2 as const, label: '验证' },
  { num: 3 as const, label: '密码' },
  { num: 4 as const, label: '身份' },
]

const stepSubtitle = computed(() => {
  switch (step.value) {
    case 1:
      return '填写用户名与昵称，并确认服务协议'
    case 2:
      return '完成联系方式验证，保障账号安全'
    case 3:
      return '设置登录密码，至少 8 位含大小写和数字'
    case 4:
      return '选择加入身份，提交后等待管理员审批'
  }
})

const hasMinLen = computed(() => form.value.password.length >= 8)
const hasUpperAndLower = computed(
  () => /[A-Z]/.test(form.value.password) && /[a-z]/.test(form.value.password),
)
const hasDigit = computed(() => /[0-9]/.test(form.value.password))

onMounted(async () => {
  try {
    const cfg = await request<{ registration_config?: RegistrationConfig }>({
      method: 'GET',
      url: '/site/public-config',
    })
    if (cfg.registration_config) regCfg.value = cfg.registration_config
  } catch {
    /* keep defaults */
  }
  if (!regCfg.value.registration_enabled) router.replace('/')
})

const cooldownTimers: Partial<Record<'email' | 'phone', ReturnType<typeof setInterval>>> = {}

function startCooldown(kind: 'email' | 'phone') {
  const cd = kind === 'email' ? emailCooldown : phoneCooldown
  if (cooldownTimers[kind]) clearInterval(cooldownTimers[kind])
  cd.value = 120
  cooldownTimers[kind] = setInterval(() => {
    cd.value--
    if (cd.value <= 0) {
      clearInterval(cooldownTimers[kind])
      delete cooldownTimers[kind]
    }
  }, 1000)
}

onBeforeUnmount(() => {
  Object.values(cooldownTimers).forEach((t) => {
    if (t) clearInterval(t)
  })
})

function triggerSendCode(kind: 'email' | 'phone') {
  error.value = ''
  if (kind === 'email') {
    if (sendingEmail.value || emailCooldown.value > 0) return
    const email = form.value.email.trim()
    if (!email) {
      error.value = '请先填写邮箱'
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      error.value = '邮箱格式不正确'
      return
    }
    form.value.email = email
    sendingEmail.value = true
  } else {
    if (sendingPhone.value || phoneCooldown.value > 0) return
    const raw = phoneRaw.value.trim()
    if (!raw) {
      error.value = '请先填写手机号'
      return
    }
    if (!/^\d{11}$/.test(raw)) {
      error.value = '手机号格式不正确，请输入 11 位数字'
      return
    }
    form.value.phone = raw
    sendingPhone.value = true
  }
  captchaKind.value = kind
  captchaShow.value = true
}

function onCaptchaClose() {
  captchaShow.value = false
  if (captchaKind.value === 'email') sendingEmail.value = false
  else sendingPhone.value = false
}

async function onCaptchaVerified(verificationToken: string) {
  captchaShow.value = false
  const kind = captchaKind.value
  const target = kind === 'email' ? form.value.email : form.value.phone
  if (kind === 'email') sendingEmail.value = true
  else sendingPhone.value = true
  try {
    await request<{ dev_code?: string }>({
      method: 'POST',
      url: kind === 'email' ? '/auth/verify/email' : '/auth/verify/phone',
      data: { target, purpose: 'register', verification_token: verificationToken },
    })
    startCooldown(kind)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '验证码发送失败'
  } finally {
    if (kind === 'email') sendingEmail.value = false
    else sendingPhone.value = false
  }
}

async function nextStep() {
  error.value = ''

  if (step.value === 1) {
    const username = form.value.username.trim()
    const displayName = form.value.displayName.trim()
    form.value.username = username
    form.value.displayName = displayName

    if (username.length < 3 || username.length > 64) {
      error.value = '用户名长度需在 3 到 64 个字符之间'
      return
    }
    if (!displayName || displayName.length > 64) {
      error.value = '请填写昵称（1 到 64 个字符）'
      return
    }
    if (!agreementAccepted.value || !privacyAccepted.value) {
      error.value = '请先阅读并勾选同意《用户协议》和《隐私政策》'
      return
    }

    checkingUsername.value = true
    try {
      const res = await request<{ available: boolean; message?: string }>({
        method: 'GET',
        url: '/auth/check-username',
        params: { username },
      })
      if (!res.available) {
        error.value = res.message || '该用户名已被占用，请换一个试试'
        return
      }
      hapticTap('light')
      step.value = needsVerificationStep.value ? 2 : 3
    } catch (e) {
      error.value = e instanceof Error ? e.message : '用户名校验失败，请重试'
    } finally {
      checkingUsername.value = false
    }
    return
  }

  if (step.value === 2) {
    if (regCfg.value.require_email_verification) {
      const email = form.value.email.trim()
      form.value.email = email
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        error.value = '请填写正确的邮箱地址'
        return
      }
      if (!/^\d{6}$/.test(form.value.emailCode.trim())) {
        error.value = '请输入 6 位邮箱验证码'
        return
      }
      form.value.emailCode = form.value.emailCode.trim()
    }
    if (regCfg.value.require_phone_verification) {
      const raw = phoneRaw.value.trim()
      if (!/^\d{11}$/.test(raw)) {
        error.value = '请输入 11 位手机号'
        return
      }
      form.value.phone = raw
      if (!/^\d{6}$/.test(form.value.phoneCode.trim())) {
        error.value = '请输入 6 位手机验证码'
        return
      }
      form.value.phoneCode = form.value.phoneCode.trim()
    }
    hapticTap('light')
    step.value = 3
    return
  }

  if (step.value === 3) {
    if (form.value.password.length < 8 || form.value.password.length > 128) {
      error.value = '密码长度需在 8 到 128 位之间'
      return
    }
    if (!hasUpperAndLower.value || !hasDigit.value) {
      error.value = '密码必须包含大写字母、小写字母和数字'
      return
    }
    if (form.value.password !== form.value.passwordConfirm) {
      error.value = '两次输入的密码不一致'
      return
    }
    hapticTap('light')
    step.value = 4
  }
}

function prevStep() {
  error.value = ''
  hapticTap('light')
  if (step.value === 4) {
    step.value = 3
  } else if (step.value === 3) {
    step.value = needsVerificationStep.value ? 2 : 1
  } else if (step.value === 2) {
    step.value = 1
  }
}

async function submit() {
  error.value = ''
  if (!agreementAccepted.value || !privacyAccepted.value) {
    error.value = '请先阅读并勾选同意用户协议和隐私政策'
    step.value = 1
    return
  }
  if (form.value.password !== form.value.passwordConfirm) {
    error.value = '两次输入的密码不一致'
    step.value = 3
    return
  }
  if (!hasUpperAndLower.value || !hasDigit.value) {
    error.value = '密码必须包含大写字母、小写字母和数字'
    step.value = 3
    return
  }
  submitting.value = true
  try {
    await request({
      method: 'POST',
      url: '/auth/register',
      data: {
        username: form.value.username.trim(),
        display_name: form.value.displayName.trim(),
        email: regCfg.value.require_email_verification ? form.value.email.trim() : '',
        phone: regCfg.value.require_phone_verification ? (form.value.phone || phoneRaw.value).trim() : '',
        password: form.value.password,
        password_confirm: form.value.passwordConfirm,
        email_code: regCfg.value.require_email_verification ? form.value.emailCode.trim() : '',
        phone_code: regCfg.value.require_phone_verification ? form.value.phoneCode.trim() : '',
        applied_role: type.value === 'photographer' ? 'photographer' : null,
        application_reason: type.value === 'photographer' ? form.value.reason.trim() : null,
        application_portfolio: type.value === 'photographer' ? form.value.portfolio.trim() : null,
        terms_accepted: agreementAccepted.value,
        privacy_accepted: privacyAccepted.value,
        terms_version: LEGAL_VERSION,
        privacy_version: LEGAL_VERSION,
      },
    })
    router.push('/register/pending')
  } catch (e) {
    const msg = e instanceof Error ? e.message : '注册失败，请重试'
    error.value = msg
    if (msg.includes('用户名')) {
      step.value = 1
    } else if (msg.includes('验证码') || msg.includes('邮箱') || msg.includes('手机')) {
      if (needsVerificationStep.value) step.value = 2
    } else if (msg.includes('密码')) {
      step.value = 3
    }
  } finally {
    submitting.value = false
  }
}

function handleFormSubmit() {
  if (step.value < 4) {
    void nextStep()
  } else {
    void submit()
  }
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
    <div class="max-w-[310px] sm:max-w-md w-full mx-auto">
      <div class="glass-card !rounded-[20px] sm:!rounded-[24px] p-4 sm:p-7">
        <!-- 顶部导航 & 标题 -->
        <div class="flex items-center justify-between gap-2">
          <RouterLink to="/login" class="link-sticker !text-[11px] !py-0.5 !px-2.5">
            ← 返回登录
          </RouterLink>
          <span class="sticker honey !py-0.5 !px-2 !text-[10.5px]"><span class="dot"></span>步骤 {{ step }} / 4</span>
        </div>

        <div class="mt-2 sm:mt-3 text-center">
          <h1 class="font-display text-lg sm:text-2xl font-bold text-ink leading-tight">加入我们</h1>
          <p class="mt-0.5 text-[11px] sm:text-xs text-sub">{{ stepSubtitle }}</p>
        </div>

        <!-- 4 步进度条 -->
        <div class="mt-3 sm:mt-4 flex items-center justify-between gap-1" aria-label="注册进度">
          <template v-for="(item, idx) in stepMeta" :key="item.num">
            <div class="flex flex-col items-center gap-0.5 sm:gap-1 shrink-0">
              <span
                class="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-full border-2 text-[11px] sm:text-xs font-bold transition"
                :class="
                  step > item.num
                    ? 'border-ink bg-mint-soft text-ink'
                    : step === item.num
                      ? 'border-ink bg-honey text-ink shadow-[2px_2px_0_#263531]'
                      : 'border-[#C4D6D0] bg-white text-faint'
                "
              >
                {{ step > item.num ? '✓' : item.num }}
              </span>
              <span
                class="text-[10px] sm:text-[10.5px] font-bold leading-none"
                :class="step === item.num ? 'text-ink' : step > item.num ? 'text-primary-700' : 'text-faint'"
              >
                {{ item.label }}
              </span>
            </div>
            <span
              v-if="idx < stepMeta.length - 1"
              class="mb-3.5 h-0 flex-1 border-t-2 border-dashed transition"
              :class="step > item.num ? 'border-ink/45' : 'border-[#C4D6D0]'"
            ></span>
          </template>
        </div>

        <!-- 推荐：兽频道 VDS账户快捷注册（仅第 1 步且站点开启 VDS 时展示） -->
        <div
          v-if="step === 1 && configLoaded && oauthConfig.enabled && oauthConfig.vds_enabled && regCfg.registration_enabled"
          class="mt-3 sm:mt-4 rounded-2xl border-2 border-ink/80 bg-mint-soft/45 p-3 sm:p-4 space-y-2.5"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs sm:text-sm font-bold text-ink">推荐使用 兽频道 VDS账户快捷注册</span>
            <span class="sticker honey !py-0.5 !px-2 !text-[10px] shrink-0">推荐</span>
          </div>
          <ul class="space-y-1 text-[11px] sm:text-xs text-sub leading-relaxed">
            <li class="flex items-start gap-1.5">
              <span class="text-primary-700 font-bold">✓</span>
              <span>自动带入 VDS 昵称与头像（可自由选择是否使用，后续随时切换）</span>
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-primary-700 font-bold">✓</span>
              <span>VDS 已验证的邮箱 / 手机号免重复接收验证码</span>
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-primary-700 font-bold">✓</span>
              <span>普通成员注册确认后即刻激活登录，无需等待人工审批（申请摄影师身份仍需管理员审核）</span>
            </li>
          </ul>
          <VdsLoginButton
            block
            require-consent
            label="使用 兽频道 VDS账户快捷注册"
            mobile-label="兽频道 VDS 快捷注册"
          />
          <div class="flex items-center gap-2 pt-0.5">
            <span class="h-px flex-1 bg-ink/15"></span>
            <span class="text-[10.5px] text-faint">或继续下方常规注册</span>
            <span class="h-px flex-1 bg-ink/15"></span>
          </div>
        </div>

        <form class="mt-3 sm:mt-4 space-y-2.5 sm:space-y-3.5" novalidate @submit.prevent="handleFormSubmit">
          <!-- 第 1 步：用户名、昵称与同意协议 -->
          <template v-if="step === 1">
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1">用户名</label>
              <input
                v-model="form.username"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]"
                placeholder="3–64 位，用于登录的唯一用户名"
                minlength="3"
                maxlength="64"
                autocomplete="username"
                required
              />
            </div>
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1">昵称</label>
              <input
                v-model="form.displayName"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]"
                placeholder="大家怎么称呼你"
                maxlength="64"
                required
              />
            </div>
            <div class="space-y-1.5 rounded-xl border-[1.5px] border-dashed border-[#C4D6D0] bg-cream/70 px-3 py-2">
              <label class="flex items-start gap-2 text-[11px] sm:text-xs leading-4 sm:leading-5 text-sub cursor-pointer">
                <input v-model="agreementAccepted" type="checkbox" class="mt-0.5 shrink-0 !w-4 !h-4" />
                <span>
                  我已阅读并同意
                  <RouterLink to="/legal/terms" class="text-primary-600 font-bold hover:underline">《用户协议》</RouterLink>
                </span>
              </label>
              <label class="flex items-start gap-2 text-[11px] sm:text-xs leading-4 sm:leading-5 text-sub cursor-pointer">
                <input v-model="privacyAccepted" type="checkbox" class="mt-0.5 shrink-0 !w-4 !h-4" />
                <span>
                  我已阅读并同意
                  <RouterLink to="/legal/privacy" class="text-primary-600 font-bold hover:underline">《隐私政策》</RouterLink>
                  ，含第三方服务说明
                </span>
              </label>
            </div>
          </template>

          <!-- 第 2 步：验证邮箱与手机号 -->
          <template v-else-if="step === 2">
            <div v-if="regCfg.require_email_verification" class="space-y-1.5">
              <label class="label !text-[11.5px] sm:!text-sm !mb-0">邮箱验证</label>
              <div class="flex gap-1.5">
                <input
                  v-model="form.email"
                  class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2 sm:!text-sm flex-1 min-w-0"
                  placeholder="name@example.com"
                  type="email"
                  autocomplete="email"
                  required
                />
                <button
                  type="button"
                  class="btn-ghost !px-2.5 !py-1.5 !text-[11.5px] whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1"
                  :disabled="emailCooldown > 0 || sendingEmail"
                  @click="triggerSendCode('email')"
                >
                  <svg v-if="sendingEmail" class="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                  </svg>
                  <span>{{ sendingEmail ? '发送中' : emailCooldown > 0 ? `${emailCooldown}s` : '发验证码' }}</span>
                </button>
              </div>
              <input
                v-model="form.emailCode"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2 sm:!text-sm"
                placeholder="输入 6 位邮箱验证码"
                inputmode="numeric"
                autocomplete="one-time-code"
                pattern="[0-9]{6}"
                maxlength="6"
                required
              />
            </div>

            <div v-if="regCfg.require_phone_verification" class="space-y-1.5">
              <label class="label !text-[11.5px] sm:!text-sm !mb-0">手机验证</label>
              <div class="flex gap-1.5">
                <div class="flex items-center input flex-1 min-w-0 !p-0 !rounded-[10px] overflow-hidden">
                  <span class="shrink-0 bg-cream text-sub text-[11.5px] font-bold px-2 py-1.5 border-r border-[#DCE6E2] select-none">+86</span>
                  <input
                    v-model="phoneRaw"
                    class="flex-1 min-w-0 border-none bg-transparent px-2.5 py-1.5 text-[13px] sm:text-sm outline-none"
                    placeholder="11 位手机号"
                    maxlength="11"
                    inputmode="numeric"
                    autocomplete="tel"
                    required
                  />
                </div>
                <button
                  type="button"
                  class="btn-ghost !px-2.5 !py-1.5 !text-[11.5px] whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1"
                  :disabled="phoneCooldown > 0 || sendingPhone"
                  @click="triggerSendCode('phone')"
                >
                  <svg v-if="sendingPhone" class="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                  </svg>
                  <span>{{ sendingPhone ? '发送中' : phoneCooldown > 0 ? `${phoneCooldown}s` : '发验证码' }}</span>
                </button>
              </div>
              <input
                v-model="form.phoneCode"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2 sm:!text-sm"
                placeholder="输入 6 位手机验证码"
                inputmode="numeric"
                autocomplete="one-time-code"
                pattern="[0-9]{6}"
                maxlength="6"
                required
              />
            </div>
          </template>

          <!-- 第 3 步：设置密码 -->
          <template v-else-if="step === 3">
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1">密码</label>
              <input
                v-model="form.password"
                type="password"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]"
                placeholder="至少 8 位，含大小写字母和数字"
                minlength="8"
                maxlength="128"
                autocomplete="new-password"
                required
              />
            </div>
            <div>
              <label class="label !text-[11.5px] sm:!text-sm !mb-1">确认密码</label>
              <input
                v-model="form.passwordConfirm"
                type="password"
                class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px] sm:!py-2.5 sm:!px-3.5 sm:!text-sm sm:!rounded-[12px]"
                placeholder="请再次输入密码"
                minlength="8"
                maxlength="128"
                autocomplete="new-password"
                required
              />
            </div>
            <div class="flex flex-wrap gap-1.5 pt-0.5 text-[10.5px] font-bold">
              <span
                class="rounded-full border px-2 py-0.5 transition"
                :class="hasMinLen ? 'border-ink bg-mint-soft text-ink' : 'border-[#C4D6D0] bg-cream text-faint'"
              >
                {{ hasMinLen ? '✓' : '·' }} 至少 8 位
              </span>
              <span
                class="rounded-full border px-2 py-0.5 transition"
                :class="hasUpperAndLower ? 'border-ink bg-mint-soft text-ink' : 'border-[#C4D6D0] bg-cream text-faint'"
              >
                {{ hasUpperAndLower ? '✓' : '·' }} 含大小写字母
              </span>
              <span
                class="rounded-full border px-2 py-0.5 transition"
                :class="hasDigit ? 'border-ink bg-mint-soft text-ink' : 'border-[#C4D6D0] bg-cream text-faint'"
              >
                {{ hasDigit ? '✓' : '·' }} 含数字
              </span>
            </div>
          </template>

          <!-- 第 4 步：选择成员或摄影师并提交 -->
          <template v-else>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="rounded-xl p-3 text-left transition border-2"
                :class="
                  type === 'member'
                    ? 'border-ink bg-honey-soft shadow-[2px_3px_0_var(--shadow)]'
                    : 'border-[#C4D6D0] bg-white hover:border-ink/50'
                "
                @click="type = 'member'; hapticTap('light')"
              >
                <p class="font-display font-bold text-ink text-[13px]">普通成员</p>
                <p class="mt-0.5 text-[10.5px] leading-4 text-sub">浏览、活动、主页与课表</p>
              </button>
              <button
                type="button"
                class="rounded-xl p-3 text-left transition border-2"
                :class="
                  type === 'photographer'
                    ? 'border-ink bg-mint-soft shadow-[2px_3px_0_var(--shadow)]'
                    : 'border-[#C4D6D0] bg-white hover:border-ink/50'
                "
                @click="type = 'photographer'; hapticTap('light')"
              >
                <p class="font-display font-bold text-ink text-[13px]">摄影师</p>
                <p class="mt-0.5 text-[10.5px] leading-4 text-sub">可上传照片到公开图库</p>
              </button>
            </div>

            <template v-if="type === 'photographer'">
              <div>
                <label class="label !text-[11.5px] sm:!text-sm !mb-1">申请理由</label>
                <textarea
                  v-model="form.reason"
                  class="input min-h-[60px] !py-1.5 !px-3 !text-[13px] !rounded-[10px]"
                  placeholder="为什么想申请摄影师？"
                ></textarea>
              </div>
              <div>
                <label class="label !text-[11.5px] sm:!text-sm !mb-1">作品集链接</label>
                <input
                  v-model="form.portfolio"
                  class="input !py-1.5 !px-3 !text-[13px] !rounded-[10px]"
                  placeholder="例如个人主页 / 相册链接"
                />
              </div>
            </template>
          </template>

          <div
            v-if="error"
            class="text-[11.5px] sm:text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3 py-2"
          >
            {{ error }}
          </div>

          <!-- 底部操作按钮 -->
          <div class="flex gap-2 pt-0.5">
            <button
              v-if="step > 1"
              type="button"
              class="btn-ghost flex-1 !py-2 !text-[13px] sm:!py-2.5 sm:!text-sm"
              :disabled="submitting || checkingUsername"
              @click="prevStep"
            >
              上一步
            </button>
            <button
              v-if="step < 4"
              type="submit"
              class="btn-primary flex-1 !py-2 !text-[13px] sm:!py-2.5 sm:!text-sm"
              :disabled="checkingUsername"
            >
              {{ checkingUsername ? '检查用户名…' : '下一步' }}
            </button>
            <button
              v-else
              type="submit"
              class="btn-primary flex-1 !py-2 !text-[13px] sm:!py-2.5 sm:!text-sm"
              :disabled="submitting"
            >
              {{ submitting ? '提交中…' : '提交注册' }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="onCaptchaClose" @verified="onCaptchaVerified" />
</template>
