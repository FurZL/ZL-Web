<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { request } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { formatFileSize, prepareImageUpload } from '@/utils/imageCompress'
import type { UploadIntent } from '@/types'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{ close: []; uploaded: [] }>()

const auth = useAuthStore()
const mode = ref<'file' | 'url'>('file')
const file = ref<File | null>(null)
const filePreview = ref('')
const externalUrl = ref('')
const externalPreviewError = ref(false)
const uploadTitle = ref('')
const uploadTags = ref('')
const preserveLossless = ref(false)
const uploading = ref(false)
const uploadPhase = ref<'idle' | 'compressing' | 'uploading'>('idle')
const uploadError = ref('')
const uploaded = ref(false)

function revokePreview() {
  if (filePreview.value) {
    URL.revokeObjectURL(filePreview.value)
    filePreview.value = ''
  }
}

watch(() => props.show, (val) => {
  if (val) resetUpload()
  else revokePreview()
})

watch(externalUrl, () => {
  externalPreviewError.value = false
  uploadError.value = ''
})

onBeforeUnmount(revokePreview)

function resetUpload() {
  revokePreview()
  mode.value = 'file'
  file.value = null
  externalUrl.value = ''
  externalPreviewError.value = false
  uploadTitle.value = ''
  uploadTags.value = ''
  preserveLossless.value = false
  uploadPhase.value = 'idle'
  uploadError.value = ''
  uploaded.value = false
}

function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && parsed.hostname.includes('.')
  } catch {
    return false
  }
}

function switchMode(next: 'file' | 'url') {
  if (uploading.value) return
  mode.value = next
  uploadError.value = ''
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  if (!f) return
  if (!f.type.startsWith('image/')) {
    uploadError.value = '请选择图片文件'
    return
  }
  revokePreview()
  file.value = f
  uploadError.value = ''
  filePreview.value = URL.createObjectURL(f)
  if (!uploadTitle.value) uploadTitle.value = f.name.replace(/\.[^.]+$/, '')
}

async function putBlobToCos(url: string, blob: Blob, contentType: string, cacheControl: string): Promise<boolean> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    },
    body: blob,
  })
  return res.ok
}

async function doUpload() {
  const tags = uploadTags.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean)
  if (mode.value === 'url') {
    const cleaned = externalUrl.value.trim()
    if (!cleaned) {
      uploadError.value = '请输入外部图片 HTTPS 链接'
      return
    }
    if (!isValidHttpsUrl(cleaned)) {
      uploadError.value = '请输入有效的 HTTPS 图片链接（例如 https://example.com/photo.jpg）'
      return
    }
    uploading.value = true
    uploadPhase.value = 'uploading'
    uploadError.value = ''
    try {
      await request({
        method: 'POST',
        url: '/images/from-url',
        data: {
          url: cleaned,
          description: uploadTitle.value.trim() || null,
          tags,
        },
      })
      uploaded.value = true
      emit('uploaded')
      setTimeout(() => emit('close'), 1200)
    } catch (e) {
      uploadError.value = e instanceof Error ? e.message : '添加失败，请重试'
    } finally {
      uploading.value = false
      uploadPhase.value = 'idle'
    }
    return
  }

  if (!file.value) {
    uploadError.value = '请先选择图片'
    return
  }
  uploading.value = true
  uploadPhase.value = 'compressing'
  uploadError.value = ''
  try {
    const useLossless = auth.canUploadLossless && preserveLossless.value
    const prepared = await prepareImageUpload(file.value, {
      purpose: 'gallery',
      lossless: useLossless,
    })

    uploadPhase.value = 'uploading'
    const intent = await request<UploadIntent>({
      method: 'POST',
      url: '/images/upload-intent',
      data: {
        filename: prepared.mainFilename,
        mime_type: prepared.mainMime,
        size_bytes: prepared.mainBytes,
        purpose: 'gallery',
        lossless: useLossless,
        thumb_size_bytes: prepared.thumbBlob?.size,
        display_size_bytes: prepared.displayBlob?.size,
      },
    })

    const cacheControl = intent.cache_control || 'public, max-age=31536000, immutable'
    const mainOk = await putBlobToCos(intent.upload_url, prepared.mainBlob, prepared.mainMime, cacheControl)
    if (!mainOk) {
      throw new Error('对象存储上传失败，请稍后重试')
    }

    let derivativesReady = false
    if (
      prepared.clientProcessed &&
      prepared.thumbBlob &&
      prepared.displayBlob &&
      intent.thumb_upload_url &&
      intent.display_upload_url
    ) {
      try {
        const [thumbOk, displayOk] = await Promise.all([
          putBlobToCos(intent.thumb_upload_url, prepared.thumbBlob, 'image/webp', cacheControl),
          putBlobToCos(intent.display_upload_url, prepared.displayBlob, 'image/webp', cacheControl),
        ])
        derivativesReady = thumbOk && displayOk
      } catch {
        derivativesReady = false
      }
    }

    await request({
      method: 'POST',
      url: '/images/upload-complete',
      data: {
        bucket: intent.bucket,
        object_key: intent.object_key,
        purpose: 'gallery',
        original_name: prepared.mainFilename,
        description: uploadTitle.value || null,
        tags,
        lossless: useLossless,
        client_processed: derivativesReady,
        width: prepared.width,
        height: prepared.height,
      },
    })
    uploaded.value = true
    emit('uploaded')
    setTimeout(() => emit('close'), 1200)
  } catch (e) {
    uploadError.value = e instanceof Error ? e.message : '上传失败，请重试'
  } finally {
    uploading.value = false
    uploadPhase.value = 'idle'
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="show" class="dialog-overlay" @click.self="emit('close')">
      <div class="glass-card max-w-lg w-full p-8">
        <div class="flex items-center justify-between">
          <h2 class="font-display text-xl font-bold text-ink">上传图片</h2>
          <button
            class="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-ink bg-white text-sm font-bold text-ink shadow-[2px_2px_0_#D6E1DD] hover:bg-honey-soft transition"
            aria-label="关闭"
            @click="emit('close')"
          >✕</button>
        </div>

        <div v-if="!uploaded">
          <div class="mt-5 grid grid-cols-2 gap-2 rounded-2xl border-2 border-ink/15 bg-cream/70 p-1">
            <button
              type="button"
              class="rounded-xl py-2 text-xs sm:text-sm font-bold transition"
              :class="mode === 'file' ? 'bg-honey-soft text-ink border-2 border-ink shadow-[2px_2px_0_#D6E1DD]' : 'text-sub hover:text-ink border-2 border-transparent'"
              @click="switchMode('file')"
            >
              本地上传
            </button>
            <button
              type="button"
              class="rounded-xl py-2 text-xs sm:text-sm font-bold transition"
              :class="mode === 'url' ? 'bg-honey-soft text-ink border-2 border-ink shadow-[2px_2px_0_#D6E1DD]' : 'text-sub hover:text-ink border-2 border-transparent'"
              @click="switchMode('url')"
            >
              外部 URL
            </button>
          </div>

          <label
            v-if="mode === 'file'"
            class="mt-4 border-2 border-dashed rounded-[18px] bg-cream/65 p-8 text-center hover:border-ink hover:bg-honey-soft/50 transition cursor-pointer block"
            :class="file ? 'border-emerald-400' : 'border-[#C4D6D0]'"
          >
            <input type="file" accept="image/*" class="hidden" @change="onFileChange" />
            <template v-if="file">
              <img :src="filePreview" alt="预览" class="max-h-40 mx-auto rounded-lg object-contain" />
              <p class="mt-3 text-sm text-ink">{{ file.name }}</p>
              <p class="mt-1 text-xs text-faint">{{ formatFileSize(file.size) }}</p>
            </template>
            <template v-else>
              <div class="w-12 h-12 mx-auto rounded-full bg-primary-50 flex items-center justify-center text-2xl text-primary">＋</div>
              <p class="mt-3 text-sm text-sub">点击选择图片</p>
              <p class="mt-1 text-xs text-faint">支持 JPG / PNG / WebP / GIF / AVIF</p>
            </template>
          </label>

          <div v-if="mode === 'file' && auth.canUploadLossless" class="mt-3 rounded-2xl border-2 border-[#C4D6D0] bg-cream/65 px-3.5 py-2.5">
            <label class="flex items-start gap-2.5 cursor-pointer select-none">
              <input v-model="preserveLossless" type="checkbox" class="mt-0.5" :disabled="uploading" />
              <span class="flex-1 text-xs leading-relaxed">
                <span class="font-bold text-ink">保留无损原图</span>
                <span class="block text-faint mt-0.5">
                  {{
                    preserveLossless
                      ? '将直传原始文件供成员下载原图，并在本地生成小体积缩略图与展示图。'
                      : '默认在本地按原格式轻度压缩并生成缩略图/展示图，节省流量与存储空间。'
                  }}
                </span>
              </span>
            </label>
          </div>

          <div v-if="mode === 'url'" class="mt-4 space-y-3">
            <div>
              <label class="label">外部图片 HTTPS 链接</label>
              <input
                v-model="externalUrl"
                type="url"
                class="input"
                placeholder="https://example.com/photo.jpg"
              />
              <p class="mt-1 text-xs text-faint">直接引用外部 HTTPS 图片地址（不占用本站存储，请确保链接允许公开访问）</p>
            </div>
            <div
              v-if="isValidHttpsUrl(externalUrl)"
              class="rounded-[16px] border-2 border-dashed border-[#C4D6D0] bg-cream/65 p-3 text-center"
            >
              <img
                v-if="!externalPreviewError"
                :src="externalUrl.trim()"
                alt="外部图片预览"
                referrerpolicy="no-referrer"
                class="max-h-40 mx-auto rounded-lg object-contain"
                @error="externalPreviewError = true"
              />
              <p v-else class="py-3 text-xs text-blush">预览加载失败，请检查链接是否正确或目标站点是否禁止外链</p>
            </div>
          </div>

          <div class="mt-5 space-y-4">
            <div>
              <label class="label">描述</label>
              <input v-model="uploadTitle" class="input" placeholder="给这张照片写点描述" />
            </div>
            <div>
              <label class="label">标签</label>
              <input v-model="uploadTags" class="input" placeholder="用逗号分隔，例如：日常, 校园" />
            </div>
          </div>

          <div v-if="uploadError" class="mt-4 text-sm text-blush bg-blush/10 rounded-lg px-4 py-2.5">{{ uploadError }}</div>

          <div class="mt-6 flex gap-3">
            <button class="btn-ghost flex-1" :disabled="uploading" @click="emit('close')">取消</button>
            <button class="btn-primary flex-1" :disabled="uploading" @click="doUpload">
              {{
                uploading
                  ? mode === 'url'
                    ? '保存中…'
                    : uploadPhase === 'compressing'
                      ? '本地压缩中…'
                      : '上传中…'
                  : mode === 'url'
                    ? '确认添加'
                    : '确认上传'
              }}
            </button>
          </div>
        </div>

        <div v-else class="py-16 text-center">
          <div class="w-14 h-14 mx-auto rounded-full bg-primary-50 flex items-center justify-center text-2xl text-primary">✓</div>
          <p class="mt-4 text-ink font-medium">上传成功</p>
          <p class="mt-1 text-sm text-sub">照片已发布到展示区</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>
