/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,ts}'],
  theme: {
    extend: {
      colors: {
        // 纸感手账 × 薄荷暖橙 · 设计令牌 (motion-v2)
        primary: {
          DEFAULT: '#2F7D63',
          50: '#F2FAF7',
          100: '#E2F3EE',
          200: '#C4D6D0',
          300: '#98D9C8',
          400: '#6FC7B1',
          500: '#4BAE96',
          600: '#2F7D63',
          700: '#266651',
          800: '#1E503F',
          900: '#163B2F',
        },
        orange: {
          DEFAULT: '#E5A45C',
          deep: '#C9853D',
          soft: '#FBE7D8',
        },
        mint: {
          DEFAULT: '#6FC7B1',
          soft: '#E2F3EE',
        },
        honey: {
          DEFAULT: '#F2C983',
          soft: '#FBF0DD',
        },
        ink: '#263531',
        sub: '#4E625C',
        faint: '#5C746E',
        blush: '#C9605A',
        canvas: '#FAFBFA',
        cream: '#EFF5F2',
      },
      fontFamily: {
        display: [
          'YouYuan',
          '幼圆',
          'HarmonyOS Sans SC',
          'Noto Sans SC',
          'Microsoft YaHei',
          'sans-serif',
        ],
        sans: [
          'HarmonyOS Sans SC',
          'Noto Sans SC',
          'PingFang SC',
          'Microsoft YaHei',
          'system-ui',
          'sans-serif',
        ],
        hand: ['KaiTi', '楷体', 'STKaiti', 'serif'],
      },
      borderRadius: {
        xl2: '1.5rem',
      },
      boxShadow: {
        soft: '4px 5px 0 #D6E1DD',
        glass: '6px 7px 0 #D6E1DD',
        glow: '3px 4px 0 #263531',
      },
      backgroundImage: {
        'hero-gradient':
          'radial-gradient(85% 70% at 90% 8%, rgba(242, 201, 131, .28), transparent 62%), radial-gradient(80% 65% at 10% 90%, rgba(111, 199, 177, .22), transparent 64%), linear-gradient(170deg, #FBFCFB, #EFF5F2)',
      },
    },
  },
  plugins: [],
}
