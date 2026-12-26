<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { request } from '@/api/client'
import { listSelectionNotices, type CourseOption, type SelectionNotice } from '@/api/preselection'
import { useDialog } from '@/composables/useDialog'
import { useAuthStore } from '@/stores/auth'
import ListedCapacity from './preselection/ListedCapacity.vue'

type Preview = { notice: SelectionNotice; sample: CourseOption[]; base_revision: number; digest: string }
type Action = 'sync' | 'preview' | 'publish'
const auth = useAuthStore()
const owner = auth.user?.id
const noticeUrl = /^https:\/\/(?:jwc|jsjxy)\.zstu\.edu\.cn\/info\/[0-9]+\/[0-9]+\.html?$/
const { showConfirm } = useDialog()
const notices = shallowRef<Awaited<ReturnType<typeof listSelectionNotices>>>()
const loading = ref(false)
const listError = ref('')
const busy = ref<Action | null>(null)
const manual = ref(false)
const form = reactive({ url: '', title: '', year: '', half: '', published_on: '', rounds: '' })
const upload = ref<HTMLInputElement>()
const file = shallowRef<File | null>(null)
const preview = shallowRef<Preview>()
const error = ref('')
const result = ref('')
let disposed = false

onBeforeUnmount(() => { disposed = true })

function current() {
  return !disposed && !!owner && auth.user?.id === owner && auth.isAdmin
}

function resetPreview() {
  preview.value = undefined
  result.value = ''
  error.value = ''
}
watch([form, file, manual], resetPreview, { flush: 'sync' })
watch(manual, () => { file.value = null }, { flush: 'sync' })

async function refresh() {
  if (!current() || loading.value) return
  loading.value = true
  listError.value = ''
  try {
    const data = await listSelectionNotices()
    if (current()) notices.value = data
  } catch (e) {
    if (current()) listError.value = e instanceof Error ? e.message : '通知列表加载失败'
  } finally {
    loading.value = false
  }
}
onMounted(refresh)

function fillNotice(item: SelectionNotice) {
  const [year, half] = item.term.split('-')
  manual.value = true
  Object.assign(form, {
    year, half, url: item.url, title: item.title, published_on: item.published_on,
    rounds: item.rounds.join('\n'),
  })
  file.value = null
  if (upload.value) upload.value.value = ''
  resetPreview()
}

function selectFile(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  resetPreview()
  file.value = null
  if (!selected) return
  const limit = /\.zip$/i.test(selected.name) ? 50 : 12
  if (!/\.(?:xlsx?|zip)$/i.test(selected.name) || !selected.size || selected.size > limit * 1024 * 1024) {
    input.value = ''
    error.value = '请选择校方 ZIP 附件（最多 50 MiB）或 XLS、XLSX 课程表（最多 12 MiB）。'
    return
  }
  file.value = selected
}

function post<T>(action: Action, data: FormData | { url?: string }) {
  return request<T>({
    method: 'POST', url: '/admin/preselection/' + action, data, timeout: 90_000,
    headers: data instanceof FormData ? { 'Content-Type': 'multipart/form-data' } : undefined,
  }, { networkOnly: true })
}

async function submit(action: Action) {
  if (!current() || busy.value || loading.value) return
  const url = form.url.trim()
  const draft = preview.value
  const sheet = file.value
  result.value = ''
  error.value = ''
  if (url && !noticeUrl.test(url)) {
    error.value = '链接仅支持教务处或计算机学院的公开 HTTPS 通知。教务平台内的通知请留空链接。'
    return
  }
  busy.value = action
  try {
    if (action === 'sync') {
      const response = await post<{ note: string; notice: SelectionNotice | null }>('sync', url ? { url } : {})
      if (!current()) return
      if (response.notice) result.value = response.note || response.notice.title
      else error.value = response.note || '未取得可同步的通知，请核对原文或手动补录。'
    } else {
      if (!sheet || !form.title.trim()) {
        error.value = '请填写通知标题并选择课程信息表。'
        return
      }
      const data = new FormData()
      data.set('term', form.year + '-' + form.half)
      data.set('title', form.title.trim())
      data.set('url', url)
      data.set('published_on', form.published_on)
      data.set('rounds', form.rounds.trim())
      data.set('file', sheet)
      if (action === 'preview') {
        preview.value = undefined
        const parsed = await post<Preview>('preview', data)
        if (current()) preview.value = parsed
        return
      }
      if (!draft) return
      const { notice, base_revision, digest } = draft
      const change = base_revision ? '将更新该学期现有目录。' : ''
      const confirmed = await showConfirm('向小站成员发布《' + notice.title + '》及 '
        + notice.course_count + ' 个教学班？' + change + '人工发布的目录不会被自动同步覆盖。')
      if (!confirmed || !current() || preview.value !== draft) return
      data.set('base_revision', String(base_revision))
      data.set('digest', digest)
      const published = await post<SelectionNotice>('publish', data)
      if (!current()) return
      preview.value = undefined
      file.value = null
      if (upload.value) upload.value.value = ''
      result.value = '已发布《' + published.title + '》，共 ' + published.course_count + ' 个教学班。'
    }
    await refresh()
  } catch (e) {
    if (!current()) return
    preview.value = undefined
    error.value = e instanceof Error ? e.message : '请求失败，请稍后重试。'
    if (action === 'publish') error.value += ' 请刷新核对发布结果，重新预览后再操作。'
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <section class="mt-8 min-w-0 border-t border-dashed border-ink/20 pt-6 [overflow-wrap:anywhere]" aria-labelledby="selection-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="selection-heading" class="font-display text-lg font-bold text-ink">选课通知与课程目录</h2>
      <button type="button" class="btn-sm" :disabled="loading || !!busy" @click="refresh">
        {{ loading ? '正在刷新…' : '刷新通知' }}
      </button>
    </div>
    <p class="mt-1 text-sm text-sub">发布到教务助手，供成员安排预选课表。正式选课由本人在教务系统确认。</p>
    <p v-if="listError" role="alert" class="mt-2 text-sm text-red-700">{{ listError }}</p>
    <div v-if="notices" class="mt-3 text-sm text-sub">
      <p v-if="notices.checked_at" class="text-xs">上次检查 {{ new Date(notices.checked_at).toLocaleString('zh-CN') }}</p>
      <p v-if="notices.sync_note && !result && !error" class="mt-1">{{ notices.sync_note }}</p>
      <ul v-if="notices.items.length" class="mt-2 max-h-60 divide-y divide-dashed divide-ink/20 overflow-y-auto">
        <li v-for="item in notices.items" :key="item.term" class="flex flex-wrap items-center gap-2 py-2">
          <div class="min-w-0 flex-1 basis-52">
            <a v-if="noticeUrl.test(item.url)" :href="item.url" target="_blank" rel="noopener noreferrer" class="font-bold text-primary underline underline-offset-4">{{ item.title }}</a>
            <span v-else class="font-bold text-ink">{{ item.title }}</span>
            <p v-if="!item.url || !item.attachment_url" class="mt-1 text-xs">请登录教务平台，按标题核对通知和附件。</p>
            <p class="mt-1 text-xs">{{ item.published_on || '日期待核对' }} · {{ item.course_count ? item.course_count + ' 个教学班' : '待补课程表' }} · 第 {{ item.revision }} 版</p>
            <p v-if="item.retained_from" class="mt-1 text-xs">通知已更新，仍沿用此前的目录，请核对是否需要补录。</p>
          </div>
          <button type="button" class="btn-sm-primary" :disabled="!!busy || loading" @click="fillNotice(item)">补录该学期</button>
        </li>
      </ul>
      <p v-else-if="!listError" class="mt-2">尚未发布选课通知。</p>
    </div>
    <form class="glass-card mt-4 min-w-0 p-4 sm:p-5" @submit.prevent="submit(manual ? 'preview' : 'sync')">
      <fieldset :disabled="!!busy || loading" class="min-w-0 space-y-4">
        <legend class="sr-only">选课通知来源</legend>
        <div class="flex flex-wrap gap-2">
          <button type="button" :class="manual ? 'btn-sm' : 'btn-sm-primary'" :aria-pressed="!manual" @click="manual = false">教务处同步</button>
          <button type="button" :class="manual ? 'btn-sm-primary' : 'btn-sm'" :aria-pressed="manual" @click="manual = true">手动补录</button>
        </div>
        <label class="block min-w-0">
          <span class="label">通知原文链接（可选）</span>
          <input v-model="form.url" type="url" maxlength="256" class="input min-w-0"
            :placeholder="manual ? '仅填写公开通知网址' : '留空时自动查找最新选课通知'" />
        </label>
        <p v-if="!manual" class="text-xs leading-relaxed text-sub">
          留空时检查公开通知并提取课程表。启用服务器专用 WebVPN 会话后，定时任务会另行检查教务平台内的通知。
          指定链接仅限教务处或计算机学院的公开通知。请勿粘贴登录后或 WebVPN 中的网址。同步失败时可手动补录。
        </p>
        <template v-else>
          <p class="text-xs leading-relaxed text-sub">通知只在教务系统里可见时，请留空原文链接。不要粘贴登录后或 WebVPN 中的网址。</p>
          <label class="block">
            <span class="label">通知标题</span>
            <input v-model="form.title" class="input" required maxlength="180" placeholder="关于2026-2027学年第一学期选课的通知" />
          </label>
          <div class="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
            <label class="min-w-0">
              <span class="label">学年起始年</span>
              <input v-model="form.year" class="input" required inputmode="numeric" pattern="20[0-9]{2}" maxlength="4" placeholder="如 2026" />
            </label>
            <label class="min-w-0">
              <span class="label">学期</span>
              <select v-model="form.half" required class="input">
                <option value="" disabled>选择学期</option>
                <option value="1">第一学期</option>
                <option value="2">第二学期</option>
              </select>
            </label>
            <label class="min-w-0">
              <span class="label">原文发布日期</span>
              <input v-model="form.published_on" type="date" required class="input min-w-0" />
            </label>
          </div>
          <label class="block">
            <span class="label">选课时间（可选）</span>
            <textarea v-model="form.rounds" class="input" rows="3" maxlength="2000" placeholder="按原文填写，每行一轮，注明开始与结束时间"></textarea>
          </label>
          <label class="block min-w-0">
            <span class="label">校方附件（ZIP 最多 50 MiB，XLS 或 XLSX 最多 12 MiB）</span>
            <input ref="upload" type="file" required accept=".zip,.xls,.xlsx" class="block w-full min-w-0 max-w-full text-sm text-sub" @change="selectFile" />
          </label>
          <p class="rounded-xl bg-honey-soft p-3 text-xs leading-relaxed text-ink">
            可直接上传校方的“附件.zip”，系统只读取其中的课程信息表。请勿上传个人选课记录。补录的目录不会被自动覆盖。
          </p>
        </template>
        <p v-if="error" role="alert" class="text-sm text-red-700">{{ error }}</p>
        <p v-if="result" role="status" class="rounded-xl bg-mint-soft p-3 text-sm text-ink">{{ result }}</p>
        <div v-if="preview" class="space-y-3 border-t border-dashed border-ink/20 pt-4" aria-live="polite">
          <h3 class="font-bold text-ink">发布前核对 · {{ preview.notice.course_count }} 个教学班</h3>
          <p class="text-sm text-sub">{{ preview.notice.title }} · {{ preview.notice.attachment }}</p>
          <p v-if="preview.notice.sheet_name !== preview.notice.attachment" class="text-sm font-semibold">识别到的表格 · {{ preview.notice.sheet_name }}</p>
          <ul v-if="preview.notice.warnings.length" class="max-h-40 overflow-auto rounded-xl bg-honey-soft p-3 text-sm">
            <li v-for="(warning, i) in preview.notice.warnings" :key="i">{{ warning }}</li>
          </ul>
          <ul class="divide-y divide-dashed divide-ink/20 text-sm">
            <li v-for="course in preview.sample" :key="course.id" class="py-2">
              <p class="font-bold text-ink">{{ course.name }} · {{ course.code }} {{ course.group }}</p>
              <p class="text-sub">{{ [course.teacher, course.time, course.campus, course.location].filter(Boolean).join(' · ') || '时间地点待定' }}</p>
              <ListedCapacity :capacity="course.capacity" />
              <p v-if="course.warning" class="text-red-700">{{ course.warning }}</p>
            </li>
          </ul>
          <p class="text-xs text-faint">这里只展示部分教学班。修改表单或换文件后需要重新预览。</p>
          <button type="button" class="btn-primary" :disabled="!preview.notice.course_count" @click="submit('publish')">
            {{ busy === 'publish' ? '等待确认或发布中…' : '确认发布目录' }}
          </button>
        </div>
        <button v-else type="submit" class="btn-sm-primary">
          {{ manual ? (busy ? '正在解析…' : '预览课程目录') : (busy ? '正在同步…' : '立即同步') }}
        </button>
      </fieldset>
    </form>
  </section>
</template>
