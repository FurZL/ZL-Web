<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { request } from '@/api/client'
import UserAvatar from '@/components/UserAvatar.vue'
import RoleSelect from '@/components/admin/RoleSelect.vue'
import type { AdminUser, AdminUserDetail } from '@/types'
import { useAuthStore } from '@/stores/auth'
import { useDialog } from '@/composables/useDialog'

const auth = useAuthStore()
const { showConfirm } = useDialog()

const tab = ref<'pending' | 'all'>('pending')
const users = ref<AdminUser[]>([])
const pending = ref<AdminUser[]>([])
const searchQuery = ref('')
const page = ref(1)
const pageSize = ref(8)
const total = ref(0)
const pageSizeOptions = [5, 8, 10, 15, 20] as const
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))
const loading = ref(false)
const error = ref('')
const acting = ref<string | null>(null)
const roleSelections = ref<Record<string, string>>({})
const detailOpen = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const detailUser = ref<AdminUserDetail | null>(null)

async function openDetail(u: AdminUser) {
  detailOpen.value = true
  detailLoading.value = true
  detailError.value = ''
  detailUser.value = { ...u, third_party_bindings: [] }
  try {
    detailUser.value = await request<AdminUserDetail>({
      method: 'GET',
      url: `/admin/users/${u.id}`,
    })
  } catch (e) {
    detailError.value = e instanceof Error ? e.message : '加载用户详情失败'
  } finally {
    detailLoading.value = false
  }
}

function closeDetail() {
  detailOpen.value = false
}

const providerLabel: Record<string, string> = {
  qq: 'QQ 登录',
  vds: 'VDS 账户',
}

const shown = computed(() => (tab.value === 'pending' ? pending.value : users.value))

async function load(targetPage = page.value) {
  loading.value = true
  error.value = ''
  page.value = targetPage
  const q = searchQuery.value.trim() || undefined
  try {
    const [a, p] = await Promise.all([
      request<{ items: AdminUser[]; total: number; page: number; page_size: number }>({
        method: 'GET',
        url: '/admin/users/',
        params: { page: page.value, page_size: pageSize.value, ...(q ? { q } : {}) },
      }),
      request<{ items: AdminUser[] }>({
        method: 'GET',
        url: '/admin/users/pending',
        params: q ? { q } : undefined,
      }),
    ])
    users.value = a.items
    total.value = a.total
    page.value = a.page
    pageSize.value = a.page_size
    pending.value = p.items
    roleSelections.value = Object.fromEntries(a.items.map(u => [u.id, u.role]))
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载失败'
  } finally {
    loading.value = false
  }
}

function submitSearch() {
  load(1)
}

function clearSearch() {
  searchQuery.value = ''
  load(1)
}

function changePageSize(nextSize: number) {
  pageSize.value = nextSize
  load(1)
}

async function approve(id: string) {
  acting.value = id
  error.value = ''
  try {
    await request({ method: 'POST', url: `/admin/users/${id}/approve` })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '审批失败'
  } finally {
    acting.value = null
  }
}

async function reject(id: string) {
  acting.value = id
  error.value = ''
  try {
    await request({ method: 'POST', url: `/admin/users/${id}/reject` })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败'
  } finally {
    acting.value = null
  }
}

function fmtDate(s: string) {
  if (!s) return ''
  return s.slice(0, 10)
}

function fmtDateTime(s: string | null) {
  if (!s) return '暂无'
  return new Date(s).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const roleLabel: Record<string, string> = {
  member: '成员',
  photographer: '摄影师',
  moderator: '审核员',
  admin: '管理员',
  super_admin: '超级管理员',
}

const roleOptions = computed(() => [
  { value: 'member', label: '成员' },
  { value: 'photographer', label: '摄影师' },
  ...(auth.role === 'super_admin' ? [
    { value: 'moderator', label: '审核员' },
    { value: 'admin', label: '管理员' },
    { value: 'super_admin', label: '超级管理员' },
  ] : []),
])

function canEditRole(u: AdminUser) {
  return u.id !== auth.user?.id && u.status !== 'pending' && (auth.role === 'super_admin' || (auth.role === 'admin' && !['admin', 'super_admin', 'moderator'].includes(u.role)))
}

function canEditStatus(u: AdminUser) {
  if (u.id === auth.user?.id || u.status === 'pending' || !auth.isAdmin) return false
  if (auth.role !== 'super_admin' && ['moderator', 'admin', 'super_admin'].includes(u.role)) return false
  if (u.status === 'active' && u.role === 'super_admin') return false
  return true
}

async function changeRole(u: AdminUser) {
  const role = roleSelections.value[u.id]
  if (!role || role === u.role || !(await showConfirm(`确定将 ${u.display_name || u.username} 的角色改为「${roleLabel[role] ?? role}」吗？`))) return
  acting.value = u.id
  error.value = ''
  try {
    await request({ method: 'PATCH', url: `/admin/users/${u.id}/role`, data: { role } })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '修改角色失败'
  } finally { acting.value = null }
}

async function changeStatus(u: AdminUser) {
  const status = u.status === 'active' ? 'disabled' : 'active'
  const detail = status === 'disabled' ? '禁用后该用户将被退出登录。' : ''
  if (!(await showConfirm(`确定${status === 'disabled' ? '禁用' : '启用'} ${u.display_name || u.username} 吗？${detail}`))) return
  acting.value = u.id
  error.value = ''
  try {
    await request({ method: 'PATCH', url: `/admin/users/${u.id}/status`, data: { status } })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '修改状态失败'
  } finally { acting.value = null }
}

onMounted(() => load())
</script>

<template>
  <div>
    <div class="flex items-center justify-between">
      <h1 class="font-display text-2xl sm:text-3xl font-bold text-ink">用户管理</h1>
      <span v-if="pending.length" class="text-sm font-medium text-primary-700 bg-primary-50 rounded-full px-3 py-1">
        {{ pending.length }} 人待审批
      </span>
    </div>

    <!-- Tab 切换与搜索 -->
    <div class="mt-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex gap-2">
        <button
          class="text-sm font-medium text-primary-700 rounded-full px-5 py-2 transition"
          :class="tab === 'pending' ? 'bg-honey border-2 border-ink text-ink font-bold shadow-[2px_3px_0_var(--shadow)]' : 'bg-white border-2 border-[#C4D6D0] text-sub font-semibold hover:bg-honey-soft hover:text-ink'"
          @click="tab = 'pending'"
        >
          待审批
        </button>
        <button
          class="text-sm font-medium text-primary-700 rounded-full px-5 py-2 transition"
          :class="tab === 'all' ? 'bg-honey border-2 border-ink text-ink font-bold shadow-[2px_3px_0_var(--shadow)]' : 'bg-white border-2 border-[#C4D6D0] text-sub font-semibold hover:bg-honey-soft hover:text-ink'"
          @click="tab = 'all'"
        >
          全部用户
        </button>
      </div>

      <form class="flex flex-wrap items-center gap-2 flex-1 max-w-md justify-end" @submit.prevent="submitSearch">
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索 #短ID / @用户名 / 邮箱 / 手机号"
          class="input !py-2 !rounded-full flex-1 min-w-[220px]"
        />
        <button type="submit" class="btn-primary !px-5 !py-2 text-sm">搜索</button>
        <button
          v-if="searchQuery"
          type="button"
          class="btn-ghost !px-4 !py-2 text-sm"
          @click="clearSearch"
        >
          清空
        </button>
      </form>
    </div>

    <div v-if="error" class="mt-4 text-sm text-blush bg-blush/10 rounded-lg px-4 py-2.5">{{ error }}</div>

    <div v-if="loading" class="mt-10 text-center text-sub">加载中…</div>

    <!-- 空状态 -->
    <div v-else-if="!shown.length" class="mt-10 glass-card p-12 text-center">
      <div class="text-4xl">🎉</div>
      <p class="mt-3 text-ink font-medium">
        {{ tab === 'pending' ? '没有待审批的用户' : '还没有用户' }}
      </p>
      <p class="mt-1 text-sm text-sub">{{ tab === 'pending' ? '所有注册申请都已处理完毕' : '' }}</p>
    </div>

    <!-- 用户列表 -->
    <div v-else class="mt-5 space-y-2.5">
      <div v-for="u in shown" :key="u.id" class="glass-card p-4">
        <div class="flex flex-wrap items-start gap-4">
          <UserAvatar :name="u.display_name || u.username" :size="48" :src="u.avatar_url || null" />
          <div class="flex-1 min-w-[180px]">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-mono font-bold text-ink bg-honey-soft border border-ink/25 rounded-md px-2 py-0.5">#{{ u.uid }}</span>
              <span class="font-semibold text-ink">{{ u.display_name }}</span>
              <span class="text-xs text-faint">@{{ u.username }}</span>
              <span v-if="u.applied_role" class="text-xs font-medium text-blush bg-blush/10 rounded-full px-2.5 py-0.5">
                申请摄影师
              </span>
              <span class="text-xs text-primary-700 bg-primary-50 rounded-full px-2.5 py-0.5">
                {{ roleLabel[u.role] ?? u.role }}
              </span>
            </div>
            <div class="mt-1 text-sm text-sub">
              {{ u.email }} · 注册于 {{ fmtDate(u.created_at) }}
            </div>
            <!-- 摄影师申请详情 -->
            <div v-if="u.applied_role === 'photographer'" class="mt-3 space-y-1.5 bg-primary-50/50 rounded-lg p-3 text-sm">
              <p v-if="u.application_reason" class="text-sub">
                <span class="text-ink font-medium">申请理由：</span>{{ u.application_reason }}
              </p>
              <p v-if="u.application_portfolio" class="text-sub">
                <span class="text-ink font-medium">作品集：</span>
                <a :href="u.application_portfolio" target="_blank" class="text-primary-700 hover:underline" rel="noopener">
                  {{ u.application_portfolio }}
                </a>
              </p>
            </div>
          </div>
          <div v-if="tab === 'pending'" class="flex gap-2 shrink-0">
            <button
              class="btn-primary !px-4 !py-1.5 text-xs"
              :disabled="acting === u.id"
              @click="approve(u.id)"
            >
              {{ acting === u.id ? '处理中…' : '通过' }}
            </button>
            <button
              class="btn-ghost !px-4 !py-1.5 text-xs !text-blush !border-blush/40"
              :disabled="acting === u.id"
              @click="reject(u.id)"
            >
              拒绝
            </button>
            <button
              type="button"
              class="btn-ghost !px-3.5 !py-1.5 text-xs"
              @click="openDetail(u)"
            >
              详情
            </button>
          </div>
          <div v-else class="flex items-center gap-2 shrink-0">
            <span class="text-xs font-medium rounded-full px-2.5 py-0.5" :class="u.status === 'active' ? 'text-emerald-700 bg-emerald-50' : 'text-faint bg-neutral-100'">
              {{ ({ active: '已激活', disabled: '已禁用', pending: '待审批' } as Record<string, string>)[u.status] ?? u.status }}
            </span>
            <button
              v-if="!(canEditRole(u) || canEditStatus(u))"
              type="button"
              class="btn-ghost h-7 !px-3.5 !py-0 text-xs"
              @click="openDetail(u)"
            >
              详情
            </button>
          </div>
        </div>
        <div v-if="tab === 'all' && (canEditRole(u) || canEditStatus(u))" class="mt-2.5 flex flex-wrap items-center gap-2 border-t border-primary-100 pt-2.5">
          <RoleSelect v-if="canEditRole(u)" v-model="roleSelections[u.id]" :id="u.id" :user-name="u.display_name || u.username" :options="roleOptions" :disabled="acting === u.id" />
          <button v-if="canEditRole(u)" class="btn-ghost h-7 !px-3.5 !py-0 text-xs disabled:opacity-40" :disabled="acting === u.id || roleSelections[u.id] === u.role" @click="changeRole(u)">保存角色</button>
          <button v-if="canEditStatus(u)" class="btn-ghost h-7 !px-3.5 !py-0 text-xs disabled:opacity-40" :disabled="acting === u.id" @click="changeStatus(u)">{{ u.status === 'active' ? '禁用账号' : '启用账号' }}</button>
          <button type="button" class="btn-ghost h-7 !px-3.5 !py-0 text-xs ml-auto" @click="openDetail(u)">详情</button>
        </div>
      </div>
    </div>

    <!-- 分页与每页条数（全部用户 Tab） -->
    <div v-if="tab === 'all' && !loading && total > 0" class="mt-6 flex flex-wrap items-center justify-between gap-3 text-sm text-sub">
      <div class="flex items-center gap-2">
        <span>共 {{ total }} 人 · 每页</span>
        <div class="flex items-center gap-1.5">
          <button
            v-for="size in pageSizeOptions"
            :key="size"
            type="button"
            class="text-xs font-medium rounded-full px-3 py-1 transition"
            :class="pageSize === size ? 'bg-honey border-2 border-ink text-ink font-bold shadow-[2px_2px_0_var(--shadow)]' : 'bg-white border-2 border-[#C4D6D0] text-sub font-semibold hover:bg-honey-soft hover:text-ink'"
            @click="changePageSize(size)"
          >
            {{ size }}
          </button>
        </div>
        <span>条</span>
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="btn-ghost !px-4 !py-1.5 text-xs disabled:opacity-40"
          :disabled="page <= 1"
          @click="load(page - 1)"
        >
          上一页
        </button>
        <span class="text-xs font-medium text-ink">第 {{ page }} / {{ totalPages }} 页</span>
        <button
          type="button"
          class="btn-ghost !px-4 !py-1.5 text-xs disabled:opacity-40"
          :disabled="page >= totalPages"
          @click="load(page + 1)"
        >
          下一页
        </button>
      </div>
    </div>
  </div>

  <!-- 用户详情弹窗 -->
  <Teleport to="body">
    <div
      v-if="detailOpen && detailUser"
      class="fixed inset-0 z-[220] flex items-center justify-center bg-slate-900/35 backdrop-blur-sm p-4"
      @click.self="closeDetail"
    >
      <div class="glass-card w-full max-w-lg p-6 shadow-xl relative max-h-[88vh] overflow-y-auto">
        <div class="flex items-start justify-between gap-3 border-b border-primary-100 pb-3">
          <div class="flex items-center gap-3 min-w-0">
            <UserAvatar :name="detailUser.display_name || detailUser.username" :size="44" :src="detailUser.avatar_url || null" />
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-mono font-bold text-ink bg-honey-soft border border-ink/25 rounded-md px-2 py-0.5">#{{ detailUser.uid }}</span>
                <h2 class="text-lg font-bold text-ink truncate">{{ detailUser.display_name }}</h2>
              </div>
              <p class="text-xs text-faint mt-0.5">@{{ detailUser.username }} · {{ roleLabel[detailUser.role] ?? detailUser.role }}</p>
            </div>
          </div>
          <button type="button" class="btn-ghost h-8 w-8 !p-0 text-sm shrink-0" aria-label="关闭" @click="closeDetail">✕</button>
        </div>

        <div v-if="detailError" class="mt-3 text-xs text-blush bg-blush/10 rounded-lg px-3 py-2">{{ detailError }}</div>

        <div class="mt-4 space-y-3 text-sm">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-cream/70 rounded-xl p-3.5 border border-dashed border-[#C4D6D0]">
            <div>
              <div class="text-xs text-faint">手机号</div>
              <div class="mt-0.5 text-ink font-medium break-all">{{ detailUser.phone_e164 || '未绑定' }}</div>
            </div>
            <div>
              <div class="text-xs text-faint">邮箱</div>
              <div class="mt-0.5 text-ink font-medium break-all">{{ detailUser.email || '未填写' }}</div>
            </div>
            <div>
              <div class="text-xs text-faint">注册时间</div>
              <div class="mt-0.5 text-xs text-ink">{{ fmtDateTime(detailUser.created_at) }}</div>
            </div>
            <div>
              <div class="text-xs text-faint">最后登录时间</div>
              <div class="mt-0.5 text-xs text-ink">{{ detailUser.last_login_at ? fmtDateTime(detailUser.last_login_at) : '暂无' }}</div>
            </div>
            <div class="sm:col-span-2">
              <div class="text-xs text-faint">注册 IP</div>
              <div class="mt-0.5 font-mono text-xs text-ink break-all">{{ detailUser.register_ip || '未记录' }}</div>
            </div>
            <div class="sm:col-span-2">
              <div class="text-xs text-faint">最后登录 IP</div>
              <div class="mt-0.5 font-mono text-xs text-ink break-all">{{ detailUser.last_login_ip || '未记录' }}</div>
            </div>
          </div>

          <div class="bg-cream/70 rounded-xl p-3.5 border border-dashed border-[#C4D6D0]">
            <div class="flex items-center justify-between">
              <span class="text-xs font-medium text-sub">第三方登录绑定</span>
              <span v-if="detailLoading" class="text-xs text-faint">加载中…</span>
            </div>
            <div v-if="!detailLoading && detailUser.third_party_bindings.length === 0" class="mt-2 text-xs text-faint">
              未绑定任何第三方登录账号
            </div>
            <div v-else-if="detailUser.third_party_bindings.length > 0" class="mt-2 space-y-2">
              <div
                v-for="b in detailUser.third_party_bindings"
                :key="b.id"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-primary-50/50 px-3 py-2 text-xs"
              >
                <div class="min-w-0">
                  <span class="font-semibold text-primary-700">{{ providerLabel[b.provider] ?? b.provider }}</span>
                  <span v-if="b.nickname" class="ml-2 text-ink">{{ b.nickname }}</span>
                  <div class="mt-0.5 font-mono text-[11px] text-sub break-all">
                    ID: {{ b.provider_user_id }}<template v-if="b.unionid"> · UnionID: {{ b.unionid }}</template>
                  </div>
                </div>
                <span v-if="b.created_at" class="text-[11px] text-faint shrink-0">绑定于 {{ fmtDate(b.created_at) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
