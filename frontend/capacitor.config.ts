import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'cn.furzl.app',
  appName: '啫喱小站',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    hostname: 'app.furzl.cn',
  },
  android: {
    loggingBehavior: 'none',
    backgroundColor: '#FAFBFA',
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#FAFBFA',
    },
  },
}

export default config
