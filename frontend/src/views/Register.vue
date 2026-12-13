<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { request } from '@/api/client'
import { useSiteConfig } from '@/composables/useSiteConfig'
import type { RegistrationConfig } from '@/types'
import SliderCaptcha from '@/components/SliderCaptcha.vue'

const LEGAL_VERSION = '2026-12-10'

const router = useRouter()
const { registrationConfig } = useSiteConfig()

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
const captchaKind = ref<"email" | "phone">("email")
const agreementAccepted = ref(false)
const privacyAccepted = ref(false)

const regCfg = ref<RegistrationConfig>(registrationConfig.value)

onMounted(async () => {
  try {
    const cfg = await request<any>({ method: 'GET', url: '/site/public-config' })
    if (cfg.registration_config) regCfg.value = cfg.registration_config
  } catch { /* keep defaults */ }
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
  Object.values(cooldownTimers).forEach((t) => { if (t) clearInterval(t) })
})

function triggerSendCode(kind: 'email' | 'phone') {
  error.value = ''
  if (kind === 'email') {
    if (sendingEmail.value || emailCooldown.value > 0) return
    const email = form.value.email.trim()
    if (!email) { error.value = '请先填写邮箱'; return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { error.value = '邮箱格式不正确'; return }
    form.value.email = email
    sendingEmail.value = true
  } else {
    if (sendingPhone.value || phoneCooldown.value > 0) return
    const raw = phoneRaw.value.trim()
    if (!raw) { error.value = '请先填写手机号'; return }
    if (!/^\d{11}$/.test(raw)) { error.value = '手机号格式不正确，请输入 11 位数字'; return }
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
async function submit() {
  error.value = ''
  if (!agreementAccepted.value || !privacyAccepted.value) {
    error.value = '请先阅读并勾选同意用户协议和隐私政策'
    return
  }
  if (form.value.password !== form.value.passwordConfirm) {
    error.value = '两次输入的密码不一致'
    return
  }
  if (!/[A-Z]/.test(form.value.password) || !/[a-z]/.test(form.value.password) || !/[0-9]/.test(form.value.password)) {
    error.value = '密码必须包含大写字母、小写字母和数字'
    return
  }
  submitting.value = true
  try {
    await request({
      method: 'POST',
      url: '/auth/register',
      data: {
        username: form.value.username,
        display_name: form.value.displayName,
        email: regCfg.value.require_email_verification ? form.value.email : '',
        phone: regCfg.value.require_phone_verification ? (form.value.phone || phoneRaw.value) : '',
        password: form.value.password,
        password_confirm: form.value.passwordConfirm,
        email_code: regCfg.value.require_email_verification ? form.value.emailCode : '',
        phone_code: regCfg.value.require_phone_verification ? form.value.phoneCode : '',
        applied_role: type.value === 'photographer' ? 'photographer' : null,
        application_reason: type.value === 'photographer' ? form.value.reason : null,
        application_portfolio: type.value === 'photographer' ? form.value.portfolio : null,
        terms_accepted: agreementAccepted.value,
        privacy_accepted: privacyAccepted.value,
        terms_version: LEGAL_VERSION,
        privacy_version: LEGAL_VERSION,
      },
    })
    router.push('/register/pending')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '注册失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="max-w-lg mx-auto px-4 py-12">
    <div class="glass-card p-7 sm:p-8">
      <div class="mb-4 flex items-center justify-between gap-2">
        <RouterLink to="/login" class="link-sticker !text-xs !py-1 !px-3">
          ← 返回登录
        </RouterLink>
        <span class="sticker honey"><span class="dot"></span>新成员登记</span>
      </div>
      <div class="text-center">
        <h1 class="font-display text-2xl sm:text-3xl font-bold text-ink">加入我们</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub">注册并通过管理员审批后即可登录</p>
      </div>

      <div class="mt-7 grid grid-cols-2 gap-3">
        <button
          type="button"
          class="rounded-2xl p-4 text-left transition border-2"
          :class="type === 'member'
            ? 'border-ink bg-honey-soft shadow-[3px_4px_0_var(--shadow)]'
            : 'border-[#C4D6D0] bg-white hover:border-ink/50'"
          @click="type = 'member'"
        >
          <p class="font-display font-bold text-ink">普通成员</p>
          <p class="mt-1 text-xs text-sub">浏览、分享、个人空间、课表工具</p>
        </button>
        <button
          type="button"
          class="rounded-2xl p-4 text-left transition border-2"
          :class="type === 'photographer'
            ? 'border-ink bg-mint-soft shadow-[3px_4px_0_var(--shadow)]'
            : 'border-[#C4D6D0] bg-white hover:border-ink/50'"
          @click="type = 'photographer'"
        >
          <p class="font-display font-bold text-ink">摄影师</p>
          <p class="mt-1 text-xs text-sub">可上传图片到公开展示区</p>
        </button>
      </div>

      <form class="mt-7 space-y-4" novalidate @submit.prevent="submit">
        <div>
          <label class="label">用户名</label>
          <input v-model="form.username" class="input" placeholder="用于登录的唯一用户名" minlength="3" maxlength="64" required />
        </div>
        <div>
          <label class="label">昵称</label>
          <input v-model="form.displayName" class="input" placeholder="大家怎么称呼你" maxlength="64" required />
        </div>

        <div v-if="regCfg.require_email_verification">
          <label class="label">邮箱</label>
          <div class="flex gap-2">
            <input v-model="form.email" class="input flex-1" placeholder="name@example.com" type="email" autocomplete="email" required />
            <button
              type="button"
              class="btn-ghost !px-4 !py-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
              :disabled="emailCooldown > 0 || sendingEmail"
              @click="triggerSendCode('email')"
            >
              <svg v-if="sendingEmail" class="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
              </svg>
              <span>{{ sendingEmail ? '发送中' : emailCooldown > 0 ? `${emailCooldown}s` : '发送验证码' }}</span>
            </button>
          </div>
          <input v-model="form.emailCode" class="input mt-2" placeholder="邮箱验证码" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required />
        </div>

        <div v-if="regCfg.require_phone_verification">
          <label class="label">手机号</label>
          <div class="flex gap-2">
            <div class="flex items-center input flex-1 !p-0 overflow-hidden">
              <span class="shrink-0 bg-cream text-sub text-sm font-semibold px-3 py-2 border-r border-[#DCE6E2] select-none">+86</span>
              <input v-model="phoneRaw" class="flex-1 border-none bg-transparent px-3 py-2 text-sm outline-none" placeholder="输入 11 位手机号" maxlength="11" inputmode="numeric" autocomplete="tel" required />
            </div>
            <button
              type="button"
              class="btn-ghost !px-4 !py-2 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
              :disabled="phoneCooldown > 0 || sendingPhone"
              @click="triggerSendCode('phone')"
            >
              <svg v-if="sendingPhone" class="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" />
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
              </svg>
              <span>{{ sendingPhone ? '发送中' : phoneCooldown > 0 ? `${phoneCooldown}s` : '发送验证码' }}</span>
            </button>
          </div>
          <input v-model="form.phoneCode" class="input mt-2" placeholder="手机验证码" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required />
        </div>

        <div>
          <label class="label">密码</label>
          <input v-model="form.password" type="password" class="input" placeholder="至少 8 位，含大小写字母和数字" minlength="8" maxlength="128" autocomplete="new-password" required />
        </div>
        <div>
          <label class="label">确认密码</label>
          <input v-model="form.passwordConfirm" type="password" class="input" placeholder="请再次输入密码" minlength="8" maxlength="128" autocomplete="new-password" required />
        </div>

        <template v-if="type === 'photographer'">
          <div>
            <label class="label">申请理由</label>
            <textarea v-model="form.reason" class="input min-h-[80px]" placeholder="为什么想申请摄影师？"></textarea>
          </div>
          <div>
            <label class="label">作品集链接</label>
            <input v-model="form.portfolio" class="input" placeholder="例如个人主页 / 相册链接" />
          </div>
        </template>

        <div class="space-y-2.5 rounded-2xl border-[1.5px] border-dashed border-[#C4D6D0] bg-cream/70 px-4 py-3.5">
          <label class="flex items-start gap-2.5 text-xs leading-5 text-sub cursor-pointer">
            <input
              v-model="agreementAccepted"
              type="checkbox"
              class="mt-0.5 shrink-0"
            />
            <span>
              我已阅读并同意
              <RouterLink to="/legal/terms" target="_blank" class="text-primary-600 font-bold hover:underline">《用户协议》</RouterLink>
            </span>
          </label>
          <label class="flex items-start gap-2.5 text-xs leading-5 text-sub cursor-pointer">
            <input
              v-model="privacyAccepted"
              type="checkbox"
              class="mt-0.5 shrink-0"
            />
            <span>
              我已阅读并同意
              <RouterLink to="/legal/privacy" target="_blank" class="text-primary-600 font-bold hover:underline">《隐私政策》</RouterLink>
              ，包括其中的第三方服务说明
            </span>
          </label>
        </div>

        <div v-if="error" class="text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5">{{ error }}</div>

        <button type="submit" class="btn-primary w-full" :disabled="submitting">
          {{ submitting ? '提交中…' : '提交注册' }}
        </button>
      </form>
    </div>
  </div>
  <SliderCaptcha :show="captchaShow" @close="onCaptchaClose" @verified="onCaptchaVerified" />
</template>
