// 仅用于安卓隔离回归。产物单独生成到 app/build，不写入 dist 或正式 assets。
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = fileURLToPath(new URL('../', import.meta.url))
const readOnly = process.argv.includes('--read-only')
const outDir = fileURLToPath(new URL(readOnly ? '../android/app/build/plannerReadOnly/public/' : '../android/app/build/plannerFixture/public/', import.meta.url))

function installAdapter(api) {
  const owner = '00000000-0000-4000-8000-000000000119'
  const term = '2026-2'
  const now = '2026-12-25T08:00:00Z'
  const courses = [
    ['A101', '材料化学', '02', '林老师', '周四1-2节', '4-207', 3, 1],
    ['A102', '化工原理', '01', '叶老师', '周三3-4节', '6-110', 2, 3],
    ['A103', '环境化学', '01', '沈老师', '周五3-4节', '3-201', 4, 3],
  ].map(([code, name, group, teacher, time, location, weekday, lesson_start], i) => ({
    id: String(i + 1).padStart(64, '0'), code, name, group, teacher, time, location,
    credits: '2', category: '主修课程', campus: '下沙', capacity: 50, audience: '', warning: '',
    slots: [{ name, weekday, lesson_start, lesson_end: lesson_start + 1, location, campus: '下沙', weeks: [1, 2, 3] }],
  }))
  const notice = { term, title: '隔离演练 · 第一轮选课通知', rounds: ['第一轮选课'], warnings: [],
    revision: 1, url: '', attachment_url: '', course_count: courses.length, updated_at: now }
  const plan = { term, owner_id: owner, courses, course_ids: courses.map(c => c.id), revision: 1, updated_at: now }
  const responses = {
    '/auth/refresh': { access_token: 'test.' + btoa(JSON.stringify({ sub: owner })) + '.test' },
    '/auth/me': { id: owner, role: 'member', username: 'fixture', display_name: '模拟成员' },
    '/educlient/grade-snapshot': { owner_id: owner, grades: [], revision: 0, synced_at: null },
    '/educlient/preselection/notices': { items: [notice], sync_note: '', checked_at: now },
    ['/educlient/preselection/catalog/' + term]: { notice, courses },
    ['/educlient/preselection/plan/' + term]: plan,
  }
  api.defaults.adapter = async config => {
    if (config.method === 'put' && config.url === '/educlient/preselection/plan/' + term) {
      plan.course_ids = JSON.parse(config.data).course_ids
      plan.courses = courses.filter(c => plan.course_ids.includes(c.id))
      plan.revision++
    }
    const data = responses[config.url] || { items: [] }
    return { status: 200, statusText: 'OK', config, headers: {}, data: { success: true, data } }
  }
}

let injected = false
await build({
  root, configFile: false, mode: 'app',
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  define: {
    'import.meta.env.VITE_API_BASE_URL': JSON.stringify('https://qa.invalid/api/v1'),
    'import.meta.env.VITE_PLANNER_READ_ONLY': JSON.stringify(String(readOnly)),
    'import.meta.env.VITE_PLANNER_FIXTURE': 'true',
  },
  plugins: [vue(), {
    name: 'isolated-enrollment-test',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/api/client.ts')) return
      injected = true
      return source + '\n;(' + installAdapter.toString() + ')(api)\n'
    },
    transformIndexHtml(html) {
      // 本机 Edge 与安卓演练都使用打包的字体，不联系外部字体服务。
      html = html.replace('<script src="/fonts/loader.js"></script>', '<link rel="stylesheet" href="/fonts/fonts.css">')
      return html.replace('<title>啫喱小站</title>', readOnly ? '<title>小站只读核对</title>' : '<title>小站选课演练</title>').replace('<head>', `<head>
        <meta http-equiv="Content-Security-Policy" content="connect-src 'self'; img-src 'self' data:; font-src 'self' data:; script-src 'self' 'unsafe-inline'; frame-src 'none'">
        <script>
          localStorage.setItem('auth_session','1')
          history.replaceState(null,'','/educlient?system=zstu&plan=1')
        </script>`)
    },
  }],
  build: { outDir, emptyOutDir: true, copyPublicDir: false, assetsDir: 'planner-fixture' },
})
if (!injected) throw new Error('测试适配器未加载')
await writeFile(outDir + (readOnly ? 'planner-readonly.marker' : 'planner-fixture.marker'), '')
