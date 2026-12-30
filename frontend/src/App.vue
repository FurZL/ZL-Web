<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import AppFooter from '@/components/AppFooter.vue'
import AppHeader from '@/components/AppHeader.vue'
import AppTabBar from '@/components/AppTabBar.vue'
import AppDialog from '@/components/AppDialog.vue'
import AppUpdateDialog from '@/components/AppUpdateDialog.vue'
import PixelSnow from '@/components/PixelSnow.vue'
import { App as CapApp } from '@capacitor/app'
import { bootstrapAuth, resumeOnlineSession } from '@/api/bootstrap'
import { attachContentBounce } from '@/composables/useContentBounce'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { useGradeSync } from '@/stores/gradeSync'
import { useAuthStore } from '@/stores/auth'
import { attachSchoolSession } from '@/utils/schoolSession'
import { confirmOtaReady } from '@/utils/appIntegrity'
import { ROOT_TAB_PATHS, initIosZoomGuards, initNativeShell, isAppMode, isNativeApp } from '@/utils/native'
import { setBrowserOnlineFlag, useOfflineState } from '@/utils/offlineCache'

const route = useRoute()
const router = useRouter()
const gradeSync = useGradeSync()
const auth = useAuthStore()
const detachSession = attachSchoolSession(() => auth.user?.id)
const detachGrades = import.meta.env.VITE_PLANNER_READ_ONLY === 'true' ? () => {} : gradeSync.attach()
const nativeApp = isNativeApp()
const appMode = isAppMode()
const { snowConfig } = useSiteConfig()
const { isEffectivelyOffline } = useOfflineState()
const retryingOnline = ref(false)
const showGlobalOfflineStrip = computed(() => isEffectivelyOffline.value && route.path !== '/schedule')
const showTabBarSpace = computed(() => appMode && !route.path.startsWith('/admin') && route.path !== '/profile/me/edit')
const isFixedViewportPage = computed(() => appMode && (route.path === '/login' || route.path === '/register'))

async function handleManualReconnect() {
  if (retryingOnline.value) return
  retryingOnline.value = true
  try {
    setBrowserOnlineFlag(typeof navigator === 'undefined' ? true : navigator.onLine)
    await resumeOnlineSession()
  } finally {
    retryingOnline.value = false
  }
}

function onBrowserOnline() {
  setBrowserOnlineFlag(true)
  void resumeOnlineSession()
}

function onBrowserOffline() {
  setBrowserOnlineFlag(false)
}

const wipeCovering = ref(false)
const showToTop = ref(false)
const toTopBottom = ref(22)
const pawWalkTransform = ref('translateY(0px) rotate(-10deg)')
const pawCursorRef = ref<HTMLElement | null>(null)
const mainRef = ref<HTMLElement | null>(null)
const pawCursorVisible = ref(false)
const pawCursorGrow = ref(false)
const pawCursorPressed = ref(false)
let wipeTimer: ReturnType<typeof setTimeout> | null = null
let scrollAnimId: number | null = null
let cursorCleanup: (() => void) | null = null
let nativeCleanup: (() => void) | null = null
let iosZoomCleanup: (() => void) | null = null
let bounceCleanup: (() => void) | null = null
let appStateCleanup: (() => void) | null = null

function updateToTopVisibility() {
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight
  const progress = maxScroll > 0 ? Math.max(0, Math.min(1, window.scrollY / maxScroll)) : 0
  showToTop.value = maxScroll > 0 && progress >= 0.3
  pawWalkTransform.value = `translateY(${(progress * 54).toFixed(1)}px) rotate(${(progress * 20 - 10).toFixed(1)}deg)`
  const isMobileViewport = appMode && window.innerWidth < 1024 && showTabBarSpace.value
  const baseBottom = isMobileViewport ? 84 : 22
  const footer = document.querySelector('footer')
  if (footer) {
    const rect = footer.getBoundingClientRect()
    const visibleFooter = Math.max(0, window.innerHeight - rect.top)
    toTopBottom.value = baseBottom + visibleFooter
  } else {
    toTopBottom.value = baseBottom
  }
}

function cancelSmoothScroll() {
  if (scrollAnimId !== null) {
    cancelAnimationFrame(scrollAnimId)
    scrollAnimId = null
  }
}

function scrollSlowlyToTop() {
  cancelSmoothScroll()
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduce) {
    window.scrollTo(0, 0)
    return
  }
  const startY = window.scrollY
  if (startY <= 0) return
  const duration = Math.min(1100, Math.max(650, startY * 0.45))
  const startTime = performance.now()
  const step = (now: number) => {
    const progress = Math.min(1, (now - startTime) / duration)
    const eased = 1 - Math.pow(1 - progress, 3)
    window.scrollTo({ top: Math.round(startY * (1 - eased)), behavior: 'instant' })
    if (progress < 1) {
      scrollAnimId = requestAnimationFrame(step)
    } else {
      scrollAnimId = null
    }
  }
  scrollAnimId = requestAnimationFrame(step)
}

const removeBeforeEach = router.beforeEach((to, from, next) => {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const inAdminTabs = to.path.startsWith('/admin') && from.path.startsWith('/admin')
  const isMobileTabSwitch = appMode && window.innerWidth < 1024 && ROOT_TAB_PATHS.has(to.path) && ROOT_TAB_PATHS.has(from.path)
  if (reduce || nativeApp || isMobileTabSwitch || !from.name || to.path === from.path || inAdminTabs) {
    next()
    return
  }
  if (wipeTimer) clearTimeout(wipeTimer)
  wipeCovering.value = true
  wipeTimer = setTimeout(() => {
    next()
  }, 240)
})

const removeAfterEach = router.afterEach(() => {
  window.setTimeout(updateToTopVisibility, 60)
  if (!wipeCovering.value) return
  if (wipeTimer) clearTimeout(wipeTimer)
  wipeTimer = setTimeout(() => {
    wipeCovering.value = false
  }, 80)
})

onBeforeUnmount(() => {
  detachGrades()
  detachSession()
  removeBeforeEach()
  removeAfterEach()
  window.removeEventListener('scroll', updateToTopVisibility)
  window.removeEventListener('resize', updateToTopVisibility)
  window.removeEventListener('wheel', cancelSmoothScroll)
  window.removeEventListener('touchstart', cancelSmoothScroll)
  window.removeEventListener('online', onBrowserOnline)
  window.removeEventListener('offline', onBrowserOffline)
  cancelSmoothScroll()
  cursorCleanup?.()
  nativeCleanup?.()
  iosZoomCleanup?.()
  bounceCleanup?.()
  appStateCleanup?.()
  if (wipeTimer) clearTimeout(wipeTimer)
})

onMounted(() => {
  if (nativeApp) {
    // 通知原生 OtaUpdateManager 首屏 Vue 已健康挂载，解除 8 秒防白屏自动回滚看门狗
    void confirmOtaReady()
  }
  nativeCleanup = initNativeShell(router)
  iosZoomCleanup = initIosZoomGuards()
  if (appMode) {
    bounceCleanup = attachContentBounce(mainRef)
  }
  void bootstrapAuth()
  updateToTopVisibility()
  window.addEventListener('scroll', updateToTopVisibility, { passive: true })
  window.addEventListener('resize', updateToTopVisibility, { passive: true })
  window.addEventListener('wheel', cancelSmoothScroll, { passive: true })
  window.addEventListener('touchstart', cancelSmoothScroll, { passive: true })
  window.addEventListener('online', onBrowserOnline)
  window.addEventListener('offline', onBrowserOffline)
  if (nativeApp) {
    const handlePromise = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive && navigator.onLine !== false) {
        setBrowserOnlineFlag(true)
        void resumeOnlineSession()
      }
    })
    appStateCleanup = () => {
      void handlePromise.then((h) => h.remove()).catch(() => {})
    }
  }

  // 全局零延迟爪印光标（仅非原生 App 的桌面精细指针启用）
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (!nativeApp && finePointer.matches && !reduceMotion.matches) {
    const NATIVE_CURSOR_SELECTOR =
      'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"], iframe, canvas, [draggable="true"]'
    let x = -100, y = -100, prevX = -100
    let rot = -12, targetRot = -12
    let raf: number | null = null
    let useNativeCursor = false
    const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
    const lerp = (a: number, b: number, n: number) => a + (b - a) * n

    const applyTransform = () => {
      if (pawCursorRef.value) {
        pawCursorRef.value.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%) rotate(${rot.toFixed(1)}deg)`
      }
    }
    const tickRot = () => {
      rot = lerp(rot, targetRot, 0.22)
      targetRot = lerp(targetRot, -12, 0.14)
      applyTransform()
      if (Math.abs(rot - -12) > 0.25 || Math.abs(targetRot - -12) > 0.25) {
        raf = requestAnimationFrame(tickRot)
      } else {
        rot = -12
        targetRot = -12
        applyTransform()
        raf = null
      }
    }
    const syncCursorVisibility = (showPaw: boolean) => {
      pawCursorVisible.value = showPaw
      document.documentElement.classList.toggle('has-paw-cursor', showPaw)
    }
    const updateTargetState = (target: HTMLElement | null) => {
      useNativeCursor = !!target?.closest(NATIVE_CURSOR_SELECTOR)
      if (useNativeCursor) {
        pawCursorGrow.value = false
        syncCursorVisibility(false)
      } else {
        pawCursorGrow.value = !!target?.closest('a,button,[data-tilt],.polaroid,.note-card')
      }
    }
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      const dx = prevX === -100 ? 0 : e.clientX - prevX
      prevX = e.clientX
      x = e.clientX
      y = e.clientY
      targetRot = clamp(dx * 1.1, -24, 24) - 12
      updateTargetState(e.target as HTMLElement | null)
      if (!useNativeCursor) {
        syncCursorVisibility(true)
        applyTransform()
        if (!raf) raf = requestAnimationFrame(tickRot)
      }
    }
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      updateTargetState(e.target as HTMLElement | null)
    }
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') pawCursorPressed.value = true
    }
    const onPointerUp = () => {
      pawCursorPressed.value = false
    }
    const hidePaw = () => {
      pawCursorPressed.value = false
      prevX = -100
      syncCursorVisibility(false)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerover', onPointerOver)
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    document.addEventListener('pointerleave', hidePaw)
    window.addEventListener('blur', hidePaw)
    cursorCleanup = () => {
      if (raf) cancelAnimationFrame(raf)
      document.documentElement.classList.remove('has-paw-cursor')
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerover', onPointerOver)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointerleave', hidePaw)
      window.removeEventListener('blur', hidePaw)
    }
  }
  const initialWipe = document.getElementById('initial-wipe')
  if (initialWipe) {
    window.setTimeout(() => {
      initialWipe.classList.remove('is-covering')
      window.setTimeout(() => initialWipe.remove(), 460)
    }, 120)
  }
})
</script>

<template>
  <div class="min-h-screen flex flex-col bg-canvas text-ink">
    <div class="page-wipe" :class="{ 'is-covering': wipeCovering }" aria-hidden="true">
      <svg class="wipe-paw" viewBox="0 0 100 100">
        <g fill="#C9853D">
          <ellipse cx="50" cy="63" rx="21" ry="17" />
          <ellipse cx="25" cy="38" rx="8.5" ry="11.5" transform="rotate(-18 25 38)" />
          <ellipse cx="75" cy="38" rx="8.5" ry="11.5" transform="rotate(18 75 38)" />
          <ellipse cx="38" cy="21" rx="7.5" ry="10.5" transform="rotate(-8 38 21)" />
          <ellipse cx="62" cy="21" rx="7.5" ry="10.5" transform="rotate(8 62 21)" />
        </g>
      </svg>
    </div>
    <AppHeader />
    <transition name="offline-strip">
      <div
        v-if="showGlobalOfflineStrip"
        class="border-b border-dashed border-ink/25 bg-honey-soft/95 px-3 py-1.5 text-center text-[11.5px] font-medium text-ink"
        role="status"
        aria-live="polite"
      >
        <span>当前离线 · 已无缝使用本机缓存，联网后自动同步</span>
        <button
          type="button"
          class="ml-2 inline-flex items-center rounded-full border border-ink/40 bg-white/85 px-2 py-0.5 text-[11px] font-bold text-ink transition hover:bg-white disabled:opacity-50"
          :disabled="retryingOnline"
          @click="handleManualReconnect"
        >
          {{ retryingOnline ? '重连中…' : '重连' }}
        </button>
      </div>
    </transition>
    <main ref="mainRef" class="flex-1" :class="{ 'pb-20 lg:pb-0': showTabBarSpace && !isFixedViewportPage }">
      <RouterView />
    </main>
    <AppFooter v-if="!nativeApp" :class="{ 'pb-20 lg:pb-0': showTabBarSpace }" />
    <AppTabBar />
    <AppDialog />
    <AppUpdateDialog v-if="nativeApp" />
    <Teleport to="body">
      <div v-if="snowConfig.enabled" class="fixed inset-0 pointer-events-none z-[25]" aria-hidden="true">
        <PixelSnow
          :color="snowConfig.color"
          :variant="snowConfig.variant"
          :accumulate="snowConfig.accumulate"
          :light-mode="true"
        />
      </div>
      <div
        ref="pawCursorRef"
        class="paw-cursor"
        :class="{ visible: pawCursorVisible, grow: pawCursorGrow, pressed: pawCursorPressed }"
        aria-hidden="true"
      >
        <svg viewBox="0 0 100 100">
          <g class="core">
            <ellipse cx="50" cy="63" rx="21" ry="17" />
            <ellipse cx="25" cy="38" rx="8.5" ry="11.5" transform="rotate(-18 25 38)" />
            <ellipse cx="75" cy="38" rx="8.5" ry="11.5" transform="rotate(18 75 38)" />
            <ellipse cx="38" cy="21" rx="7.5" ry="10.5" transform="rotate(-8 38 21)" />
            <ellipse cx="62" cy="21" rx="7.5" ry="10.5" transform="rotate(8 62 21)" />
          </g>
        </svg>
      </div>
    </Teleport>
    <div class="scroll-paw" aria-hidden="true">
      <span class="rail"></span>
      <svg class="walker" viewBox="0 0 100 100" :style="{ transform: pawWalkTransform }">
        <g fill="#6FC7B1">
          <ellipse cx="50" cy="63" rx="21" ry="17" />
          <ellipse cx="25" cy="38" rx="8.5" ry="11.5" />
          <ellipse cx="75" cy="38" rx="8.5" ry="11.5" />
          <ellipse cx="38" cy="21" rx="7.5" ry="10.5" />
          <ellipse cx="62" cy="21" rx="7.5" ry="10.5" />
        </g>
      </svg>
    </div>
    <button
      type="button"
      class="global-to-top"
      :class="{ show: showToTop }"
      :style="{ bottom: `${toTopBottom}px` }"
      aria-label="回到顶部"
      title="回到顶部"
      @click="scrollSlowlyToTop"
    >
      <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.offline-strip-enter-active,
.offline-strip-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.offline-strip-enter-from,
.offline-strip-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
