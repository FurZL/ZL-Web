import { onBeforeUnmount, onMounted } from 'vue'

/**
 * 轻量动效钩子：滚动揭示 [data-reveal]、数字计数 [data-count]、磁吸 [data-magnetic]、
 * 3D 倾斜 [data-tilt]、视差 [data-parallax]。
 * 尊重 prefers-reduced-motion，组件卸载时自动清理。
 */
export function useMotion(rootSelector = 'main') {
  let io: IntersectionObserver | null = null
  let countIo: IntersectionObserver | null = null
  let mo: MutationObserver | null = null
  const cleanups: Array<() => void> = []

  onMounted(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)')
    const root = document.querySelector(rootSelector) ?? document
    const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
    const lerp = (a: number, b: number, n: number) => a + (b - a) * n

    // 1. Scroll Reveal（含 [data-reveal] 与 .reveal-img，并兼容异步渲染节点）
    const observedReveals = new WeakSet<Element>()
    const observeReveals = () => {
      const reveals = root.querySelectorAll<HTMLElement>('[data-reveal], .reveal-img')
      if (!reveals.length) return
      if (reduce.matches || !('IntersectionObserver' in window)) {
        reveals.forEach((el) => el.classList.add('is-in'))
        return
      }
      if (!io) {
        io = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue
              entry.target.classList.add('is-in')
              io?.unobserve(entry.target)
            }
          },
          { rootMargin: '0px 0px -6% 0px', threshold: 0.08 },
        )
      }
      reveals.forEach((el) => {
        if (observedReveals.has(el) || el.classList.contains('is-in')) return
        observedReveals.add(el)
        io?.observe(el)
      })
    }
    observeReveals()
    if (!reduce.matches && 'MutationObserver' in window) {
      mo = new MutationObserver(() => observeReveals())
      mo.observe(root, { childList: true, subtree: true })
    }

    // 2. Counters
    const counters = root.querySelectorAll<HTMLElement>('[data-count]')
    if (counters.length) {
      const runCount = (el: HTMLElement) => {
        const target = parseFloat(el.getAttribute('data-count') || '0') || 0
        const suffix = el.getAttribute('data-suffix') || ''
        if (reduce.matches) {
          el.textContent = `${target}${suffix}`
          return
        }
        const start = performance.now()
        const dur = 1100
        const step = (now: number) => {
          const p = clamp((now - start) / dur, 0, 1)
          const eased = 1 - Math.pow(1 - p, 3)
          el.textContent = `${Math.round(target * eased)}${suffix}`
          if (p < 1) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }
      if (reduce.matches || !('IntersectionObserver' in window)) {
        counters.forEach(runCount)
      } else {
        countIo = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue
              runCount(entry.target as HTMLElement)
              countIo?.unobserve(entry.target)
            }
          },
          { threshold: 0.5 },
        )
        counters.forEach((el) => countIo?.observe(el))
      }
    }

    // 3. Magnetic Buttons
    if (finePointer.matches && !reduce.matches) {
      root.querySelectorAll<HTMLElement>('[data-magnetic]').forEach((el) => {
        el.classList.add('magnetic')
        let rect: DOMRect | null = null
        const onEnter = () => { rect = el.getBoundingClientRect() }
        const onMove = (e: PointerEvent) => {
          if (!rect) rect = el.getBoundingClientRect()
          const dx = (e.clientX - (rect.left + rect.width / 2)) / rect.width
          const dy = (e.clientY - (rect.top + rect.height / 2)) / rect.height
          el.style.setProperty('--mx', `${clamp(dx * 10, -7, 7).toFixed(1)}px`)
          el.style.setProperty('--my', `${clamp(dy * 8, -6, 6).toFixed(1)}px`)
        }
        const onLeave = () => {
          rect = null
          el.style.setProperty('--mx', '0px')
          el.style.setProperty('--my', '0px')
        }
        el.addEventListener('pointerenter', onEnter)
        el.addEventListener('pointermove', onMove)
        el.addEventListener('pointerleave', onLeave)
        cleanups.push(() => {
          el.removeEventListener('pointerenter', onEnter)
          el.removeEventListener('pointermove', onMove)
          el.removeEventListener('pointerleave', onLeave)
        })
      })

      // 4. 3D Tilt（保留元素原有 --base-rot 角度，平滑插值避免生硬跳变）
      root.querySelectorAll<HTMLElement>('[data-tilt]').forEach((el) => {
        const max = parseFloat(el.getAttribute('data-tilt-max') || '6') || 6
        let frame: number | null = null
        let rx = 0, ry = 0, sc = 1
        let trx = 0, tryy = 0, tsc = 1
        let hovering = false
        const apply = () => {
          rx = lerp(rx, trx, 0.14)
          ry = lerp(ry, tryy, 0.14)
          sc = lerp(sc, tsc, 0.14)
          el.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) rotate(var(--base-rot, 0deg)) scale(${sc.toFixed(4)})`
          const moving = Math.abs(trx - rx) > 0.02 || Math.abs(tryy - ry) > 0.02 || Math.abs(tsc - sc) > 0.001
          if (moving) {
            frame = requestAnimationFrame(apply)
          } else {
            frame = null
            if (!hovering) el.style.transform = ''
          }
        }
        const onMove = (e: PointerEvent) => {
          hovering = true
          const r = el.getBoundingClientRect()
          const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
          const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
          tryy = clamp(dx * max, -max, max)
          trx = clamp(-dy * max, -max, max)
          tsc = 1.025
          if (!frame) frame = requestAnimationFrame(apply)
        }
        const onLeave = () => {
          hovering = false
          trx = 0
          tryy = 0
          tsc = 1
          if (!frame) frame = requestAnimationFrame(apply)
        }
        el.addEventListener('pointermove', onMove)
        el.addEventListener('pointerleave', onLeave)
        cleanups.push(() => {
          if (frame) cancelAnimationFrame(frame)
          el.removeEventListener('pointermove', onMove)
          el.removeEventListener('pointerleave', onLeave)
        })
      })

      // 5. Parallax
      const layers = root.querySelectorAll<HTMLElement>('[data-parallax]')
      if (layers.length) {
        let cx = 0, cy = 0, tx = 0, ty = 0, raf: number | null = null
        const tick = () => {
          cx = lerp(cx, tx, 0.08)
          cy = lerp(cy, ty, 0.08)
          layers.forEach((el) => {
            const d = parseFloat(el.getAttribute('data-parallax') || '10') || 10
            el.style.transform = `translate3d(${(cx * d).toFixed(2)}px,${(cy * d).toFixed(2)}px,0)`
          })
          if (Math.abs(tx - cx) > 0.001 || Math.abs(ty - cy) > 0.001) raf = requestAnimationFrame(tick)
          else raf = null
        }
        const onMove = (e: PointerEvent) => {
          tx = (e.clientX / window.innerWidth - 0.5) * 2
          ty = (e.clientY / window.innerHeight - 0.5) * 2
          if (!raf) raf = requestAnimationFrame(tick)
        }
        window.addEventListener('pointermove', onMove, { passive: true })
        cleanups.push(() => {
          if (raf) cancelAnimationFrame(raf)
          window.removeEventListener('pointermove', onMove)
        })
      }
    }
  })

  onBeforeUnmount(() => {
    mo?.disconnect()
    io?.disconnect()
    countIo?.disconnect()
    mo = null
    io = null
    countIo = null
    cleanups.forEach((fn) => fn())
    cleanups.length = 0
  })
}
