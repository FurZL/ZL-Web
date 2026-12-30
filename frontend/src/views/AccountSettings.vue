<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import PasskeyManagerCard from '@/components/PasskeyManagerCard.vue'
import SliderCaptcha from '@/components/SliderCaptcha.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import {
  deleteMyThirdPartyBinding,
  getMyThirdPartyBindings,
  startQqBind,
  startVdsBind,
} from '@/api/oauth'
import { useDialog } from '@/composables/useDialog'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { useAuthStore } from '@/stores/auth'
import SchoolSessionCard from '@/components/SchoolSessionCard.vue'
import type { OauthProviderId, ThirdPartyBinding } from '@/types'
import { openOAuthAuthorizeUrl } from '@/utils/native'
import { launchOAuthPopup, prepareOAuthPopup } from '@/utils/oauthPopup'

const router = useRouter()
const auth = useAuthStore()
const { showToast, showConfirm } = useDialog()
const { oauthConfig, configLoaded } = useSiteConfig()

const showBindCaptcha = ref(false)
const bindingPending = ref<OauthProviderId | null>(null)
const activeBindProvider = ref<OauthProviderId | null>(null)
const thirdPartyBindings = ref<ThirdPartyBinding[]>([])
const thirdPartyLoading = ref(false)

const PROVIDER_LABELS: Record<OauthProviderId, string> = {
  qq: 'QQ',
  vds: '兽频道 VDS账户',
}

const BIND_STARTERS: Record<
  OauthProviderId,
  (token: string, returnTo?: string) => Promise<{ authorize_url: string }>
> = {
  qq: startQqBind,
  vds: startVdsBind,
}

const showQqBindingRow = computed(
  () =>
    (configLoaded.value && oauthConfig.value.enabled && oauthConfig.value.qq_enabled) ||
    thirdPartyBindings.value.some((b) => b.provider === 'qq'),
)
const showVdsBindingRow = computed(
  () =>
    (configLoaded.value && oauthConfig.value.enabled && oauthConfig.value.vds_enabled) ||
    thirdPartyBindings.value.some((b) => b.provider === 'vds'),
)

function hasBinding(provider: OauthProviderId): boolean {
  return thirdPartyBindings.value.some((b) => b.provider === provider)
}

async function loadThirdPartyBindings() {
  thirdPartyLoading.value = true
  try {
    const data = await getMyThirdPartyBindings()
    thirdPartyBindings.value = data.items
  } catch {
    thirdPartyBindings.value = []
  } finally {
    thirdPartyLoading.value = false
  }
}

function triggerBind(provider: OauthProviderId) {
  if (bindingPending.value) return
  activeBindProvider.value = provider
  bindingPending.value = provider
  showBindCaptcha.value = true
}

async function onBindCaptchaVerified(token: string) {
  showBindCaptcha.value = false
  const provider = activeBindProvider.value
  if (!provider) {
    bindingPending.value = null
    return
  }
  const popup = provider === 'vds' ? prepareOAuthPopup('furzl_vds_oauth') : null
  try {
    const data = await BIND_STARTERS[provider](token, '/account/settings')
    const launched =
      provider === 'vds' &&
      launchOAuthPopup({
        url: data.authorize_url,
        provider: 'vds',
        popup,
        onCallback: (fullPath) => {
          void router.push(fullPath)
        },
        onClosed: () => {
          bindingPending.value = null
          activeBindProvider.value = null
        },
      })
    if (!launched) {
      await openOAuthAuthorizeUrl(data.authorize_url, () => {
        bindingPending.value = null
        activeBindProvider.value = null
      })
    }
  } catch (e) {
    try {
      popup?.close()
    } catch {
      // ignore
    }
    showToast(e instanceof Error ? e.message : `绑定 ${PROVIDER_LABELS[provider]} 失败`)
    bindingPending.value = null
    activeBindProvider.value = null
  }
}

function closeBindCaptcha() {
  showBindCaptcha.value = false
  bindingPending.value = null
  activeBindProvider.value = null
}

async function unbindProvider(provider: OauthProviderId) {
  const label = PROVIDER_LABELS[provider]
  if (!(await showConfirm(`确定解绑 ${label} 登录吗？`))) return
  bindingPending.value = provider
  try {
    await deleteMyThirdPartyBinding(provider)
    await loadThirdPartyBindings()
    showToast(`${label} 已解绑`)
  } catch (e) {
    showToast(e instanceof Error ? e.message : '解绑失败')
  } finally {
    bindingPending.value = null
  }
}

onMounted(() => {
  void loadThirdPartyBindings()
})
</script>

<template>
  <div class="max-w-3xl mx-auto px-3.5 py-4 sm:px-4 sm:py-8">
    <!-- 顶部返回与快捷跳转 -->
    <div class="mb-3.5 sm:mb-5 flex flex-wrap items-center justify-between gap-2">
      <RouterLink to="/profile" class="link-sticker !text-xs !py-1 !px-3">
        ← 返回个人空间
      </RouterLink>
      <RouterLink to="/account/password" class="link-sticker !text-xs !py-1 !px-3">
        修改密码 →
      </RouterLink>
    </div>

    <!-- 页头卡片 -->
    <div class="glass-card !rounded-[18px] sm:!rounded-[24px] p-4 sm:p-6">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h1 class="font-display text-xl sm:text-3xl font-bold text-ink">账号设置</h1>
            <span class="sticker mint !text-[10.5px] !py-0.5 !px-2"><span class="dot"></span>账号安全</span>
          </div>
          <p class="mt-1 text-xs sm:text-sm text-sub">管理教务账号、第三方登录和通行密钥</p>
        </div>

        <div
          v-if="auth.user"
          class="flex items-center gap-2 rounded-full border-2 border-ink/20 bg-paper-deep/80 px-2.5 py-1"
        >
          <UserAvatar :name="auth.user.displayName" :size="26" :src="auth.user.avatar || null" />
          <div class="min-w-0">
            <p class="truncate text-xs font-bold text-ink leading-tight">{{ auth.user.displayName }}</p>
            <p class="truncate text-[10.5px] text-faint leading-tight">@{{ auth.user.username }}</p>
          </div>
        </div>
      </div>
    </div>

    <SchoolSessionCard v-if="auth.user" expanded />

    <!-- 账号绑定 -->
    <div class="mt-4 sm:mt-7 glass-card !rounded-[18px] sm:!rounded-[24px] p-4 sm:p-6 space-y-3 sm:space-y-4">
      <div>
        <div class="flex items-center gap-2">
          <h2 class="font-display text-lg sm:text-xl font-bold text-ink">账号绑定</h2>
          <span class="sticker honey !text-[10.5px] !py-0.5 !px-2"><span class="dot"></span>快捷登录</span>
        </div>
        <p class="mt-1 text-xs text-faint">绑定第三方登录后，可用它快速登录本账号</p>
      </div>

      <div v-if="thirdPartyLoading" class="py-4 text-center text-xs text-sub">
        正在读取绑定状态…
      </div>

      <div
        v-else-if="showQqBindingRow || showVdsBindingRow"
        class="divide-y divide-dashed divide-[#C4D6D0]"
      >
        <div
          v-if="showQqBindingRow"
          class="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
        >
          <div class="flex items-center gap-2.5 text-sm font-medium text-ink">
            <img
              src="/oauth/qq-symbol.png"
              alt=""
              width="16"
              height="16"
              class="h-4 w-4 shrink-0 object-contain"
            />
            <span>QQ 账号</span>
          </div>
          <span v-if="hasBinding('qq')" class="flex items-center gap-2">
            <span class="text-sm text-sub">已绑定 QQ</span>
            <button
              class="btn-ghost !px-3 !py-1.5 text-sm"
              :disabled="bindingPending !== null"
              @click="unbindProvider('qq')"
            >
              {{ bindingPending === 'qq' ? '解绑中…' : '解绑' }}
            </button>
          </span>
          <button
            v-else
            class="btn-primary !px-4 !py-2 text-sm inline-flex items-center gap-2"
            :disabled="bindingPending !== null"
            @click="triggerBind('qq')"
          >
            <img
              src="/oauth/qq-symbol.png"
              alt=""
              width="16"
              height="16"
              class="h-4 w-4 shrink-0 object-contain"
            />
            <span>{{ bindingPending === 'qq' ? '处理中…' : '绑定 QQ 登录' }}</span>
          </button>
        </div>

        <div
          v-if="showVdsBindingRow"
          class="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
        >
          <div class="flex items-center gap-2.5 text-sm font-medium text-ink">
            <img
              src="https://www.vds.pub/vds-navigation/v1/assets/fursuit.png"
              alt=""
              class="h-5 w-5 shrink-0 object-contain rounded-sm brightness-0 opacity-85"
              aria-hidden="true"
            />
            <span>兽频道 VDS账户</span>
          </div>
          <span v-if="hasBinding('vds')" class="flex items-center gap-2">
            <span class="text-sm text-sub">已绑定 兽频道 VDS账户</span>
            <button
              class="btn-ghost !px-3 !py-1.5 text-sm"
              :disabled="bindingPending !== null"
              @click="unbindProvider('vds')"
            >
              {{ bindingPending === 'vds' ? '解绑中…' : '解绑' }}
            </button>
          </span>
          <button
            v-else
            class="btn-primary !px-4 !py-2 text-sm inline-flex items-center gap-2"
            :disabled="bindingPending !== null"
            @click="triggerBind('vds')"
          >
            <img
              src="https://www.vds.pub/vds-navigation/v1/assets/fursuit.png"
              alt=""
              class="h-5 w-5 shrink-0 object-contain rounded-sm brightness-0 opacity-85"
              aria-hidden="true"
            />
            <span>{{ bindingPending === 'vds' ? '处理中…' : '绑定 兽频道 VDS账户' }}</span>
          </button>
        </div>
      </div>

      <div
        v-else
        class="rounded-xl border border-dashed border-[#C4D6D0] bg-paper-deep/60 px-4 py-4 text-center text-xs text-sub"
      >
        当前站点暂未开放第三方账号绑定
      </div>
    </div>

    <!-- 通行密钥（Passkeys） -->
    <PasskeyManagerCard />

    <SliderCaptcha
      :show="showBindCaptcha"
      @close="closeBindCaptcha"
      @verified="onBindCaptchaVerified"
    />
  </div>
</template>
