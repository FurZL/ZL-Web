import { ref } from 'vue'
import { getPublicConfig } from '@/api/site'
import type { OauthConfig, RegistrationConfig, ScheduleConfig } from '@/types'

const siteName = ref('啫喱小站')
const siteSubtitle = ref('温暖、可爱、有社群感的同好之家')
const registrationConfig = ref<RegistrationConfig>({
  registration_enabled: true,
  require_email_verification: true,
  require_phone_verification: true,
})
const oauthConfig = ref<OauthConfig>({ enabled: false, qq_enabled: false, vds_enabled: false })
const scheduleConfig = ref<ScheduleConfig>({ file_import_enabled: true, group_join_enabled: true, public_share_enabled: true, fixed_invite_enabled: true })
const configLoaded = ref(false)
let fetched = false

export async function fetchSiteConfig(force = false) {
  if (fetched && !force) return
  try {
    const cfg = await getPublicConfig()
    if (cfg.site_name) {
      siteName.value = cfg.site_name
      document.title = cfg.site_name
    }
    if (cfg.site_subtitle) {
      siteSubtitle.value = cfg.site_subtitle
    }
    if (cfg.registration_config) registrationConfig.value = cfg.registration_config
    if (cfg.oauth_config) {
      oauthConfig.value = {
        enabled: cfg.oauth_config.enabled ?? false,
        qq_enabled: cfg.oauth_config.qq_enabled ?? false,
        vds_enabled: cfg.oauth_config.vds_enabled ?? false,
      }
    }
    if (cfg.schedule_config) scheduleConfig.value = cfg.schedule_config
  } catch {
    // 保持默认值
  } finally {
    configLoaded.value = true
    fetched = true
  }
}

export function useSiteConfig() {
  return { siteName, siteSubtitle, registrationConfig, oauthConfig, scheduleConfig, configLoaded }
}
