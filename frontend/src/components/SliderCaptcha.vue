<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { request } from "@/api/client"

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: []; verified: [token: string] }>()

type Phase = "loading" | "ready" | "sliding" | "verifying" | "success" | "error"
const phase = ref<Phase>("loading")
const errMsg = ref("")
const trackEl = ref<HTMLElement | null>(null)

const token = ref("")
const bgImage = ref("")
const pieceImage = ref("")
const posY = ref(0)
const imgW = ref(320)
const imgH = ref(180)
const pieceSize = ref(42)
const pos = ref(0)
const max = ref(0)
const dragging = ref(false)
const pointId = ref(-1)
const startX = ref(0)
const startPos = ref(0)

const viewportWidth = ref(typeof window === "undefined" ? 320 : window.innerWidth)
const imageWidth = computed(() => Math.min(imgW.value, Math.max(240, viewportWidth.value - 88)))

function syncViewportWidth() {
  viewportWidth.value = window.innerWidth
}

function close() {
  dragging.value = false
  pointId.value = -1
  emit("close")
}

interface ChallengeResponse {
  token: string
  bg_image: string
  piece_image: string
  y: number
  width: number
  height: number
  piece_size: number
}

async function loadChallenge() {
  phase.value = "loading"
  errMsg.value = ""
  pos.value = 0
  bgImage.value = ""
  pieceImage.value = ""
  posY.value = 0
  // 主动收起软键盘，避免 iOS 弹窗出现后仍保留输入控件焦点。
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
  try {
    const data = await request<ChallengeResponse>({ method: "GET", url: "/captcha/challenge" })
    token.value = data.token
    bgImage.value = data.bg_image
    pieceImage.value = data.piece_image
    posY.value = data.y
    imgW.value = data.width || 320
    imgH.value = data.height || 180
    pieceSize.value = data.piece_size || 42
    phase.value = "ready"
    await nextTick()
    syncViewportWidth()
    const measureTrack = () => {
      if (trackEl.value) max.value = trackEl.value.clientWidth - 36
    }
    measureTrack()
    requestAnimationFrame(measureTrack)
  } catch (e) {
    errMsg.value = e instanceof Error ? e.message : "加载失败"
    phase.value = "error"
  }
}

const pieceStyle = computed(() => ({
  top: `${posY.value}px`,
  width: `${pieceSize.value}px`,
  height: `${pieceSize.value}px`,
  transform: `translateX(${pos.value}px)`,
  transition: dragging.value ? "none" : "transform 0.15s ease",
}))

function onPointerDown(e: PointerEvent) {
  if (phase.value !== "ready" && phase.value !== "sliding") return
  e.preventDefault()
  dragging.value = true
  phase.value = "sliding"
  startX.value = e.clientX
  startPos.value = pos.value
  pointId.value = e.pointerId
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== pointId.value) return
  e.preventDefault()
  pos.value = Math.max(0, Math.min(startPos.value + (e.clientX - startX.value), max.value))
}

async function onPointerUp(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== pointId.value) return
  dragging.value = false
  pointId.value = -1
  try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) } catch {}
  if (Math.abs(pos.value - startPos.value) < 5) { phase.value = "ready"; return }
  phase.value = "verifying"
  try {
    const r = await request<{ verification_token: string }>({
      method: "POST",
      url: "/captcha/verify",
      data: { token: token.value, x: Math.round(pos.value) },
    })
    phase.value = "success"
    setTimeout(() => emit("verified", r.verification_token), 400)
  } catch (e) {
    errMsg.value = e instanceof Error ? e.message : "验证失败，请重试"
    phase.value = "error"
  }
}

watch(() => props.show, (v) => { if (v) loadChallenge() })

onMounted(() => window.addEventListener("resize", syncViewportWidth))
onBeforeUnmount(() => window.removeEventListener("resize", syncViewportWidth))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      class="dialog-overlay !z-[260] overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="安全验证"
      @click.self="close"
    >
      <div class="glass-card w-full max-w-sm p-5 sm:p-6">
        <div class="flex items-center justify-between mb-4">
          <h3 class="font-display text-base font-bold text-ink">安全验证</h3>
          <button
            class="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-ink bg-white text-base font-bold leading-none text-ink shadow-[2px_2px_0_#D6E1DD] hover:bg-honey-soft transition"
            aria-label="关闭验证"
            @click="close"
          >&times;</button>
        </div>

        <div
          v-if="phase === 'loading'"
          class="flex items-center justify-center gap-2.5"
          :style="{ height: (imgH * imageWidth) / imgW + 56 + 'px' }"
        >
          <span class="spinner !mx-0 shrink-0" />
          <span class="text-sm text-sub">加载中…</span>
        </div>

        <div
          v-else-if="phase === 'error'"
          class="flex flex-col items-center justify-center gap-3"
          :style="{ height: (imgH * imageWidth) / imgW + 56 + 'px' }"
        >
          <p class="text-sm text-blush">{{ errMsg || '加载失败' }}</p>
          <button class="btn-ghost text-xs !px-3 !py-1" @click="loadChallenge">重试</button>
        </div>

        <template v-else>
          <div
            class="relative mb-3 select-none overflow-hidden rounded-lg"
            :style="{ width: imageWidth + 'px', height: (imgH * imageWidth) / imgW + 'px' }"
          >
            <div
              class="absolute left-0 top-0"
              :style="{ width: imgW + 'px', height: imgH + 'px', transform: `scale(${imageWidth / imgW})`, transformOrigin: 'top left' }"
            >
              <img v-if="bgImage" :src="bgImage" class="absolute inset-0 h-full w-full rounded-lg object-cover" alt="" />
              <img
                v-if="pieceImage"
                :src="pieceImage"
                class="pointer-events-none absolute left-0 z-10 select-none"
                :style="pieceStyle"
                alt=""
              />
            </div>
          </div>

          <div
            ref="trackEl"
            class="relative h-11 touch-none select-none overflow-hidden rounded-lg bg-ink/5"
            @pointerdown.prevent="onPointerDown"
            @pointermove.prevent="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
            @touchstart.prevent
            @touchmove.prevent
          >
            <div class="absolute inset-y-0 left-0 bg-primary/20 rounded-lg" :style="{ width: pos + 18 + 'px', transition: dragging ? 'none' : 'width 0.1s ease' }" />
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center truncate px-12 text-[11px] leading-none text-faint sm:text-xs">
              向右拖动滑块填充拼图
            </div>
            <div
              class="absolute top-0.5 left-0.5 w-9 h-9 rounded-lg flex items-center justify-center shadow bg-white text-primary hover:text-primary-700"
              :style="{ transform: 'translateX(' + pos + 'px)', transition: dragging ? 'none' : 'transform 0.1s ease' }"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14"/><path d="M12 5l7 7-7 7"/></svg>
            </div>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>
