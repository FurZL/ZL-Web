<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useGradeSync } from '@/stores/gradeSync'
import { useAuthStore } from '@/stores/auth'
import { academicAvailable, openAcademic } from '@/utils/schoolAcademic'
import { useSchoolRoute } from '@/utils/schoolSession'

const sync = useGradeSync()
const auth = useAuthStore()
const schoolRoute = useSchoolRoute(() => auth.user?.id ?? '')
const opening = ref(false)
const schoolError = ref('')
const student = ref('')
const year = ref('')
const semester = ref('')
const records = computed(() => sync.snapshot?.grades ?? [])
const years = computed(() => [...new Set(records.value.map(row => row.year).filter(Boolean))].sort().reverse())
const terms = computed(() => [...new Set(records.value.map(row => row.semester).filter(Boolean))].sort())
const rows = computed(() => sync.snapshot?.synced_at ? records.value.filter(row =>
  (!year.value || row.year === year.value) && (!semester.value || row.semester === semester.value)) : null)
const officialGrades = computed(() => (sync.route === 'direct' ? 'https://jwglxt.zstu.edu.cn' : 'https://jwglxt-443.webvpn.zstu.edu.cn') +
  '/jwglxt/cjcx/cjcx_cxDgXscj.html?gnmkdm=N305005&layout=default')

onMounted(() => { void sync.refresh() })
async function openGrades(event: MouseEvent) {
  const owner = auth.user?.id
  if (!event.isTrusted || !owner || opening.value) return
  opening.value = true
  schoolError.value = ''
  try {
    await openAcademic({ owner, route: schoolRoute.value, type: 'grades' })
  } catch (reason) {
    if (auth.user?.id === owner) schoolError.value = reason instanceof Error ? reason.message : '无法打开学校成绩查询。'
  } finally {
    opening.value = false
  }
}
function enable() {
  sync.permission(true, student.value)
  student.value = ''
}
const columns = [
  ['year', '学年'], ['semester', '学期'], ['course_code', '课程代码'], ['course_name', '课程名称'],
  ['credits', '学分'], ['score', '成绩'], ['grade_point', '绩点'],
] as const

function numeric(text: string) {
  const value = text.trim()
  return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN
}

const summary = computed(() => {
  let totalScore = 0, scores = 0, points = 0, credits = 0
  for (const row of rows.value ?? []) {
    const score = numeric(row.score)
    if (Number.isFinite(score)) {
      totalScore += score
      scores++
    }
    const credit = numeric(row.credits), point = numeric(row.grade_point)
    if (credit > 0 && Number.isFinite(credit) && Number.isFinite(point)) {
      points += credit * point
      credits += credit
    }
  }
  return { average: scores ? (totalScore / scores).toFixed(2) : '—', gpa: credits ? (points / credits).toFixed(2) : '—' }
})

function csvCell(value: string) {
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value
  return '"' + safe.replace(/"/g, '""') + '"'
}

function exportCsv() {
  if (!rows.value?.length) return
  const lines = [columns.map(([, label]) => label), ...rows.value.map(row => columns.map(([key]) => row[key]))]
  const content = lines.map(line => line.map(csvCell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '啫喱教务成绩.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <section class="glass-card mb-5 p-5 sm:p-6" aria-labelledby="local-grades-heading">
    <h2 id="local-grades-heading" class="scroll-mt-24 text-lg font-bold text-ink">我的成绩</h2>
    <p v-if="sync.snapshot?.synced_at" class="mt-2 text-sm text-sub">上次同步：<time :datetime="sync.snapshot.synced_at">{{ new Date(sync.snapshot.synced_at).toLocaleString('zh-CN') }}</time></p>
    <p v-else-if="sync.snapshot" class="mt-2 text-sm text-sub">暂无成绩。在电脑开启同步后，手机也可查看。</p>
    <div v-if="academicAvailable" class="mt-4 flex flex-wrap items-center gap-3">
      <select v-model="schoolRoute" class="input w-auto py-1.5 text-sm" aria-label="成绩查询线路" :disabled="opening">
        <option value="webvpn">学校 WebVPN</option><option value="campus">校内直连</option>
      </select>
      <button type="button" class="btn-primary" :disabled="opening || !auth.user?.id" @click="openGrades">在学校查成绩</button>
      <p class="w-full text-sm text-sub">在校方页面查看，不上传成绩。同步需在电脑端另行授权。</p>
      <p v-if="schoolError" class="w-full text-sm text-red-700" role="alert">{{ schoolError }}</p>
    </div>
    <form v-else-if="sync.extension && !sync.enabled" class="mt-4 flex flex-wrap items-end gap-3" @submit.prevent="enable">
      <label class="label">本人学号<input v-model.trim="student" class="input mt-1" required pattern="[A-Za-z0-9\-]{4,32}" maxlength="32" autocomplete="off" /></label>
      <label class="label">登录线路
        <select v-model="sync.route" class="input mt-1" aria-label="登录线路"><option value="webvpn">学校 WebVPN（校外推荐）</option><option value="direct">教务系统直连（仅校内网络）</option></select>
      </label>
      <button type="submit" class="btn-primary" data-grade-permission="enable">在此浏览器开启自动同步</button>
      <p class="w-full text-xs text-sub">开启后，打开小站时会核对教务学号，将全部成绩保存到小站账号「{{ auth.user?.displayName || auth.user?.username }}」。需要你登录或刷脸时会打开学校窗口。</p>
    </form>
    <div v-else-if="sync.enabled" class="mt-4 flex flex-wrap items-center gap-3">
      <span class="text-sm text-sub">此浏览器已开启自动同步</span>
      <button class="btn-ghost" :disabled="sync.busy" @click="sync.retry">立即同步</button>
      <button v-if="sync.busy" class="btn-ghost" @click="sync.cancel">取消等待</button>
      <button class="btn-ghost" data-grade-permission="disable" @click="sync.permission(false)">关闭本机自动同步</button>
    </div>
    <p v-else class="mt-3 text-sm text-sub">电脑可<a href="/downloads/furzl-school-helper.zip" download class="underline">下载教务助手扩展</a>，解压后在 Edge 或 Chrome 的扩展管理页选择「加载已解压的扩展」，再刷新本页。也可<a :href="officialGrades" target="_blank" rel="noopener noreferrer" class="underline">在学校窗口查成绩</a>。</p>
    <p v-if="sync.progress" class="mt-3 text-sm text-sub" role="status">{{ sync.progress }}</p>
    <p v-if="sync.error" class="mt-3 text-sm text-red-700" role="alert">{{ sync.error }}</p>
    <div v-if="records.length" class="mt-4 flex flex-wrap items-end gap-3">
      <label class="label">学年<select v-model="year" class="input mt-1" aria-label="学年"><option value="">全部学年</option><option v-for="y in years" :key="y">{{ y }}</option></select></label>
      <label class="label">学期<select v-model="semester" class="input mt-1" aria-label="学期"><option value="">全部学期</option><option v-for="t in terms" :key="t">{{ t }}</option></select></label>
      <button v-if="rows?.length" type="button" class="btn-ghost" @click="exportCsv">导出 CSV</button>
    </div>
    <p v-if="rows && !rows.length" class="mt-3 text-sm text-sub" role="status">所选学年和学期暂无成绩。</p>
    <template v-else-if="rows">
      <p class="mt-4 text-sm font-semibold text-ink" role="status">{{ rows.length }} 条成绩 · 平均分 {{ summary.average }} · 加权平均绩点 {{ summary.gpa }}</p>
      <p class="mt-1 text-xs text-sub">平均分只计数字成绩。平均绩点按有绩点记录的正学分加权。</p>
      <div class="mt-3 max-h-96 overflow-auto">
        <table class="w-full whitespace-nowrap text-left text-sm">
          <caption class="sr-only">学期成绩明细</caption>
          <thead><tr><th v-for="[key, label] in columns" :key="key" scope="col" class="border-b p-2">{{ label }}</th></tr></thead>
          <tbody><tr v-for="(row, index) in rows" :key="index">
            <td v-for="[key] in columns" :key="key" class="border-b border-primary-100 p-2">{{ row[key] || '—' }}</td>
          </tr></tbody>
        </table>
      </div>
    </template>
  </section>
</template>
