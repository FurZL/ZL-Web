/**
 * 中间内容区轻弹性回弹（仅作用于 <main>，顶栏与底栏保持完全固定不动）。
 * 配合 Android 原生 WebView 的 OVER_SCROLL_NEVER，避免全局拉伸变形，同时保留丝滑的阻尼回弹手感。
 */
import type { Ref } from 'vue'
import { isNativeApp } from '@/utils/native'

const MAX_BOUNCE_PX = 52
const DAMPING_SCALE = 175
const IGNORE_SELECTOR =
  'input, textarea, select, canvas, [contenteditable="true"], [draggable="true"], [data-no-bounce], [role="dialog"], .dialog-overlay, .drawer-root'

function damp(pull: number): number {
  const sign = pull >= 0 ? 1 : -1
  return sign * MAX_BOUNCE_PX * (1 - Math.exp(-Math.abs(pull) / DAMPING_SCALE))
}

function atTop(): boolean {
  return window.scrollY <= 1
}

function atBottom(): boolean {
  const doc = document.documentElement
  return window.scrollY + window.innerHeight >= doc.scrollHeight - 2
}

export function attachContentBounce(mainRef: Ref<HTMLElement | null>): () => void {
  if (typeof window === 'undefined') return () => {}
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const isTouch = isNativeApp() || window.matchMedia?.('(pointer: coarse)').matches
  if (reduceMotion || !isTouch) return () => {}

  let active = false
  let horizontalLock = false
  let startX = 0
  let startY = 0
  let edgeAnchorY: number | null = null
  let edgeDir: 'top' | 'bottom' | null = null
  let currentOffset = 0
  let resetTimer: ReturnType<typeof setTimeout> | null = null

  const clearResetTimer = () => {
    if (resetTimer !== null) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
  }

  const applyOffset = (px: number, animate: boolean) => {
    const el = mainRef.value
    if (!el) return
    clearResetTimer()
    if (animate) {
      el.style.transition = 'transform 0.38s cubic-bezier(0.22, 1.24, 0.36, 1)'
      el.style.transform = 'translate3d(0, 0, 0)'
      resetTimer = setTimeout(() => {
        if (mainRef.value && currentOffset === 0) {
          mainRef.value.style.transition = ''
          mainRef.value.style.transform = ''
          mainRef.value.style.willChange = ''
        }
      }, 400)
    } else {
      el.style.transition = 'none'
      el.style.willChange = 'transform'
      el.style.transform = px === 0 ? '' : `translate3d(0, ${px.toFixed(1)}px, 0)`
    }
  }

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      active = false
      return
    }
    const target = e.target as HTMLElement | null
    if (target?.closest(IGNORE_SELECTOR)) {
      active = false
      return
    }
    clearResetTimer()
    active = true
    horizontalLock = false
    startX = e.touches[0].clientX
    startY = e.touches[0].clientY
    edgeAnchorY = null
    edgeDir = null
  }

  const onTouchMove = (e: TouchEvent) => {
    if (!active || e.touches.length !== 1) return
    const x = e.touches[0].clientX
    const y = e.touches[0].clientY

    if (!edgeDir && !horizontalLock) {
      const dx = Math.abs(x - startX)
      const dy = Math.abs(y - startY)
      if (dx > 10 && dx > dy * 1.15) {
        horizontalLock = true
        return
      }
    }
    if (horizontalLock) return

    // 检测是否进入顶部或底部越界拉动
    if (!edgeDir) {
      const dy = y - startY
      if (dy > 4 && atTop()) {
        edgeDir = 'top'
        edgeAnchorY = y
      } else if (dy < -4 && atBottom()) {
        edgeDir = 'bottom'
        edgeAnchorY = y
      } else {
        return
      }
    }

    if (edgeAnchorY === null) return
    const pull = y - edgeAnchorY

    // 如果用户反向拖回正常滚动方向，立刻释放弹性，交给原生滚动
    if ((edgeDir === 'top' && pull <= 0) || (edgeDir === 'bottom' && pull >= 0)) {
      if (currentOffset !== 0) {
        currentOffset = 0
        applyOffset(0, false)
      }
      edgeDir = null
      edgeAnchorY = null
      startY = y
      return
    }

    currentOffset = damp(pull)
    applyOffset(currentOffset, false)
  }

  const finishBounce = () => {
    active = false
    horizontalLock = false
    edgeDir = null
    edgeAnchorY = null
    if (currentOffset !== 0) {
      currentOffset = 0
      applyOffset(0, true)
    }
  }

  window.addEventListener('touchstart', onTouchStart, { passive: true })
  window.addEventListener('touchmove', onTouchMove, { passive: true })
  window.addEventListener('touchend', finishBounce, { passive: true })
  window.addEventListener('touchcancel', finishBounce, { passive: true })

  return () => {
    clearResetTimer()
    window.removeEventListener('touchstart', onTouchStart)
    window.removeEventListener('touchmove', onTouchMove)
    window.removeEventListener('touchend', finishBounce)
    window.removeEventListener('touchcancel', finishBounce)
    if (mainRef.value) {
      mainRef.value.style.transition = ''
      mainRef.value.style.transform = ''
      mainRef.value.style.willChange = ''
    }
  }
}
