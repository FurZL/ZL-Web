<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import { request } from '@/api/client'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const error = ref('')
const submitting = ref(false)
const completed = ref(false)

async function submit() {
  if (submitting.value) return
  error.value = ''
  if (newPassword.value !== confirmPassword.value) {
    error.value = '两次输入的新密码不一致'
    return
  }
  if (!/[A-Z]/.test(newPassword.value) || !/[a-z]/.test(newPassword.value) || !/[0-9]/.test(newPassword.value)) {
    error.value = '新密码必须包含大写字母、小写字母和数字'
    return
  }
  if (currentPassword.value === newPassword.value) {
    error.value = '新密码不能与当前密码相同'
    return
  }
  submitting.value = true
  try {
    await request({
      method: 'POST',
      url: '/auth/password/change',
      data: {
        current_password: currentPassword.value,
        new_password: newPassword.value,
        new_password_confirm: confirmPassword.value,
      },
    })
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    auth.clearSession()
    completed.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '修改密码失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="max-w-md mx-auto px-4 py-14">
    <div class="glass-card p-7 sm:p-8">
      <div class="mb-4 flex items-center justify-between gap-2">
        <RouterLink to="/profile" class="link-sticker !text-xs !py-1 !px-3">← 返回空间</RouterLink>
        <span class="sticker mint"><span class="dot"></span>账号安全</span>
      </div>
      <div class="text-center">
        <h1 class="font-display text-2xl sm:text-3xl font-bold text-ink">修改密码</h1>
        <p class="mt-1.5 text-xs sm:text-sm text-sub">更新当前账号登录密码</p>
      </div>

      <section v-if="completed" class="mt-7 text-center" aria-live="polite">
        <div class="note-card pinned px-5 py-6">
          <h2 class="font-display text-lg font-bold text-ink">密码已修改</h2>
          <p class="mt-2 text-sm leading-6 text-sub">请使用新密码重新登录。</p>
          <RouterLink to="/login" class="btn-primary mt-5 inline-flex">前往登录</RouterLink>
        </div>
      </section>

      <form v-else class="mt-7 space-y-4" @submit.prevent="submit">
        <div>
          <div class="flex items-center justify-between">
            <label for="current-password" class="label !mb-0">当前密码</label>
            <RouterLink to="/forgot-password" class="text-xs font-bold text-primary-600 hover:underline">忘记当前密码？</RouterLink>
          </div>
          <input id="current-password" v-model="currentPassword" class="input mt-1.5" type="password" autocomplete="current-password" placeholder="请输入当前密码" maxlength="128" required />
        </div>
        <div>
          <label for="new-password" class="label">新密码</label>
          <input id="new-password" v-model="newPassword" class="input" type="password" autocomplete="new-password" placeholder="8 至 128 位，含大小写字母和数字" minlength="8" maxlength="128" required aria-describedby="password-requirements" />
          <p id="password-requirements" class="mt-1.5 text-xs leading-5 text-faint">8 至 128 位，包含大写字母、小写字母和数字。</p>
        </div>
        <div>
          <label for="confirm-password" class="label">确认新密码</label>
          <input id="confirm-password" v-model="confirmPassword" class="input" type="password" autocomplete="new-password" placeholder="请再次输入新密码" minlength="8" maxlength="128" required />
        </div>

        <div v-if="error" class="text-xs font-medium text-[#B34A34] bg-[#FFF4F2] border border-[#C9605A] rounded-xl px-3.5 py-2.5" role="alert">{{ error }}</div>

        <p class="text-xs leading-5 text-faint">修改后，所有设备需要重新登录。已签发的访问令牌在短暂有效期内仍可使用。</p>

        <button class="btn-primary w-full" type="submit" :disabled="submitting">
          {{ submitting ? '正在保存…' : '确认修改' }}
        </button>
      </form>
    </div>
  </div>
</template>
