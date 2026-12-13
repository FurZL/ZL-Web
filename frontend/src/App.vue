<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterView, useRouter } from 'vue-router'
import AppFooter from '@/components/AppFooter.vue'
import AppHeader from '@/components/AppHeader.vue'
import AppDialog from '@/components/AppDialog.vue'
import { bootstrapAuth } from '@/api/bootstrap'
import { useGradeSync } from '@/stores/gradeSync'

const router = useRouter()
const gradeSync = useGradeSync()
const detachGrades = gradeSync.attach()

const wipeCovering = ref(false)
const showToTop = ref(false)
const toTopBottom = ref(22)
const pawWalkTransform = ref('translateY(0px) rotate(-10deg)')
const pawCursorRef = ref<HTMLElement | null>(null)
const pawCursorVisible = ref(false)
const pawCursorGrow = ref(false)
let wipeTimer: ReturnType<typeof setTimeout> | null = null
let scrollAnimId: number | null = null
let cursorCleanup: (() => void) | null = null

function updateToTopVisibility() {
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight
  const progress = maxScroll > 0 ? Math.max(0, Math.min(1, window.scrollY / maxScroll)) : 0
  showToTop.value = maxScroll > 0 && progress >= 0.3
  pawWalkTransform.value = `translateY(${(progress * 54).toFixed(1)}px) rotate(${(progress * 20 - 10).toFixed(1)}deg)`
  const footer = document.querySelector('footer')
  if (footer) {
    const rect = footer.getBoundingClientRect()
    const visibleFooter = Math.max(0, window.innerHeight - rect.top)
    toTopBottom.value = 22 + visibleFooter
  } else {
    toTopBottom.value = 22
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
  if (reduce || !from.name || to.path === from.path || inAdminTabs) {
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
  removeBeforeEach()
  removeAfterEach()
  window.removeEventListener('scroll', updateToTopVisibility)
  window.removeEventListener('resize', updateToTopVisibility)
  window.removeEventListener('wheel', cancelSmoothScroll)
  window.removeEventListener('touchstart', cancelSmoothScroll)
  cancelSmoothScroll()
  cursorCleanup?.()
  if (wipeTimer) clearTimeout(wipeTimer)
})

onMounted(() => {
  void bootstrapAuth()
  updateToTopVisibility()
  window.addEventListener('scroll', updateToTopVisibility, { passive: true })
  window.addEventListener('resize', updateToTopVisibility, { passive: true })
  window.addEventListener('wheel', cancelSmoothScroll, { passive: true })
  window.addEventListener('touchstart', cancelSmoothScroll, { passive: true })

  // 全局跟随爪印光标
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (finePointer.matches && !reduceMotion.matches) {
    let x = -100, y = -100, tx = -100, ty = -100
    let raf: number | null = null
    const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
    const lerp = (a: number, b: number, n: number) => a + (b - a) * n
    const tick = () => {
      x = lerp(x, tx, 0.18)
      y = lerp(y, ty, 0.18)
      const rot = clamp((tx - x) * 0.9, -24, 24) - 12
      if (pawCursorRef.value) {
        pawCursorRef.value.style.transform = `translate3d(${(x - 15).toFixed(1)}px,${(y - 15).toFixed(1)}px,0) rotate(${rot.toFixed(1)}deg)`
      }
      if (Math.abs(tx - x) > 0.2 || Math.abs(ty - y) > 0.2) {
        raf = requestAnimationFrame(tick)
      } else {
        raf = null
      }
    }
    const onPointerMove = (e: PointerEvent) => {
      tx = e.clientX
      ty = e.clientY
      if (!pawCursorVisible.value) {
        pawCursorVisible.value = true
        x = tx
        y = ty
      }
      if (!raf) raf = requestAnimationFrame(tick)
    }
    const onPointerOver = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      pawCursorGrow.value = !!target?.closest('a,button,[data-tilt],.polaroid,.note-card')
    }
    const onPointerLeave = () => {
      pawCursorVisible.value = false
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerover', onPointerOver)
    document.addEventListener('pointerleave', onPointerLeave)
    cursorCleanup = () => {
      if (raf) cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointerleave', onPointerLeave)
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
    <main class="flex-1">
      <RouterView />
    </main>
    <AppFooter />
    <AppDialog />
    <div
      ref="pawCursorRef"
      class="paw-cursor"
      :class="{ visible: pawCursorVisible, grow: pawCursorGrow }"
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
