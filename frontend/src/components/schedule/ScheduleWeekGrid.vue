<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { AppointmentDetail, CalendarEntry, ScheduleCompareResult, ScheduleSlot, ScheduleTiming } from '@/types'
import { DAYS, DEFAULT_LESSON_COUNT, MAX_LESSON, calendarEntryGridPosition, formatWeeks, nextSchedulePeriod, periodSegment, periodSegmentLabel } from './calendar'

const props = withDefaults(
  defineProps<{
    slots: ScheduleSlot[]
    timing?: ScheduleTiming | null
    partnerSlots?: ScheduleSlot[]
    partnerTiming?: ScheduleTiming | null
    compareResult?: ScheduleCompareResult | null
    week?: number | null
    compact?: boolean
    editable?: boolean
    comparing?: boolean
    addingLesson?: boolean
    slotMoving?: boolean
    invitations?: AppointmentDetail[]
    focusedInvitationId?: string | null
    focusedCalendar?: { weekday: number; start: number; end: number; key: string } | null
    calendarEntries?: CalendarEntry[]
    freeSelectable?: boolean
    /** 预选视图只允许定位清单或查空档，不启动课表编辑、拖拽或约课。 */
    planStyles?: ('planned' | 'pending' | 'conflict' | 'reference')[]
  }>(),
  {
    partnerSlots: () => [],
    timing: null,
    partnerTiming: null,
    compareResult: null,
    week: null,
    compact: false,
    editable: false,
    comparing: false,
    addingLesson: false,
    slotMoving: false,
    invitations: () => [],
    focusedInvitationId: null,
    focusedCalendar: null,
    calendarEntries: () => [],
    freeSelectable: false,
  },
)

const days = DAYS
const hoveredDay = ref<number | null>(null)
const selectedDay = ref<number | null>(null)
const dragging = ref(false)
const dragStart = ref<{ day: number; lesson: number } | null>(null)
const dragEnd = ref<{ day: number; lesson: number } | null>(null)
const suppressClick = ref(false)
const activeDay = computed(() => props.freeSelectable ? (hoveredDay.value ?? selectedDay.value) : null)
const selectedRange = computed(() => {
  if (!dragStart.value || !dragEnd.value) return null
  return {
    day: dragStart.value.day,
    start: Math.min(dragStart.value.lesson, dragEnd.value.lesson),
    end: Math.max(dragStart.value.lesson, dragEnd.value.lesson),
  }
})

function isSelectedFree(day: number, lesson: number) {
  const range = selectedRange.value
  return Boolean(range && range.day === day && lesson >= range.start && lesson <= range.end)
}

function onDayEnter(day: number) {
  if (props.freeSelectable) hoveredDay.value = day
}

function selectDay(day: number) {
  if (!props.freeSelectable) return
  selectedDay.value = selectedDay.value === day ? null : day
}

function cellComponent(cell: { kind: CellKind }) {
  if (props.editable) return 'button'
  return (props.freeSelectable || props.planStyles) && cell.kind === 'both-free' ? 'button' : 'div'
}

function rectOf(cell: Element | null): CellRect | null {
  if (!cell) return null
  const rect = cell.getBoundingClientRect()
  return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
}

function onCellClick(cell: { day: number; lesson: number; kind: CellKind }, event?: MouseEvent) {
  if (props.planStyles && cell.kind === 'both-free') {
    emit('planSearch', cell.day, cell.lesson)
    return
  }
  if (props.editable) {
    emit('add', cell.day, cell.lesson)
    return
  }
  if (!props.freeSelectable) return
  if (suppressClick.value) {
    suppressClick.value = false
    return
  }
  selectedDay.value = cell.day
  if (cell.kind === 'both-free') {
    const rect = rectOf(event?.currentTarget as Element | null)
    if (rect) emit('freePin', { weekday: cell.day, lesson_start: cell.lesson, lesson_end: cell.lesson, rect })
  }
}

function onCellPointerEnter(cell: { day: number; lesson: number; kind: CellKind }, event: PointerEvent) {
  onDayEnter(cell.day)
  if (dragging.value || !props.freeSelectable || cell.kind !== 'both-free') return
  const rect = rectOf(event.currentTarget as Element | null)
  if (rect) emit('freeHover', { weekday: cell.day, lesson: cell.lesson, rect })
}

function onCellPointerLeave(cell: { kind: CellKind }) {
  if (props.freeSelectable && cell.kind === 'both-free') emit('freeHoverEnd')
}

function onCellPointerDown(cell: { day: number; lesson: number; kind: CellKind }, event: PointerEvent) {
  if (props.editable || !props.freeSelectable || cell.kind !== 'both-free') return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  event.preventDefault()
  dragging.value = true
  dragStart.value = { day: cell.day, lesson: cell.lesson }
  dragEnd.value = { day: cell.day, lesson: cell.lesson }
  selectedDay.value = cell.day
  hoveredDay.value = cell.day
  suppressClick.value = true
  emit('freeHoverEnd')
  window.addEventListener('pointermove', onFreeDragMove, { passive: false })
  window.addEventListener('pointerup', onFreeDragEnd)
  window.addEventListener('pointercancel', onFreeDragCancel)
}

function onFreeDragMove(event: PointerEvent) {
  if (!dragStart.value) return
  event.preventDefault()
  const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.schedule-cell')
  if (!element) return
  const day = Number(element.dataset.day)
  const lesson = Number(element.dataset.lesson)
  if (!Number.isInteger(day) || !Number.isInteger(lesson) || day !== dragStart.value.day) return
  if (!element.classList.contains('schedule-cell--both-free')) return
  const start = dragStart.value.lesson
  const step = lesson >= start ? 1 : -1
  let last = start
  for (let current = start; current !== lesson + step; current += step) {
    if (cellKind(day, current) !== 'both-free') break
    last = current
  }
  dragEnd.value = { day, lesson: last }
}

let suppressClickTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSuppressClickReset() {
  if (suppressClickTimer !== null) clearTimeout(suppressClickTimer)
  suppressClickTimer = setTimeout(() => {
    suppressClick.value = false
    suppressClickTimer = null
  }, 0)
}

function onFreeDragEnd() {
  window.removeEventListener('pointermove', onFreeDragMove)
  window.removeEventListener('pointerup', onFreeDragEnd)
  window.removeEventListener('pointercancel', onFreeDragCancel)
  dragging.value = false
  const start = dragStart.value
  const end = dragEnd.value
  dragStart.value = null
  dragEnd.value = null
  if (!start || !end) return
  const lessonStart = Math.min(start.lesson, end.lesson)
  const lessonEnd = Math.max(start.lesson, end.lesson)
  const cell = document.querySelector<HTMLElement>(
    `.schedule-cell[data-day="${start.day}"][data-lesson="${lessonStart}"]`,
  )
  const rect = rectOf(cell)
  if (rect) emit('freePin', { weekday: start.day, lesson_start: lessonStart, lesson_end: lessonEnd, rect })
  scheduleSuppressClickReset()
}

function onFreeDragCancel() {
  window.removeEventListener('pointermove', onFreeDragMove)
  window.removeEventListener('pointerup', onFreeDragEnd)
  window.removeEventListener('pointercancel', onFreeDragCancel)
  dragging.value = false
  dragStart.value = null
  dragEnd.value = null
  scheduleSuppressClickReset()
}

onBeforeUnmount(() => {
  if (suppressClickTimer !== null) {
    clearTimeout(suppressClickTimer)
    suppressClickTimer = null
  }
  window.removeEventListener('pointermove', onFreeDragMove)
  window.removeEventListener('pointerup', onFreeDragEnd)
  window.removeEventListener('pointercancel', onFreeDragCancel)
})

const displayWeek = computed(() => {
  if (props.week !== null) return props.week
  const termStart = props.timing?.term_start
  if (!termStart) return null
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const term = new Date(`${termStart}T00:00:00+08:00`).getTime()
  const current = new Date(`${today}T00:00:00+08:00`).getTime()
  if (!Number.isFinite(term) || !Number.isFinite(current)) return null
  const week = Math.floor((current - term) / 86_400_000 / 7) + 1
  return Math.min(53, Math.max(1, week))
})

const dateLabels = computed(() => {
  const termStart = props.timing?.term_start
  const week = displayWeek.value
  if (!termStart || week === null) return []
  const term = new Date(`${termStart}T00:00:00+08:00`).getTime()
  if (!Number.isFinite(term)) return []
  return days.map((_, index) => {
    const date = new Date(term + ((week - 1) * 7 + index) * 86_400_000)
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    }).formatToParts(date)
    const month = Number(parts.find(part => part.type === 'month')?.value)
    const day = Number(parts.find(part => part.type === 'day')?.value)
    return `${month}/${day}`
  })
})

function dateTitle(index: number) {
  if (!dateLabels.value.length) return undefined
  return `第 ${displayWeek.value} 周 · ${dateLabels.value[index]}`
}
const emit = defineEmits<{
  add: [weekday: number, lesson: number]
  edit: [index: number]
  move: [index: number, weekday: number, lessonStart: number, lessonEnd: number]
  addLesson: []
  invitation: [id: string]
  freeHover: [cell: { weekday: number; lesson: number; rect: CellRect }]
  planSearch: [day: number, lesson: number]
  planFocus: [index: number]
  freeHoverEnd: []
  freePin: [cell: { weekday: number; lesson_start: number; lesson_end: number; rect: CellRect }]
}>()

type CellKind = 'both-busy' | 'one-busy' | 'both-free' | 'same-room' | 'different-weeks'
type CellRect = { top: number; left: number; right: number; bottom: number; width: number; height: number }
type CourseSide = 'mine' | 'partner' | 'single'
interface CourseBlock {
  key: string
  slot: ScheduleSlot
  index: number
  lane: number
  lanes: number
  side: CourseSide
}

function visibleInWeek(slot: ScheduleSlot) {
  return props.week === null || !slot.weeks.length || slot.weeks.includes(props.week)
}

const visibleMine = computed(() => props.slots.filter(visibleInWeek))
const visiblePartner = computed(() => props.partnerSlots.filter(visibleInWeek))
const compareMode = computed(() => props.comparing)
const lessonCount = computed(() => {
  const slotCounts = [...props.slots, ...props.partnerSlots].map(slot => slot.lesson_end)
  const timingCounts = [props.timing?.periods.length ?? 0, props.partnerTiming?.periods.length ?? 0]
  const calendarCounts = (props.timing ? props.calendarEntries : [])
    .map(entry => calendarEntryGridPosition(entry, props.timing!))
    .filter((position): position is NonNullable<typeof position> => Boolean(position))
    .map(position => position.end)
  const count = Math.max(...slotCounts, ...timingCounts, ...calendarCounts, 0)
  return Math.min(MAX_LESSON, props.planStyles ? Math.max(DEFAULT_LESSON_COUNT, count) : count || DEFAULT_LESSON_COUNT)
})

const calendarBlocks = computed(() => {
  if (compareMode.value || !props.timing || !props.calendarEntries.length) return []
  const week = props.week ?? displayWeek.value
  if (week === null) return []
  return props.calendarEntries
    .map(entry => ({ entry, position: calendarEntryGridPosition(entry, props.timing!) }))
    .filter((item): item is { entry: CalendarEntry; position: NonNullable<ReturnType<typeof calendarEntryGridPosition>> } => (
      Boolean(item.position) && item.position!.week === week
    ))
    .map(({ entry, position }) => {
      const start = Math.max(1, Math.min(lessonCount.value, position.start))
      const end = Math.max(start, Math.min(lessonCount.value, position.end))
      return {
        key: `calendar-${entry.id}`,
        entry,
        weekday: position.weekday,
        start,
        end,
      }
    })
})

const invitationBlocks = computed(() => {
  const week = props.week ?? displayWeek.value
  return props.invitations
    .filter(invitation => invitation.mode === 'fixed'
      && invitation.status === 'pending'
      && invitation.fixed?.weekday != null
      && invitation.fixed?.lesson_start != null)
    .filter(invitation => week === null || invitation.fixed?.week === week)
    .map(invitation => {
      const fixed = invitation.fixed!
      const start = Math.max(1, Math.min(lessonCount.value, fixed.lesson_start!))
      const end = Math.max(start, Math.min(lessonCount.value, fixed.lesson_end ?? start))
      return {
        invitation,
        style: {
          gridColumn: String(fixed.weekday! + 2),
          gridRow: `${start + 1} / span ${end - start + 1}`,
        },
      }
    })
})

function invitationHint(invitation: AppointmentDetail) {
  return invitation.viewer_participant.role === 'organizer' ? '等待对方接受' : '待你接受'
}

const displayTiming = computed(() => props.timing?.periods?.length ? props.timing : props.partnerTiming)

function periodAt(lesson: number) {
  return displayTiming.value?.periods[lesson - 1] ?? null
}

function segmentLabelAt(lesson: number) {
  const current = periodAt(lesson)
  if (!current) return ''
  const previous = lesson > 1 ? periodAt(lesson - 1) : null
  const currentSegment = periodSegment(displayTiming.value, lesson - 1)
  const previousSegment = previous ? periodSegment(displayTiming.value, lesson - 2) : null
  return !previous || currentSegment !== previousSegment ? periodSegmentLabel(currentSegment) : ''
}

function segmentClassAt(lesson: number) {
  return `schedule-time--${periodSegment(displayTiming.value, lesson - 1)}`
}

function segmentStartsAt(lesson: number) {
  return Boolean(segmentLabelAt(lesson) && lesson > 1)
}

function slotCovers(slot: ScheduleSlot, weekday: number, lesson: number) {
  return slot.weekday === weekday && lesson >= slot.lesson_start && lesson <= slot.lesson_end
}

function sameRoomAt(weekday: number, lesson: number) {
  return (props.compareResult?.same_classroom ?? []).some(
    (item) =>
      item.weekday === weekday &&
      visibleInWeek(item.a) &&
      visibleInWeek(item.b) &&
      slotCovers(item.a, weekday, lesson) &&
      slotCovers(item.b, weekday, lesson),
  )
}

function calendarBusyAt(day: number, lesson: number) {
  return calendarBlocks.value.some(block => (
    block.weekday === day && lesson >= block.start && lesson <= block.end
  ))
}

function cellKind(day: number, lesson: number): CellKind {
  const mine = visibleMine.value.some((slot) => slotCovers(slot, day, lesson)) || calendarBusyAt(day, lesson)
  const theirs = visiblePartner.value.some((slot) => slotCovers(slot, day, lesson))

  if (!compareMode.value) return mine ? 'one-busy' : 'both-free'
  if (mine && theirs) {
    if (sameRoomAt(day, lesson)) return 'same-room'
    const overlap = (props.compareResult?.overlaps ?? []).some(item =>
      slotCovers(item.a, day, lesson) && slotCovers(item.b, day, lesson))
    return overlap ? 'both-busy' : 'different-weeks'
  }
  if (mine || theirs) return 'one-busy'
  return 'both-free'
}

const cells = computed(() => {
  const result: { day: number; lesson: number; kind: CellKind; segmentStart: boolean }[] = []
  for (let lesson = 1; lesson <= lessonCount.value; lesson += 1) {
    for (let day = 0; day < days.length; day += 1) {
      result.push({ day, lesson, kind: cellKind(day, lesson), segmentStart: segmentStartsAt(lesson) })
    }
  }
  return result
})

function blockStyle(course: { slot: ScheduleSlot; side: CourseSide; lane: number; lanes: number }) {
  const { slot, side, lane, lanes } = course
  const start = Math.max(1, Math.min(lessonCount.value, slot.lesson_start))
  const end = Math.max(start, Math.min(lessonCount.value, slot.lesson_end))
  return {
    gridColumn: String(slot.weekday + 2),
    gridRow: `${start + 1} / span ${end - start + 1}`,
    width: `calc(${(compareMode.value ? 50 : 100) / lanes}% - 0.36rem)`,
    marginLeft: `calc(${(side === 'partner' ? 50 : 0) + lane * (compareMode.value ? 50 : 100) / lanes}% + 0.18rem)`,
  }
}

function calendarBlockStyle(block: { weekday: number; start: number; end: number }) {
  return {
    gridColumn: String(block.weekday + 2),
    gridRow: `${block.start + 1} / span ${block.end - block.start + 1}`,
    width: 'calc(100% - 0.36rem)',
    marginLeft: '0.18rem',
  }
}

const courseBlocks = computed(() => {
  const mine = props.slots.map((slot, index) => ({
    key: `mine-${index}-${slot.name}`,
    slot,
    index,
    lane: 0,
    lanes: 1,
    side: (compareMode.value ? 'mine' : 'single') as CourseSide,
  })).filter(item => visibleInWeek(item.slot))
  const partner = props.partnerSlots.map((slot, index) => ({
    key: `partner-${index}-${slot.name}`,
    slot,
    index,
    lane: 0,
    lanes: 1,
    side: 'partner' as CourseSide,
  })).filter(item => visibleInWeek(item.slot))
  const blocks = [...mine, ...partner]
  // 同一天/同一人的重叠时段分列，保证每条卡片都可以点击。
  for (let day = 0; day < 7; day++) {
    for (const side of ['single', 'mine', 'partner']) {
      const group = blocks.filter(b => b.slot.weekday === day && b.side === side)
        .sort((a, b) => a.slot.lesson_start - b.slot.lesson_start)
      const ends: number[] = []
      for (const block of group) {
        let lane = ends.findIndex(end => end < block.slot.lesson_start)
        if (lane === -1) lane = ends.length
        ends[lane] = block.slot.lesson_end
        block.lane = lane
      }
      for (const block of group) block.lanes = ends.length
    }
  }
  return blocks
})

// 叠加私有课表后，同一天可能并排出现多个班。给每一列留出可读、可点击的宽度。
const gridStyle = computed(() => {
  const base = { '--lesson-count': lessonCount.value }
  if (!props.planStyles) return base
  const lanes = days.map(() => 1)
  for (const { slot, lanes: count } of courseBlocks.value) {
    lanes[slot.weekday] = Math.max(lanes[slot.weekday], count)
  }
  const minColumn = 4.2 // rem
  return {
    ...base,
    minWidth: (3.6 + days.length * .2 + lanes.reduce((sum, count) => sum + count * minColumn, 0)) + 'rem',
    gridTemplateColumns: '3.6rem ' + lanes.map(n => `minmax(${n * minColumn}rem, ${n}fr)`).join(' '),
    gap: '.2rem',
  }
})

interface CompareBlock {
  key: string
  day: number
  start: number
  end: number
  mine: ScheduleSlot[]
  partner: ScheduleSlot[]
  sameRoom: boolean
}

function compareSlotSignature(slot: ScheduleSlot) {
  return `${slot.name}|${slot.location}|${slot.lesson_start}|${slot.lesson_end}|${slot.weeks.join(',')}`
}

const compareBlocks = computed(() => {
  const result: CompareBlock[] = []
  for (let day = 0; day < 7; day += 1) {
    let current: CompareBlock | null = null
    for (let lesson = 1; lesson <= lessonCount.value; lesson += 1) {
      const mine = visibleMine.value.filter(slot => (
        slot.weekday === day && lesson >= slot.lesson_start && lesson <= slot.lesson_end
      ))
      const partner = visiblePartner.value.filter(slot => (
        slot.weekday === day && lesson >= slot.lesson_start && lesson <= slot.lesson_end
      ))
      if (!mine.length && !partner.length) {
        if (current) result.push(current)
        current = null
        continue
      }
      const signature = `${mine.map(compareSlotSignature).sort().join(';')}::${partner.map(compareSlotSignature).sort().join(';')}`
      if (current && current.end === lesson - 1 && current.key === `${day}-${signature}`) {
        current.end = lesson
        current.sameRoom ||= sameRoomAt(day, lesson)
      } else {
        if (current) result.push(current)
        current = {
          key: `${day}-${signature}`,
          day,
          start: lesson,
          end: lesson,
          mine,
          partner,
          sameRoom: sameRoomAt(day, lesson),
        }
      }
    }
    if (current) result.push(current)
  }
  return result
})

function compareBlockNames(block: CompareBlock) {
  return [...new Set(block.mine.map(slot => slot.name).filter(Boolean))]
}

function compareBlockPartnerNames(block: CompareBlock) {
  return [...new Set(block.partner.map(slot => slot.name).filter(Boolean))]
}

function compareBlockName(block: CompareBlock) {
  const mine = compareBlockNames(block)
  const partner = compareBlockPartnerNames(block)
  return (mine.length ? mine : partner).join('、') || '课程'
}

function compareBlockPartnerName(block: CompareBlock) {
  const mine = compareBlockNames(block).join('、')
  const partner = compareBlockPartnerNames(block).join('、')
  return partner && partner !== mine ? partner : ''
}

function compareBlockClass(block: CompareBlock) {
  if (block.mine.length && block.partner.length) return 'schedule-compare-block--both'
  return block.mine.length ? 'schedule-compare-block--mine' : 'schedule-compare-block--partner'
}

function compareBlockStyle(block: CompareBlock) {
  return {
    gridColumn: String(block.day + 2),
    gridRow: `${block.start + 1} / span ${block.end - block.start + 1}`,
  }
}

function compareBlockTitle(block: CompareBlock) {
  const parts: string[] = []
  if (block.mine.length) {
    parts.push(`我：${[...new Set(block.mine.map(slot => `${slot.name}${slot.location ? ` · ${slot.location}` : ''}`))].join('、')}`)
  }
  if (block.partner.length) {
    parts.push(`TA：${[...new Set(block.partner.map(slot => `${slot.name}${slot.location ? ` · ${slot.location}` : ''}`))].join('、')}`)
  }
  return parts.join(' / ')
}

function cellClass(kind: CellKind) {
  return `schedule-cell--${kind}`
}

function courseClass(side: CourseSide) {
  return `schedule-course--${side}`
}

function weekText(slot: ScheduleSlot) {
  if (!slot.weeks.length) return '周次未记录'
  if (props.week === null) return `${formatWeeks(slot.weeks)} 周`
  return `第 ${props.week} 周`
}

function lessonRange(start: number, end: number) {
  return start === end ? `第 ${start} 节` : `第 ${start}–${end} 节`
}

// ---------- 拖动课程卡片：换星期/节次，拖底部调整节数 ----------
type DragKind = 'move' | 'resize'
interface DragTarget { weekday: number; start: number; end: number }
interface DragState {
  kind: DragKind
  index: number
  pointerId: number
  startX: number
  startY: number
  grabOffset: number
  span: number
  active: boolean
  target: DragTarget | null
  name: string
  location: string
  weeks: string
  width: number
  height: number
  originX: number
  originY: number
  grabOffsetX: number
  grabOffsetY: number
}

const drag = ref<DragState | null>(null)
const boardRef = ref<HTMLElement | null>(null)
const gridRef = ref<HTMLElement | null>(null)
const pointerPoint = ref({ x: 0, y: 0 })
const floatPoint = ref({ x: 0, y: 0, vx: 0, vy: 0 })
const floatTilt = ref(0)
const ghostRect = ref<{ left: string; top: string; width: string; height: string } | null>(null)
const targetOccupied = ref(false)
const blurBoxes = ref<{ left: string; top: string; width: string; height: string }[]>([])
const settlingIndex = ref<number | null>(null)
let settlingTimer: number | undefined
let floatFrame: number | undefined
let viewportListening = false
let suppressClickUntil = 0

/** 用命中测试定位指针下的格子：卡片浮在网格上方，取坐标下第一个 cell。 */
function cellAt(x: number, y: number) {
  for (const element of document.elementsFromPoint(x, y)) {
    if (!(element instanceof Element)) continue
    const cell = element.closest<HTMLElement>('.schedule-cell')
    if (!cell) continue
    const day = Number(cell.dataset.day)
    const lesson = Number(cell.dataset.lesson)
    if (Number.isInteger(day) && Number.isInteger(lesson) && lesson >= 1) return { day, lesson }
  }
  return null
}

function detachDragListeners() {
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
  window.removeEventListener('pointercancel', onDragCancel)
  if (viewportListening) {
    window.removeEventListener('scroll', updateBlurBoxes, true)
    window.removeEventListener('resize', updateBlurBoxes)
    viewportListening = false
  }
}

function updateBlurBoxes() {
  const rect = boardRef.value?.getBoundingClientRect()
  if (!rect) {
    blurBoxes.value = []
    return
  }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const pad = 8
  const top = Math.max(0, rect.top - pad)
  const bottom = Math.min(vh, rect.bottom + pad)
  const left = Math.max(0, rect.left - pad)
  const right = Math.min(vw, rect.right + pad)
  const boxes: { left: string; top: string; width: string; height: string }[] = []
  if (top > 0) boxes.push({ left: '0px', top: '0px', width: `${vw}px`, height: `${top}px` })
  if (bottom < vh) boxes.push({ left: '0px', top: `${bottom}px`, width: `${vw}px`, height: `${vh - bottom}px` })
  if (left > 0) boxes.push({ left: '0px', top: `${top}px`, width: `${left}px`, height: `${bottom - top}px` })
  if (right < vw) boxes.push({ left: `${right}px`, top: `${top}px`, width: `${vw - right}px`, height: `${bottom - top}px` })
  blurBoxes.value = boxes
}

function bindViewportWatch() {
  if (viewportListening) return
  viewportListening = true
  window.addEventListener('scroll', updateBlurBoxes, true)
  window.addEventListener('resize', updateBlurBoxes)
}

/**
 * 浮卡不是硬跟鼠标：用弹簧追目标点，保留一点滞后。
 * 快速右移时浮卡落在指针左侧并轻微左倾，松手后自然回到指针下方。
 */
function startFloatLoop() {
  if (floatFrame !== undefined) return
  const tick = () => {
    const point = floatPoint.value
    const dx = pointerPoint.value.x - point.x
    const dy = pointerPoint.value.y - point.y
    const vx = point.vx + (dx * 0.22 - point.vx) * 0.6
    const vy = point.vy + (dy * 0.22 - point.vy) * 0.6
    const crossesX = dx * (pointerPoint.value.x - (point.x + vx)) < 0
    const crossesY = dy * (pointerPoint.value.y - (point.y + vy)) < 0
    const nextX = crossesX ? pointerPoint.value.x : point.x + vx
    const nextY = crossesY ? pointerPoint.value.y : point.y + vy
    const near = Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25 && Math.abs(vx) < 0.15 && Math.abs(vy) < 0.15
    const targetTilt = Math.max(-10, Math.min(10, -dx * 0.16))
    floatTilt.value += (targetTilt - floatTilt.value) * 0.24
    floatPoint.value = near
      ? { x: pointerPoint.value.x, y: pointerPoint.value.y, vx: 0, vy: 0 }
      : { x: nextX, y: nextY, vx: crossesX ? 0 : vx, vy: crossesY ? 0 : vy }
    floatFrame = window.requestAnimationFrame(tick)
  }
  floatFrame = window.requestAnimationFrame(tick)
}

function stopFloatLoop() {
  if (floatFrame !== undefined) {
    window.cancelAnimationFrame(floatFrame)
    floatFrame = undefined
  }
}

function beginCourseDrag(event: PointerEvent, course: CourseBlock, kind: DragKind) {
  if (!props.editable || props.slotMoving || props.addingLesson || course.side !== 'single') return
  // 触屏拖拽会与横向滚动冲突，暂只支持鼠标/触控笔，触屏保留点击编辑。
  if (event.button !== 0 || event.pointerType === 'touch') return
  const slot = course.slot
  const span = slot.lesson_end - slot.lesson_start + 1
  const cell = kind === 'move' ? cellAt(event.clientX, event.clientY) : null
  const cardElement = (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.schedule-course')
  const cardRect = cardElement?.getBoundingClientRect()
  drag.value = {
    kind,
    index: course.index,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    grabOffset: cell ? Math.min(Math.max(cell.lesson - slot.lesson_start, 0), span - 1) : 0,
    span,
    active: false,
    target: null,
    name: slot.name,
    location: slot.location ?? '',
    weeks: weekText(slot),
    width: cardRect?.width ?? 140,
    height: cardRect?.height ?? 120,
    originX: cardRect?.left ?? event.clientX,
    originY: cardRect?.top ?? event.clientY,
    grabOffsetX: cardRect ? event.clientX - cardRect.left : 0,
    grabOffsetY: cardRect ? event.clientY - cardRect.top : 0,
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
  window.addEventListener('pointercancel', onDragCancel)
}

function onDragMove(event: PointerEvent) {
  const state = drag.value
  if (!state || event.pointerId !== state.pointerId) return
  if (!state.active) {
    if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 5) return
    state.active = true
    pointerPoint.value = { x: event.clientX - state.grabOffsetX, y: event.clientY - state.grabOffsetY }
    floatPoint.value = { x: state.originX, y: state.originY, vx: 0, vy: 0 }
    floatTilt.value = 0
    document.body.classList.add('schedule-dragging')
    startFloatLoop()
    bindViewportWatch()
    updateBlurBoxes()
  }
  pointerPoint.value = { x: event.clientX - state.grabOffsetX, y: event.clientY - state.grabOffsetY }
  const slot = props.slots[state.index]
  const cell = cellAt(event.clientX, event.clientY)
  if (!slot || !cell) return
  const maxLesson = lessonCount.value
  if (state.kind === 'move') {
    const start = Math.min(Math.max(cell.lesson - state.grabOffset, 1), Math.max(1, maxLesson - state.span + 1))
    state.target = { weekday: cell.day, start, end: Math.min(maxLesson, start + state.span - 1) }
  } else {
    state.target = {
      weekday: slot.weekday,
      start: slot.lesson_start,
      end: Math.min(Math.max(cell.lesson, slot.lesson_start), maxLesson),
    }
  }
  updateGhostRect()
}

function endCourseDrag(event: PointerEvent, commit: boolean) {
  const state = drag.value
  const wasActive = Boolean(state?.active)
  const slot = state ? props.slots[state.index] : undefined
  const target = state?.target
  const willMove = Boolean(
    commit
    && wasActive
    && slot
    && target
    && !(target.weekday === slot.weekday
      && target.start === slot.lesson_start
      && target.end === slot.lesson_end),
  )
  detachDragListeners()
  stopFloatLoop()
  floatTilt.value = 0
  ghostRect.value = null
  document.body.classList.remove('schedule-dragging')
  blurBoxes.value = []
  drag.value = null
  if (!state || event.pointerId !== state.pointerId || !wasActive) return
  suppressClickUntil = performance.now() + 400
  if (!willMove || !slot || !target) return
  settlingIndex.value = state.index
  window.clearTimeout(settlingTimer)
  settlingTimer = window.setTimeout(() => {
    if (settlingIndex.value === state.index) settlingIndex.value = null
  }, 520)
  emit('move', state.index, target.weekday, target.start, target.end)
}

function onDragEnd(event: PointerEvent) {
  endCourseDrag(event, true)
}

function onDragCancel(event: PointerEvent) {
  endCourseDrag(event, false)
}

function onCoursePointerDown(event: PointerEvent, course: CourseBlock) {
  beginCourseDrag(event, course, 'move')
}

function onResizePointerDown(event: PointerEvent, course: CourseBlock) {
  event.preventDefault()
  beginCourseDrag(event, course, 'resize')
}

function onCourseClick(course: CourseBlock) {
  if (props.planStyles) {
    emit('planFocus', course.index)
    return
  }
  if (!props.editable || performance.now() < suppressClickUntil) return
  emit('edit', course.index)
}

onBeforeUnmount(() => {
  detachDragListeners()
  stopFloatLoop()
  window.clearTimeout(settlingTimer)
  document.body.classList.remove('schedule-dragging')
})

const draggingIndex = computed(() => (drag.value?.active ? drag.value.index : -1))
const dragActive = computed(() => Boolean(drag.value?.active))
const dragTarget = computed(() => (drag.value?.active ? drag.value.target : null))
const floatingStyle = computed(() => {
  const state = floatPoint.value
  const dragState = drag.value
  const targetWidth = ghostRect.value ? Number.parseFloat(ghostRect.value.width) : null
  const targetHeight = ghostRect.value ? Number.parseFloat(ghostRect.value.height) : null
  const baseWidth = targetWidth ?? dragState?.width ?? 240
  const width = Math.min(baseWidth, Math.max(160, window.innerWidth * 0.52))
  const baseHeight = targetHeight ?? dragState?.height ?? 120
  const height = Math.min(baseHeight, window.innerHeight * 0.72)
  const tiltCap = height > 220 ? 6 : 9
  const tilt = Math.max(-tiltCap, Math.min(tiltCap, floatTilt.value))
  const speed = Math.hypot(state.vx, state.vy)
  const scale = Math.min(height > 220 ? 1.035 : 1.065, (height > 220 ? 1.012 : 1.025) + speed * 0.0025)
  return {
    width: `${Math.max(40, width)}px`,
    height: `${Math.max(48, height)}px`,
    transform: `translate3d(${state.x}px, ${state.y}px, 0) rotate(${tilt}deg) scale(${scale})`,
    transformOrigin: dragState ? `${dragState.grabOffsetX}px ${dragState.grabOffsetY}px` : 'top left',
  }
})
const floatingCardClass = computed(() => (
  targetOccupied.value ? 'schedule-drag-float--crowded' : 'schedule-drag-float--free'
))
const ghostStateClass = computed(() => (
  targetOccupied.value ? 'schedule-course--ghost--crowded' : 'schedule-course--ghost--free'
))
const floatingMeta = computed(() => {
  const state = drag.value
  if (!state) return ''
  const target = state.target
  const range = target ? `${days[target.weekday]} · ${lessonRange(target.start, target.end)}` : '拖动中…'
  if (state.kind === 'resize') return `调整节次 · ${range}`
  return `${state.location || '未填写地点'} · ${range}`
})

function isDropTarget(day: number, lesson: number) {
  const target = dragTarget.value
  return Boolean(target && target.weekday === day && lesson >= target.start && lesson <= target.end)
}

function isCalendarFocused(day: number, lesson: number) {
  const target = props.focusedCalendar
  return Boolean(target && target.weekday === day && lesson >= target.start && lesson <= target.end)
}

function updateGhostRect() {
  const target = dragTarget.value
  const grid = gridRef.value
  if (!target || !grid) {
    ghostRect.value = null
    targetOccupied.value = false
    return
  }
  const start = grid.querySelector<HTMLElement>(`.schedule-cell[data-day="${target.weekday}"][data-lesson="${target.start}"]`)
  const end = grid.querySelector<HTMLElement>(`.schedule-cell[data-day="${target.weekday}"][data-lesson="${target.end}"]`)
  if (!start || !end) return
  const gridBox = grid.getBoundingClientRect()
  const startBox = start.getBoundingClientRect()
  const endBox = end.getBoundingClientRect()
  const laneInfo = targetLaneInfo(target)
  const occupied = targetHasOverlap(target)
  const lanes = Math.max(laneInfo.lanes, occupied ? 2 : 1)
  const lane = laneInfo.lane
  targetOccupied.value = occupied
  const inset = 3
  const laneWidth = startBox.width / lanes
  ghostRect.value = {
    left: `${startBox.left - gridBox.left + lane * laneWidth + inset}px`,
    top: `${startBox.top - gridBox.top + inset}px`,
    width: `${Math.max(24, laneWidth - inset * 2)}px`,
    height: `${Math.max(0, endBox.bottom - startBox.top - inset * 2)}px`,
  }
}

function targetHasOverlap(target: DragTarget) {
  const state = drag.value
  if (!state) return false
  return props.slots.some((slot, index) => (
    index !== state.index
    && slot.weekday === target.weekday
    && visibleInWeek(slot)
    && slot.lesson_start <= target.end
    && slot.lesson_end >= target.start
  ))
}

function targetLaneInfo(target: DragTarget) {
  const state = drag.value
  if (!state) return { lane: 0, lanes: 1 }
  const dragged = props.slots[state.index]
  if (!dragged) return { lane: 0, lanes: 1 }
  const intervals = props.slots
    .map((slot, index) => ({ slot, index }))
    .filter(({ slot }) => slot.weekday === target.weekday && visibleInWeek(slot))
    .filter(({ index }) => index !== state.index)
    .map(({ slot, index }) => ({
      index,
      start: slot.lesson_start,
      end: slot.lesson_end,
    }))
  intervals.push({
    index: state.index,
    start: target.start,
    end: target.end,
  })
  intervals.sort((a, b) => a.start - b.start)
  const ends: number[] = []
  let draggedLane = 0
  for (const interval of intervals) {
    let lane = ends.findIndex(end => end < interval.start)
    if (lane === -1) lane = ends.length
    ends[lane] = interval.end
    if (interval.index === state.index) draggedLane = lane
  }
  return { lane: draggedLane, lanes: Math.max(1, ends.length) }
}

const ghostStyle = computed(() => ghostRect.value ?? { display: 'none' })

const ghost = computed(() => {
  const state = drag.value
  if (!state?.active || !state.target) return null
  return { name: state.name, target: state.target }
})

// ---------- 网格底部内嵌“添加一节” ----------
const nextPeriod = computed(() => (props.timing ? nextSchedulePeriod(props.timing) : null))
const addRowVisible = computed(() => {
  if (!props.editable || !props.timing) return false
  return props.timing.periods.length === lessonCount.value && props.timing.periods.length < MAX_LESSON
})
</script>

<template>
  <div ref="boardRef" class="schedule-board" :class="{ 'schedule-board--compact': compact, 'schedule-board--compare': comparing, 'schedule-board--drag-active': dragActive }">
    <div class="schedule-board__scroll">
      <div class="schedule-grid" ref="gridRef" :class="{ 'schedule-grid--add-row': addRowVisible }" :style="gridStyle"
        @pointerleave="hoveredDay = null">
        <div class="schedule-corner" :style="{ gridColumn: '1', gridRow: '1' }">
          <span>节次 / 时间</span>
          <small v-if="dateLabels.length && week === null" class="schedule-corner__week">第 {{ displayWeek }} 周</small>
        </div>
        <div
          v-for="(day, index) in days"
          :key="day"
          class="schedule-day"
          :class="{ 'schedule-day--weekend': index > 4, 'schedule-day--active': activeDay === index, 'schedule-day--selectable': freeSelectable }"
          :style="{ gridColumn: String(index + 2), gridRow: '1' }"
          :role="freeSelectable ? 'button' : undefined"
          :tabindex="freeSelectable ? 0 : undefined"
          :aria-label="freeSelectable ? `选中${day}这一列` : undefined"
          :title="freeSelectable ? `选中${day}这一列，再点空闲格发出邀请` : dateTitle(index)"
          @click="selectDay(index)"
          @keydown.enter.prevent="selectDay(index)"
          @pointerenter="onDayEnter(index)"
        >
          <span>{{ day }}</span>
          <small>{{ index < 5 ? '工作日' : '周末' }}</small>
          <small v-if="dateLabels.length" class="schedule-day__date">{{ dateLabels[index] }}</small>
        </div>

        <div
          v-if="activeDay !== null"
          class="schedule-column-highlight"
          :style="{ gridColumn: String(activeDay + 2), gridRow: `1 / span ${lessonCount + 1}` }"
          aria-hidden="true"
        ></div>

        <div
          v-for="lesson in lessonCount"
          :key="`time-${lesson}`"
          class="schedule-time"
          :class="[segmentClassAt(lesson), { 'schedule-time--segment-start': segmentStartsAt(lesson) }]"
          :style="{ gridColumn: '1', gridRow: String(lesson + 1) }"
        >
          <span v-if="segmentLabelAt(lesson)" class="schedule-time__segment">{{ segmentLabelAt(lesson) }}</span>
          <strong>{{ String(lesson).padStart(2, '0') }}</strong>
          <span>第{{ lesson }}节</span>
          <small v-if="timing?.periods[lesson - 1]">{{ timing.periods[lesson - 1][0] }}–{{ timing.periods[lesson - 1][1] }}</small>
        </div>

        <component
          v-for="cell in cells"
          :is="cellComponent(cell)"
          :key="`${cell.day}-${cell.lesson}`"
          class="schedule-cell"
          :class="[cellClass(cell.kind), {
            'schedule-cell--segment-start': cell.segmentStart,
            'schedule-cell--drop-target': isDropTarget(cell.day, cell.lesson),
            'schedule-cell--free-selectable': freeSelectable && cell.kind === 'both-free',
            'schedule-cell--active-day': activeDay === cell.day,
            'schedule-cell--selected-free': isSelectedFree(cell.day, cell.lesson),
            'schedule-cell--calendar-focus': isCalendarFocused(cell.day, cell.lesson),
          }]"
          :style="{ gridColumn: String(cell.day + 2), gridRow: String(cell.lesson + 1) }"
          :data-day="cell.day"
          :data-lesson="cell.lesson"
          :type="cellComponent(cell) === 'button' ? 'button' : undefined"
          :aria-label="planStyles && cell.kind === 'both-free' ? `${days[cell.day]}第${cell.lesson}节找课` : editable
            ? `${days[cell.day]}第${cell.lesson}节：添加课程或日程`
            : (freeSelectable && cell.kind === 'both-free' ? `${days[cell.day]}第${cell.lesson}节：双方空闲，点按邀请 TA` : undefined)"
          @click="onCellClick(cell, $event)"
          @pointerdown="onCellPointerDown(cell, $event)"
          @pointerenter="onCellPointerEnter(cell, $event)"
          @pointerleave="onCellPointerLeave(cell)"
        ><span v-if="editable || (planStyles && cell.kind === 'both-free')" class="schedule-cell__add" aria-hidden="true">＋</span></component>

        <template v-if="compareMode">
          <article
            v-for="block in compareBlocks"
            :key="`compare-${block.key}-${block.start}`"
            class="schedule-compare-block"
            :class="compareBlockClass(block)"
            :style="compareBlockStyle(block)"
            :title="compareBlockTitle(block)"
          >
            <span class="schedule-compare-block__name">{{ compareBlockName(block) }}</span>
            <span v-if="compareBlockPartnerName(block)" class="schedule-compare-block__partner">TA · {{ compareBlockPartnerName(block) }}</span>
            <span v-if="block.sameRoom" class="schedule-compare-block__same" title="同教室同时间" aria-label="同教室同时间"></span>
          </article>
        </template>

        <template v-else>
          <article
            v-for="block in calendarBlocks"
            :key="block.key"
            class="schedule-course schedule-calendar-block"
            :class="{ 'schedule-calendar-block--focus': focusedCalendar && focusedCalendar.weekday === block.weekday && focusedCalendar.start <= block.end && focusedCalendar.end >= block.start }"
            :style="calendarBlockStyle(block)"
            :title="`${block.entry.title} · ${block.entry.starts_at.slice(0, 16).replace('T', ' ')}–${block.entry.ends_at.slice(11, 16)}`"
          >
            <span class="schedule-calendar-block__badge">{{ block.entry.appointment_id ? '已确认约定' : '个人日程' }}</span>
            <span class="schedule-course__name">{{ block.entry.title }}</span>
            <span class="schedule-course__location">{{ block.entry.location || '未填写地点' }}</span>
            <span class="schedule-course__week">{{ block.entry.starts_at.slice(11, 16) }}–{{ block.entry.ends_at.slice(11, 16) }}</span>
          </article>
          <component
            v-for="course in courseBlocks"
            :is="editable || planStyles ? 'button' : 'article'"
            :key="course.key"
            class="schedule-course"
            :class="[courseClass(course.side), {
              'schedule-course--event': course.slot.kind === 'event',
              'schedule-course--draggable': editable && !slotMoving,
              'schedule-course--dragging': draggingIndex === course.index && course.side === 'single',
              'schedule-course--settling': settlingIndex === course.index && course.side === 'single',
            }]"
            :style="blockStyle(course)"
            :data-plan-style="planStyles?.[course.index]"
            :type="editable || planStyles ? 'button' : undefined"
            :aria-label="editable ? `编辑${course.slot.name}` : undefined"
            :title="`${course.slot.name} · ${course.slot.location || '未填写地点'} · ${weekText(course.slot)}`"
            @click="onCourseClick(course)"
            @pointerdown="editable && onCoursePointerDown($event, course)"
          >
            <span v-if="planStyles && planStyles[course.index] !== 'planned'" class="text-[10px] font-bold">
              {{ planStyles[course.index] === 'reference' ? '原课表' : planStyles[course.index] === 'pending' ? '待筛选' : '冲突' }}
            </span>
            <span class="schedule-course__name">{{ course.slot.kind === 'event' ? '◷ ' : '' }}{{ course.slot.name }}</span>
            <span class="schedule-course__location">{{ course.slot.kind === 'event' && !editable ? '个人日程' : course.slot.location || '未填写地点' }}</span>
            <span class="schedule-course__week">{{ weekText(course.slot) }}</span>
            <span
              v-if="editable && course.side === 'single'"
              class="schedule-course__resize"
              aria-hidden="true"
              title="拖动调整结束节次"
              @click.stop
              @pointerdown.stop="onResizePointerDown($event, course)"
            ></span>
          </component>
        </template>

        <button
          v-for="invitationBlock in invitationBlocks"
          :key="`invitation-${invitationBlock.invitation.id}`"
          type="button"
          class="schedule-invitation"
          :class="{ 'schedule-invitation--focus': invitationBlock.invitation.id === focusedInvitationId }"
          :data-invitation-id="invitationBlock.invitation.id"
          :style="invitationBlock.style"
          :title="`${invitationBlock.invitation.title} · ${invitationHint(invitationBlock.invitation)}`"
          @click.stop="emit('invitation', invitationBlock.invitation.id)"
        >
          <span class="schedule-invitation__badge">邀请</span>
          <span class="schedule-invitation__name">{{ invitationBlock.invitation.title }}</span>
          <span class="schedule-invitation__hint">{{ invitationHint(invitationBlock.invitation) }}</span>
        </button>

        <div
          v-if="ghost"
          class="schedule-course schedule-course--ghost"
          :class="ghostStateClass"
          :style="ghostStyle"
          aria-hidden="true"
        >
          <span class="schedule-course__name">{{ ghost.name }}</span>
          <span class="schedule-course__location">{{ days[ghost.target.weekday] }} {{ lessonRange(ghost.target.start, ghost.target.end) }}</span>
        </div>

        <template v-if="addRowVisible">
          <div
            class="schedule-time schedule-add-row__time"
            :style="{ gridColumn: '1', gridRow: String(lessonCount + 2) }"
          >
            <strong>{{ String(lessonCount + 1).padStart(2, '0') }}</strong>
            <span>第{{ lessonCount + 1 }}节</span>
            <small v-if="nextPeriod">{{ nextPeriod[0] }}–{{ nextPeriod[1] }}</small>
          </div>
          <button
            type="button"
            class="schedule-add-row"
            :style="{ gridColumn: `2 / span ${days.length}`, gridRow: String(lessonCount + 2) }"
            :disabled="!nextPeriod || addingLesson"
            :title="nextPeriod ? `添加第 ${lessonCount + 1} 节 ${nextPeriod[0]}–${nextPeriod[1]}` : '当天剩余时间不足，无法再加一节'"
            @click="emit('addLesson')"
          >
            <template v-if="addingLesson">保存中…</template>
            <template v-else-if="nextPeriod">＋ 添加一节 <small>{{ nextPeriod[0] }}–{{ nextPeriod[1] }}</small></template>
            <template v-else>当天剩余时间不足，无法再加一节</template>
          </button>
        </template>
      </div>
    </div>

    <div v-if="!courseBlocks.length" class="schedule-board__empty">
      <span class="text-2xl">🌿</span>
      <span>{{ editable ? '点击空白格，开始添加课程或日程。' : '所选周次没有记录课程或日程。' }}</span>
    </div>

    <Teleport to="body">
      <Transition name="schedule-blur">
        <div v-if="dragActive" class="schedule-drag-blur" aria-hidden="true">
          <div
            v-for="(box, index) in blurBoxes"
            :key="`drag-blur-${index}`"
            class="schedule-drag-blur__piece"
            :style="box"
          ></div>
        </div>
      </Transition>
      <Transition name="schedule-float">
        <div v-if="dragActive" class="schedule-drag-float" :class="floatingCardClass" :style="floatingStyle" aria-hidden="true">
          <span class="schedule-drag-float__name">{{ drag?.name }}</span>
          <span class="schedule-drag-float__meta">{{ floatingMeta }}</span>
          <span class="schedule-drag-float__week">{{ drag?.weeks }}</span>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.schedule-board {
  overflow: hidden;
  border: 1px solid rgba(47, 125, 99, 0.12);
  border-radius: 1rem;
  background: rgba(255, 255, 255, 0.42);
}

.schedule-board__scroll {
  overflow-x: auto;
  padding: 0.65rem;
}

.schedule-grid {
  position: relative;
  display: grid;
  min-width: 760px;
  grid-template-columns: 5rem repeat(7, minmax(6.9rem, 1fr));
  grid-template-rows: 3.3rem repeat(var(--lesson-count), minmax(3.9rem, auto));
  gap: 0.35rem;
}

.schedule-grid--add-row {
  grid-template-rows: 3.3rem repeat(var(--lesson-count), minmax(3.9rem, auto)) auto;
}

.schedule-corner,
.schedule-day,
.schedule-time,
.schedule-cell,
.schedule-course {
  min-width: 0;
}

.schedule-corner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: #a5a0c2;
  font-size: 0.64rem;
}

.schedule-corner__week {
  margin-top: 0.15rem;
  color: #7569bd;
  font-size: 0.56rem;
  font-weight: 600;
}

.schedule-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border-radius: 0.85rem;
  background: rgba(244, 243, 251, 0.88);
  color: #493db0;
  font-size: 0.78rem;
  font-weight: 700;
}

.schedule-day small {
  margin-top: 0.15rem;
  color: #a5a0c2;
  font-size: 0.58rem;
  font-weight: 500;
}

.schedule-day .schedule-day__date {
  margin-top: 0.05rem;
  color: #7569bd;
  font-weight: 700;
}

.schedule-day--weekend {
  color: #9e6791;
  background: rgba(240, 166, 200, 0.13);
}

.schedule-day--selectable {
  cursor: pointer;
  transition: box-shadow 0.18s ease, transform 0.18s ease;
}

.schedule-day--selectable:hover,
.schedule-day--active {
  box-shadow: inset 0 0 0 2px #22c55e;
  transform: translateY(-1px);
}

.schedule-day--active {
  color: #15803d;
}

.schedule-column-highlight {
  position: relative;
  z-index: 8;
  border: 2px solid #22c55e;
  border-radius: 0.9rem;
  background: rgba(34, 197, 94, 0.055);
  box-shadow: 0 14px 32px rgba(22, 163, 74, 0.2), inset 0 0 0 1px rgba(255, 255, 255, 0.55);
  pointer-events: none;
  transform: translateY(-4px);
  animation: schedule-column-lift 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes schedule-column-lift {
  from { opacity: 0; transform: translateY(0) scale(0.99); }
  to { opacity: 1; transform: translateY(-4px) scale(1); }
}

.schedule-time {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding-right: 0.35rem;
  text-align: right;
}

.schedule-time--segment-start,
.schedule-cell--segment-start {
  border-top: 2px solid rgba(47, 125, 99, 0.2);
}

.schedule-time__segment {
  display: inline-block;
  align-self: flex-end;
  margin-bottom: 0.25rem;
  border-radius: 999px;
  padding: 0.12rem 0.35rem;
  background: #E2F3EE;
  color: #2F7D63;
  font-size: 0.56rem;
  font-weight: 700;
  line-height: 1;
}

.schedule-time--noon .schedule-time__segment { background: #FBF0DD; color: #C9853D; }
.schedule-time--afternoon .schedule-time__segment { background: #EBF5EF; color: #266651; }
.schedule-time--evening .schedule-time__segment { background: #FBE7D8; color: #9A5B25; }

.schedule-time strong {
  color: var(--sub);
  font-size: 0.72rem;
  line-height: 1;
}

.schedule-time span {
  margin-top: 0.28rem;
  color: #a5a0c2;
  font-size: 0.56rem;
  white-space: nowrap;
}

.schedule-time small {
  margin-top: 0.16rem;
  color: #706b8b;
  font-size: 0.53rem;
  line-height: 1.15;
  white-space: nowrap;
}

.schedule-cell {
  border: 1px solid rgba(47, 125, 99, 0.07);
  border-radius: 0.65rem;
  background: rgba(255, 255, 255, 0.56);
}

button.schedule-cell:hover { background: #eae8fa; border-color: #9787ea; }
.schedule-cell__add { color: #2F7D63; opacity: 0; font-size: 1rem; transition: opacity 0.16s ease; }
button.schedule-cell:hover .schedule-cell__add,
button.schedule-cell:focus-visible .schedule-cell__add { opacity: 0.55; }
button.schedule-cell:focus-visible, button.schedule-course:focus-visible { outline: 2px solid #493db0; outline-offset: 2px; }
button.schedule-cell--free-selectable { cursor: pointer; touch-action: none; user-select: none; }
button.schedule-cell--free-selectable:hover {
  background: rgba(74, 222, 128, 0.28);
  border-color: #22c55e;
  box-shadow: inset 0 0 0 1px rgba(34, 197, 94, 0.45);
}
.schedule-cell--selected-free {
  z-index: 1;
  background: rgba(34, 197, 94, 0.28) !important;
  border-color: #16a34a !important;
  box-shadow: inset 0 0 0 2px rgba(22, 163, 74, 0.8);
}
.schedule-cell--active-day { border-color: rgba(34, 197, 94, 0.2); }
.schedule-cell--different-weeks { background: repeating-linear-gradient(135deg, #f4f3fb 0 6px, #eae8fa 6px 12px); }

.schedule-cell--both-free {
  border-color: rgba(16, 185, 129, 0.13);
  background: rgba(167, 243, 208, 0.2);
}

.schedule-cell--one-busy {
  border-color: rgba(47, 125, 99, 0.1);
  background: rgba(234, 232, 250, 0.6);
}

.schedule-cell--both-busy {
  border-color: rgba(240, 166, 200, 0.15);
  background: rgba(240, 166, 200, 0.18);
}

.schedule-cell--same-room {
  border-color: rgba(245, 158, 11, 0.22);
  background: rgba(253, 230, 138, 0.34);
}

.schedule-cell--drop-target {
  border-color: rgba(217, 154, 22, 0.65);
  background: rgba(253, 230, 138, 0.3);
}

.schedule-cell--calendar-focus {
  z-index: 1;
  border-color: rgba(13, 148, 136, 0.62) !important;
  background: rgba(204, 251, 241, 0.58) !important;
  box-shadow: inset 0 0 0 2px rgba(13, 148, 136, 0.46), 0 0 0 4px rgba(20, 184, 166, 0.12);
  animation: calendar-cell-pulse 0.75s ease-in-out 3;
}

@keyframes calendar-cell-pulse {
  0%, 100% { box-shadow: inset 0 0 0 2px rgba(13, 148, 136, 0.35), 0 0 0 3px rgba(20, 184, 166, 0.08); }
  50% { box-shadow: inset 0 0 0 2px rgba(13, 148, 136, 0.7), 0 0 0 7px rgba(20, 184, 166, 0.18); }
}

/* 单人课表：空闲格默认是纸面留白，只有悬停时才出现操作色 */
.schedule-board:not(.schedule-board--compare) .schedule-cell {
  border-color: rgba(60, 50, 90, 0.055);
  border-radius: 0.3rem;
  background: rgba(255, 253, 251, 0.45);
}

.schedule-board:not(.schedule-board--compare) .schedule-cell--both-free {
  border-color: rgba(60, 50, 90, 0.045);
  background: transparent;
}

.schedule-board:not(.schedule-board--compare) .schedule-cell[data-day="5"],
.schedule-board:not(.schedule-board--compare) .schedule-cell[data-day="6"] {
  background: rgba(252, 248, 246, 0.6);
}

.schedule-board:not(.schedule-board--compare) button.schedule-cell:hover {
  background: #effaf4;
  border-color: rgba(16, 185, 129, 0.28);
}

.schedule-board:not(.schedule-board--compare) .schedule-cell__add {
  color: #16a34a;
}

.schedule-course {
  position: relative;
  z-index: 2;
  display: flex;
  min-height: 0;
  flex-direction: column;
  align-items: flex-start;
  justify-self: start;
  text-align: left;
  align-self: stretch;
  overflow: hidden;
  margin: 0.18rem;
  border: 1px solid rgba(47, 125, 99, 0.16);
  border-radius: 0.6rem;
  padding: 0.4rem 0.48rem;
  box-shadow: 0 2px 7px rgba(38, 53, 49, 0.035);
  user-select: none;
  -webkit-user-select: none;
}

.schedule-invitation {
  position: relative;
  z-index: 5;
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  align-self: stretch;
  justify-self: start;
  overflow: hidden;
  margin: 0.18rem;
  border: 1.5px dashed rgba(190, 139, 34, 0.65);
  border-radius: 0.65rem;
  padding: 0.42rem 0.5rem;
  background: rgba(255, 248, 226, 0.96);
  color: #75520d;
  text-align: left;
  box-shadow: 0 5px 14px rgba(127, 92, 18, 0.1);
}

.schedule-invitation:hover {
  background: #fffdf5;
  border-color: #b8861c;
}

.schedule-invitation__badge {
  font-size: 0.52rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #a06a0a;
}

.schedule-invitation__name {
  margin-top: 0.1rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.66rem;
  font-weight: 700;
}

.schedule-invitation__hint {
  margin-top: 0.08rem;
  font-size: 0.55rem;
  color: #9a7a36;
}

.schedule-invitation--focus {
  animation: schedule-invitation-pulse 0.7s ease-in-out 3;
  outline: 2px solid #f0b429;
  outline-offset: 2px;
}

@keyframes schedule-invitation-pulse {
  0%, 100% { box-shadow: 0 5px 14px rgba(127, 92, 18, 0.1); }
  50% { box-shadow: 0 0 0 5px rgba(240, 180, 41, 0.28), 0 8px 22px rgba(127, 92, 18, 0.2); }
}

.schedule-board--drag-active {
  border-color: rgba(217, 154, 22, 0.32);
  box-shadow: 0 22px 60px rgba(120, 78, 10, 0.15);
}

.schedule-course--draggable {
  cursor: grab;
}

.schedule-course--dragging {
  opacity: 0.14;
  transform: scale(0.985);
}

.schedule-course--settling {
  z-index: 3;
  animation: schedule-course-settle 0.46s cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes schedule-course-settle {
  0% { transform: translateY(-8px) scale(1.03); box-shadow: 0 18px 34px rgba(38, 53, 49, 0.18); }
  55% { transform: translateY(1px) scale(0.997); box-shadow: 0 5px 14px rgba(38, 53, 49, 0.06); }
  100% { transform: translateY(0) scale(1); box-shadow: 0 2px 7px rgba(38, 53, 49, 0.035); }
}

.schedule-course--ghost {
  position: absolute;
  z-index: 4;
  margin: 0;
  border: 2px dashed rgba(217, 154, 22, 0.72);
  background: rgba(253, 230, 138, 0.2);
  color: #75520d;
  pointer-events: none;
  box-shadow: none;
  transition: left 0.18s cubic-bezier(0.2, 0.8, 0.2, 1), top 0.18s cubic-bezier(0.2, 0.8, 0.2, 1), width 0.18s cubic-bezier(0.2, 0.8, 0.2, 1), height 0.18s cubic-bezier(0.2, 0.8, 0.2, 1), border-color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease;
  will-change: left, top, width, height;
  animation: schedule-ghost-breathe 1.4s ease-in-out infinite;
}

.schedule-course--ghost--free {
  box-shadow: 0 14px 30px rgba(180, 112, 12, 0.16);
}

.schedule-course--ghost--crowded {
  border-color: rgba(217, 154, 22, 0.9);
  background: rgba(253, 230, 138, 0.36);
  color: #6f4c08;
  box-shadow: 0 14px 30px rgba(180, 112, 12, 0.27);
}

.schedule-course--ghost--crowded .schedule-course__location {
  color: #8a620d;
}

@keyframes schedule-ghost-breathe {
  0%, 100% { opacity: 0.84; }
  50% { opacity: 1; }
}

.schedule-drag-blur {
  position: fixed;
  inset: 0;
  z-index: 45;
  pointer-events: none;
}

.schedule-drag-blur__piece {
  position: fixed;
  pointer-events: none;
  background: rgba(248, 247, 252, 0.18);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}

.schedule-drag-float {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 60;
  display: flex;
  width: min(15rem, 56vw);
  flex-direction: column;
  gap: 0.16rem;
  padding: 0.58rem 0.68rem;
  border: 1px solid rgba(217, 154, 22, 0.36);
  border-left: 3px solid #d99a16;
  border-radius: 0.65rem;
  background: #fff8e7;
  box-shadow: 0 20px 44px rgba(180, 112, 12, 0.22), 0 2px 8px rgba(120, 78, 10, 0.08);
  overflow: hidden;
  pointer-events: none;
  transform-origin: top left;
  will-change: transform;
  transition: width 0.16s ease, height 0.16s ease, box-shadow 0.18s ease, border-color 0.18s ease, background-color 0.18s ease;
}

.schedule-drag-float--free {
  border-color: rgba(217, 154, 22, 0.3);
  background: #fffaef;
}

.schedule-drag-float--crowded {
  border-color: rgba(217, 154, 22, 0.62);
  border-left-color: #c9870b;
  background: #fdf1d6;
  box-shadow: 0 12px 28px rgba(180, 112, 12, 0.28), 0 0 0 1px rgba(217, 154, 22, 0.24);
}

.schedule-drag-float__name {
  overflow: hidden;
  color: #7c4a06;
  font-size: 0.72rem;
  font-weight: 700;
  line-height: 1.28;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.schedule-drag-float__meta {
  overflow: hidden;
  color: #9a7333;
  font-size: 0.58rem;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.schedule-drag-float__week {
  margin-top: auto;
  padding-top: 0.16rem;
  color: #9a7333;
  font-size: 0.55rem;
  line-height: 1.2;
  white-space: nowrap;
}

.schedule-float-enter-active {
  transition: opacity 0.12s ease;
}

.schedule-float-enter-from {
  opacity: 0;
}

.schedule-float-leave-active {
  transition: opacity 0.18s ease;
}

.schedule-float-leave-to {
  opacity: 0;
}

.schedule-blur-enter-active {
  transition: opacity 0.08s ease;
}

.schedule-blur-leave-active {
  transition: opacity 0.18s ease;
}

.schedule-blur-enter-from,
.schedule-blur-leave-to {
  opacity: 0;
}

.schedule-course--ghost .schedule-course__location {
  color: #8a620d;
  opacity: 0.86;
}

.schedule-course__resize {
  position: absolute;
  bottom: 0.1rem;
  left: 50%;
  width: 2rem;
  height: 0.6rem;
  transform: translateX(-50%);
  cursor: ns-resize;
  touch-action: none;
}

.schedule-course__resize::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 1.4rem;
  height: 3px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: rgba(47, 125, 99, 0.32);
}

.schedule-course--event .schedule-course__resize::after {
  background: rgba(20, 184, 166, 0.36);
}

:global(body.schedule-dragging) {
  cursor: grabbing;
}

:global(body.schedule-dragging *) {
  cursor: grabbing !important;
  user-select: none;
}

.schedule-add-row {
  display: flex;
  min-height: 2.6rem;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  border: 1px dashed rgba(47, 125, 99, 0.45);
  border-radius: 0.65rem;
  background: rgba(47, 125, 99, 0.05);
  color: #493db0;
  font-size: 0.72rem;
  font-weight: 600;
  transition: background 0.16s ease, border-color 0.16s ease;
}

.schedule-add-row small {
  color: #706b8b;
  font-size: 0.62rem;
  font-weight: 500;
}

.schedule-add-row:hover:not(:disabled) {
  border-color: #2F7D63;
  background: rgba(47, 125, 99, 0.12);
}

.schedule-add-row:disabled {
  cursor: not-allowed;
  opacity: 0.65;
}

.schedule-add-row:focus-visible {
  outline: 2px solid #493db0;
  outline-offset: 2px;
}

.schedule-course--single,
.schedule-course--mine {
  border-color: rgba(47, 125, 99, 0.16);
  border-left: 3px solid #2F7D63;
  background: #f2effd;
  color: #3f3498;
}

.schedule-course--single:hover {
  border-color: rgba(47, 125, 99, 0.3);
  background: #eeebfd;
}

.schedule-course--partner {
  border-color: rgba(240, 166, 200, 0.34);
  border-right: 3px solid #e88ab8;
  background: #fdf1f7;
  color: #6e3155;
}

.schedule-course--event {
  border: 1.5px dashed rgba(20, 184, 166, 0.55);
}

.schedule-course--single.schedule-course--event {
  border-color: rgba(20, 184, 166, 0.5);
  border-left: 3px solid #14b8a6;
  background: #effaf7;
  color: #0f766e;
}

.schedule-calendar-block {
  z-index: 5;
  border: 1px solid rgba(20, 184, 166, 0.35);
  border-left: 3px solid #14b8a6;
  background: #eafaf5;
  color: #0f766e;
  pointer-events: none;
  box-shadow: 0 8px 20px rgba(15, 118, 110, 0.08);
}

.schedule-calendar-block__badge {
  color: #0f766e;
  font-size: 0.52rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  opacity: 0.78;
}

.schedule-calendar-block .schedule-course__location,
.schedule-calendar-block .schedule-course__week {
  color: #4d8f84;
}

.schedule-calendar-block--focus {
  outline: 2px solid rgba(13, 148, 136, 0.62);
  outline-offset: 2px;
  animation: calendar-block-pulse 0.75s ease-in-out 3;
}

@keyframes calendar-block-pulse {
  0%, 100% { box-shadow: 0 8px 20px rgba(15, 118, 110, 0.08), 0 0 0 2px rgba(20, 184, 166, 0.08); }
  50% { box-shadow: 0 12px 28px rgba(15, 118, 110, 0.16), 0 0 0 6px rgba(20, 184, 166, 0.16); }
}

.schedule-course__name {
  display: -webkit-box;
  overflow: hidden;
  width: 100%;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: 0.7rem;
  font-weight: 700;
  line-height: 1.3;
}

.schedule-course__location,
.schedule-course__week {
  display: block;
  overflow: hidden;
  width: 100%;
  margin-top: 0.2rem;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #756d96;
  font-size: 0.56rem;
  line-height: 1.25;
  opacity: 0.92;
}

.schedule-course--single.schedule-course--event .schedule-course__location,
.schedule-course--single.schedule-course--event .schedule-course__week {
  color: #4d8f84;
}

.schedule-course__week {
  margin-top: auto;
  padding-top: 0.12rem;
  opacity: 0.8;
}

.schedule-board__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  border-top: 1px solid rgba(47, 125, 99, 0.08);
  padding: 1.4rem 1rem;
  color: #6e698c;
  font-size: 0.78rem;
}

.schedule-board--compact .schedule-grid {
  grid-template-rows: 2.8rem repeat(var(--lesson-count), minmax(3.2rem, auto));
}

.schedule-board--compact .schedule-grid--add-row {
  grid-template-rows: 2.8rem repeat(var(--lesson-count), minmax(3.2rem, auto)) auto;
}

/* 对比模式：把两张高饱和课程卡压成低饱和的“共享格子 + 双侧色条” */
.schedule-board--compare .schedule-cell {
  border-color: transparent;
  border-radius: 0.52rem;
  background: rgba(255, 255, 255, 0.72);
}

.schedule-board--compare .schedule-cell--both-free {
  border-color: transparent;
  background: #f1faf4;
}

.schedule-board--compare .schedule-cell--one-busy {
  border-color: transparent;
  background: rgba(47, 125, 99, 0.045);
}

.schedule-board--compare .schedule-cell--both-busy {
  border-color: transparent;
  background: rgba(240, 166, 200, 0.08);
}

.schedule-board--compare .schedule-cell--different-weeks {
  border-color: transparent;
  background: repeating-linear-gradient(135deg, #faf9fe 0 8px, #f1effa 8px 16px);
}

.schedule-board--compare .schedule-cell--same-room {
  position: relative;
  border-color: transparent;
  background: rgba(245, 158, 11, 0.065);
}

.schedule-board--compare .schedule-cell--same-room::after {
  content: '';
  position: absolute;
  top: 0.32rem;
  right: 0.32rem;
  width: 0.32rem;
  height: 0.32rem;
  border-radius: 999px;
  background: #e7a91b;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.7);
  pointer-events: none;
}

.schedule-board--compare .schedule-course {
  padding: 0.34rem 0.4rem;
  border-radius: 0.45rem;
  box-shadow: none;
}

.schedule-board--compare .schedule-course--mine {
  border: 1px solid rgba(47, 125, 99, 0.16);
  border-left: 3px solid #2F7D63;
  background: rgba(47, 125, 99, 0.14);
  color: #4136a0;
}

.schedule-board--compare .schedule-course--partner {
  border: 1px solid rgba(240, 166, 200, 0.24);
  border-right: 3px solid #e88ab8;
  background: rgba(240, 166, 200, 0.2);
  color: #6f3454;
}

.schedule-board--compare .schedule-course--event {
  border-style: dashed;
}

.schedule-board--compare .schedule-course__name {
  font-size: 0.64rem;
  line-height: 1.2;
  -webkit-line-clamp: 2;
}

.schedule-board--compare .schedule-course__location,
.schedule-board--compare .schedule-course__week {
  display: none;
}

.schedule-board--compare .schedule-day {
  background: rgba(248, 247, 252, 0.9);
}

.schedule-board--compare .schedule-column-highlight {
  border-width: 1.5px;
  background: rgba(34, 197, 94, 0.035);
  box-shadow: 0 12px 26px rgba(22, 163, 74, 0.13), inset 0 0 0 1px rgba(255, 255, 255, 0.6);
}

/* 对比模式：把两侧课程合并成一块，左右色条表示人 */
.schedule-compare-block {
  position: relative;
  z-index: 2;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  align-items: flex-start;
  align-self: stretch;
  justify-self: stretch;
  overflow: hidden;
  margin: 0.18rem;
  border-radius: 0.48rem;
  padding: 0.34rem 0.42rem;
  text-align: left;
  gap: 0.1rem;
}

.schedule-compare-block--mine {
  border: 1px solid rgba(47, 125, 99, 0.18);
  border-left: 3px solid #2F7D63;
  background: #f2effd;
}

.schedule-compare-block--partner {
  border: 1px solid rgba(240, 166, 200, 0.3);
  border-right: 3px solid #e88ab8;
  background: #fdf1f7;
}

.schedule-compare-block--both {
  border: 1px solid rgba(47, 125, 99, 0.14);
  border-left: 3px solid #2F7D63;
  border-right: 3px solid #e88ab8;
  background: linear-gradient(90deg, #f2effd, #f7effa 48%, #fdf1f7);
}

.schedule-compare-block__name {
  display: -webkit-box;
  overflow: hidden;
  width: 100%;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: #3f3498;
  font-size: 0.65rem;
  font-weight: 700;
  line-height: 1.22;
}

.schedule-compare-block--partner .schedule-compare-block__name {
  color: #6f3454;
}

.schedule-compare-block--both .schedule-compare-block__name {
  color: #413866;
}

.schedule-compare-block__partner {
  overflow: hidden;
  width: 100%;
  color: #9a5678;
  font-size: 0.56rem;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.schedule-compare-block__same {
  position: absolute;
  top: 0.34rem;
  right: 0.4rem;
  width: 0.34rem;
  height: 0.34rem;
  border-radius: 999px;
  background: #e7a91b;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.8);
}
</style>
