<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { hapticTap, isAppMode } from '@/utils/native'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const appMode = isAppMode()

// 仅原生 App / PWA 显示底部 TabBar；管理后台、主页编辑器等沉浸式页面不显示
const hidden = computed(() => {
  if (!appMode) return true
  const p = route.path
  return p.startsWith('/admin') || p === '/profile/me/edit'
})

interface TabItem {
  key: string
  label: string
  to: string
  match: (path: string) => boolean
}

const tabs = computed<TabItem[]>(() => [
  {
    key: 'home',
    label: '首页',
    to: '/',
    match: (p) => p === '/',
  },
  {
    key: 'schedule',
    label: '课表',
    to: '/schedule',
    match: (p) => p.startsWith('/schedule') || p === '/educlient',
  },
  {
    key: 'events',
    label: '活动',
    to: '/events',
    match: (p) => p.startsWith('/events'),
  },
  {
    key: 'gallery',
    label: '图库',
    to: '/gallery',
    match: (p) => p.startsWith('/gallery'),
  },
  {
    key: 'me',
    label: auth.isLoggedIn ? '我的' : '登录',
    to: auth.isLoggedIn ? '/profile' : '/login',
    match: (p) =>
      p === '/profile' ||
      p.startsWith('/account') ||
      p === '/login' ||
      p.startsWith('/register') ||
      p === '/forgot-password',
  },
])

function isActive(tab: TabItem): boolean {
  return tab.match(route.path)
}

function go(tab: TabItem) {
  hapticTap('light')
  if (route.path === tab.to) {
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  void router.push(tab.to)
}
</script>

<template>
  <nav
    v-if="!hidden"
    class="app-tabbar lg:hidden fixed inset-x-0 bottom-0 z-40 border-t-2 border-ink"
    aria-label="底部主导航"
  >
    <div class="mx-auto grid max-w-lg grid-cols-5 gap-1 px-2 pt-1.5 pb-1.5">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="app-tab-btn flex flex-col items-center justify-center gap-0.5 rounded-[14px] border-2 py-1.5 transition"
        :class="
          isActive(tab)
            ? 'border-ink bg-honey text-ink shadow-[2px_2px_0_#263531] -translate-y-0.5'
            : 'border-transparent text-sub active:scale-95'
        "
        :aria-current="isActive(tab) ? 'page' : undefined"
        @click="go(tab)"
      >
        <!-- 首页：小房子 -->
        <svg v-if="tab.key === 'home'" class="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5.5 9.5V20a1 1 0 0 0 1 1h4v-6h3v6h4a1 1 0 0 0 1-1V9.5" />
        </svg>

        <!-- 课表：日历网格 -->
        <svg v-else-if="tab.key === 'schedule'" class="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4.5" width="18" height="16.5" rx="3" />
          <path d="M8 2.5v4M16 2.5v4M3 10h18M9 14.5h2M13 14.5h2M9 18h2" />
        </svg>

        <!-- 活动：星光/旗帜 -->
        <svg v-else-if="tab.key === 'events'" class="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5 3v18" />
          <path d="M5 4.5h11.5l-2 4.5 2 4.5H5" />
        </svg>

        <!-- 图库：拍立得画框 -->
        <svg v-else-if="tab.key === 'gallery'" class="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <circle cx="9" cy="9.5" r="1.5" />
          <path d="m21 15.5-5-4.5-6 6-2.5-2.5L3 18.5" />
        </svg>

        <!-- 我的：成员头像 -->
        <svg v-else class="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="8.5" r="3.5" />
          <path d="M5 20a7 7 0 0 1 14 0" />
        </svg>

        <span class="text-[10.5px] font-bold leading-none tracking-wide">{{ tab.label }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.app-tabbar {
  background: rgba(250, 251, 250, 0.84);
  backdrop-filter: blur(24px) saturate(1.3);
  -webkit-backdrop-filter: blur(24px) saturate(1.3);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  box-shadow: 0 -8px 24px rgba(38, 53, 49, 0.08);
}
.app-tabbar::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.52) 0%, rgba(239, 245, 242, 0.22) 100%);
  pointer-events: none;
  z-index: -1;
}
</style>
