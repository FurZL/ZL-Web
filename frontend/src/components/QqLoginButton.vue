<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { startQqLogin } from '@/api/oauth'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import { useDialog } from '@/composables/useDialog'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { openOAuthAuthorizeUrl } from '@/utils/native'

const props = withDefaults(
  defineProps<{
    size?: 'large' | 'compact'
    block?: boolean
    returnTo?: string
    toastOnError?: boolean
  }>(),
  {
    size: 'large',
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

const isCompact = computed(() => !props.block && props.size === 'compact')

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
    const data = await startQqLogin(token, resolveReturnTo())
    await openOAuthAuthorizeUrl(data.authorize_url, () => {
      pending.value = false
    })
  } catch (e) {
    pending.value = false
    const msg = e instanceof Error ? e.message : 'QQ 登录失败'
    emit('error', msg)
    if (props.toastOnError) {
      showToast(msg)
    }
  }
}
</script>

<template>
  <template v-if="configLoaded && oauthConfig.enabled && oauthConfig.qq_enabled">
    <button
      type="button"
      aria-label="QQ登录"
      title="使用 QQ 账号登录"
      :disabled="pending"
      :class="
        isCompact
          ? 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#12B7F5]/25 bg-[#12B7F5]/[0.08] px-3 py-1.5 text-[13px] font-medium text-[#0b7fb3] transition hover:border-[#12B7F5]/45 hover:bg-[#12B7F5]/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#12B7F5]/40 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed'
          : [
              block ? 'w-full' : '',
              'inline-flex items-center justify-center gap-1.5 sm:gap-2.5 rounded-full border-2 border-[#12B7F5]/45 bg-white px-2.5 sm:px-6 py-1.5 sm:py-2.5 text-[12px] sm:text-sm font-bold text-ink shadow-[2px_3px_0_#D6E1DD] whitespace-nowrap transition hover:border-[#12B7F5] hover:bg-[#12B7F5]/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#12B7F5]/40 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed',
            ]
      "
      @click="handleClick"
    >
      <img
        src="/oauth/qq-symbol.png"
        alt=""
        :width="isCompact ? 16 : 20"
        :height="isCompact ? 16 : 20"
        :class="isCompact ? 'h-4 w-4 shrink-0 object-contain select-none' : 'h-4 w-4 sm:h-5 sm:w-5 shrink-0 object-contain select-none'"
      />
      <span v-if="isCompact">{{ pending ? '跳转中…' : 'QQ 登录' }}</span>
      <template v-else>
        <span class="sm:hidden">{{ pending ? '跳转中…' : 'QQ 登录' }}</span>
        <span class="hidden sm:inline">{{ pending ? '正在跳转…' : '使用 QQ 账号登录' }}</span>
      </template>
    </button>

    <SliderCaptcha :show="captchaShow" @close="closeCaptcha" @verified="onCaptchaVerified" />
  </template>
</template>
