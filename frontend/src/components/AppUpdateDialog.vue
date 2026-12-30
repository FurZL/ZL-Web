<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  applyStagedOtaNow,
  checkAppReleaseUpdate,
  downloadAndStageOta,
  getNativeOtaStatus,
  type VerifiedReleaseManifest,
  type WebBundleManifest,
} from '@/utils/appIntegrity'
import { formatFileSize } from '@/utils/imageCompress'
import { isNativeApp, openExternalUrl } from '@/utils/native'

const visible = ref(false)
const mandatory = ref(false)
const currentVersion = ref('')
const manifest = ref<VerifiedReleaseManifest | null>(null)

// 静默后台下载并验签完成的热更新状态
const otaReadyVisible = ref(false)
const otaApplying = ref(false)
const otaBundle = ref<WebBundleManifest | null>(null)
const otaSizeBytes = ref(0)

const DISMISS_KEY = 'zl_fur_dismissed_release_code'
const DISMISS_OTA_KEY = 'zl_fur_dismissed_ota_code'

async function runCheck() {
  if (!isNativeApp()) return
  const res = await checkAppReleaseUpdate()

  // 1. 优先处理原生 APK 强制/可选更新
  if (res.status === 'optional_update' || res.status === 'mandatory_update') {
    if (!res.manifest) return
    if (res.status === 'optional_update') {
      const dismissed = sessionStorage.getItem(DISMISS_KEY)
      if (dismissed === String(res.manifest.latest_version_code)) return
    }
    manifest.value = res.manifest
    currentVersion.value = res.currentVersionName || ''
    mandatory.value = res.status === 'mandatory_update'
    visible.value = true
    return
  }

  // 2. 原生 APK 已最新时，静默检查并后台下载校验 Hybrid PQC Web 热更新包
  if (
    res.status === 'up_to_date' &&
    res.manifest?.web_bundle &&
    res.rawManifestJson &&
    res.rawSignatureB64 &&
    typeof res.currentVersionCode === 'number'
  ) {
    const wb = res.manifest.web_bundle
    if (res.currentVersionCode < wb.min_native_version_code) return

    const otaStatus = await getNativeOtaStatus()
    if (!otaStatus) return
    if (wb.web_version_code <= otaStatus.activeWebVersionCode) return

    const stageRes = await downloadAndStageOta(res.rawManifestJson, res.rawSignatureB64)
    if (!stageRes || (stageRes.status !== 'staged' && stageRes.status !== 'already_staged')) return

    if (sessionStorage.getItem(DISMISS_OTA_KEY) === String(wb.web_version_code)) return
    otaBundle.value = wb
    otaSizeBytes.value = stageRes.sizeBytes || wb.size_bytes || 0
    otaReadyVisible.value = true
  }
}

function dismiss() {
  if (mandatory.value) return
  if (manifest.value) {
    sessionStorage.setItem(DISMISS_KEY, String(manifest.value.latest_version_code))
  }
  visible.value = false
}

function dismissOta() {
  if (otaBundle.value) {
    sessionStorage.setItem(DISMISS_OTA_KEY, String(otaBundle.value.web_version_code))
  }
  otaReadyVisible.value = false
}

async function applyOta() {
  if (otaApplying.value) return
  otaApplying.value = true
  try {
    const ok = await applyStagedOtaNow()
    if (!ok) {
      otaReadyVisible.value = false
    }
  } finally {
    otaApplying.value = false
  }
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
    <!-- 整包 APK 更新弹窗 -->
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
          {{ mandatory ? '需要升级啫喱小站' : '发现啫喱小站新版本' }}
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

    <!-- 热更新就绪轻提示卡片（后台已下载并通过 ML-DSA-65 + SHA3-512 校验） -->
    <div
      v-else-if="otaReadyVisible && otaBundle"
      class="fixed inset-x-3 bottom-24 z-50 flex justify-center pointer-events-none"
      role="status"
      aria-live="polite"
    >
      <div class="glass-card !rounded-[20px] w-full max-w-[340px] p-4 bg-white pointer-events-auto">
        <div class="flex items-center justify-between gap-2 mb-1.5">
          <span class="sticker mint !text-[11px] !py-0.5 !px-2.5">
            <span class="dot"></span>热更新已就绪 · ML-DSA-65
          </span>
          <span class="text-[11px] font-bold text-faint">
            {{ otaBundle.web_version }}<template v-if="otaSizeBytes"> · {{ formatFileSize(otaSizeBytes) }}</template>
          </span>
        </div>
        <p class="text-xs leading-relaxed text-sub whitespace-pre-line">
          {{ otaBundle.release_notes || '新版本前端资源已在后台校验完成，重启即可立即体验。' }}
        </p>
        <div class="mt-3 flex gap-2">
          <button type="button" class="btn-ghost flex-1 !py-1.5 text-xs" :disabled="otaApplying" @click="dismissOta">
            下次打开生效
          </button>
          <button type="button" class="btn-primary flex-1 !py-1.5 text-xs" :disabled="otaApplying" @click="applyOta">
            {{ otaApplying ? '切换中…' : '立即重启生效' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
