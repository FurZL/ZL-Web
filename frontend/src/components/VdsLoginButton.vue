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
      <span class="sm:hidden">{{ pending ? '跳转中…' : '兽频道 VDS 登录' }}</span>
      <span class="hidden sm:inline">{{ pending ? '正在跳转…' : '使用 兽频道 VDS账户登录' }}</span>
    </button>

    <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
  </template>
</template>
