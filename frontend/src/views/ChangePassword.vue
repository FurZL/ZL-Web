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
  <main class="mx-auto w-full max-w-lg px-4 py-10 sm:py-14">
    <div class="mb-7">
      <p class="text-sm text-sub">账号安全</p>
      <h1 class="mt-1 text-2xl font-bold text-ink">修改密码</h1>
    </div>

    <section v-if="completed" class="rounded-lg border border-primary-100 bg-white p-6 shadow-soft" aria-live="polite">
      <h2 class="text-lg font-semibold text-ink">密码已修改</h2>
      <p class="mt-2 text-sm leading-6 text-sub">请使用新密码重新登录。</p>
      <RouterLink to="/login" class="btn-primary mt-5 inline-flex">前往登录</RouterLink>
    </section>

    <form v-else class="rounded-lg border border-primary-100 bg-white p-6 shadow-soft" @submit.prevent="submit">
      <div class="space-y-5">
        <div>
          <label for="current-password" class="label">当前密码</label>
          <input id="current-password" v-model="currentPassword" class="input" type="password" autocomplete="current-password" maxlength="128" required />
          <RouterLink to="/forgot-password" class="mt-2 inline-block text-sm text-primary-700 hover:underline">忘记当前密码？</RouterLink>
        </div>
        <div>
          <label for="new-password" class="label">新密码</label>
          <input id="new-password" v-model="newPassword" class="input" type="password" autocomplete="new-password" minlength="8" maxlength="128" required aria-describedby="password-requirements" />
          <p id="password-requirements" class="mt-2 text-xs leading-5 text-sub">8 至 128 位，包含大写字母、小写字母和数字。</p>
        </div>
        <div>
          <label for="confirm-password" class="label">确认新密码</label>
          <input id="confirm-password" v-model="confirmPassword" class="input" type="password" autocomplete="new-password" minlength="8" maxlength="128" required />
        </div>
      </div>
      <p v-if="error" class="mt-4 text-sm text-red-600" role="alert">{{ error }}</p>
      <p class="mt-5 text-xs leading-5 text-sub">修改后，所有设备需要重新登录。已签发的访问令牌在短暂有效期内仍可使用。</p>
      <button class="btn-primary mt-5 w-full" type="submit" :disabled="submitting">
        {{ submitting ? '正在保存…' : '确认修改' }}
      </button>
    </form>
  </main>
</template>
