<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  id: string
  userName: string
  modelValue: string
  options: { value: string; label: string }[]
  disabled: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const open = ref(false)
const activeIndex = ref(0)
const menuStyle = ref<Record<string, string>>({})
const listId = computed(() => `role-options-${props.id}`)
const currentLabel = computed(() => props.options.find(option => option.value === props.modelValue)?.label ?? props.modelValue)

function openMenu() {
  if (props.disabled) return
  activeIndex.value = Math.max(0, props.options.findIndex(option => option.value === props.modelValue))
  updateMenuPosition()
  open.value = true
}

function updateMenuPosition() {
  if (!trigger.value) return
  const rect = trigger.value.getBoundingClientRect()
  const width = Math.min(Math.max(rect.width, 128), window.innerWidth - 16)
  const height = props.options.length * 36 + 12
  const top = rect.bottom + 4 + height > window.innerHeight && rect.top >= height + 4
    ? rect.top - height - 4
    : rect.bottom + 4
  menuStyle.value = {
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
    top: `${top}px`,
    width: `${width}px`,
    maxHeight: `${Math.max(36, window.innerHeight - top - 8)}px`,
  }
}

function choose(index: number) {
  const option = props.options[index]
  if (!option) return
  emit('update:modelValue', option.value)
  open.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Tab') {
    open.value = false
    return
  }
  if (event.key === 'Escape') {
    if (open.value) event.preventDefault()
    open.value = false
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) openMenu()
    else activeIndex.value = (activeIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + props.options.length) % props.options.length
    return
  }
  if (open.value && (event.key === 'Home' || event.key === 'End')) {
    event.preventDefault()
    activeIndex.value = event.key === 'Home' ? 0 : props.options.length - 1
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (open.value) choose(activeIndex.value)
    else openMenu()
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.target instanceof Node && !root.value?.contains(event.target) && !panel.value?.contains(event.target)) open.value = false
}

watch(() => props.disabled, value => { if (value) open.value = false })
onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('scroll', updateMenuPosition, true)
  window.addEventListener('resize', updateMenuPosition)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown)
  window.removeEventListener('scroll', updateMenuPosition, true)
  window.removeEventListener('resize', updateMenuPosition)
})
</script>

<template>
  <div ref="root" class="relative flex items-center gap-1.5 text-xs text-sub">
    <span :id="`${listId}-label`" class="shrink-0">角色</span>
    <button
      ref="trigger"
      type="button"
      role="combobox"
      class="flex h-7 min-w-24 items-center justify-between gap-2 rounded-full border-[1.5px] border-ink/25 bg-white px-3 text-left text-xs font-semibold text-ink outline-none transition hover:border-ink hover:bg-honey-soft focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-mint/30 disabled:opacity-50"
      :aria-label="`为 ${userName} 选择角色`"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? listId : undefined"
      :aria-activedescendant="open ? `${listId}-${activeIndex}` : undefined"
      :disabled="disabled"
      @click="open ? open = false : openMenu()"
      @keydown="onKeydown"
      @blur="open = false"
    >
      <span>{{ currentLabel }}</span>
      <span class="h-1.5 w-1.5 -translate-y-0.5 rotate-45 border-b border-r border-sub transition-transform" :class="{ 'rotate-[225deg] translate-y-0.5': open }" aria-hidden="true"></span>
    </button>
    <Teleport to="body">
    <div v-if="open" :id="listId" ref="panel" role="listbox" :aria-labelledby="`${listId}-label`" class="fixed z-[210] overflow-y-auto rounded-[16px] border-2 border-ink p-1.5 shadow-[4px_5px_0_rgba(214,225,221,0.92)]" :style="menuStyle" style="background: rgba(250, 251, 250, 0.84); backdrop-filter: blur(24px) saturate(1.3); -webkit-backdrop-filter: blur(24px) saturate(1.3)">
      <div
        v-for="(option, index) in options"
        :id="`${listId}-${index}`"
        :key="option.value"
        role="option"
        :aria-selected="option.value === modelValue"
        class="flex min-h-9 cursor-pointer items-center justify-between gap-2 rounded-full px-3 text-xs font-semibold transition"
        :class="index === activeIndex ? 'bg-honey-soft text-ink' : 'text-sub hover:bg-honey-soft hover:text-ink'"
        @pointermove="activeIndex = index"
        @pointerdown.prevent
        @click="choose(index)"
      >
        <span>{{ option.label }}</span>
        <span v-if="option.value === modelValue" class="text-primary-700 font-bold" aria-hidden="true">✓</span>
      </div>
    </div>
    </Teleport>
  </div>
</template>
