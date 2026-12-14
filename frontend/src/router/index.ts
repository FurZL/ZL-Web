import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { bootstrapAuth } from '@/api/bootstrap'
import { fetchSiteConfig } from '@/composables/useSiteConfig'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('@/views/Home.vue') },
    { path: '/about', name: 'about', component: () => import('@/views/About.vue') },
    { path: '/gallery', name: 'gallery', component: () => import('@/views/Gallery.vue') },
    { path: '/schedule', name: 'schedule', component: () => import('@/views/Schedule.vue'), meta: { requiresAuth: true } },
    { path: '/educlient', name: 'educlient', component: () => import('@/views/EduClient.vue'), meta: { requiresAuth: true } },
    { path: '/profile', name: 'profile', component: () => import('@/views/Profile.vue'), meta: { requiresAuth: true } },
    // 两段路径，永不与 /profile/:username 冲突
    { path: '/profile/me/edit', name: 'profile-edit', component: () => import('@/views/ProfileEditor.vue'), meta: { requiresAuth: true } },
    { path: '/account/settings', name: 'account-settings', component: () => import('@/views/AccountSettings.vue'), meta: { requiresAuth: true } },
    { path: '/account/password', name: 'change-password', component: () => import('@/views/ChangePassword.vue'), meta: { requiresAuth: true } },
    { path: '/profile/:username', name: 'user-profile', component: () => import('@/views/Profile.vue') },
    { path: '/login', name: 'login', component: () => import('@/views/Login.vue'), meta: { guestOnly: true } },
    { path: '/oauth/qq', name: 'oauth-qq', component: () => import('@/views/OAuthCallback.vue'), meta: { oauthProvider: 'qq' } },
    { path: '/oauth/vds', name: 'oauth-vds', component: () => import('@/views/OAuthCallback.vue'), meta: { oauthProvider: 'vds' } },
    { path: '/register', name: 'register', component: () => import('@/views/Register.vue'), meta: { guestOnly: true } },
    { path: '/register/pending', name: 'register-pending', component: () => import('@/views/RegisterPending.vue') },
    { path: '/forgot-password', name: 'forgot-password', component: () => import('@/views/ForgotPassword.vue') },
    { path: '/events', name: 'events', component: () => import('@/views/Events.vue') },
    { path: '/p/:slug', name: 'dynamic', component: () => import('@/views/DynamicPage.vue') },
    { path: '/legal/:slug', name: 'legal', component: () => import('@/views/LegalPage.vue') },

    // 管理后台
    {
      path: '/admin',
      component: () => import('@/layouts/AdminLayout.vue'),
      meta: { requiresAuth: true, requiresAdmin: true },
      children: [
        { path: '', name: 'admin-dashboard', component: () => import('@/views/admin/AdminDashboard.vue') },
        { path: 'users', name: 'admin-users', component: () => import('@/views/admin/AdminUsers.vue') },
        { path: 'images', name: 'admin-images', component: () => import('@/views/admin/AdminImages.vue') },
        { path: 'schedule', name: 'admin-schedule', component: () => import('@/views/admin/AdminSchedule.vue') },
        { path: 'announcements', name: 'admin-announcements', component: () => import('@/views/admin/AdminAnnouncements.vue') },
        { path: 'events', name: 'admin-events', component: () => import('@/views/admin/AdminEvents.vue') },
        { path: 'pages', name: 'admin-pages', component: () => import('@/views/admin/AdminPages.vue') },
        { path: 'settings', name: 'admin-settings', component: () => import('@/views/admin/AdminSettings.vue') },
        { path: 'audit', name: 'admin-audit', component: () => import('@/views/admin/AdminAudit.vue') },
      ],
    },

    { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('@/views/NotFound.vue') },
  ],
  scrollBehavior(to, _from, savedPosition) {
    if (savedPosition) return savedPosition
    if (to.hash) return { el: to.hash, behavior: 'smooth' }
    return { top: 0, behavior: 'instant' }
  },
})

router.beforeEach(async (to) => {
  // 导航守卫只负责体验，真正的权限由后端判定
  await fetchSiteConfig()
  const auth = useAuthStore()
  if ((to.meta.requiresAuth || to.meta.guestOnly) && !auth.isLoggedIn) {
    // 直链/刷新进入时 token 还没恢复，先等一次（无 refresh token 会立刻返回）
    await bootstrapAuth()
  }
  if (to.meta.guestOnly && auth.isLoggedIn) {
    return { name: 'profile', replace: true }
  }
  if (to.meta.requiresAuth && !auth.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.meta.requiresAdmin && !auth.isAdmin) {
    return { name: 'home' }
  }
})

export default router
