<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import UserAvatar from '@/components/UserAvatar.vue'
import ImagePlaceholder from '@/components/ImagePlaceholder.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import UploadPrivateDialog from '@/components/profile/UploadPrivateDialog.vue'
import EditProfileDialog from '@/components/profile/EditProfileDialog.vue'
import ProfileRenderer from '@/components/profile/ProfileRenderer.vue'
import ProfileMediaPickerDialog from '@/components/profile/ProfileMediaPickerDialog.vue'
import { getMyLayout, getProfilePage, getPublicUserSummary } from '@/api/profile'
import { request } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useDialog } from '@/composables/useDialog'
import type {
  ProfileBlock,
  ProfileImage,
  ProfileMedia,
  ProfileStats,
  ProfileTheme,
} from '@/types'
import { DEFAULT_THEME } from '@/components/profile/theme'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { showToast, showConfirm } = useDialog()

const isSelf = computed(() => !route.params.username)
const DATA_REFRESH_INTERVAL_MS = 60_000
const MEDIA_REFRESH_MARGIN_MS = 60_000

// ---------- 已发布的主页 ----------
const theme = ref<ProfileTheme>({ ...DEFAULT_THEME })
const blocks = ref<ProfileBlock[]>([])
const media = ref<Record<string, ProfileMedia>>({})
const stats = ref<ProfileStats>({ joined_days: 0, gallery_image_count: 0 })
const pageUser = ref<{ username: string; display_name: string; avatar_url: string | null; bio?: string | null } | null>(null)

const pageLoading = ref(false)
const pageError = ref('')
const neverPublished = ref(false)
const unpublishedHint = ref(false)
const ownPageIsPublic = ref(false)
const ownPageHasPublishedVersion = ref(false)

let mediaExpiresAt = 0
let dataLoadedAt = 0
let dataRefreshTimer: number | undefined
let dataRefreshInFlight = false

const backgroundUrl = computed(() => {
  const key = theme.value.background_key
  if (!key) return null
  const m = media.value[key]
  return m?.display_url ?? m?.thumb_url ?? null
})

function applyMediaExpiry(seconds: number) {
  mediaExpiresAt = seconds > 0 ? Date.now() + seconds * 1000 : 0
}

async function loadOwnPage() {
  const data = await getMyLayout()
  theme.value = { ...DEFAULT_THEME, ...data.theme }
  media.value = data.media ?? {}
  stats.value = data.stats ?? stats.value
  applyMediaExpiry(data.media_expires_in)
  ownPageIsPublic.value = data.is_public
  ownPageHasPublishedVersion.value = data.published_blocks !== null
  // 自己的页面看到的是已发布版本；没有发布过就给出编辑引导
  blocks.value = data.published_blocks ?? []
  neverPublished.value = data.published_blocks === null
  unpublishedHint.value =
    data.published_blocks !== null &&
    JSON.stringify(data.published_blocks) !== JSON.stringify(data.draft_blocks ?? [])
}

async function loadPublicPage(username: string) {
  const data = await getProfilePage(username)
  theme.value = { ...DEFAULT_THEME, ...data.theme }
  blocks.value = data.blocks ?? []
  media.value = data.media ?? {}
  stats.value = data.stats ?? stats.value
  pageUser.value = data.user
  applyMediaExpiry(data.media_expires_in)
}

async function loadPage() {
  pageLoading.value = true
  pageError.value = ''
  neverPublished.value = false
  unpublishedHint.value = false
  if (!isSelf.value) pageUser.value = null
  try {
    if (isSelf.value) {
      await loadOwnPage()
    } else {
      await loadPublicPage(String(route.params.username))
    }
    dataLoadedAt = Date.now()
  } catch (e) {
    const msg = e instanceof Error ? e.message : '加载失败'
    // 未发布 / 已隐藏：这不是错误页，而是「这个人还没有公开主页」，但仍应加载基础头像和昵称
    if (!isSelf.value && /未发布|不存在|还没有公开主页|not found|PROFILE_PAGE/i.test(msg)) {
      try {
        pageUser.value = await getPublicUserSummary(String(route.params.username))
        neverPublished.value = true
      } catch {
        pageError.value = '该用户不存在'
      }
    } else {
      pageError.value = msg
    }
  } finally {
    pageLoading.value = false
  }
}

/** 统计或签名素材过期时静默刷新，不重置当前展示的主页布局。 */
async function refreshRuntimeData() {
  if (pageLoading.value || dataRefreshInFlight) return
  dataRefreshInFlight = true
  try {
    const data = isSelf.value
      ? await getMyLayout()
      : await getProfilePage(String(route.params.username))
    stats.value = data.stats ?? stats.value
    media.value = data.media ?? media.value
    applyMediaExpiry(data.media_expires_in)
    dataLoadedAt = Date.now()
  } catch {
    // Keep the last successful values and retry on the next refresh interval.
  } finally {
    dataRefreshInFlight = false
  }
}

function onVisibility() {
  if (document.visibilityState !== 'visible') return
  if (pageLoading.value || dataRefreshInFlight) return
  const dataIsStale = Date.now() - dataLoadedAt >= DATA_REFRESH_INTERVAL_MS
  const mediaNeedsRefresh =
    mediaExpiresAt > 0 && Date.now() >= mediaExpiresAt - MEDIA_REFRESH_MARGIN_MS
  if (!dataIsStale && !mediaNeedsRefresh) return
  void refreshRuntimeData()
}

// ---------- 私有相册（仅自己） ----------
const photos = ref<ProfileImage[]>([])
const photosLoading = ref(false)
const photosError = ref('')

async function loadPhotos() {
  if (!isSelf.value) return
  photosLoading.value = true
  photosError.value = ''
  try {
    const data = await request<{ items: ProfileImage[] }>({ method: 'GET', url: '/profile/me/images' })
    photos.value = data.items
  } catch (e) {
    photosError.value = e instanceof Error ? e.message : '加载失败'
  } finally {
    photosLoading.value = false
  }
}

const showUpload = ref(false)
const showEdit = ref(false)
const showMediaPicker = ref(false)

const previewing = ref<ProfileImage | null>(null)
const previewUrl = ref('')
const previewLoading = ref(false)
let previewGen = 0

async function openPreview(img: ProfileImage) {
  const gen = ++previewGen
  previewing.value = img
  previewUrl.value = ''
  previewLoading.value = true
  try {
    const data = await request<{ url: string }>({ method: 'GET', url: `/profile/me/images/${img.id}/url` })
    if (gen !== previewGen || previewing.value?.id !== img.id) return
    previewUrl.value = data.url
  } catch (e) {
    if (gen !== previewGen) return
    showToast(e instanceof Error ? e.message : '打开失败')
    previewing.value = null
  } finally {
    if (gen === previewGen) previewLoading.value = false
  }
}

function closePreview() {
  ++previewGen
  previewing.value = null
  previewUrl.value = ''
  previewLoading.value = false
}

async function downloadCurrent() {
  if (!previewing.value) return
  try {
    let url = previewUrl.value
    if (!url) {
      const data = await request<{ url: string }>({ method: 'GET', url: `/profile/me/images/${previewing.value.id}/url` })
      url = data.url
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  } catch (e) {
    showToast(e instanceof Error ? e.message : '下载失败')
  }
}

async function deleteFromPreview() {
  if (!previewing.value) return
  const img = previewing.value
  if (!(await showConfirm(`确定删除「${img.title ?? '这张图片'}」吗？`))) return
  try {
    await request({ method: 'DELETE', url: `/profile/me/images/${img.id}` })
    closePreview()
    await refreshAll()
    showToast('图片已删除')
  } catch (e) {
    showToast(e instanceof Error ? e.message : '删除失败')
  }
}

const deletingId = ref<string | null>(null)
async function deletePhoto(img: ProfileImage) {
  if (!(await showConfirm(`确定删除「${img.title ?? '这张图片'}」吗？`))) return
  deletingId.value = img.id
  try {
    await request({ method: 'DELETE', url: `/profile/me/images/${img.id}` })
    await refreshAll()
    showToast('图片已删除')
  } catch (e) {
    showToast(e instanceof Error ? e.message : '删除失败')
  } finally {
    deletingId.value = null
  }
}

async function refreshAll() {
  await Promise.all([loadPage(), loadPhotos()])
}

// ---------- 展示信息 ----------
const displayName = computed(() => (isSelf.value ? auth.user?.displayName : pageUser.value?.display_name) ?? '')
const username = computed(() => (isSelf.value ? auth.user?.username : pageUser.value?.username) ?? '')
const bio = computed(() => (isSelf.value ? auth.user?.bio : pageUser.value?.bio) ?? '')
const avatarUrl = computed(() => (isSelf.value ? (auth.user?.avatar || null) : (pageUser.value?.avatar_url ?? null)))
const canShareOwnPage = computed(
  () => isSelf.value && ownPageIsPublic.value && ownPageHasPublishedVersion.value && !!username.value,
)

async function copyProfileLink() {
  if (!username.value) return
  const url = new URL(`/profile/${encodeURIComponent(username.value)}`, window.location.origin).toString()
  try {
    await navigator.clipboard.writeText(url)
    showToast('主页链接已复制')
  } catch {
    showToast('复制失败，请检查浏览器剪贴板权限')
  }
}

const hasPage = computed(() => blocks.value.length > 0)

function onOnlineResumed() {
  void refreshRuntimeData()
  if (isSelf.value) {
    void loadPhotos()
  }
}

onMounted(() => {
  void refreshAll()
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('furzl-online-resumed', onOnlineResumed)
  dataRefreshTimer = window.setInterval(onVisibility, DATA_REFRESH_INTERVAL_MS)
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('furzl-online-resumed', onOnlineResumed)
  if (dataRefreshTimer !== undefined) window.clearInterval(dataRefreshTimer)
})

watch(
  () => route.params.username,
  () => {
    void refreshAll()
  },
)
function goBack() {
  if (window.history.state?.back) {
    router.back()
  } else {
    void router.push('/about')
  }
}
</script>

<template>
  <div class="max-w-6xl mx-auto px-3.5 py-4 sm:px-4 sm:py-8">
    <div v-if="!isSelf" class="mb-3 sm:mb-4">
      <button type="button" class="link-sticker !px-3 !py-1 text-xs" @click="goBack">
        ← 返回
      </button>
    </div>
    <!-- 主页头部 -->
    <div class="glass-card !rounded-[18px] sm:!rounded-[24px] p-4 sm:p-7">
      <div class="flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-6">
        <div class="flex items-center gap-3.5 sm:gap-5 flex-1 min-w-0">
          <div class="rounded-full p-0.5 sm:p-1 bg-white border-2 border-ink shadow-[2px_3px_0_var(--shadow)] sm:shadow-[3px_4px_0_var(--shadow)] shrink-0">
            <UserAvatar class="sm:hidden" :name="displayName || '?'" :size="54" :src="avatarUrl" />
            <UserAvatar class="hidden sm:inline-flex" :name="displayName || '?'" :size="82" :src="avatarUrl" />
          </div>

          <div class="text-left flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-1.5 sm:gap-2.5">
              <h1 class="font-display text-lg sm:text-3xl font-bold text-ink truncate">{{ displayName || (pageLoading ? '加载中…' : '用户主页') }}</h1>
              <span v-if="username" class="text-[11px] sm:text-xs font-bold text-ink bg-honey-soft border border-ink/25 rounded-full px-2 py-0.5">@{{ username }}</span>
              <span v-if="unpublishedHint" class="text-[10.5px] sm:text-[11px] font-semibold text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-full px-2 py-0.5">有未发布的修改</span>
            </div>
            <p v-if="bio" class="mt-1 sm:mt-1.5 text-sub text-xs sm:text-sm max-w-md whitespace-pre-wrap line-clamp-2 sm:line-clamp-none">{{ bio }}</p>
          </div>
        </div>

        <div
          v-if="isSelf"
          class="pt-3 border-t border-dashed border-ink/15 grid grid-cols-3 gap-1.5 sm:pt-0 sm:border-0 sm:flex sm:flex-row sm:gap-2 shrink-0"
        >
          <button
            v-if="!pageLoading && canShareOwnPage"
            class="btn-ghost !px-2 !py-1.5 !text-xs sm:!px-4 sm:!py-2 sm:!text-sm whitespace-nowrap"
            @click="copyProfileLink"
          >
            复制链接
          </button>
          <button
            v-else-if="!pageLoading"
            class="btn-ghost !px-2 !py-1.5 !text-xs sm:!px-4 sm:!py-2 sm:!text-sm whitespace-nowrap"
            @click="router.push('/profile/me/edit')"
          >
            公开主页
          </button>
          <button class="btn-primary !px-2 !py-1.5 !text-xs sm:!px-5 sm:!py-2 sm:!text-sm whitespace-nowrap" @click="router.push('/profile/me/edit')">编辑主页</button>
          <button class="btn-ghost !px-2 !py-1.5 !text-xs sm:!px-5 sm:!py-2 sm:!text-sm whitespace-nowrap" @click="showEdit = true">编辑资料</button>
        </div>
      </div>
    </div>

    <!-- 主页内容 -->
    <div class="mt-3.5 sm:mt-6">
      <div v-if="pageLoading" class="glass-card !rounded-[18px] sm:!rounded-[24px] px-4 py-7 sm:p-12 text-center text-xs sm:text-sm text-sub">主页加载中…</div>

      <div v-else-if="pageError" class="glass-card !rounded-[18px] sm:!rounded-[24px] px-4 py-6 sm:p-10 text-center">
        <p class="text-[#B34A34] text-xs sm:text-sm font-medium">{{ pageError }}</p>
        <button class="btn-ghost mt-3 sm:mt-4 !px-4 !py-1.5 text-xs sm:text-sm" @click="refreshAll">重试</button>
      </div>

      <div v-else-if="hasPage">
        <ProfileRenderer
          :theme="theme"
          :blocks="blocks"
          :media="media"
          :stats="stats"
          :background-url="backgroundUrl"
        />
      </div>

      <!-- 空状态：自己 vs 他人 -->
      <div v-else-if="isSelf" class="glass-card !rounded-[18px] sm:!rounded-[24px] px-4 py-5 sm:p-10 text-center">
        <span class="sticker honey mb-2 sm:mb-3 !text-[11px] !py-0.5 !px-2.5"><span class="dot"></span>自由拼贴</span>
        <p class="mt-1 font-display text-base sm:text-lg text-ink font-bold">{{ neverPublished ? '还没有发布自己的主页' : '主页还是空的' }}</p>
        <p class="mt-1 text-xs sm:text-sm text-sub">把你喜欢的模块拼成自己的校园手账展示页</p>
        <button class="btn-primary mt-3.5 sm:mt-5 !px-4 !py-1.5 !text-xs sm:!px-5 sm:!py-2 sm:!text-sm" @click="router.push('/profile/me/edit')">开始定制</button>
      </div>

      <div v-else class="glass-card !rounded-[18px] sm:!rounded-[24px] px-4 py-6 sm:p-10 text-center">
        <div class="w-11 h-11 sm:w-14 sm:h-14 mx-auto rounded-full bg-honey-soft border-2 border-ink flex items-center justify-center text-xl sm:text-2xl shadow-[2px_3px_0_var(--shadow)]">🔒</div>
        <p class="mt-3 font-display text-base sm:text-lg text-ink font-bold">TA 还没有公开自己的主页</p>
        <p class="mt-1 text-xs sm:text-sm text-sub">私有相册仍然只有本人可见</p>
      </div>
    </div>

    <!-- 自己的视角：私有相册 -->
    <template v-if="isSelf">
      <div class="mt-5 sm:mt-9 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div>
          <h2 class="font-display text-base sm:text-xl font-bold text-ink">我的私有相册</h2>
          <p class="mt-0.5 text-[11px] sm:text-xs text-faint">勾选「允许出现在公开主页」的照片，才会被访客看到</p>
        </div>
        <div class="flex gap-1.5 sm:gap-2">
          <button class="btn-ghost !px-3 !py-1.5 !text-xs sm:!px-4 sm:!py-2 sm:!text-sm" @click="showMediaPicker = true">公开素材</button>
          <button class="btn-primary !px-3 !py-1.5 !text-xs sm:!px-4 sm:!py-2 sm:!text-sm" @click="showUpload = true">上传图片</button>
        </div>
      </div>

      <div v-if="photosLoading" class="mt-3 sm:mt-4 text-center text-xs sm:text-sm text-sub py-6 sm:py-10">加载中…</div>
      <div v-else-if="photosError" class="mt-3 sm:mt-4 glass-card !rounded-[18px] sm:!rounded-[24px] p-5 sm:p-8 text-center text-xs sm:text-sm text-blush">{{ photosError }}</div>
      <div v-else-if="!photos.length" class="mt-3 sm:mt-4 glass-card !rounded-[18px] sm:!rounded-[24px] px-4 py-5 sm:p-9 text-center">
        <div class="text-2xl sm:text-4xl">🔒</div>
        <p class="mt-2 sm:mt-3 text-sm sm:text-base text-ink font-medium">还没有私有图片</p>
        <p class="mt-0.5 sm:mt-1 text-xs sm:text-sm text-sub">上传的照片默认只有你自己能看到</p>
        <button class="btn-ghost mt-3.5 sm:mt-5 !px-4 !py-1.5 !text-xs sm:!px-5 sm:!py-2 sm:!text-sm" @click="showUpload = true">上传第一张图片</button>
      </div>

      <div v-else class="mt-3 sm:mt-4 grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4">
        <div v-for="p in photos" :key="p.id" class="glass-card !rounded-[16px] sm:!rounded-[20px] p-1.5 sm:p-2 group relative">
          <div class="rounded-xl overflow-hidden cursor-pointer" @click="openPreview(p)">
            <ImagePlaceholder :title="p.title ?? '图片'" :src="p.thumb_url" aspect="1/1" />
          </div>
          <div class="px-1.5 py-1.5 sm:px-2 sm:py-2">
            <div class="flex items-center gap-1.5 sm:gap-2">
              <p class="text-xs sm:text-sm text-ink truncate flex-1">{{ p.title ?? '未命名' }}</p>
              <button
                class="text-faint hover:text-blush shrink-0 transition disabled:opacity-50 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                title="删除"
                :disabled="deletingId === p.id"
                @click="deletePhoto(p)"
              >
                {{ deletingId === p.id ? '…' : '🗑' }}
              </button>
            </div>
            <div class="mt-1 sm:mt-1.5 flex items-center gap-1.5">
              <span class="text-[11px] sm:text-xs text-faint">{{ (p.created_at || '').slice(0, 10) }}</span>
              <span v-if="p.description && p.description !== p.title" class="text-[11px] sm:text-xs text-sub truncate">{{ p.description }}</span>
            </div>
          </div>
          <span v-if="p.processing_status === 'pending' || p.processing_status === 'processing'" class="absolute top-2.5 right-2.5 text-[10px] bg-ink/60 text-white rounded-full px-2 py-0.5">处理中</span>
        </div>
      </div>
    </template>

    <!-- 弹窗 -->
    <UploadPrivateDialog :show="showUpload" @close="showUpload = false" @uploaded="refreshAll" />
    <EditProfileDialog :show="showEdit" @close="showEdit = false" />
    <ProfileMediaPickerDialog :show="showMediaPicker" @close="showMediaPicker = false" @changed="refreshAll" />

    <!-- 预览 lightbox -->
    <ImageLightbox
      :open="!!previewing"
      :title="previewing?.title ?? ''"
      :image-url="previewUrl"
      :description="previewing?.description ?? null"
      :loading="previewLoading"
      @close="closePreview"
    >
      <template #meta>
        <p class="mt-4 text-xs text-faint">上传于 {{ (previewing?.created_at || '').slice(0, 10) }} · 仅自己可见</p>
      </template>
      <template #actions>
        <div class="flex gap-3">
          <button class="btn-ghost flex-1" @click="deleteFromPreview">删除</button>
          <button class="btn-primary flex-1" @click="downloadCurrent">下载原图</button>
        </div>
      </template>
    </ImageLightbox>
  </div>
</template>
