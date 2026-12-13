<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { getFooter } from '@/api/site'
import { useSiteConfig } from '@/composables/useSiteConfig'
import type { FooterConfig } from '@/types'

const { siteName, siteSubtitle } = useSiteConfig()
const year = new Date().getFullYear()
const footer = ref<FooterConfig | null>(null)
const fallbackLinks = [
  { label: '用户协议', href: '/legal/terms' },
  { label: '隐私政策', href: '/legal/privacy' },
  { label: '版权声明', href: '/legal/copyright' },
  { label: '联系我们', href: '/legal/contact' },
]

async function loadFooter() {
  try {
    footer.value = await getFooter()
  } catch {
    // 用默认值
  }
}

onMounted(() => {
  void loadFooter()
  window.addEventListener('site-footer-changed', loadFooter)
})

onBeforeUnmount(() => {
  window.removeEventListener('site-footer-changed', loadFooter)
})
</script>

<template>
  <div class="mt-16 bg-canvas">
    <span class="footer-fur" aria-hidden="true"></span>
    <footer class="relative bg-[#E7EFEC] text-ink overflow-hidden py-8 px-5">
      <div class="max-w-[1180px] mx-auto relative">
        <div class="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <RouterLink to="/" class="group flex items-center gap-3">
            <img
              src="/logo-m-96.png"
              :alt="siteName"
              width="44"
              height="44"
              class="w-11 h-11 rounded-[13px] object-contain bg-white p-1 border-2 border-[#C4D6D0] -rotate-3 group-hover:rotate-6 group-hover:scale-105 transition-transform duration-300"
            />
            <div>
              <p class="font-display text-lg font-bold text-ink group-hover:text-primary-600 transition-colors">{{ footer?.copyright_owner ?? siteName }}</p>
              <p class="text-[11px] text-sub">{{ siteSubtitle }}</p>
            </div>
          </RouterLink>

          <div class="flex flex-wrap gap-x-4 gap-y-2 text-xs text-sub">
            <template
              v-for="link in (footer?.links?.length ? footer.links : fallbackLinks)"
              :key="link.label"
            >
              <RouterLink
                v-if="link.href.startsWith('/')"
                class="hover:text-orange-deep hover:-rotate-1 transition inline-block whitespace-nowrap"
                :to="link.href"
              >
                {{ link.label }}
              </RouterLink>
              <a
                v-else
                class="hover:text-orange-deep hover:-rotate-1 transition inline-block whitespace-nowrap"
                :href="link.href"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ link.label }}
              </a>
            </template>
          </div>
        </div>

        <div class="mt-6 pt-4 border-t-[1.5px] border-dashed border-ink/15 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-sub">
          <div class="space-y-1">
            <p>© {{ year }} {{ footer?.copyright_owner ?? siteName }} · All Rights Reserved</p>
            <p v-if="footer?.icp_number || footer?.police_number">
              <span v-if="footer?.icp_number">{{ footer.icp_number }}</span>
              <span v-if="footer?.icp_number && footer?.police_number"> | </span>
              <span v-if="footer?.police_number">{{ footer.police_number }}</span>
            </p>
          </div>
          <span class="select-none inline-flex items-center gap-1.5 font-hand text-[13px] text-primary-600 border-[1.5px] border-dashed border-primary-600/35 rounded-[10px] px-3 py-1 -rotate-2 self-start sm:self-auto">
            先约饭，再谈兽设
          </span>
        </div>
      </div>
    </footer>
  </div>
</template>
