<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { startVdsLogin } from '@/api/oauth'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import { useDialog } from '@/composables/useDialog'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { openOAuthAuthorizeUrl } from '@/utils/native'
import { launchOAuthPopup, prepareOAuthPopup } from '@/utils/oauthPopup'

const props = withDefaults(
  defineProps<{
    block?: boolean
    returnTo?: string
    toastOnError?: boolean
    label?: string
    mobileLabel?: string
    requireConsent?: boolean
  }>(),
  {
    block: false,
    toastOnError: true,
    label: '',
    mobileLabel: '',
    requireConsent: false,
  },
)

const emit = defineEmits<{
  error: [message: string]
  started: []
}>()

const route = useRoute()
const router = useRouter()
const { oauthConfig, configLoaded } = useSiteConfig()
const { showToast } = useDialog()

const captchaShow = ref(false)
const pending = ref(false)
const consentShow = ref(false)
const consentTerms = ref(false)
const consentPrivacy = ref(false)

function isSafePath(path: string | undefined | null): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')
}

function resolveReturnTo(): string {
  if (props.returnTo) {
    return isSafePath(props.returnTo) ? props.returnTo : ''
  }
  if (route.path === '/login' || route.path === '/register') {
    const raw = typeof route.query.redirect === 'string' ? route.query.redirect : ''
    return isSafePath(raw) ? raw : ''
  }
  return isSafePath(route.fullPath) ? route.fullPath : ''
}

function handleClick() {
  if (pending.value) return
  if (props.requireConsent) {
    consentTerms.value = false
    consentPrivacy.value = false
    consentShow.value = true
    return
  }
  pending.value = true
  emit('started')
  captchaShow.value = true
}

function closeConsent() {
  consentShow.value = false
}

function confirmConsent() {
  if (!consentTerms.value || !consentPrivacy.value) return
  consentShow.value = false
  pending.value = true
  emit('started')
  captchaShow.value = true
}

function closeCaptcha() {
  captchaShow.value = false
  pending.value = false
}

async function onCaptchaVerified(token: string) {
  captchaShow.value = false
  const popup = prepareOAuthPopup('furzl_vds_oauth')
  try {
    const data = await startVdsLogin(token, resolveReturnTo())
    const launched = launchOAuthPopup({
      url: data.authorize_url,
      provider: 'vds',
      popup,
      onCallback: (fullPath) => {
        void router.push(fullPath)
      },
      onClosed: () => {
        pending.value = false
      },
    })
    if (!launched) {
      await openOAuthAuthorizeUrl(data.authorize_url, () => {
        pending.value = false
      })
    }
  } catch (e) {
    try {
      popup?.close()
    } catch {
      // ignore
    }
    pending.value = false
    const msg = e instanceof Error ? e.message : 'VDS 账户登录失败'
    emit('error', msg)
    if (props.toastOnError) {
      showToast(msg)
    }
  }
}
</script>

<template>
  <template v-if="configLoaded && oauthConfig.enabled && oauthConfig.vds_enabled">
    <button
      type="button"
      aria-label="兽频道 VDS账户登录"
      title="使用 兽频道 VDS账户登录"
      :disabled="pending"
      :class="[
        block ? 'w-full' : '',
        'inline-flex items-center justify-center gap-1.5 sm:gap-2.5 rounded-full border-2 border-primary/45 bg-white px-2.5 sm:px-6 py-1.5 sm:py-2.5 text-[12px] sm:text-sm font-bold text-ink shadow-[2px_3px_0_#D6E1DD] whitespace-nowrap transition hover:border-primary hover:bg-mint-soft/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed',
      ]"
      @click="handleClick"
    >
      <img
        src="https://www.vds.pub/vds-navigation/v1/assets/fursuit.png"
        alt=""
        class="h-5 w-5 sm:h-6 sm:w-6 shrink-0 object-contain rounded-sm brightness-0 opacity-85"
        aria-hidden="true"
      />
      <span class="sm:hidden">{{ pending ? '跳转中…' : (props.mobileLabel || '兽频道 VDS 登录') }}</span>
      <span class="hidden sm:inline">{{ pending ? '正在跳转…' : (props.label || '使用 兽频道 VDS账户登录') }}</span>
    </button>

    <Teleport to="body">
      <div v-if="consentShow" class="dialog-overlay" @click.self="closeConsent">
        <div class="glass-card !rounded-[20px] p-5 sm:p-6 w-full max-w-sm">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-display text-lg font-bold text-ink">注册前请阅读并同意</h2>
            <span class="sticker mint !text-[10.5px] !py-0.5 !px-2">协议确认</span>
          </div>
          <p class="mt-2 text-xs sm:text-sm text-sub leading-relaxed">
            使用 兽频道 VDS账户快捷注册前，请先阅读并同意本站的用户协议与隐私政策。
          </p>
          <div class="mt-4 space-y-2.5 rounded-xl border border-dashed border-[#C4D6D0] bg-cream/60 p-3.5 text-xs sm:text-sm text-ink">
            <label class="flex items-start gap-2.5 cursor-pointer">
              <input v-model="consentTerms" type="checkbox" class="mt-0.5 w-4 h-4 rounded border-[#C4D6D0] text-primary shrink-0" />
              <span>
                我已阅读并同意
                <RouterLink to="/legal/terms" target="_blank" class="text-primary-700 font-semibold underline">《用户协议》</RouterLink>
              </span>
            </label>
            <label class="flex items-start gap-2.5 cursor-pointer">
              <input v-model="consentPrivacy" type="checkbox" class="mt-0.5 w-4 h-4 rounded border-[#C4D6D0] text-primary shrink-0" />
              <span>
                我已阅读并同意
                <RouterLink to="/legal/privacy" target="_blank" class="text-primary-700 font-semibold underline">《隐私政策》</RouterLink>
              </span>
            </label>
          </div>
          <div class="mt-5 flex gap-2.5">
            <button type="button" class="btn-ghost flex-1 !py-2 text-sm" @click="closeConsent">取消</button>
            <button
              type="button"
              class="btn-primary flex-1 !py-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              :disabled="!consentTerms || !consentPrivacy"
              @click="confirmConsent"
            >
              同意并继续
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
  </template>
</template>
