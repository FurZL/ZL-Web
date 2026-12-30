<script setup lang="ts">
import { useAuthStore } from '@/stores/auth'
import { useSchoolRoute, schoolSession } from '@/utils/schoolSession'
import type { SchoolRoute } from '@/utils/schoolSchedule'

defineProps<{ busy: boolean; error: string; offline: boolean; allowFile: boolean; readingPdf: boolean }>()
defineEmits<{ close: []; file: []; open: [route: SchoolRoute] }>()

const auth = useAuthStore()
const route = useSchoolRoute(() => auth.user?.id ?? '')
const options = [
  { id: 'webvpn', label: '校外 · WebVPN', detail: '移动网络或家中 Wi-Fi' },
  { id: 'campus', label: '校内直连', detail: '已连接校园网' },
] as const
</script>

<template>
  <Teleport to="body">
    <div class="dialog-overlay" role="dialog" aria-modal="true" aria-labelledby="school-title"
      @click.self="!busy && $emit('close')" @keydown.esc.stop="!busy && $emit('close')">
      <section class="glass-card max-h-[92dvh] w-full max-w-md overflow-y-auto overscroll-contain p-5 sm:p-7">
        <header class="flex items-center justify-between gap-2">
          <span class="sticker mint"><span class="dot"></span>教务导入</span>
          <button class="btn-sm" type="button" :disabled="busy" @click="$emit('close')">关闭</button>
        </header>
        <h2 id="school-title" class="mt-4 font-display text-xl font-bold text-ink">浙江理工大学</h2>
        <p class="mt-1 text-sm text-sub">{{ schoolSession.remember ? '沿用本机学校登录，切换线路需重新验证。' : '本次为临时登录。可在「账号设置 → 教务账号管理」开启保持登录。' }}</p>
        <fieldset class="mt-4 grid grid-cols-2 gap-2" :disabled="busy">
          <legend class="sr-only">选择网络</legend>
          <label v-for="option in options" :key="option.id" class="cursor-pointer rounded-2xl border-2 p-3"
            :class="route === option.id ? 'border-ink bg-mint-soft' : 'border-primary-100 bg-white'">
            <span class="flex items-center gap-1.5 text-sm font-bold text-ink">
              <input v-model="route" :value="option.id" type="radio" name="school-route" class="accent-primary-700" />
              {{ option.label }}
            </span>
            <span class="mt-1 block text-xs leading-5 text-sub">{{ option.detail }}</span>
          </label>
        </fieldset>
        <ol class="my-5 space-y-3 text-sm text-ink">
          <li v-for="(line, index) in ['打开「个人课表查询」，按需完成学校认证。', '选择学年、学期，点查询。有周次选项时选全部。', '等表格或列表显示后，点「读取当前课表」预览。']"
            :key="line" class="flex items-start gap-2">
            <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-honey-soft text-xs font-bold">{{ index + 1 }}</span>
            <span>{{ line }}</span>
          </li>
        </ol>
        <p class="rounded-xl bg-primary-50 p-3 text-xs leading-5 text-sub">
          请核对校方域名以 .zstu.edu.cn 结尾。账号、密码和验证码只在校方页面填写。
          <template v-if="allowFile">若学校提供“输出 PDF”，可确认发送整份文件给小站解析，也可选“只读页面”。</template>
          预览后需确认才会保存。
        </p>
        <p v-if="offline || error" role="alert" class="mt-3 text-sm text-red-700">{{ offline ? '当前离线，请联网后再打开教务系统。' : error }}</p>
        <button class="btn-primary mt-4 w-full" type="button" :disabled="offline || busy" @click="$emit('open', route)">
          {{ readingPdf ? '正在解析教务 PDF…' : busy ? '正在教务窗口中…' : '打开教务系统' }}
        </button>
        <button v-if="allowFile" class="btn-ghost mt-2 w-full text-sm" type="button" :disabled="busy" @click="$emit('file')">改用文件导入</button>
        <p v-if="allowFile" class="mt-1 text-center text-xs leading-5 text-sub">ICS、TXT 会上传原件并直接保存，其他格式先预览。</p>
      </section>
    </div>
  </Teleport>
</template>
