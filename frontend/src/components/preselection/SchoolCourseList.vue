<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { headcount, type SchoolRow } from '@/utils/enrollmentReview'

const props = defineProps<{
  rows: SchoolRow[]
  pages?: { id: string; name: string }[]
  matchingRow?: string
}>()
const filter = defineModel<string>({ required: true })
const list = ref<HTMLDivElement>()
const scrolled = ref(false)
const query = computed(() => filter.value.trim().toLowerCase())
const visible = computed(() => !query.value ? props.rows : props.rows.filter(r =>
  [r.course, r.code, r.group, r.teacher, r.time, r.campus, r.location, r.state]
    .some(s => s?.toLowerCase().includes(query.value))))
const codes = computed(() => new Set(props.rows.map(r => r.code.trim())))
const count = (items: SchoolRow[]) => codes.value.has('') ? items.length + ' 条记录'
  : new Set(items.map(r => r.code.trim())).size + ' 门课程'
const total = computed(() => count(props.rows))
const showing = computed(() => query.value ? count(visible.value) : total.value)
const appendFrom = shallowRef<Set<string>>()
// 只在用户请求追加、旧课号都保留且确有新增时认定到达末尾。加载中也会暂时收不到翻页控件。
const atEnd = ref(false)
watch([codes, () => props.pages], ([current, pages]) => {
  if (pages?.length) atEnd.value = false
  const from = appendFrom.value
  if (!from || current.size <= from.size || current.has('') || from.has('')) return
  atEnd.value = pages?.length === 0 && [...from].every(code => current.has(code))
  appendFrom.value = undefined
})
function trackPage(name: string) {
  appendFrom.value = /^(点此查看更多|加载更多|查看更多课程)$/.test(name) ? codes.value : undefined
}
function top() {
  list.value?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}
watch(query, () => {
  if (list.value) list.value.scrollTop = 0
  scrolled.value = false
})
function fill(row: SchoolRow) {
  return Math.max(0, Math.min(100, Number(row.taken) / Number(row.capacity) * 100)) + '%'
}
</script>

<template>
  <div class="catalogue">
    <div v-if="rows.length" class="results">
      <p class="result-count text-sm font-bold" role="status" aria-atomic="true">
        <span v-if="query">匹配 </span><span :key="showing" class="quantity">{{ showing }}</span>
        <span v-if="query" class="font-normal text-faint"> / {{ total }}</span>
      </p>
      <label class="filter">
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2 5h16M5 10h10M8 15h4"/></svg>
        <input v-model="filter" class="input" type="search" aria-label="筛选当前列表" placeholder="筛选当前列表" />
      </label>
    </div>
    <div v-if="rows.length && !visible.length" class="empty">
      <p role="status">当前列表没有匹配项。</p>
      <button type="button" class="btn-sm" @click="filter = ''">清空筛选</button>
    </div>
    <div v-else-if="visible.length" ref="list" class="scroll" tabindex="0" role="region" aria-label="浏览课程"
      @scroll="scrolled = !!list && list.scrollTop > list.clientHeight">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">学校选课列表</caption>
        <thead><tr><th v-for="c in ['课程 / 教学班', '教师 / 时间', '人数', '状态', '操作']" :key="c" scope="col">{{ c }}</th></tr></thead>
        <tbody>
          <tr v-for="(r, index) in visible" :key="r.id" :class="{ match: matchingRow === r.id, folded: r.action === 'expand' }"
            :style="{ '--delay': Math.min(index, 6) * 26 + 'ms' }">
            <td :colspan="r.action === 'expand' ? 4 : 1">
              <div class="course">
                <strong>{{ r.course || r.group }}</strong>
                <span v-if="r.code" class="code">{{ r.code }}</span>
              </div>
              <p v-if="r.group && r.group !== r.course" class="detail">{{ r.group }}</p>
              <p v-if="matchingRow === r.id" class="text-xs font-bold text-primary-700">课号与教学班相同，请核对</p>
            </td>
            <template v-if="r.action !== 'expand'">
              <td class="teacher">
                {{ r.teacher || '—' }}
                <p class="detail">{{ [r.time, r.campus, r.location].filter(Boolean).join(' · ') }}</p>
              </td>
              <td class="seats">
                {{ headcount(r) || '—' }}
                <div v-if="r.taken && Number(r.taken) >= 0 && Number(r.capacity) > 0" class="meter" aria-hidden="true">
                  <span :class="{ full: Number(r.taken) >= Number(r.capacity) }" :style="{ width: fill(r) }"></span>
                </div>
              </td>
              <td class="state">
                <span :class="{ positive: r.state === '可选' || r.state === '已选', caution: /满|超容量|筛选/.test(r.state) }">{{ r.state || '—' }}</span>
              </td>
            </template>
            <td class="actions">
              <button v-if="r.action === 'expand'" type="button" class="expand" data-enrollment-action="expand" :data-item="r.id">
                展开教学班
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
              </button>
              <slot v-else :row="r" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="rows.length || pages?.length" class="tail">
      <p :role="atEnd ? 'status' : undefined" aria-atomic="true" class="inline-flex items-center gap-1.5">
        <svg v-if="atEnd" class="done" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="10" cy="10" r="9" fill="var(--mint-soft)" stroke="none"/><path d="m5.5 10 3 3 6-6"/>
        </svg>
        {{ atEnd ? '已加载全部 ' + total : '已加载 ' + total }}
      </p>
      <button v-for="page in pages" :key="page.id" type="button" class="btn-sm-primary page" :data-item="page.id"
        data-enrollment-action="page" @click="trackPage(page.name)">{{ page.name }}</button>
      <button v-if="scrolled" type="button" class="to-top" @click="top">回到顶部 ↑</button>
    </div>
  </div>
</template>

<style scoped>
.catalogue { min-width: 0; container-type: inline-size; }
.results, .tail, .empty { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.results { justify-content: space-between; padding-block: 16px 10px; }
.result-count { border-left: 4px solid var(--mint); padding-left: 9px; line-height: 1.2; }
.quantity { display: inline-block; font-variant-numeric: tabular-nums; }
.filter { display: flex; align-items: center; position: relative; width: min(15rem, 52%); color: var(--faint); }
.filter svg { position: absolute; left: 10px; pointer-events: none; }
.filter input { height: 38px; padding: 0 8px 0 32px; font-size: 13px; background: var(--paper); }
.filter input::placeholder { color: var(--faint); }
.empty { justify-content: center; padding: 2rem 0; font-size: 14px; color: var(--sub); }
.scroll { max-height: clamp(22rem, 57dvh, 40rem); overflow: auto; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; border-block: 1px solid var(--line); }
.scroll:focus-visible { outline: 2px solid var(--sky); outline-offset: 2px; }
table { table-layout: fixed; border-collapse: separate; border-spacing: 0; overflow-wrap: anywhere; }
th { position: sticky; top: 0; z-index: 1; padding: 10px 12px; background: var(--paper-deep); color: var(--sub); font-size: 12px; }
th:first-child { width: 28%; }
th:nth-child(2) { width: 23%; }
th:nth-child(3) { width: 16%; }
th:nth-child(4) { width: 15%; }
th:last-child, .actions { text-align: right; }
td { padding: 14px 12px; line-height: 1.6; }
tr + tr td { border-top: 1px dashed var(--line); }
.folded td { padding-block: 9px; }
tbody tr:hover { background: var(--paper); }
tbody tr.match { background: var(--mint-soft); }
.course { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; }
.course strong { font-size: 15px; }
.code { font: 12px/1.6 ui-monospace, monospace; background: var(--paper-deep); padding: 1px 6px; border-radius: 6px; color: var(--sub); }
.detail { font-size: 12px; color: var(--sub); margin-top: 3px; }
.seats, .state, .actions, .expand { font-size: 13px; }
.meter { overflow: hidden; width: 90%; height: 5px; background: var(--paper-deep); border-radius: 99px; margin-top: 6px; }
.meter span { display: block; height: 100%; border-radius: inherit; background: var(--mint); }
.meter .full { background: var(--orange); }
.state span { display: inline-block; padding: 3px 9px; border-radius: 10px; background: var(--paper-deep); color: var(--sub); font-weight: bold; }
.state .positive { background: var(--mint-soft); color: var(--sky); }
.state .caution { background: var(--honey-soft); color: var(--ink); }
.actions :deep(button) { max-width: 100%; white-space: normal; }
.expand, .to-top { display: inline-flex; justify-content: center; align-items: center; gap: 4px; color: var(--sky); font-weight: bold; min-height: 36px; }
.expand:hover, .to-top:hover { text-decoration: underline; text-underline-offset: 4px; }
.tail { padding-top: 14px; color: var(--sub); font-size: 13px; gap: 6px 14px; }
.tail p { margin-right: auto; }
.page { min-height: 36px; padding-inline: 16px; }
.done { color: var(--sky); }
@container (max-width: 800px) {
  .scroll { max-height: 62dvh; }
  table, tbody { display: block; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tbody tr { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 8px; padding: 15px 2px; align-items: center; }
  tbody tr + tr { border-top: 1px dashed var(--line-strong); }
  tr + tr td { border: 0; }
  td, .folded td { padding: 0; }
  .teacher, tr:not(.folded) .actions:has(p) { grid-column: 1 / -1; }
  .teacher { grid-row: 2; }
  .seats { grid-column: 1; }
  .actions { grid-column: 2; }
  tr:not(.folded) .actions { max-width: 8rem; justify-self: end; }
  tr:not(.folded) .actions:has(p) { max-width: none; }
  .actions:empty { display: none; }
  .state { grid-column: 2; grid-row: 1; justify-self: end; max-width: 7rem; }
  .expand, .to-top, .page { min-height: 42px; }
  .meter { max-width: 10rem; }
  .folded .actions { max-width: 6rem; }
  .filter { min-width: 9.6rem; }
}
@container (max-width: 285px) {
  .results { align-items: stretch; flex-direction: column; }
  .filter { width: 100%; }
}
@media (prefers-reduced-motion: no-preference) {
  tbody tr { animation: row-in .32s var(--ease-out) var(--delay) backwards; transition: background-color .18s; }
  .quantity, .done, .to-top { animation: rise .3s var(--ease-out); }
  .meter span { transform-origin: left; animation: fill .5s var(--ease-out); transition: width .3s; }
  .expand svg, .page { transition: transform .2s var(--ease-out); }
  .expand:hover svg { transform: translateY(3px); }
  .page:hover { transform: translateY(-2px); }
  .page:active { transform: scale(.96); }
  @keyframes row-in { from { opacity: 0; transform: translateY(12px); } }
  @keyframes rise { from { opacity: .25; transform: translateY(5px); } }
  @keyframes fill { from { transform: scaleX(0); } }
}
</style>
