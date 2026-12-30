<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ImagePlaceholder from '@/components/ImagePlaceholder.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { getClubIntro } from '@/api/site'
import { useAuthStore } from '@/stores/auth'
import { request } from '@/api/client'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { useMotion } from '@/composables/useMotion'
import { readApiCache } from '@/utils/offlineCache'
import type { ClubIntro, MemberProfile } from '@/types'

useMotion()

const auth = useAuthStore()
const { siteName, siteSubtitle } = useSiteConfig()
const cachedMembers = readApiCache<{ items: MemberProfile[] }>('/profile/members')
const members = ref<MemberProfile[]>(cachedMembers?.data.items ?? [])
const maxVisible = ref(5)

function updateMaxVisible() {
  const w = window.innerWidth
  if (w >= 1024) maxVisible.value = 5
  else if (w >= 768) maxVisible.value = 4
  else if (w >= 640) maxVisible.value = 3
  else maxVisible.value = 2
}

const visibleMembers = computed(() => members.value.slice(0, maxVisible.value))

function memberProfileRoute(m: MemberProfile) {
  if (auth.isLoggedIn && (m.id === auth.user?.id || m.username === auth.user?.username)) {
    return { name: 'profile' }
  }
  return { name: 'user-profile', params: { username: m.username } }
}

const cachedAboutIntro = readApiCache<ClubIntro>('/club/intro')
const intro = ref<ClubIntro>(cachedAboutIntro?.data ?? { title: '关于我们', content: '' })
const loading = ref(!cachedAboutIntro?.data?.content)

async function loadAboutData(silent = false) {
  if (!silent && !intro.value.content) loading.value = true
  try {
    intro.value = await getClubIntro()
  } catch {
    // 用默认值
  } finally {
    loading.value = false
  }
  // 随机加载最多 5 位公开成员（后端已排除初始管理员）
  try {
    const data = await request<{ items: MemberProfile[] }>({ method: 'GET', url: '/profile/members' })
    members.value = data.items
  } catch {
    // 成员加载失败不阻断页面
  }
}

function onOnlineResumed() {
  void loadAboutData(true)
}

onMounted(() => {
  updateMaxVisible()
  window.addEventListener('resize', updateMaxVisible)
  window.addEventListener('furzl-online-resumed', onOnlineResumed)
  void loadAboutData()
})

onUnmounted(() => {
  window.removeEventListener('resize', updateMaxVisible)
  window.removeEventListener('furzl-online-resumed', onOnlineResumed)
})

const timeline = [
  { year: '2026.11', title: '项目成立', desc: '啫喱小站正式立项开发，搭建图库、个人空间、课表工具与活动系统。' },
  { year: '2026.12', title: '项目上线', desc: '网页端与啫喱小站客户端正式上线，持续完善教务助手与校园日常体验。' },
]
</script>

<template>
  <div class="max-w-6xl mx-auto px-4 py-12">
    <!-- 头部 -->
    <div class="text-center max-w-2xl mx-auto" data-reveal>
      <span class="sticker mint mb-3">社团档案</span>
      <h1 class="font-display text-3xl md:text-4xl font-bold text-ink">关于我们</h1>
      <p class="mt-4 text-sub leading-[1.85]">
        {{ siteName }}，{{ siteSubtitle }}。
      </p>
    </div>

    <!-- 社团故事 -->
    <div class="mt-10 glass-card p-7 md:p-11 grid md:grid-cols-2 gap-8 items-center" data-reveal>
      <div>
        <h2 class="font-display text-xl md:text-2xl font-bold text-ink">{{ intro.title || '我们的故事' }}</h2>
        <div v-if="loading" class="mt-4 space-y-2">
          <div class="h-4 bg-primary-100 rounded animate-pulse"></div>
          <div class="h-4 bg-primary-100 rounded animate-pulse w-3/4"></div>
        </div>
        <div v-else-if="intro.content" class="mt-4 text-sub leading-[1.85] whitespace-pre-wrap">{{ intro.content }}</div>
        <div v-else>
          <p class="mt-4 text-sub leading-[1.85]">
            从几位喜欢毛茸茸角色与创作的伙伴开始，我们在校园里慢慢聚集起了更多同好。
            一起看展、一起画画、一起记录生活的美好，也互相陪伴成为更好的自己。
          </p>
          <p class="mt-3 text-sub leading-[1.85]">
            我们希望这里是一个所有人都能被温柔对待的地方——不论你是谁，喜欢什么，这里都有你的位置。
          </p>
        </div>
      </div>
      <figure class="polaroid" style="--base-rot: 2deg; transform: rotate(var(--base-rot))" data-tilt data-tilt-max="7">
        <span class="tape" aria-hidden="true"></span>
        <div class="rounded-[10px] overflow-hidden reveal-img">
          <ImagePlaceholder title="社团大合照" aspect="4/3" />
        </div>
        <figcaption class="pt-2 px-1 font-hand text-xs text-sub">啫喱 · 日常留影</figcaption>
      </figure>
    </div>

    <!-- 成员展示 -->
    <div class="mt-12">
      <h2 class="font-display text-xl md:text-2xl font-bold text-ink mb-6" data-reveal>可爱的大家</h2>
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
        <div
          v-for="(m, idx) in visibleMembers"
          :key="m.id"
          class="glass-card p-5 text-center hover:-translate-y-1 transition-transform duration-200"
          data-reveal="pop"
          :style="{ '--i': idx }"
        >
          <div class="flex justify-center">
            <RouterLink
              :to="memberProfileRoute(m)"
              class="group inline-flex rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              :aria-label="`打开 ${m.display_name} 的主页`"
            >
              <span class="inline-flex rounded-full transition-transform duration-200 group-hover:scale-110 group-focus-visible:scale-110 motion-reduce:transition-none">
                <UserAvatar :name="m.display_name" :size="56" :src="m.avatar_url" />
              </span>
            </RouterLink>
          </div>
          <p class="mt-3 text-sm font-medium text-ink">{{ m.display_name }}</p>
          <p class="text-xs text-faint mt-0.5">{{ m.bio || '这位同学还没有写简介' }}</p>
        </div>
      </div>
    </div>

    <!-- 活动时间线 -->
    <div class="mt-12" data-reveal>
      <h2 class="font-display text-xl md:text-2xl font-bold text-ink mb-6">成长时间线</h2>
      <div class="relative pl-6 border-l-2 border-dashed border-[#C4D6D0] space-y-6">
        <div v-for="(t, idx) in timeline" :key="t.year" class="relative" data-reveal="left" :style="{ '--i': idx }">
          <span class="absolute -left-[31px] top-2 w-4 h-4 rounded-full bg-mint border-2 border-ink"></span>
          <div class="note-card">
            <div class="flex items-center gap-3">
              <span class="sticker honey !py-0.5 !px-2.5 !text-xs">{{ t.year }}</span>
              <h3 class="font-display font-bold text-ink">{{ t.title }}</h3>
            </div>
            <p class="mt-2.5 text-sm text-sub leading-[1.8]">{{ t.desc }}</p>
          </div>
        </div>
      </div>
    </div>

    <!-- 加入方式（仅未登录显示） -->
    <div v-if="!auth.isLoggedIn" class="mt-12 glass-card p-8 text-center max-w-2xl mx-auto" data-reveal>
      <h2 class="font-display text-xl font-bold text-ink">怎么加入我们？</h2>
      <p class="mt-3 text-sub text-sm leading-[1.85]">
        点击注册，填写基本信息并提交申请。管理员审批通过后即可登录，开始你的毛茸茸之旅～
      </p>
      <RouterLink to="/register" class="btn-primary mt-6">去注册</RouterLink>
    </div>
  </div>
</template>
