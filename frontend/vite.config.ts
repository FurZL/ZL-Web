import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { profileMock } from './dev/profileMock'

/** App 打包（--mode app）时移除 dist/downloads/*.apk 与热更包 ZL-FUR-ota-*.zip，防止套娃打包。 */
function excludeApkInAppMode(): Plugin {
  return {
    name: 'exclude-apk-in-app-mode',
    apply: 'build',
    closeBundle() {
      const downloadsDir = fileURLToPath(new URL('./dist/downloads', import.meta.url))
      try {
        for (const name of readdirSync(downloadsDir)) {
          const lower = name.toLowerCase()
          if (lower.endsWith('.apk') || (lower.startsWith('zl-fur-ota-') && lower.endsWith('.zip'))) {
            rmSync(join(downloadsDir, name), { force: true })
          }
        }
      } catch {
        // ignore when dist/downloads does not exist
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // 只有显式打开开关时才挂 mock；普通 dev 与生产构建都不受影响
  const useProfileMock = env.VITE_PROFILE_MOCK === '1'
  const isAppBuild = mode === 'app' || env.VITE_APP_MODE === '1'

  return {
    plugins: [
      vue(),
      ...(useProfileMock ? [profileMock()] : []),
      ...(isAppBuild ? [excludeApkInAppMode()] : []),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },
  }
})
