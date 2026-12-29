<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { useDialog } from '@/composables/useDialog'
import { isAppMode } from '@/utils/native'
import { clearAllAppCaches, formatCacheSize, getTotalAppCacheBytes } from '@/utils/offlineCache'
import { scheduleOfflineWarmup } from '@/utils/offlineWarmup'
import { getAppointments } from '@/api/schedule'
import { getPublishedAnnouncements } from '@/api/site'
import UserAvatar from '@/components/UserAvatar.vue'
import type { AnnouncementRecord } from '@/types'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const appMode = isAppMode()
const { showConfirm, showToast } = useDialog()
const { siteName, siteSubtitle, registrationConfig } = useSiteConfig()

const accountOpen = ref(false)
const mobileOpen = ref(false)
const noticeOpen = ref(false)
const clearingCache = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const noticeTriggerRef = ref<HTMLElement | null>(null)
const noticePanelRef = ref<HTMLElement | null>(null)
const headerRef = ref<HTMLElement | null>(null)
const isScrolled = ref(false)
const mobileCloseRef = ref<HTMLElement | null>(null)
const accountMenuStyle = ref<Record<string, string>>({})
const noticeMenuStyle = ref<Record<string, string>>({})
let previousBodyOverflow = ''
let previousBodyPaddingRight = ''

interface PendingInvitation {
  id: string
  isGroup: boolean
  week: number | null
}

const pendingInvitations = ref<PendingInvitation[]>([])
const invitationCount = computed(() => pendingInvitations.value.length)
const announcements = ref<AnnouncementRecord[]>([])
const announcementSeenAt = ref<string | null>(null)
const unreadAnnouncements = computed(() => announcements.value.filter((item) => {
  const at = item.published_at || item.created_at
  if (!at) return false
  return !announcementSeenAt.value || at > announcementSeenAt.value
}))
const noticeTotal = computed(() => invitationCount.value + unreadAnnouncements.value.length)

function announcementSeenKey() {
  return `zl-announcements-seen-${auth.user?.id ?? 'guest'}`
}

function loadAnnouncementSeen() {
  try {
    announcementSeenAt.value = localStorage.getItem(announcementSeenKey())
  } catch {
    announcementSeenAt.value = null
  }
}

let noticeTimer: ReturnType<typeof setInterval>
async function refreshNotices() {
  const uid = auth.user?.id
  if (!uid || document.hidden) {
    if (!uid) { pendingInvitations.value = []; announcements.value = [] }
    return
  }
  try {
    const [appointmentList, latest] = await Promise.all([getAppointments(), getPublishedAnnouncements()])
    if (auth.user?.id !== uid) return
    pendingInvitations.value = appointmentList.items
      .filter((item) => (
        item.mode === 'fixed'
        && item.status === 'pending'
        && item.viewer_participant.role === 'invitee'
        && item.viewer_participant.status === 'invited'
      ))
      .map((item) => ({
        id: item.id,
        isGroup: Boolean(item.is_group),
        week: item.fixed?.week ?? null,
      }))
    announcements.value = latest.items.slice(0, 5)
  } catch {
    /* 下一次轮询重试，不打断导航 */
  }
}

function openPendingInvitation() {
  const first = pendingInvitations.value[0]
  if (!first) return
  closeNotices()
  void router.push({
    path: '/schedule',
    query: {
      focusInvitation: first.id,
      focusAt: String(Date.now()),
    },
  })
}

function markAnnouncementsSeen() {
  const latest = announcements.value
    .map((item) => item.published_at || item.created_at)
    .filter((value): value is string => Boolean(value))
    .sort()
  const newest = latest[latest.length - 1]
  if (!newest) return
  announcementSeenAt.value = newest
  try { localStorage.setItem(announcementSeenKey(), newest) } catch { /* ignore */ }
}

watch(() => auth.user?.id, () => {
  loadAnnouncementSeen()
  void refreshNotices()
})
const navLinks = computed(() => [
  { to: '/', label: '首页' },
  { to: '/about', label: '社团介绍' },
  { to: '/gallery', label: '图片展示' },
  { to: '/events', label: '活动' },
  ...(auth.isLoggedIn ? [{ to: '/schedule', label: '课表' }] : []),
])

const mobileAccountLinks = computed(() => {
  if (!auth.isLoggedIn) return []
  return [
    { to: '/profile', label: '个人空间' },
    { to: '/account/settings', label: '账号设置' },
    { to: '/account/password', label: '修改密码' },
    ...(auth.isAdmin ? [{ to: '/admin', label: '管理后台' }] : []),
  ]
})

let accountOutsideTimer: ReturnType<typeof setTimeout> | null = null
let noticeOutsideTimer: ReturnType<typeof setTimeout> | null = null

function clearAccountOutsideTimer() {
  if (accountOutsideTimer !== null) {
    clearTimeout(accountOutsideTimer)
    accountOutsideTimer = null
  }
}

function clearNoticeOutsideTimer() {
  if (noticeOutsideTimer !== null) {
    clearTimeout(noticeOutsideTimer)
    noticeOutsideTimer = null
  }
}

function toggleAccount() {
  closeNotices()
  accountOpen.value = !accountOpen.value
  clearAccountOutsideTimer()
  document.removeEventListener('click', onAccountClickOutside)
  if (accountOpen.value) {
    nextTick(updateAccountMenuPos)
    accountOutsideTimer = setTimeout(() => {
      accountOutsideTimer = null
      if (accountOpen.value) document.addEventListener('click', onAccountClickOutside)
    }, 0)
  }
}

function closeAccount() {
  accountOpen.value = false
  clearAccountOutsideTimer()
  document.removeEventListener('click', onAccountClickOutside)
}

function onAccountClickOutside(event: MouseEvent) {
  if (triggerRef.value && !triggerRef.value.contains(event.target as Node)) {
    closeAccount()
  }
}

function toggleNotices() {
  closeAccount()
  noticeOpen.value = !noticeOpen.value
  clearNoticeOutsideTimer()
  document.removeEventListener('click', onNoticeClickOutside)
  if (noticeOpen.value) {
    nextTick(updateNoticeMenuPos)
    markAnnouncementsSeen()
    noticeOutsideTimer = setTimeout(() => {
      noticeOutsideTimer = null
      if (noticeOpen.value) document.addEventListener('click', onNoticeClickOutside)
    }, 0)
  }
}

function closeNotices() {
  noticeOpen.value = false
  clearNoticeOutsideTimer()
  document.removeEventListener('click', onNoticeClickOutside)
}

function onNoticeClickOutside(event: MouseEvent) {
  const target = event.target as Node
  if (noticeTriggerRef.value?.contains(target)) return
  if (noticePanelRef.value?.contains(target)) return
  closeNotices()
}

function updateNoticeMenuPos() {
  const button = noticeTriggerRef.value
  if (!button) return
  const buttonRect = button.getBoundingClientRect()
  const headerBottom = headerRef.value?.getBoundingClientRect().bottom ?? buttonRect.bottom
  const vw = window.innerWidth
  const margin = 12
  const panelWidth = Math.min(320, vw - margin * 2)
  const desiredRight = Math.max(margin, vw - buttonRect.right - 12)
  const clampedRight = vw - desiredRight - panelWidth < margin ? margin : desiredRight
  noticeMenuStyle.value = {
    position: 'fixed',
    top: `${headerBottom + 8}px`,
    right: `${clampedRight}px`,
    width: `${panelWidth}px`,
    zIndex: '210',
  }
}

function updateAccountMenuPos() {
  const button = triggerRef.value
  if (!button) return
  const buttonRect = button.getBoundingClientRect()
  const headerBottom = headerRef.value?.getBoundingClientRect().bottom ?? buttonRect.bottom
  const vw = window.innerWidth
  const margin = 12
  const panelWidth = 192
  const desiredRight = Math.max(margin, vw - buttonRect.right - 12)
  const clampedRight = vw - desiredRight - panelWidth < margin ? margin : desiredRight
  accountMenuStyle.value = {
    position: 'fixed',
    top: `${headerBottom + 8}px`,
    right: `${clampedRight}px`,
    zIndex: '210',
  }
}

function openMobileMenu() {
  closeAccount()
  closeNotices()
  mobileOpen.value = true
}

function closeMobileMenu() {
  mobileOpen.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (mobileOpen.value) closeMobileMenu()
  if (accountOpen.value) closeAccount()
  if (noticeOpen.value) closeNotices()
}

function onScrollOrResize() {
  if (accountOpen.value) updateAccountMenuPos()
  if (noticeOpen.value) updateNoticeMenuPos()
  if (window.innerWidth >= 1024 && mobileOpen.value) closeMobileMenu()
}

function logoutAndRedirect() {
  void auth.logout().finally(() => {
    window.location.href = '/'
  })
}

async function handleClearCache() {
  if (clearingCache.value) return
  clearingCache.value = true
  try {
    const stats = await getTotalAppCacheBytes()
    const sizeText = formatCacheSize(stats.totalBytes)
    const confirmed = await showConfirm(
      `当前本机缓存约 ${sizeText}（含图片与离线数据），清除不会退出登录。确定清除吗？`,
    )
    if (!confirmed) return
    const freed = await clearAllAppCaches(auth.user?.id ?? null)
    closeMobileMenu()
    showToast(`已清除缓存（释放约 ${formatCacheSize(freed)}）`)
    if (navigator.onLine !== false) {
      scheduleOfflineWarmup(auth.user?.id ?? null, true)
    }
  } finally {
    clearingCache.value = false
  }
}

watch(mobileOpen, async (open) => {
  if (open) {
    previousBodyOverflow = document.body.style.overflow
    previousBodyPaddingRight = document.body.style.paddingRight
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
    if (scrollbarWidth > 0) {
      const currentPaddingRight = Number.parseFloat(getComputedStyle(document.body).paddingRight) || 0
      document.body.style.paddingRight = `${currentPaddingRight + scrollbarWidth}px`
    }
    document.body.style.overflow = 'hidden'
    await nextTick()
    mobileCloseRef.value?.focus()
  } else {
    document.body.style.overflow = previousBodyOverflow
    document.body.style.paddingRight = previousBodyPaddingRight
  }
})

watch(
  () => route.fullPath,
  () => {
    closeMobileMenu()
    closeAccount()
    closeNotices()
  },
)

function onWindowScroll() {
  isScrolled.value = window.scrollY > 24
}

onMounted(() => {
  loadAnnouncementSeen()
  void refreshNotices()
  onWindowScroll()
  noticeTimer = setInterval(refreshNotices, 60000)
  window.addEventListener('schedule-notices-changed', refreshNotices)
  window.addEventListener('furzl-online-resumed', refreshNotices)
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', onWindowScroll, { passive: true })
  window.addEventListener('scroll', onScrollOrResize, true)
  window.addEventListener('resize', onScrollOrResize)
})

onBeforeUnmount(() => {
  clearInterval(noticeTimer)
  clearAccountOutsideTimer()
  clearNoticeOutsideTimer()
  window.removeEventListener('schedule-notices-changed', refreshNotices)
  window.removeEventListener('furzl-online-resumed', refreshNotices)
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', onAccountClickOutside)
  document.removeEventListener('click', onNoticeClickOutside)
  window.removeEventListener('scroll', onWindowScroll)
  window.removeEventListener('scroll', onScrollOrResize, true)
  window.removeEventListener('resize', onScrollOrResize)
  document.body.style.overflow = previousBodyOverflow
  document.body.style.paddingRight = previousBodyPaddingRight
})
</script>

<template>
  <header ref="headerRef" class="topbar" :class="{ 'is-scrolled': isScrolled }">
    <nav class="max-w-6xl mx-auto px-4 h-[56px] sm:h-[62px] flex items-center gap-3 sm:gap-5" aria-label="站点导航">
      <RouterLink to="/" class="group flex items-center gap-2.5 shrink-0" @click="closeMobileMenu">
        <span class="w-9 h-9 rounded-xl bg-white border-2 border-[#C4D6D0] p-1 shadow-[2px_3px_0_#D6E1DD] -rotate-3 group-hover:rotate-6 group-hover:scale-105 transition-transform duration-300 flex items-center justify-center">
          <img
            src="/logo-m-96.png"
            :alt="siteName"
            width="32"
            height="32"
            class="w-full h-full object-contain"
          />
        </span>
        <span class="flex flex-col leading-tight min-w-0">
          <span class="font-display font-bold text-[16px] sm:text-[17px] text-ink tracking-wide truncate">{{ siteName }}</span>
          <span class="hidden sm:block text-[10px] text-sub whitespace-nowrap">{{ siteSubtitle }}</span>
        </span>
      </RouterLink>

      <div class="hidden lg:flex items-center gap-1 ml-1">
        <RouterLink
          v-for="link in navLinks"
          :key="link.to"
          :to="link.to"
          :class="link.to === '/schedule' && route.path === '/educlient' ? '!bg-honey !text-ink border-2 border-ink shadow-[2px_2px_0_var(--shadow)] !py-1' : ''"
          class="shrink-0 px-3.5 py-1.5 text-[13.5px] font-semibold rounded-full text-sub hover:bg-honey-soft hover:text-ink hover:-rotate-1 transition"
          active-class="!bg-honey !text-ink border-2 border-ink shadow-[2px_2px_0_#D6E1DD] !py-1"
        >
          {{ link.label }}
        </RouterLink>
      </div>

      <div class="ml-auto flex items-center gap-2">
        <button
          v-if="auth.isLoggedIn"
          ref="noticeTriggerRef"
          type="button"
          class="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-ink bg-white/90 text-ink shadow-[2px_3px_0_#D6E1DD] transition hover:-translate-y-0.5 hover:bg-honey-soft active:translate-y-0"
          :aria-expanded="noticeOpen"
          aria-haspopup="dialog"
          :aria-label="noticeTotal ? `消息通知，${noticeTotal} 条未读` : '消息通知'"
          @click.stop="toggleNotices"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" class="h-5 w-5" aria-hidden="true">
            <path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M10 21h4" stroke-linecap="round" />
          </svg>
          <span v-if="noticeTotal" class="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-orange-deep ring-2 ring-white" aria-hidden="true"></span>
        </button>

        <div class="hidden lg:flex items-center gap-2.5">
          <template v-if="!auth.isLoggedIn">
            <RouterLink
              to="/login"
              class="text-[13px] font-bold text-sub hover:text-ink px-3 py-1.5 rounded-full hover:bg-honey-soft transition"
            >
              登录
            </RouterLink>
            <RouterLink
              v-if="registrationConfig.registration_enabled"
              to="/register"
              class="btn-primary !px-4 !py-1.5 !text-[13px]"
            >
              注册
            </RouterLink>
          </template>

          <button
            v-else
            ref="triggerRef"
            class="flex items-center gap-2 rounded-full border-2 border-ink bg-white/90 pl-1.5 pr-3 py-1 shadow-[2px_3px_0_#D6E1DD] hover:-translate-y-0.5 transition"
            :aria-expanded="accountOpen"
            aria-haspopup="menu"
            aria-label="打开账号菜单"
            @click.stop="toggleAccount"
          >
            <UserAvatar :name="auth.user!.displayName" :size="28" :src="auth.user!.avatar || null" />
            <span class="hidden sm:block text-[12.5px] font-bold text-ink max-w-[8ch] truncate">{{ auth.user!.displayName }}</span>
            <span
              class="inline-block border-solid transition-transform duration-200 text-ink"
              :class="accountOpen ? 'rotate-180' : ''"
              style="width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;"
            ></span>
          </button>
        </div>

        <button
          type="button"
          class="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl border-2 border-ink bg-white text-ink shadow-[2px_3px_0_#263531] transition active:translate-x-[1px] active:translate-y-[2px]"
          :aria-expanded="mobileOpen"
          aria-controls="mobile-navigation"
          aria-label="打开导航菜单"
          @click="openMobileMenu"
        >
          <span class="flex w-4 flex-col gap-[4px]" aria-hidden="true">
            <span class="h-0.5 w-full rounded-full bg-current"></span>
            <span class="h-0.5 w-full rounded-full bg-current"></span>
            <span class="h-0.5 w-full rounded-full bg-current"></span>
          </span>
        </button>
      </div>
    </nav>
  </header>

  <!-- 桌面端账号菜单 -->
  <Teleport to="body">
    <transition name="menu">
      <div
        v-if="accountOpen"
        class="w-48 rounded-[18px] border-2 border-ink shadow-[5px_6px_0_rgba(214,225,221,0.92)] p-2"
        :style="{ ...accountMenuStyle, background: 'rgba(250, 251, 250, 0.78)', backdropFilter: 'blur(24px) saturate(1.3)', WebkitBackdropFilter: 'blur(24px) saturate(1.3)' }"
        role="menu"
        @click="closeAccount"
      >
        <RouterLink to="/profile" class="block px-3 py-2 text-[13px] font-bold rounded-full hover:bg-honey-soft text-sub hover:text-ink transition" role="menuitem">
          个人空间
        </RouterLink>
        <RouterLink to="/schedule" class="block px-3 py-2 text-[13px] font-bold rounded-full hover:bg-honey-soft text-sub hover:text-ink transition" role="menuitem">
          课表
        </RouterLink>
        <RouterLink to="/account/settings" class="block px-3 py-2 text-[13px] font-bold rounded-full hover:bg-honey-soft text-sub hover:text-ink transition" role="menuitem">
          账号设置
        </RouterLink>
        <RouterLink to="/account/password" class="block px-3 py-2 text-[13px] font-bold rounded-full hover:bg-honey-soft text-sub hover:text-ink transition" role="menuitem">
          修改密码
        </RouterLink>
        <RouterLink v-if="auth.isAdmin" to="/admin" class="block px-3 py-2 text-[13px] font-bold rounded-full hover:bg-honey-soft text-sub hover:text-ink transition" role="menuitem">
          管理后台
        </RouterLink>
        <div class="my-1.5 border-t border-dashed border-ink/15"></div>
        <button
          class="w-full text-left px-3 py-2 text-[13px] font-bold rounded-full hover:bg-red-50/90 text-sub hover:text-blush transition"
          role="menuitem"
          @click="logoutAndRedirect"
        >
          退出登录
        </button>
      </div>
    </transition>
  </Teleport>

  <!-- 消息通知面板 -->
  <Teleport to="body">
    <transition name="menu">
      <div
        v-if="noticeOpen"
        ref="noticePanelRef"
        class="w-[20rem] max-w-[calc(100vw-1.5rem)] rounded-[20px] border-2 border-ink shadow-[6px_7px_0_rgba(214,225,221,0.92)] p-3.5"
        :style="{ ...noticeMenuStyle, background: 'rgba(250, 251, 250, 0.82)', backdropFilter: 'blur(24px) saturate(1.3)', WebkitBackdropFilter: 'blur(24px) saturate(1.3)' }"
        role="dialog"
        aria-label="消息通知"
      >
        <div class="flex items-center justify-between px-1 pb-2 border-b border-dashed border-ink/15">
          <p class="font-display text-sm font-bold text-ink">消息通知</p>
          <span v-if="noticeTotal" class="rounded-full border border-ink bg-honey px-2.5 py-0.5 text-[10px] font-bold text-ink shadow-[1px_2px_0_#D6E1DD]">{{ noticeTotal }} 条未读</span>
        </div>

        <button
          v-if="invitationCount"
          type="button"
          class="mt-2.5 flex w-full items-start gap-2.5 rounded-[14px] border-2 border-ink bg-honey-soft/95 px-3 py-2.5 text-left text-sm text-ink shadow-[3px_3px_0_#D6E1DD] transition hover:-translate-y-0.5 hover:bg-honey/75"
          @click="openPendingInvitation"
        >
          <span class="mt-0.5 text-base" aria-hidden="true">🔔</span>
          <span class="min-w-0">
            <span class="block font-bold text-[13px]">课表里有 {{ invitationCount }} 条待处理邀请</span>
            <span class="mt-0.5 block text-[11px] text-sub">点击直接打开课表里的邀请卡片</span>
          </span>
        </button>

        <template v-if="announcements.length">
          <p class="mt-3 px-1 text-[11px] font-bold tracking-[0.12em] text-faint">最新公告</p>
          <RouterLink
            v-for="announcement in announcements.slice(0, 3)"
            :key="announcement.id"
            to="/events"
            class="mt-1.5 block rounded-[12px] border border-transparent px-3 py-2 transition hover:border-ink/20 hover:bg-honey-soft/85"
            @click="closeNotices"
          >
            <span class="block truncate text-xs font-bold text-ink">{{ announcement.title }}</span>
            <span class="mt-0.5 block text-[10px] text-faint">{{ (announcement.published_at || announcement.created_at || '').slice(0, 10) }}</span>
          </RouterLink>
        </template>

        <p v-if="!invitationCount && !announcements.length" class="px-3 py-5 text-center font-hand text-sm text-faint">暂时没有新消息</p>
      </div>
    </transition>
  </Teleport>

  <!-- 移动端 / 窄屏抽屉导航（纸感手账 + 毛玻璃） -->
  <Teleport to="body">
    <transition name="drawer">
      <div v-if="mobileOpen" class="drawer-root fixed inset-0 z-[250] lg:hidden">
        <div class="drawer-backdrop absolute inset-0 bg-ink/30 backdrop-blur-[4px]" @click="closeMobileMenu"></div>
        <aside
          id="mobile-navigation"
          class="drawer-panel absolute inset-y-0 right-0 flex flex-col border-l-2 border-ink"
          :class="appMode ? 'w-[min(74vw,17.5rem)]' : 'w-[min(86vw,21rem)]'"
          role="dialog"
          aria-modal="true"
          aria-label="移动导航菜单"
        >
          <div
            class="relative flex items-center justify-between border-b border-dashed border-ink/20"
            :class="appMode ? 'px-4 py-3' : 'px-5 py-4'"
          >
            <RouterLink
              to="/"
              class="group flex min-w-0 items-center"
              :class="appMode ? 'gap-2' : 'gap-2.5'"
              @click="closeMobileMenu"
            >
              <span
                class="flex shrink-0 items-center justify-center rounded-xl border-2 border-[#C4D6D0] bg-white p-1 -rotate-3 transition-transform duration-300 group-hover:rotate-6"
                :class="appMode ? 'h-8 w-8 shadow-[2px_2px_0_#D6E1DD]' : 'h-9 w-9 shadow-[2px_3px_0_#D6E1DD]'"
              >
                <img
                  src="/logo-m-96.png"
                  :alt="siteName"
                  :width="appMode ? 28 : 32"
                  :height="appMode ? 28 : 32"
                  class="h-full w-full object-contain"
                />
              </span>
              <span v-if="appMode" class="truncate font-display text-[15.5px] font-bold tracking-wide text-ink">{{ siteName }}</span>
              <span v-else class="flex min-w-0 flex-col leading-tight">
                <span class="truncate font-display text-[17px] font-bold tracking-wide text-ink">{{ siteName }}</span>
                <span class="truncate text-[10px] text-sub">{{ siteSubtitle }}</span>
              </span>
            </RouterLink>
            <button
              ref="mobileCloseRef"
              type="button"
              class="inline-flex shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-white/90 font-bold leading-none text-ink transition hover:-translate-y-0.5 hover:bg-honey-soft active:translate-y-0.5"
              :class="appMode ? 'h-8 w-8 text-base shadow-[2px_2px_0_#D6E1DD]' : 'h-9 w-9 text-lg shadow-[2px_3px_0_#D6E1DD]'"
              aria-label="关闭导航菜单"
              @click="closeMobileMenu"
            >
              ×
            </button>
          </div>

          <div
            class="drawer-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto"
            :class="appMode ? 'px-4 py-3.5' : 'px-5 py-5'"
          >
            <RouterLink
              v-if="auth.isLoggedIn"
              to="/profile"
              class="group relative block border-2 border-ink bg-white/85 transition hover:-translate-y-0.5 hover:bg-white"
              :class="appMode ? 'rounded-[16px] px-3 py-2.5 shadow-[3px_4px_0_#D6E1DD]' : 'rounded-[18px] p-3.5 shadow-[4px_5px_0_#D6E1DD]'"
              @click="closeMobileMenu"
            >
              <span
                class="pointer-events-none absolute rounded-full border border-ink bg-mint-soft font-bold leading-none text-ink rotate-2"
                :class="appMode ? '-top-2 right-3 px-1.5 py-0.5 text-[9.5px] shadow-[1px_1px_0_#D6E1DD]' : '-top-2.5 right-4 px-2 py-0.5 text-[10px] shadow-[1px_2px_0_#D6E1DD]'"
              >
                已登录
              </span>
              <div class="flex items-center" :class="appMode ? 'gap-2.5' : 'gap-3'">
                <div class="shrink-0 rounded-full border-2 border-ink p-0.5 bg-white">
                  <UserAvatar :name="auth.user!.displayName" :size="appMode ? 34 : 42" :src="auth.user!.avatar || null" />
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate font-display font-bold text-ink" :class="appMode ? 'text-[14px]' : 'text-[15px]'">{{ auth.user!.displayName }}</p>
                  <p class="truncate text-sub" :class="appMode ? 'text-[11px]' : 'text-xs'">@{{ auth.user!.username }}</p>
                </div>
                <span class="shrink-0 text-xs font-bold text-sub transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true">→</span>
              </div>
            </RouterLink>
            <div
              v-else
              class="relative border-2 border-ink bg-honey-soft/90"
              :class="appMode ? 'rounded-[16px] px-3.5 py-3 shadow-[3px_4px_0_#D6E1DD]' : 'rounded-[18px] px-4 py-3.5 shadow-[4px_5px_0_#D6E1DD]'"
            >
              <p class="font-display font-bold text-ink" :class="appMode ? 'text-[14px]' : 'text-[15px]'">欢迎来到{{ siteName }}</p>
              <p class="mt-0.5 text-sub line-clamp-2" :class="appMode ? 'text-[11px] leading-4' : 'text-xs leading-5'">{{ siteSubtitle }}</p>
            </div>

            <!-- App 端紧凑双列抽屉导航 -->
            <nav v-if="appMode" class="mt-3.5" aria-label="主导航">
              <div class="grid grid-cols-2 gap-1.5">
                <RouterLink
                  v-for="link in navLinks"
                  :key="link.to"
                  :to="link.to"
                  class="drawer-nav-link flex items-center justify-center gap-1.5 rounded-[14px] border-2 border-ink/15 bg-white/75 px-2.5 py-2 text-[13px] font-bold text-sub shadow-[2px_2px_0_rgba(214,225,221,0.75)] transition hover:border-ink/35 hover:bg-honey-soft/85 hover:text-ink"
                  active-class="drawer-nav-active !border-ink !bg-honey !text-ink !shadow-[2px_3px_0_#263531] -rotate-[0.6deg]"
                  @click="closeMobileMenu"
                >
                  <span class="drawer-nav-dot h-1.5 w-1.5 shrink-0 rounded-full border border-ink bg-mint opacity-0 transition-opacity" aria-hidden="true"></span>
                  <span class="truncate">{{ link.label }}</span>
                </RouterLink>
              </div>

              <template v-if="mobileAccountLinks.length || appMode">
                <div class="flex items-center gap-2 px-1 pt-3 pb-1.5">
                  <span class="text-[10.5px] font-bold tracking-[0.12em] text-faint">个人与账号</span>
                  <span class="h-px flex-1 border-t border-dashed border-ink/20"></span>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                  <RouterLink
                    v-for="link in mobileAccountLinks"
                    :key="link.to"
                    :to="link.to"
                    class="drawer-nav-link flex items-center justify-center gap-1.5 rounded-[14px] border-2 border-ink/15 bg-white/75 px-2.5 py-2 text-[13px] font-bold text-sub shadow-[2px_2px_0_rgba(214,225,221,0.75)] transition hover:border-ink/35 hover:bg-honey-soft/85 hover:text-ink"
                    active-class="drawer-nav-active !border-ink !bg-honey !text-ink !shadow-[2px_3px_0_#263531] -rotate-[0.6deg]"
                    @click="closeMobileMenu"
                  >
                    <span class="drawer-nav-dot h-1.5 w-1.5 shrink-0 rounded-full border border-ink bg-mint opacity-0 transition-opacity" aria-hidden="true"></span>
                    <span class="truncate">{{ link.label }}</span>
                  </RouterLink>
                  <button
                    type="button"
                    class="drawer-nav-link flex items-center justify-center gap-1.5 rounded-[14px] border-2 border-ink/15 bg-white/75 px-2.5 py-2 text-[13px] font-bold text-sub shadow-[2px_2px_0_rgba(214,225,221,0.75)] transition hover:border-ink/35 hover:bg-honey-soft/85 hover:text-ink disabled:opacity-50"
                    :disabled="clearingCache"
                    @click="handleClearCache"
                  >
                    <span class="truncate">{{ clearingCache ? '清理中…' : '清除缓存' }}</span>
                  </button>
                </div>
              </template>
            </nav>

            <!-- 网页端完整单列手账抽屉导航 -->
            <nav v-else class="mt-5 space-y-1.5" aria-label="主导航">
              <RouterLink
                v-for="link in navLinks"
                :key="link.to"
                :to="link.to"
                class="drawer-nav-link flex items-center justify-between rounded-full border-2 border-transparent px-4 py-2.5 text-[14px] font-bold text-sub transition hover:border-ink/20 hover:bg-honey-soft/85 hover:text-ink"
                active-class="drawer-nav-active !border-ink !bg-honey !text-ink shadow-[3px_3px_0_#263531] -rotate-[0.6deg]"
                @click="closeMobileMenu"
              >
                <span>{{ link.label }}</span>
                <span class="drawer-nav-dot h-2 w-2 rounded-full border border-ink bg-mint opacity-0 transition-opacity" aria-hidden="true"></span>
              </RouterLink>

              <template v-if="mobileAccountLinks.length">
                <div class="flex items-center gap-2 px-2 pt-3 pb-1">
                  <span class="text-[11px] font-bold tracking-[0.12em] text-faint">个人与账号</span>
                  <span class="h-px flex-1 border-t border-dashed border-ink/20"></span>
                </div>
                <RouterLink
                  v-for="link in mobileAccountLinks"
                  :key="link.to"
                  :to="link.to"
                  class="drawer-nav-link flex items-center justify-between rounded-full border-2 border-transparent px-4 py-2.5 text-[14px] font-bold text-sub transition hover:border-ink/20 hover:bg-honey-soft/85 hover:text-ink"
                  active-class="drawer-nav-active !border-ink !bg-honey !text-ink shadow-[3px_3px_0_#263531] -rotate-[0.6deg]"
                  @click="closeMobileMenu"
                >
                  <span>{{ link.label }}</span>
                  <span class="drawer-nav-dot h-2 w-2 rounded-full border border-ink bg-mint opacity-0 transition-opacity" aria-hidden="true"></span>
                </RouterLink>
              </template>
            </nav>

            <div
              v-if="!auth.isLoggedIn"
              :class="appMode ? 'mt-auto pt-4 grid grid-cols-2 gap-2' : 'mt-6 grid gap-2.5'"
            >
              <RouterLink
                to="/login"
                class="btn-primary w-full"
                :class="appMode ? '!px-3 !py-2 !text-[13px]' : ''"
                @click="closeMobileMenu"
              >
                登录
              </RouterLink>
              <RouterLink
                v-if="registrationConfig.registration_enabled"
                to="/register"
                class="btn-ghost w-full"
                :class="appMode ? '!px-3 !py-2 !text-[13px]' : ''"
                @click="closeMobileMenu"
              >
                注册
              </RouterLink>
            </div>

            <div v-else :class="appMode ? 'mt-auto pt-4' : 'mt-6'">
              <button
                type="button"
                class="w-full rounded-full border-2 border-ink/25 bg-white/80 px-4 text-center font-bold text-sub transition hover:-translate-y-0.5 hover:border-blush hover:bg-red-50/90 hover:text-blush"
                :class="appMode ? 'py-2 text-[13px] shadow-[2px_2px_0_#D6E1DD]' : 'py-2.5 text-[13.5px] shadow-[2px_3px_0_#D6E1DD]'"
                @click="logoutAndRedirect"
              >
                退出登录
              </button>
            </div>
          </div>

          <div
            class="relative flex items-center justify-between border-t border-dashed border-ink/20"
            :class="appMode ? 'px-4 py-2.5' : 'px-5 py-3.5'"
          >
            <span class="font-hand text-sub truncate" :class="appMode ? 'text-[12px]' : 'text-[13px]'">{{ siteName }} · 温暖、可爱、有社群感</span>
            <span class="inline-block h-2 w-2 shrink-0 rounded-full border border-ink bg-orange" aria-hidden="true"></span>
          </div>
        </aside>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.menu-enter-active,
.menu-leave-active {
  transition: opacity 0.15s ease;
}
.menu-enter-from,
.menu-leave-to {
  opacity: 0;
}

.drawer-panel {
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  background: rgba(250, 251, 250, 0.72);
  backdrop-filter: blur(24px) saturate(1.3);
  -webkit-backdrop-filter: blur(24px) saturate(1.3);
  box-shadow: -18px 0 44px rgba(38, 53, 49, 0.16);
}
.drawer-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(160deg, rgba(255, 255, 255, 0.56) 0%, rgba(239, 245, 242, 0.24) 55%, rgba(251, 240, 221, 0.16) 100%);
  pointer-events: none;
}
.drawer-scroll {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.drawer-scroll::-webkit-scrollbar {
  display: none;
}
.drawer-nav-dot {
  display: none;
}
.drawer-nav-active .drawer-nav-dot {
  display: inline-block;
  opacity: 1;
}

.drawer-enter-active,
.drawer-leave-active {
  transition: visibility 0.28s ease;
}
.drawer-enter-active .drawer-backdrop,
.drawer-leave-active .drawer-backdrop {
  transition: opacity 0.24s ease;
}
.drawer-enter-active .drawer-panel,
.drawer-leave-active .drawer-panel {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.drawer-enter-from .drawer-backdrop,
.drawer-leave-to .drawer-backdrop {
  opacity: 0;
}
.drawer-enter-from .drawer-panel,
.drawer-leave-to .drawer-panel {
  transform: translateX(100%);
}

@media (prefers-reduced-motion: reduce) {
  .drawer-enter-active,
  .drawer-leave-active,
  .drawer-enter-active .drawer-backdrop,
  .drawer-leave-active .drawer-backdrop,
  .drawer-enter-active .drawer-panel,
  .drawer-leave-active .drawer-panel {
    transition: none;
  }
}
</style>
