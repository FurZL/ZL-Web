<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import ImagePlaceholder from '@/components/ImagePlaceholder.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { getClubIntro, getClubStats, getPublishedAnnouncements } from '@/api/site'
import { request } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useDialog } from '@/composables/useDialog'
import { useSiteConfig } from '@/composables/useSiteConfig'
import { useMotion } from '@/composables/useMotion'
import { readApiCache } from '@/utils/offlineCache'
import type { AnnouncementRecord, ClubIntro, ClubStats, GalleryImage } from '@/types'

const { showToast } = useDialog()
const router = useRouter()
const auth = useAuthStore()
const { siteName } = useSiteConfig()

useMotion()

const cachedAnns = readApiCache<{ items: AnnouncementRecord[] }>('/announcements/published')
const cachedImgs = readApiCache<{ items: GalleryImage[] }>('/images/')
const cachedIntro = readApiCache<ClubIntro>('/club/intro')
const cachedStats = readApiCache<ClubStats>('/club/stats')

const announcements = ref<AnnouncementRecord[]>(cachedAnns?.data.items.slice(0, 3) ?? [])
const featuredImages = ref<GalleryImage[]>(cachedImgs?.data.items.slice(0, 6) ?? [])
const clubIntro = ref<ClubIntro>(cachedIntro?.data ?? { title: '', content: '' })
const clubStats = ref<ClubStats | null>(cachedStats?.data ?? null)

async function loadHomeData() {
  const [annRes, imgRes, introRes, statsRes] = await Promise.allSettled([
    getPublishedAnnouncements(),
    request<{ items: GalleryImage[] }>({ method: 'GET', url: '/images/' }),
    getClubIntro(),
    getClubStats(),
  ])
  if (annRes.status === 'fulfilled') announcements.value = annRes.value.items.slice(0, 3)
  if (imgRes.status === 'fulfilled') featuredImages.value = imgRes.value.items.slice(0, 6)
  if (introRes.status === 'fulfilled') clubIntro.value = introRes.value
  if (statsRes.status === 'fulfilled') clubStats.value = statsRes.value
}

function onOnlineResumed() {
  void loadHomeData()
}

onMounted(() => {
  void loadHomeData()
  window.addEventListener('furzl-online-resumed', onOnlineResumed)
})

onBeforeUnmount(() => {
  window.removeEventListener('furzl-online-resumed', onOnlineResumed)
})

function fmtDate(iso: string | null) {
  return iso ? iso.slice(0, 10) : ''
}

function formatImageStat(count: number): string {
  if (count < 10) return String(count)
  return `${Math.floor(count / 10) * 10}+`
}

const selected = ref<GalleryImage | null>(null)
function openDetail(img: GalleryImage) {
  selected.value = img
}
function closeDetail() {
  selected.value = null
}

async function downloadSelected() {
  if (!selected.value) return
  try {
    const data = await request<{ url: string }>({ method: 'GET', url: `/images/${selected.value.id}/download` })
    window.open(data.url, '_blank', 'noopener,noreferrer')
  } catch (e) {
    showToast(e instanceof Error ? e.message : '下载失败')
  }
}

const marqueeItems = ['不限画功', '一起看展', '夜跑小队', '照片交换', '课表约玩']
const miniCells = [
  'busy', 'busy', 'free', 'free', 'free',
  'busy', 'same', 'free', 'busy', 'free',
  'free', 'same', 'free', 'busy', 'free',
  'free', 'free', 'busy', 'free', 'free',
  'free', 'free', 'free', 'free', 'free',
  'free', 'free', 'free', 'free', 'free',
]
</script>

<template>
  <div>
    <!-- 内联 SVG 符号（爪印 / 箭头 / 手绘波浪） -->
    <svg width="0" height="0" class="absolute pointer-events-none" aria-hidden="true">
      <symbol id="v2-paw" viewBox="0 0 100 100">
        <g fill="currentColor">
          <ellipse cx="50" cy="63" rx="21" ry="17" />
          <ellipse cx="25" cy="38" rx="8.5" ry="11.5" transform="rotate(-18 25 38)" />
          <ellipse cx="75" cy="38" rx="8.5" ry="11.5" transform="rotate(18 75 38)" />
          <ellipse cx="38" cy="21" rx="7.5" ry="10.5" transform="rotate(-8 38 21)" />
          <ellipse cx="62" cy="21" rx="7.5" ry="10.5" transform="rotate(8 62 21)" />
        </g>
      </symbol>
      <symbol id="v2-arrow" viewBox="0 0 24 24">
        <path d="M4 12h15M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      </symbol>
      <symbol id="v2-scribble" viewBox="0 0 160 12" preserveAspectRatio="none">
        <path d="M3 8C28 3 55 11 82 6c24-4 48 4 75-2" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
      </symbol>
    </svg>

    <!-- Hero -->
    <section class="v2-hero">
      <div class="v2-hero-inner">
        <div class="v2-hero-copy">
          <span class="v2-hero-tag sticker">
            <svg class="w-3.5 h-3.5 text-orange-deep" aria-hidden="true"><use href="#v2-paw" /></svg>
            啫喱福瑞圈 · Furry 同好社团
          </span>
          <h1>
            <span class="line"><span>毛茸茸的相遇</span></span>
            <span class="line"><span>从<span class="mark">这所学校</span>开始</span></span>
          </h1>
          <p class="v2-hero-sub">这里是{{ siteName }}。分享照片、交到同好，还能用课表工具约上一起玩的时间。</p>
          <div class="v2-hero-cta">
            <RouterLink v-if="!auth.isLoggedIn" to="/register" class="btn-primary !px-6 !py-3 !text-[15px]" data-magnetic>
              <svg class="w-4 h-4" aria-hidden="true"><use href="#v2-paw" /></svg>
              加入我们
            </RouterLink>
            <RouterLink v-else to="/schedule" class="btn-primary !px-6 !py-3 !text-[15px]" data-magnetic>
              <svg class="w-4 h-4" aria-hidden="true"><use href="#v2-paw" /></svg>
              打开课表工具
            </RouterLink>
            <a class="btn-ghost !px-6 !py-3 !text-[15px]" href="#about" data-magnetic>
              了解更多
              <svg class="w-4 h-4" aria-hidden="true"><use href="#v2-arrow" /></svg>
            </a>
          </div>
          <div class="v2-hero-chips">
            <span class="v2-chip"><svg aria-hidden="true"><use href="#v2-paw" /></svg>照片分享</span>
            <span class="v2-chip"><svg aria-hidden="true"><use href="#v2-paw" /></svg>课表约玩</span>
            <span class="v2-chip"><svg aria-hidden="true"><use href="#v2-paw" /></svg>社团活动</span>
          </div>
        </div>

        <div class="v2-collage" aria-hidden="true">
          <div class="v2-sun" data-parallax="6"></div>
          <svg class="v2-doodle paw-trail" viewBox="0 0 100 40">
            <g fill="#8A5A34" opacity=".55">
              <ellipse cx="12" cy="28" rx="8" ry="6" />
              <ellipse cx="30" cy="20" rx="7" ry="5.5" transform="rotate(18 30 20)" />
              <ellipse cx="48" cy="26" rx="7.5" ry="5.5" transform="rotate(-10 48 26)" />
              <ellipse cx="66" cy="18" rx="6.5" ry="5" transform="rotate(14 66 18)" />
              <ellipse cx="84" cy="24" rx="6" ry="4.5" transform="rotate(-6 84 24)" />
            </g>
          </svg>

          <figure class="polaroid v2-p-side">
            <div class="tape"></div>
            <div class="v2-photo side-bg">
              <svg class="w-9 h-9 text-[#A96B4B]/60" viewBox="0 0 100 100"><use href="#v2-paw" /></svg>
              <span class="v2-cap">夜跑小队</span>
            </div>
            <figcaption class="pt-1.5 px-1 flex items-center justify-between font-hand text-[11px] text-sub">
              <span>社团日常</span><span>10.08</span>
            </figcaption>
          </figure>

          <figure class="polaroid v2-p-main">
            <div class="tape"></div>
            <div class="v2-photo main-bg">
              <svg class="w-10 h-10 text-primary-600/60" viewBox="0 0 100 100"><use href="#v2-paw" /></svg>
              <span class="v2-cap">周末草地聚会</span>
            </div>
            <figcaption class="pt-1.5 px-1 flex items-center justify-between font-hand text-[11.5px] text-sub">
              <span>2026 · 春</span><span>胶片 04</span>
            </figcaption>
          </figure>

          <div class="v2-badge">
            <svg class="w-6 h-6 text-orange-deep" viewBox="0 0 100 100"><use href="#v2-paw" /></svg>
            <b>ZL<br />FURRY</b>
          </div>
          <svg class="v2-doodle star-1" viewBox="0 0 30 30">
            <path d="M15 2l3.2 8.6L27 13l-8.8 2.4L15 24l-3.2-8.6L3 13l8.8-2.4z" fill="#F2C983" stroke="#263531" stroke-width="1.6" stroke-linejoin="round" />
          </svg>
          <svg class="v2-doodle star-2" viewBox="0 0 30 30">
            <path d="M15 2l3.2 8.6L27 13l-8.8 2.4L15 24l-3.2-8.6L3 13l8.8-2.4z" fill="#FAFBFA" stroke="#263531" stroke-width="1.6" stroke-linejoin="round" />
          </svg>
          <span class="v2-float-note">今天也很毛茸茸</span>
        </div>
      </div>
      <div class="v2-fur-edge" aria-hidden="true"></div>
    </section>

    <!-- 跑马灯 -->
    <div class="v2-marquee" aria-hidden="true">
      <div class="v2-marquee-track">
        <span v-for="(item, idx) in [...marqueeItems, ...marqueeItems, ...marqueeItems, ...marqueeItems]" :key="idx" class="v2-marquee-item">
          {{ item }}
          <svg viewBox="0 0 100 100"><use href="#v2-paw" /></svg>
        </span>
      </div>
    </div>

    <!-- 关于我们 -->
    <section id="about" class="v2-section">
      <div class="v2-section-head" data-reveal>
        <h2 class="v2-section-title">
          我们是谁？
          <svg class="v2-scribble text-honey" viewBox="0 0 160 12" preserveAspectRatio="none"><use href="#v2-scribble" /></svg>
        </h2>
        <span class="font-hand text-[13px] text-faint">一起毛茸茸地待着就好</span>
      </div>

      <div class="v2-about-grid">
        <div class="glass-card p-6 md:p-8 relative" data-reveal="left">
          <div class="tape" style="top:-13px;left:34px;margin-left:0;transform:rotate(-5deg)" aria-hidden="true"></div>
          <h3 class="font-display text-[21px] md:text-2xl font-bold text-ink mb-3">{{ clubIntro.title || '一群喜欢毛茸茸的伙伴' }}</h3>
          <div v-if="clubIntro.content" class="text-sub text-[14px] leading-[1.95] whitespace-pre-wrap">{{ clubIntro.content }}</div>
          <template v-else>
            <p class="text-sub text-[14px] leading-[1.95] mb-2.5">
              我们组织观影、漫展、聚会，也用心记录校园里的每一个温暖瞬间。不管你是画画、摄影、写文，还是只想认识同好，这里都有你的位置。
            </p>
            <p class="text-sub text-[14px] leading-[1.95]">社团不大，但每个爪印都算数。</p>
          </template>
          <span class="v2-about-quote">「先约饭，再来合影」</span>
          <div class="v2-stats">
            <div class="v2-stat"><b>{{ clubStats ? clubStats.members : '—' }}</b><span>在册成员</span></div>
            <div class="v2-stat"><b>{{ clubStats ? clubStats.events : '—' }}</b><span>办过活动</span></div>
            <div class="v2-stat"><b>{{ clubStats ? formatImageStat(clubStats.images) : '—' }}</b><span>圈友照片</span></div>
          </div>
          <RouterLink to="/about" class="btn-ghost mt-5">了解我们的故事 →</RouterLink>
        </div>

        <div class="v2-about-photos" data-reveal="right">
          <figure class="v2-about-photo" data-tilt data-tilt-max="8">
            <div class="v2-ph p1 reveal-img"><svg class="w-9 h-9 text-[#9A5F3E]/55" viewBox="0 0 100 100"><use href="#v2-paw" /></svg></div>
            <figcaption>社团活动</figcaption>
          </figure>
          <figure class="v2-about-photo" data-tilt data-tilt-max="8">
            <div class="v2-ph p2 reveal-img"><svg class="w-9 h-9 text-primary-600/55" viewBox="0 0 100 100"><use href="#v2-paw" /></svg></div>
            <figcaption>日常记录</figcaption>
          </figure>
        </div>
      </div>
    </section>

    <!-- 最新公告 -->
    <section id="news" class="v2-section">
      <div class="v2-section-head" data-reveal>
        <h2 class="v2-section-title">
          最新公告
          <svg class="v2-scribble text-orange" viewBox="0 0 160 12" preserveAspectRatio="none"><use href="#v2-scribble" /></svg>
        </h2>
        <RouterLink to="/events" class="v2-link-sticker">查看全部 <span class="arrow">→</span></RouterLink>
      </div>

      <div v-if="announcements.length" class="v2-news-grid">
        <article
          v-for="(a, idx) in announcements"
          :key="a.id"
          class="note-card"
          :class="{ pinned: a.is_pinned }"
          data-reveal
          :style="{ '--d': idx }"
        >
          <span v-if="a.is_pinned" class="v2-pin-dot" aria-hidden="true"></span>
          <div class="flex items-center gap-2 mb-2">
            <span v-if="a.is_pinned" class="v2-tag-pin">置顶</span>
            <span class="v2-date-stamp">{{ fmtDate(a.published_at) }}</span>
          </div>
          <h3 class="text-[15.5px] font-bold leading-snug text-ink">{{ a.title }}</h3>
          <p class="mt-1.5 text-[12.5px] text-sub leading-[1.75] line-clamp-2">{{ a.content }}</p>
          <RouterLink to="/events" class="inline-flex items-center gap-1 mt-2.5 text-[11.5px] font-bold text-primary-600">看详情 →</RouterLink>
        </article>
      </div>
      <div v-else class="note-card text-center py-8 text-sm text-faint" data-reveal>
        暂时还没有新公告，去活动页看看近期安排吧～
      </div>
    </section>

    <!-- 课表 teaser -->
    <section id="schedule-teaser" class="v2-section">
      <div class="v2-teaser glass-card" data-reveal="peel">
        <div class="relative z-[2]">
          <span class="sticker mint"><span class="dot"></span>课表工具</span>
          <h2 class="font-display text-[clamp(24px,4.4vw,34px)] leading-[1.35] font-bold text-ink mt-3">
            把课表摊开，<br />看看谁和你同一天有空。
          </h2>
          <p class="mt-3 text-sub text-sm leading-[1.9] max-w-[34ch]">
            上传教务课表，找一位课搭子。绿色是都空着，黄色是同一间教室——也许就隔着一个座位。
          </p>
          <RouterLink to="/schedule" class="btn-primary !bg-honey mt-5 inline-flex items-center gap-2" data-magnetic>
            去对课表
            <svg class="w-4 h-4" aria-hidden="true"><use href="#v2-arrow" /></svg>
          </RouterLink>
          <p class="mt-3.5 font-hand text-[12.5px] text-faint">支持两人及多人空闲对比</p>
        </div>

        <div class="v2-mini-board" aria-hidden="true">
          <div class="flex justify-between items-center text-[10.5px] text-faint pb-2 px-0.5">
            <span>教学周</span>
            <b class="text-[11.5px] text-ink">周三 · 我的课表</b>
          </div>
          <div class="v2-mini-grid">
            <span
              v-for="(state, i) in miniCells"
              :key="i"
              class="v2-mini-cell"
              :class="state"
              :style="{ '--i': i }"
            ></span>
          </div>
          <div class="flex gap-2.5 mt-2.5 text-[9.5px] text-faint">
            <span class="flex items-center gap-1"><i class="w-2 h-2 rounded-[2px] bg-white border border-dashed border-[#C4D6D0] inline-block"></i>都空</span>
            <span class="flex items-center gap-1"><i class="w-2 h-2 rounded-[2px] bg-[#F7E6D2] inline-block"></i>有课</span>
            <span class="flex items-center gap-1"><i class="w-2 h-2 rounded-[2px] bg-honey inline-block"></i>同教室</span>
          </div>
          <span class="v2-mini-sticker">17:40 后有空</span>
        </div>
      </div>
    </section>

    <!-- 精选图片墙 -->
    <section class="v2-section">
      <div class="v2-section-head" data-reveal>
        <div>
          <h2 class="v2-section-title">
            精选图片
            <svg class="v2-scribble text-mint" viewBox="0 0 160 12" preserveAspectRatio="none"><use href="#v2-scribble" /></svg>
          </h2>
          <p class="font-hand text-[12.5px] text-faint mt-1.5">点开一张拍立得看看细节</p>
        </div>
        <RouterLink to="/gallery" class="v2-link-sticker">全部照片 <span class="arrow">→</span></RouterLink>
      </div>

      <div v-if="featuredImages.length" class="grid grid-cols-2 md:grid-cols-3 gap-5">
        <figure
          v-for="(img, idx) in featuredImages"
          :key="img.id"
          class="polaroid cursor-pointer transition-transform duration-200 hover:-translate-y-1.5 hover:rotate-0 group"
          :class="idx % 3 === 0 ? '-rotate-1' : idx % 3 === 1 ? 'rotate-1' : 'md:translate-y-2'"
          @click="openDetail(img)"
        >
          <div class="rounded-[10px] overflow-hidden">
            <ImagePlaceholder :title="img.description || img.title" :src="img.thumb_url || img.display_url || img.url" aspect="4/3" />
          </div>
          <figcaption class="pt-2 px-1">
            <div class="flex items-center gap-2">
              <UserAvatar :name="img.photographer" :size="22" :src="img.photographer_avatar" />
              <span class="text-xs font-medium text-sub truncate flex-1">{{ img.description || img.title }}</span>
            </div>
            <div v-if="img.tags && img.tags.length" class="mt-1.5 flex flex-wrap gap-1">
              <span v-for="t in img.tags.slice(0, 3)" :key="t" class="tag-badge">{{ t }}</span>
            </div>
          </figcaption>
        </figure>
      </div>
      <div v-else class="glass-card p-10 text-center text-sm text-faint">
        暂时还没有精选公开图片，去图片展示页逛逛吧～
      </div>
    </section>

    <!-- 底部 CTA -->
    <section class="v2-section" data-reveal="zoom">
      <div class="v2-cta-card">
        <h2 class="font-display text-[clamp(26px,5vw,40px)] font-bold text-ink leading-[1.3]">来认识一下吧</h2>
        <p class="mt-3 mx-auto max-w-[38ch] text-[#3D5A50] text-sm leading-[1.9]">
          无论你是已经在坑里很久，还是刚对毛茸茸产生好奇，都欢迎先来打个招呼。
        </p>
        <div class="mt-5 flex justify-center gap-3 flex-wrap">
          <RouterLink v-if="!auth.isLoggedIn" to="/register" class="btn-primary !px-7 !py-3" data-magnetic>立即加入</RouterLink>
          <RouterLink v-else to="/events" class="btn-primary !px-7 !py-3" data-magnetic>看看近期活动</RouterLink>
        </div>
        <span class="block mt-3.5 font-hand text-[12.5px] text-[#4D6B60]">记得先把邮箱和手机验证通过哦</span>
      </div>
    </section>

    <!-- 详情弹窗 -->
    <ImageLightbox
      :open="!!selected"
      :title="selected?.description || selected?.title || ''"
      :image-url="selected ? (selected.display_url || selected.url) : null"
      :description="selected?.description ?? null"
      @close="closeDetail"
    >
      <template #meta>
        <div class="mt-4 flex items-center gap-2">
          <UserAvatar :name="selected?.photographer ?? ''" :size="32" :src="selected?.photographer_avatar" />
          <div>
            <p class="text-sm font-bold text-ink">{{ selected?.photographer }}</p>
            <p class="text-xs text-faint">上传于 {{ (selected?.uploaded_at || '').slice(0, 10) }}</p>
          </div>
        </div>
        <div class="mt-4 flex flex-wrap gap-2">
          <span v-for="t in selected?.tags ?? []" :key="t" class="tag-badge-lg">{{ t }}</span>
        </div>
      </template>
      <template #actions>
        <button v-if="auth.isLoggedIn" class="btn-primary w-full" @click="downloadSelected">下载原图</button>
        <button v-else class="btn-ghost w-full" @click="router.push('/login')">登录后下载</button>
      </template>
    </ImageLightbox>
  </div>
</template>

<style scoped>
.v2-home {
  overflow-x: clip;
}
.v2-hero {
  position: relative;
  overflow: hidden;
  background:
    radial-gradient(120% 92% at 100% 0%, rgba(242, 201, 131, .22) 0%, rgba(242, 201, 131, 0) 56%),
    radial-gradient(90% 72% at 0% 100%, rgba(111, 199, 177, .16) 0%, rgba(111, 199, 177, 0) 62%),
    linear-gradient(168deg, #FBFCFB 0%, #F2F7F5 48%, #EBF3F0 100%);
}
.v2-hero::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: .9;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='150' height='150' viewBox='0 0 100 100'%3E%3Cg fill='%2387B7AA' fill-opacity='.10'%3E%3Cellipse cx='50' cy='63' rx='21' ry='17'/%3E%3Cellipse cx='25' cy='38' rx='8.5' ry='11.5' transform='rotate(-18 25 38)'/%3E%3Cellipse cx='75' cy='38' rx='8.5' ry='11.5' transform='rotate(18 75 38)'/%3E%3Cellipse cx='38' cy='21' rx='7.5' ry='10.5' transform='rotate(-8 38 21)'/%3E%3Cellipse cx='62' cy='21' rx='7.5' ry='10.5' transform='rotate(8 62 21)'/%3E%3C/g%3E%3C/svg%3E");
  background-size: 150px 150px;
}
.v2-hero-inner {
  position: relative;
  max-width: 1180px;
  margin: 0 auto;
  padding: 38px 20px 76px;
  display: flex;
  flex-direction: column;
  gap: 34px;
}
.v2-hero-copy { position: relative; z-index: 2; }
.v2-hero h1 {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: clamp(36px, 6.8vw, 62px);
  line-height: 1.2;
  letter-spacing: .01em;
  margin-top: 16px;
}
.v2-hero h1 .line { display: block; overflow: hidden; padding-bottom: .06em; }
.v2-hero h1 .line > span { display: block; transform: translateY(112%) rotate(2deg); animation: lineUp .85s var(--ease-out) forwards; }
.v2-hero h1 .line:nth-child(1) > span { animation-delay: .12s; }
.v2-hero h1 .line:nth-child(2) > span { animation-delay: .24s; }
.v2-hero h1 .mark { position: relative; display: inline-block; z-index: 0; }
.v2-hero h1 .mark::before {
  content: '';
  position: absolute;
  left: -6px; right: -6px; bottom: 5px; height: 36%;
  background: var(--honey);
  opacity: .85;
  border-radius: 8px;
  transform: rotate(-1.2deg) scaleX(0);
  transform-origin: 0 50%;
  z-index: -1;
  animation: markIn .7s .8s var(--ease-out) forwards;
}
.v2-hero-sub { margin-top: 18px; max-width: 36ch; font-size: 15px; line-height: 1.85; color: var(--sub); }
.v2-hero-cta { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
.v2-hero-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 22px; user-select: none; -webkit-user-select: none; }
.v2-chip {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11.5px; font-weight: 700; color: #6B5A3F;
  background: rgba(255, 255, 255, .66);
  border: 1.5px dashed rgba(107, 90, 63, .38);
  border-radius: 999px; padding: 4px 11px;
}
.v2-chip svg { width: 12px; height: 12px; }

.v2-collage { position: relative; z-index: 2; height: 320px; max-width: 440px; margin: 0 auto; width: 100%; user-select: none; -webkit-user-select: none; }
.v2-sun {
  position: absolute; top: -8px; right: -10px; width: 120px; height: 120px; border-radius: 50%;
  background: radial-gradient(circle at 38% 32%, #F8DCA9, #F2C983 72%);
  border: 2px solid rgba(38, 53, 49, .14); opacity: .9; z-index: 0;
}
.v2-sun::after {
  content: ''; position: absolute; inset: -14px; border-radius: 50%;
  border: 2px dashed rgba(38, 53, 49, .12); animation: spin 40s linear infinite;
}
.v2-p-main { position: absolute; width: 206px; top: 32px; left: 4%; z-index: 2; transform: rotate(-3.2deg); transform-origin: 50% -40px; animation: sway 8s ease-in-out infinite; will-change: transform; }
.v2-p-side { position: absolute; width: 150px; top: 128px; right: 1%; z-index: 1; transform: rotate(1.8deg); transform-origin: 50% -40px; animation: swaySide 9s ease-in-out infinite; will-change: transform; }
.v2-photo { position: relative; border-radius: 10px; overflow: hidden; display: grid; place-items: center; }
.v2-photo.main-bg {
  aspect-ratio: 4/3;
  background: radial-gradient(70% 60% at 30% 20%, rgba(255, 255, 255, .55), transparent 60%), linear-gradient(180deg, #D9E9EB 0%, #EEF5F5 51%, #C6E2D8 52%, #8FCBB8 100%);
}
.v2-photo.side-bg {
  aspect-ratio: 4/5;
  background: linear-gradient(160deg, #F8E5CB 0%, #EEC69F 56%, #DFA87C 100%);
}
.v2-cap {
  position: absolute; left: 8px; bottom: 7px; font-family: var(--font-hand); font-size: 11px;
  color: rgba(38, 53, 49, .78); background: rgba(255, 255, 255, .7); border-radius: 6px; padding: 0 6px;
}
.v2-badge {
  position: absolute; left: -4px; bottom: 4px; z-index: 3; width: 88px; height: 88px; border-radius: 50%;
  background: var(--card); border: 2px solid var(--ink); box-shadow: 4px 5px 0 rgba(38, 53, 49, .14);
  display: grid; place-items: center; text-align: center; transform: rotate(-8deg);
}
.v2-badge::before { content: ''; position: absolute; inset: 6px; border-radius: 50%; border: 2px dashed var(--line-strong); }
.v2-badge b { display: block; font-size: 9px; letter-spacing: .14em; line-height: 1.25; color: var(--sub); }
.v2-doodle { position: absolute; pointer-events: none; }
.v2-doodle.star-1 { width: 26px; height: 26px; top: 2px; left: 39%; transform: rotate(12deg); animation: bob 5s ease-in-out infinite; }
.v2-doodle.star-2 { width: 18px; height: 18px; top: 96px; left: 0; transform: rotate(-8deg); animation: bob 6s 1s ease-in-out infinite; }
.v2-doodle.paw-trail { width: 74px; height: 24px; top: 0; right: 26%; opacity: .5; transform: rotate(20deg); }
.v2-float-note {
  position: absolute; left: 26%; bottom: 10px; z-index: 4; background: var(--mint-soft);
  border: 2px solid var(--ink); border-radius: 12px; padding: 6px 11px;
  font-family: var(--font-hand); font-size: 12px; color: #2F5A4C;
  box-shadow: 3px 4px 0 rgba(38, 53, 49, .14); transform: rotate(4deg); animation: bob 6s 2s ease-in-out infinite;
}
.v2-fur-edge {
  position: absolute; left: 0; right: 0; bottom: -1px; height: 24px; background: var(--paper);
  -webkit-mask: radial-gradient(22px at 50% 0, transparent 97%, #000 100%) 0 0/44px 100% repeat-x;
  mask: radial-gradient(22px at 50% 0, transparent 97%, #000 100%) 0 0/44px 100% repeat-x;
}

.v2-marquee { overflow: hidden; border-block: 2px solid rgba(38, 53, 49, .08); background: rgba(255, 255, 255, .6); user-select: none; -webkit-user-select: none; }
.v2-marquee-track { display: flex; width: max-content; will-change: transform; animation: marquee 36s linear infinite; }
.v2-marquee-item {
  display: inline-flex; align-items: center; gap: 28px; padding: 13px 0; margin-right: 28px;
  font-family: var(--font-display); font-size: 15px; font-weight: 700; color: var(--sub); white-space: nowrap;
}
.v2-marquee-item svg { width: 17px; height: 17px; opacity: .7; }

.v2-section { max-width: 1180px; margin: 0 auto; padding: 56px 20px 0; scroll-margin-top: 84px; }
.v2-section-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.v2-section-title { position: relative; display: inline-block; font-family: var(--font-display); font-weight: 700; font-size: 28px; line-height: 1.3; }
.v2-scribble { display: block; width: 100px; height: 10px; margin-top: 2px; }
.v2-link-sticker {
  display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 700; color: var(--ink);
  background: var(--card); border: 2px solid var(--ink); border-radius: 999px;
  padding: 6px 12px; box-shadow: 2px 3px 0 var(--shadow); transition: transform .15s ease, box-shadow .15s ease; white-space: nowrap;
}
.v2-link-sticker:hover { transform: translate(-1px, -2px) rotate(-1deg); box-shadow: 3px 5px 0 var(--shadow); }

.v2-about-grid { display: grid; gap: 26px; }
.v2-about-quote {
  display: inline-block; margin-top: 12px; font-family: var(--font-hand); font-size: 14px; color: #7A5220;
  background: var(--honey-soft); border: 1.5px dashed var(--line-strong); border-radius: 12px; padding: 8px 14px; transform: rotate(-1deg);
  user-select: none; -webkit-user-select: none;
}
.v2-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 22px; user-select: none; -webkit-user-select: none; }
.v2-stat { background: rgba(255, 255, 255, .7); border: 1.5px dashed var(--line-strong); border-radius: 14px; padding: 12px 8px; text-align: center; }
.v2-stat b { display: block; font-family: var(--font-display); font-size: 26px; line-height: 1.15; color: var(--sky); }
.v2-stat span { font-size: 11px; color: var(--faint); }
.v2-about-photos { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-items: start; }
.v2-about-photo {
  --base-rot: -2deg;
  background: #fff;
  border: 2px solid var(--ink);
  border-radius: 14px;
  padding: 6px 6px 8px;
  box-shadow: 4px 5px 0 rgba(38, 53, 49, .12);
  transform: rotate(var(--base-rot));
  transition: box-shadow .28s var(--ease-out);
  will-change: transform;
  user-select: none;
  -webkit-user-select: none;
}
.v2-about-photo:nth-child(2) { --base-rot: 2.5deg; margin-top: 18px; }
.v2-about-photo:hover { box-shadow: 8px 11px 0 rgba(38, 53, 49, .16); }
.v2-ph { aspect-ratio: 4/5; border-radius: 9px; display: grid; place-items: center; }
.v2-ph.p1 { background: linear-gradient(160deg, #F8E4C9, #E8B98C); }
.v2-ph.p2 { background: linear-gradient(160deg, #E2F3EE, #A8D8C8); }
.v2-about-photo figcaption { font-family: var(--font-hand); font-size: 11px; color: var(--sub); text-align: center; padding-top: 5px; }

.v2-news-grid { display: grid; gap: 14px; }
.v2-pin-dot {
  position: absolute; top: -8px; left: 50%; margin-left: -7px; width: 14px; height: 14px;
  border-radius: 50%; background: var(--orange); border: 2px solid var(--ink); box-shadow: 0 2px 0 rgba(38, 53, 49, .18);
}
.v2-date-stamp {
  font-size: 10.5px; font-weight: 700; color: var(--faint); background: #F7FAF8;
  border: 1.5px dashed var(--line-strong); border-radius: 6px; padding: 1px 7px; transform: rotate(-2deg);
}
.v2-tag-pin { font-size: 10px; font-weight: 700; color: #5E3F16; background: var(--honey); border: 1.5px solid var(--ink); border-radius: 999px; padding: 1px 8px; }

.v2-teaser {
  position: relative; display: grid; gap: 26px; overflow: hidden; padding: 28px 22px;
  background: radial-gradient(90% 80% at 88% 10%, rgba(242, 201, 131, .24), transparent 60%), #fff;
}
.v2-mini-board { position: relative; background: #F7FAF8; border: 2px solid var(--ink); border-radius: 18px; padding: 14px; box-shadow: 5px 6px 0 var(--shadow); transform: rotate(-1.4deg); user-select: none; -webkit-user-select: none; }
.v2-mini-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; }
.v2-mini-cell {
  aspect-ratio: 1/1.18; border-radius: 5px; background: var(--mint-soft); border: 1px solid rgba(47, 125, 99, .12);
  opacity: 0; transform: scale(.6) rotate(-6deg);
  transition: opacity .5s var(--ease-pop), transform .5s var(--ease-pop);
  transition-delay: calc(var(--i, 0) * 34ms);
}
.v2-teaser.is-in .v2-mini-cell { opacity: 1; transform: none; }
.v2-mini-cell.busy { background: #F7E6D2; border-color: rgba(201, 133, 61, .26); }
.v2-mini-cell.same { background: var(--honey); border-color: rgba(38, 53, 49, .28); }
.v2-mini-cell.free { background: #fff; border-style: dashed; border-color: var(--line-strong); }
.v2-mini-sticker {
  position: absolute; right: -10px; bottom: -12px; background: var(--honey); border: 2px solid var(--ink);
  border-radius: 999px; padding: 4px 10px; font-size: 10.5px; font-weight: 700; box-shadow: 2px 3px 0 var(--ink); transform: rotate(4deg);
}

.v2-cta-card {
  position: relative; overflow: hidden; background: var(--mint-soft); border: 2px solid var(--ink);
  border-radius: 28px; box-shadow: 9px 10px 0 var(--shadow); padding: 40px 24px; text-align: center;
}
.v2-cta-card::before {
  content: ''; position: absolute; inset: 0; opacity: .14; pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120' viewBox='0 0 100 100'%3E%3Cg fill='%232F7D63'%3E%3Cellipse cx='50' cy='63' rx='21' ry='17'/%3E%3Cellipse cx='25' cy='38' rx='8.5' ry='11.5'/%3E%3Cellipse cx='75' cy='38' rx='8.5' ry='11.5'/%3E%3Cellipse cx='38' cy='21' rx='7.5' ry='10.5'/%3E%3Cellipse cx='62' cy='21' rx='7.5' ry='10.5'/%3E%3C/g%3E%3C/svg%3E");
}
.v2-cta-card > * { position: relative; }

.v2-to-top {
  position: fixed; right: 18px; bottom: 20px; z-index: 70; width: 46px; height: 46px; border-radius: 50%;
  border: 2px solid var(--ink); background: var(--card); box-shadow: 3px 4px 0 var(--ink);
  display: grid; place-items: center; cursor: pointer; opacity: 0; visibility: hidden;
  transform: translateY(10px) rotate(8deg); transition: opacity .25s, transform .3s var(--ease-pop), visibility .3s;
}
.v2-to-top.show { opacity: 1; visibility: visible; transform: none; }
.v2-to-top:hover { transform: translateY(-2px) rotate(-6deg); }

@media (min-width: 900px) {
  .v2-hero-inner { display: grid; grid-template-columns: 1.04fr .96fr; align-items: center; gap: 34px; padding: 52px 24px 90px; min-height: 580px; }
  .v2-collage { height: 420px; max-width: 520px; }
  .v2-p-main { width: 262px; left: 0; top: 48px; }
  .v2-p-side { width: 186px; right: 0; top: 170px; }
  .v2-badge { width: 104px; height: 104px; left: 12px; bottom: 0; }
  .v2-sun { width: 150px; height: 150px; right: -20px; }
  .v2-float-note { left: 136px; bottom: 22px; }
  .v2-about-grid { grid-template-columns: 1.12fr .88fr; gap: 40px; align-items: center; }
  .v2-news-grid { grid-template-columns: repeat(3, 1fr); gap: 18px; }
  .v2-teaser { grid-template-columns: 1.05fr .95fr; align-items: center; gap: 40px; padding: 38px 42px; }
  .v2-cta-card { padding: 52px 40px; }
}

@keyframes lineUp { to { transform: none; } }
@keyframes markIn { to { transform: rotate(-1.2deg) scaleX(1); } }
@keyframes sway { 0%, 100% { transform: rotate(-3.2deg); } 50% { transform: rotate(1.2deg); } }
@keyframes swaySide { 0%, 100% { transform: rotate(1.8deg); } 50% { transform: rotate(-2.4deg); } }
@keyframes bob { 0%, 100% { translate: 0 0; } 50% { translate: 0 -6px; } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes marquee { from { transform: translateX(0); } to { transform: translateX(-50%); } }
</style>
