import { ref } from 'vue'
import { getPublicConfig } from '@/api/site'
import type { OauthConfig, PublicConfig, RegistrationConfig, ScheduleConfig, SnowConfig } from '@/types'
import { invalidateApiCachePrefix, readApiCache } from '@/utils/offlineCache'

const siteName = ref('啫喱小站')
const siteSubtitle = ref('温暖、可爱、有社群感的同好之家')
const registrationConfig = ref<RegistrationConfig>({
  registration_enabled: true,
  require_email_verification: true,
  require_phone_verification: true,
})
const oauthConfig = ref<OauthConfig>({ enabled: false, qq_enabled: false, vds_enabled: false })
const scheduleConfig = ref<ScheduleConfig>({ file_import_enabled: true, group_join_enabled: true, public_share_enabled: true, fixed_invite_enabled: true })
const snowConfig = ref<SnowConfig>({
  enabled: false,
  accumulate: false,
  variant: 'snowflake',
  color: '#6FC7B1',
})
const configLoaded = ref(false)
let fetched = false

function applyPublicConfig(cfg: PublicConfig): void {
  if (cfg.site_name) {
    siteName.value = cfg.site_name
    if (typeof document !== 'undefined') document.title = cfg.site_name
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
  if (cfg.snow_config) {
    snowConfig.value = {
      enabled: cfg.snow_config.enabled ?? false,
      accumulate: cfg.snow_config.accumulate ?? false,
      variant: cfg.snow_config.variant ?? 'snowflake',
      color: cfg.snow_config.color || '#6FC7B1',
    }
  }
}

// 冷启动 0ms 同步回填上次本地缓存的公开站点配置（含 PixelSnow 雪花与课表开关），减少首屏闪动
const initialCachedConfig = readApiCache<PublicConfig>('/site/public-config')
if (initialCachedConfig?.data) {
  applyPublicConfig(initialCachedConfig.data)
}

export async function fetchSiteConfig(force = false): Promise<boolean> {
  if (fetched && !force) return true
  try {
    if (force) {
      invalidateApiCachePrefix('/site/public-config')
    }
    const cfg = await getPublicConfig()
    applyPublicConfig(cfg)
    fetched = true
    return true
  } catch {
    // 离线无缓存时保留默认值/本地缓存值，不锁死 fetched，以便联网后自动补拉
    return false
  } finally {
    configLoaded.value = true
  }
}

export function useSiteConfig() {
  return { siteName, siteSubtitle, registrationConfig, oauthConfig, scheduleConfig, snowConfig, configLoaded }
}
