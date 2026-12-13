<script setup lang="ts">
// 注册成功后进入等待审批页
</script>

<template>
  <div class="max-w-[560px] mx-auto px-5 py-16">
    <div class="glass-card p-8 md:p-10 text-center">
      <div class="w-20 h-20 mx-auto rounded-full bg-honey-soft border-2 border-ink shadow-[4px_5px_0_#D6E1DD] grid place-items-center text-3xl -rotate-3">
        ⏳
      </div>
      <h1 class="mt-5 font-display text-2xl md:text-3xl font-bold text-ink">等待管理员审批</h1>
      <p class="mt-3 text-sub text-sm leading-[1.85]">
        你的注册申请已提交。管理员审批通过后，你就可以登录啦。<br />
        审批结果会尽快通知到你填写的邮箱/手机号。
      </p>

      <div class="mt-6 text-left space-y-4 bg-cream/70 border-[1.5px] border-dashed border-[#C4D6D0] rounded-2xl p-5">
        <div class="flex items-start gap-3">
          <span class="w-6 h-6 rounded-full bg-mint border-2 border-ink grid place-items-center text-xs font-bold text-ink shrink-0">✓</span>
          <div>
            <p class="text-sm font-bold text-ink">提交注册信息</p>
            <p class="text-xs text-faint">已完成邮箱与手机号验证</p>
          </div>
        </div>
        <div class="flex items-start gap-3">
          <span class="w-6 h-6 rounded-full bg-honey border-2 border-ink grid place-items-center text-xs font-bold text-ink shrink-0">2</span>
          <div>
            <p class="text-sm font-bold text-ink">等待管理员审批</p>
            <p class="text-xs text-faint">当前状态：待审批</p>
          </div>
        </div>
        <div class="flex items-start gap-3 opacity-60">
          <span class="w-6 h-6 rounded-full bg-white border-2 border-[#C4D6D0] grid place-items-center text-xs font-bold text-faint shrink-0">3</span>
          <div>
            <p class="text-sm font-bold text-ink">账号激活登录</p>
            <p class="text-xs text-faint">审批通过后即可登录使用全部功能</p>
          </div>
        </div>
      </div>

      <RouterLink to="/" class="btn-ghost mt-7 inline-flex">返回首页</RouterLink>
    </div>
  </div>
</template>
