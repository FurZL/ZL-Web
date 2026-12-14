<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  beginPasskeyRegister,
  deletePasskey,
  finishPasskeyRegister,
  listMyPasskeys,
  regenerateRecoveryCodes,
  renamePasskey,
  type PasskeyItem,
} from '@/api/passkeys'
import { useDialog } from '@/composables/useDialog'
import { useAuthStore } from '@/stores/auth'
import {
  createPasskeyCredential,
  isPasskeySupported,
  suggestDeviceName,
} from '@/utils/passkey'

const auth = useAuthStore()
const { showToast, showConfirm } = useDialog()

const supported = ref(false)
const loading = ref(false)
const busy = ref(false)
const items = ref<PasskeyItem[]>([])
const recoveryRemaining = ref(0)

const showAddDialog = ref(false)
const newDeviceName = ref('')
const editingId = ref<string | null>(null)
const editingName = ref('')

const showRecoveryDialog = ref(false)
const generatedCodes = ref<string[]>([])
const showRegenDialog = ref(false)
const regenPassword = ref('')

function formatDate(iso: string | null): string {
  if (!iso) return '尚未使用'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function loadList() {
  loading.value = true
  try {
    const data = await listMyPasskeys()
    items.value = data.items
    recoveryRemaining.value = data.recovery_codes_remaining
  } catch {
    items.value = []
  } finally {
    loading.value = false
  }
}

function openAddDialog() {
  newDeviceName.value = suggestDeviceName()
  showAddDialog.value = true
}

async function submitAddPasskey() {
  if (busy.value) return
  busy.value = true
  try {
    const { challenge_id, options } = await beginPasskeyRegister()
    const { credential, transports } = await createPasskeyCredential(options)
    const res = await finishPasskeyRegister({
      challenge_id,
      credential,
      device_name: newDeviceName.value.trim() || suggestDeviceName(),
      transports,
    })
    showAddDialog.value = false
    showToast('通行密钥绑定成功')
    await loadList()
    if (res.recovery_codes && res.recovery_codes.length > 0) {
      generatedCodes.value = res.recovery_codes
      showRecoveryDialog.value = true
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : '绑定通行密钥失败')
  } finally {
    busy.value = false
  }
}

function startRename(item: PasskeyItem) {
  editingId.value = item.id
  editingName.value = item.device_name
}

async function submitRename(item: PasskeyItem) {
  const clean = editingName.value.trim()
  if (!clean || busy.value) return
  busy.value = true
  try {
    await renamePasskey(item.id, clean)
    editingId.value = null
    showToast('设备名称已更新')
    await loadList()
  } catch (e) {
    showToast(e instanceof Error ? e.message : '重命名失败')
  } finally {
    busy.value = false
  }
}

async function handleDelete(item: PasskeyItem) {
  if (busy.value) return
  const ok = await showConfirm(`确定移除通行密钥「${item.device_name}」吗？移除后该设备无法再免密登录。`)
  if (!ok) return
  busy.value = true
  try {
    await deletePasskey(item.id)
    showToast('已移除该通行密钥')
    await loadList()
  } catch (e) {
    showToast(e instanceof Error ? e.message : '移除失败')
  } finally {
    busy.value = false
  }
}

async function submitRegenCodes() {
  if (!regenPassword.value || busy.value) return
  busy.value = true
  try {
    const res = await regenerateRecoveryCodes(regenPassword.value)
    regenPassword.value = ''
    showRegenDialog.value = false
    generatedCodes.value = res.recovery_codes
    showRecoveryDialog.value = true
    await loadList()
  } catch (e) {
    showToast(e instanceof Error ? e.message : '生成恢复码失败')
  } finally {
    busy.value = false
  }
}

async function copyRecoveryCodes() {
  try {
    await navigator.clipboard.writeText(generatedCodes.value.join('\n'))
    showToast('已复制全部恢复码，请妥善保存')
  } catch {
    showToast('复制失败，请手动抄录保存')
  }
}

onMounted(async () => {
  supported.value = await isPasskeySupported()
  await loadList()
})
</script>

<template>
  <div class="mt-8 glass-card p-5 sm:p-6 space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex items-center gap-2">
          <h2 class="font-display text-lg sm:text-xl font-bold text-ink">通行密钥（Passkeys）</h2>
          <span class="sticker mint !text-[10.5px] !py-0.5 !px-2"><span class="dot"></span>可选免密</span>
        </div>
        <p class="mt-1 text-xs text-faint">
          使用手机指纹、面容或 Windows Hello 一键免密登录，抗钓鱼且不强制绑定
        </p>
      </div>
      <button
        v-if="supported"
        type="button"
        class="btn-primary !px-3.5 !py-1.5 text-xs sm:text-sm inline-flex items-center gap-1.5"
        :disabled="busy"
        @click="openAddDialog"
      >
        <svg viewBox="0 0 24 24" class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4z" />
          <path d="M4 20a6 6 0 0 1 9.5-4.8" />
          <circle cx="17.5" cy="16.5" r="2.5" />
          <path d="M19.5 18.5L22 21" />
        </svg>
        <span>添加通行密钥</span>
      </button>
    </div>

    <p v-if="!supported" class="text-xs text-faint bg-cream border border-ink/10 rounded-xl px-3.5 py-2.5">
      当前浏览器或设备暂未开启系统通行密钥服务（可在电脑 Chrome/Edge 或支持通行密钥的手机上绑定）。
    </p>

    <div v-if="loading" class="text-xs text-faint py-2">正在加载通行密钥…</div>
    <div v-else-if="items.length === 0" class="text-xs text-faint py-1">
      尚未绑定通行密钥，仍可正常使用密码或第三方账号登录。
    </div>
    <div v-else class="divide-y divide-dashed divide-[#C4D6D0]">
      <div
        v-for="item in items"
        :key="item.id"
        class="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div class="min-w-0 flex-1">
          <div v-if="editingId === item.id" class="flex items-center gap-2">
            <input
              v-model="editingName"
              maxlength="64"
              class="input !py-1 !px-2.5 !text-xs max-w-[200px]"
              @keyup.enter="submitRename(item)"
            />
            <button type="button" class="btn-xs" :disabled="busy" @click="submitRename(item)">保存</button>
            <button type="button" class="btn-xs-ghost" @click="editingId = null">取消</button>
          </div>
          <div v-else class="flex items-center gap-2 flex-wrap">
            <span class="text-sm font-bold text-ink truncate">{{ item.device_name }}</span>
            <span
              v-if="item.backup_state"
              class="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-mint-soft text-primary-700 border border-[#C4D6D0]"
            >
              云同步
            </span>
          </div>
          <p class="mt-0.5 text-[11px] text-faint">
            绑定于 {{ formatDate(item.created_at) }} · 最近使用：{{ formatDate(item.last_used_at) }}
          </p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            v-if="editingId !== item.id"
            type="button"
            class="btn-xs-ghost"
            :disabled="busy"
            @click="startRename(item)"
          >
            重命名
          </button>
          <button
            type="button"
            class="btn-xs-danger"
            :disabled="busy"
            @click="handleDelete(item)"
          >
            移除
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="auth.isAdmin && items.length > 0"
      class="pt-3 border-t border-dashed border-[#C4D6D0] flex flex-wrap items-center justify-between gap-2 text-xs text-sub"
    >
      <span>管理员应急恢复码：剩余 <strong>{{ recoveryRemaining }}</strong> 个未使用</span>
      <button type="button" class="btn-xs-ghost" :disabled="busy" @click="showRegenDialog = true">
        重新生成恢复码
      </button>
    </div>
  </div>

  <!-- 添加通行密钥弹窗 -->
  <Teleport to="body">
    <div v-if="showAddDialog" class="dialog-overlay p-4" @click.self="showAddDialog = false">
      <div class="glass-card !rounded-[20px] w-full max-w-[340px] p-5 bg-white">
        <span class="sticker mint !text-[11px] !py-0.5 !px-2.5 mb-2.5"><span class="dot"></span>新建通行密钥</span>
        <h3 class="font-display text-lg font-bold text-ink">给这台设备起个名字</h3>
        <p class="mt-1 text-xs text-sub">接下来会呼出系统指纹、面容或设备 PIN 完成加密密钥创建。</p>
        <div class="mt-4">
          <label class="label !text-xs !mb-1">设备名称</label>
          <input v-model="newDeviceName" maxlength="64" class="input !py-2 !text-sm" placeholder="例如：我的红米手机" />
        </div>
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" class="btn-ghost !py-1.5 !px-4 text-xs" @click="showAddDialog = false">取消</button>
          <button type="button" class="btn-primary !py-1.5 !px-4 text-xs" :disabled="busy" @click="submitAddPasskey">
            {{ busy ? '请按系统提示验证…' : '继续创建' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 一次性恢复码展示弹窗 -->
    <div v-if="showRecoveryDialog" class="dialog-overlay p-4">
      <div class="glass-card !rounded-[20px] w-full max-w-[360px] p-5 bg-white">
        <span class="sticker honey !text-[11px] !py-0.5 !px-2.5 mb-2.5"><span class="dot"></span>请立即妥善保存</span>
        <h3 class="font-display text-lg font-bold text-ink">管理员应急恢复码</h3>
        <p class="mt-1 text-xs text-sub">以下恢复码仅展示这一次，每个仅可使用一次。设备遗失时可用于通过二次验证。</p>
        <div class="mt-3.5 grid grid-cols-2 gap-2 rounded-xl bg-cream border border-ink/15 p-3 font-mono text-xs font-bold text-ink text-center">
          <span v-for="code in generatedCodes" :key="code" class="py-1 rounded-lg bg-white border border-ink/10">{{ code }}</span>
        </div>
        <div class="mt-4 flex gap-2">
          <button type="button" class="btn-ghost flex-1 !py-2 text-xs" @click="copyRecoveryCodes">一键复制</button>
          <button type="button" class="btn-primary flex-1 !py-2 text-xs" @click="showRecoveryDialog = false">我已保存</button>
        </div>
      </div>
    </div>

    <!-- 重置恢复码密码确认弹窗 -->
    <div v-if="showRegenDialog" class="dialog-overlay p-4" @click.self="showRegenDialog = false">
      <div class="glass-card !rounded-[20px] w-full max-w-[330px] p-5 bg-white">
        <h3 class="font-display text-lg font-bold text-ink">重新生成应急恢复码</h3>
        <p class="mt-1 text-xs text-sub">生成后旧恢复码会立即全部失效，请输入当前密码确认。</p>
        <div class="mt-3.5">
          <input v-model="regenPassword" type="password" class="input !py-2 !text-sm" placeholder="请输入当前登录密码" autocomplete="current-password" />
        </div>
        <div class="mt-4 flex justify-end gap-2">
          <button type="button" class="btn-ghost !py-1.5 !px-4 text-xs" @click="showRegenDialog = false">取消</button>
          <button type="button" class="btn-primary !py-1.5 !px-4 text-xs" :disabled="busy || !regenPassword" @click="submitRegenCodes">
            {{ busy ? '生成中…' : '确认生成' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
