<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import { startVdsLogin } from '@/api/oauth'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import { useDialog } from '@/composables/useDialog'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { openOAuthAuthorizeUrl } from '@/utils/native'

const props = withDefaults(
  defineProps<{
    block?: boolean
    returnTo?: string
    toastOnError?: boolean
  }>(),
  {
    block: false,
    toastOnError: true,
  },
)

const emit = defineEmits<{
  error: [message: string]
  started: []
}>()

const route = useRoute()
const { oauthConfig, configLoaded } = useSiteConfig()
const { showToast } = useDialog()

const captchaShow = ref(false)
const pending = ref(false)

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
  try {
    const data = await startVdsLogin(token, resolveReturnTo())
    await openOAuthAuthorizeUrl(data.authorize_url, () => {
      pending.value = false
    })
  } catch (e) {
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
      aria-label="VDS 账户登录"
      title="使用 VDS 账户登录"
      :disabled="pending"
      :class="[
        block ? 'w-full' : '',
        'inline-flex items-center justify-center gap-1.5 sm:gap-2.5 rounded-full border-2 border-primary/45 bg-white px-2.5 sm:px-6 py-1.5 sm:py-2.5 text-[12px] sm:text-sm font-bold text-ink shadow-[2px_3px_0_#D6E1DD] whitespace-nowrap transition hover:border-primary hover:bg-mint-soft/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed',
      ]"
      @click="handleClick"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="h-4 w-4 sm:h-5 sm:w-5 shrink-0 text-primary-700"
        aria-hidden="true"
      >
        <path d="M12 3l7 3v5.5c0 4.6-3 8.5-7 9.5-4-1-7-4.9-7-9.5V6l7-3z" />
        <path d="M9.2 10.5L12 15l2.8-4.5" />
      </svg>
      <span class="sm:hidden">{{ pending ? '跳转中…' : 'VDS 登录' }}</span>
      <span class="hidden sm:inline">{{ pending ? '正在跳转…' : '使用 VDS 账户登录' }}</span>
    </button>

    <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
  </template>
</template>
