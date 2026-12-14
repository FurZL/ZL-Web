<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { checkAppReleaseUpdate, type VerifiedReleaseManifest } from '@/utils/appIntegrity'
import { isNativeApp, openExternalUrl } from '@/utils/native'

const visible = ref(false)
const mandatory = ref(false)
const currentVersion = ref('')
const manifest = ref<VerifiedReleaseManifest | null>(null)

const DISMISS_KEY = 'zl_fur_dismissed_release_code'

async function runCheck() {
  if (!isNativeApp()) return
  const res = await checkAppReleaseUpdate()
  if (res.status !== 'optional_update' && res.status !== 'mandatory_update') return
  if (!res.manifest) return

  if (res.status === 'optional_update') {
    const dismissed = sessionStorage.getItem(DISMISS_KEY)
    if (dismissed === String(res.manifest.latest_version_code)) return
  }

  manifest.value = res.manifest
  currentVersion.value = res.currentVersionName || ''
  mandatory.value = res.status === 'mandatory_update'
  visible.value = true
}

function dismiss() {
  if (mandatory.value) return
  if (manifest.value) {
    sessionStorage.setItem(DISMISS_KEY, String(manifest.value.latest_version_code))
  }
  visible.value = false
}

async function openDownload() {
  if (!manifest.value?.download_url) return
  await openExternalUrl(manifest.value.download_url)
}

onMounted(() => {
  void runCheck()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && manifest"
      class="dialog-overlay p-4"
      role="dialog"
      aria-modal="true"
      aria-label="发现新版本"
      @click.self="dismiss"
    >
      <div class="glass-card !rounded-[20px] w-full max-w-[320px] p-5 bg-white">
        <div class="flex items-center justify-between gap-2 mb-3">
          <span class="sticker mint !text-[11px] !py-0.5 !px-2.5">
            <span class="dot"></span>ML-DSA-65 已验签
          </span>
          <span class="text-[11px] font-bold text-faint">
            v{{ currentVersion }} → v{{ manifest.latest_version_name }}
          </span>
        </div>

        <h2 class="font-display text-lg font-bold text-ink">
          {{ mandatory ? '需要升级 ZL-FUR' : '发现 ZL-FUR 新版本' }}
        </h2>
        <p v-if="manifest.release_notes" class="mt-2 text-xs leading-relaxed text-sub whitespace-pre-line">
          {{ manifest.release_notes }}
        </p>

        <div class="mt-3 rounded-xl bg-cream border border-ink/15 px-3 py-2 text-[11px] text-faint break-all">
          <div class="font-bold text-sub mb-0.5">官方安装包 SHA-256</div>
          <code class="text-[10px]">{{ manifest.apk_sha256 }}</code>
        </div>

        <div class="mt-4 flex flex-col gap-2">
          <button type="button" class="btn-primary w-full !py-2 text-sm" @click="openDownload">
            前往官方渠道下载更新
          </button>
          <button
            v-if="!mandatory"
            type="button"
            class="btn-ghost w-full !py-1.5 text-xs"
            @click="dismiss"
          >
            稍后再说
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
