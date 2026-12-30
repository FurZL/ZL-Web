/**
 * 字体加载器：
 * - 原生 App（app.furzl.cn / capacitor:）或离线状态：0ms 直接加载打包内置的本地 HarmonyOS Sans SC，
 *   完全不访问 Google Fonts，零外网等待与零额外流量开销；
 * - 普通联网网页端：若 7 天内已探测到 Google Fonts 不可用，直接 0ms 使用 EdgeOne 强缓存的本地鸿蒙字体；
 *   首次访问探测超时收紧至 1.2 秒，失败后自动记忆 7 天，避免每次刷新白等 2.5 秒。
 */
;(function () {
  var TIMEOUT = 1200
  var SKIP_KEY = 'furzl_gf_skip_until_v1'
  var SKIP_TTL_MS = 7 * 24 * 60 * 60 * 1000
  var LOCAL_CSS_HREF = '/fonts/fonts.css?v=20261214'
  var localLoaded = false
  var gfSuccess = false

  function loadLocalFont(reason) {
    if (localLoaded || gfSuccess) return
    localLoaded = true
    var link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = LOCAL_CSS_HREF
    document.head.appendChild(link)
    if (reason) {
      console.info('[fonts] ' + reason)
    }
  }

  function rememberGfSkip() {
    try {
      window.localStorage.setItem(SKIP_KEY, String(Date.now() + SKIP_TTL_MS))
    } catch (_) {
      // ignore storage errors
    }
  }

  function shouldSkipGf() {
    try {
      var until = Number(window.localStorage.getItem(SKIP_KEY) || '0')
      return Number.isFinite(until) && until > Date.now()
    } catch (_) {
      return false
    }
  }

  // App 原生容器或离线环境直接秒载 APK 内置字库（4549 字形，覆盖 GB2312 一级常用汉字）
  var isAppHost =
    window.location.hostname === 'app.furzl.cn' ||
    window.location.protocol === 'capacitor:' ||
    (window.navigator && window.navigator.onLine === false)

  if (isAppHost) {
    loadLocalFont('App/离线模式，直接使用内置鸿蒙字体')
    return
  }

  if (shouldSkipGf()) {
    loadLocalFont('已记忆 Google Fonts 不可用，0ms 直接加载本地鸿蒙字体')
    return
  }

  function tryGoogleFonts() {
    return new Promise(function (resolve, reject) {
      var link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;700&display=swap'

      var timer = setTimeout(function () {
        reject(new Error('timeout'))
      }, TIMEOUT)

      link.onload = function () {
        clearTimeout(timer)
        if (document.fonts && document.fonts.load) {
          document.fonts.load('400 16px "Noto Sans SC"').then(function () {
            resolve()
          }).catch(function () {
            reject(new Error('font load failed'))
          })
        } else {
          resolve()
        }
      }
      link.onerror = function () {
        clearTimeout(timer)
        reject(new Error('css load failed'))
      }

      document.head.appendChild(link)
    })
  }

  tryGoogleFonts().then(
    function () {
      gfSuccess = true
      console.info('[fonts] 使用 Google Fonts (Noto Sans SC)')
    },
    function () {
      rememberGfSkip()
      loadLocalFont('Google Fonts 不可用，已切换并记忆本地鸿蒙字体（7天）')
    },
  )

  // 安全兜底：极端情况下强制加载本地
  setTimeout(function () {
    if (!gfSuccess) {
      rememberGfSkip()
      loadLocalFont('字体加载超时兜底，切换至本地鸿蒙字体')
    }
  }, TIMEOUT + 800)
})()
