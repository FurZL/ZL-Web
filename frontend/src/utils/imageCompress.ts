/**
 * 客户端图片轻度压缩与 WebP 派生图生成（零第三方依赖）。
 *
 * 设计约束：
 * - 普通成员默认轻度压缩主图，但严格保持原始文件格式（JPG→JPG、PNG→PNG、WebP→WebP、GIF/AVIF 保持原样）。
 * - 压缩后体积不减反增时自动回退原文件，绝不负优化。
 * - 无论是否勾选“保留无损原图”，均在客户端尝试本地生成小体积 WebP 派生图
 *   （缩略图 640px q=0.74、画廊展示图 1600px q=0.78）并直传 COS，避免占用 2C2G 服务端算力。
 * - 浏览器不支持 WebP 编码或解码失败时自动降级，由服务端后台 Worker 兜底补齐。
 */

export type ImageUploadPurpose = 'gallery' | 'profile'

export interface PreparedImageUpload {
  mainBlob: Blob
  mainMime: string
  mainFilename: string
  originalBytes: number
  mainBytes: number
  compressed: boolean
  width: number | null
  height: number | null
  thumbBlob: Blob | null
  displayBlob: Blob | null
  clientProcessed: boolean
}

export const LIGHT_COMPRESS_MAX_PX = 2560
export const LIGHT_COMPRESS_QUALITY = 0.85
export const THUMB_MAX_PX = 640
export const THUMB_QUALITY = 0.74
export const DISPLAY_MAX_PX = 1600
export const DISPLAY_QUALITY = 0.78

const THUMB_MAX_BYTES = 2 * 1024 * 1024
const DISPLAY_MAX_BYTES = 8 * 1024 * 1024

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
}

export function normalizeImageMime(file: Pick<File, 'type' | 'name'>): string {
  const raw = (file.type || '').trim().toLowerCase()
  if (raw === 'image/jpg') return 'image/jpeg'
  if (raw.startsWith('image/')) return raw
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  return EXT_TO_MIME[ext] || 'image/jpeg'
}

export function fitDimensions(width: number, height: number, maxPx: number): { width: number; height: number } {
  if (width <= 0 || height <= 0 || maxPx <= 0) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
  }
  const longest = Math.max(width, height)
  if (longest <= maxPx) {
    return { width: Math.round(width), height: Math.round(height) }
  }
  const ratio = maxPx / longest
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  }
}

export function shouldCompressMainInPlace(
  mime: string,
  width: number,
  height: number,
  lossless: boolean,
): boolean {
  if (lossless) return false
  if (mime === 'image/jpeg' || mime === 'image/webp') return true
  if (mime === 'image/png') return Math.max(width, height) > LIGHT_COMPRESS_MAX_PX
  // GIF 保留动画帧；AVIF 浏览器普遍不支持 Canvas 同格式编码，均保持原文件
  return false
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

interface DecodedSource {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

async function decodeImageSource(file: File): Promise<DecodedSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      }
    } catch {
      // 回退到 <img> 解码（兼容部分旧版 WebView）
    }
  }

  return await new Promise<DecodedSource>((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        release: () => {},
      })
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片解码失败'))
    }
    img.src = url
  })
}

async function renderCanvasBlob(
  source: CanvasImageSource,
  targetW: number,
  targetH: number,
  mime: string,
  quality?: number,
): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = targetW
  canvas.height = targetH
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  try {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(0, 0, targetW, targetH)
    }
    ctx.drawImage(source, 0, 0, targetW, targetH)

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality)
    })
    if (!blob || blob.size <= 0) return null
    // 严格核对输出 MIME，防止旧浏览器静默回退为 PNG 导致格式被篡改
    if (blob.type.toLowerCase() !== mime.toLowerCase()) return null
    return blob
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

export async function prepareImageUpload(
  file: File,
  options: { purpose: ImageUploadPurpose; lossless: boolean },
): Promise<PreparedImageUpload> {
  const mainMime = normalizeImageMime(file)
  const fallback: PreparedImageUpload = {
    mainBlob: file,
    mainMime,
    mainFilename: file.name,
    originalBytes: file.size,
    mainBytes: file.size,
    compressed: false,
    width: null,
    height: null,
    thumbBlob: null,
    displayBlob: null,
    clientProcessed: false,
  }

  let decoded: DecodedSource
  try {
    decoded = await decodeImageSource(file)
  } catch {
    return fallback
  }

  try {
    const { source, width, height } = decoded
    if (width <= 0 || height <= 0) {
      return fallback
    }

    let mainBlob: Blob = file
    let finalWidth = width
    let finalHeight = height
    let compressed = false

    // 1. 非无损模式：按原格式轻度压缩（绝不改格式、绝不负优化）
    if (shouldCompressMainInPlace(mainMime, width, height, options.lossless)) {
      const target = fitDimensions(width, height, LIGHT_COMPRESS_MAX_PX)
      const quality = mainMime === 'image/png' ? undefined : LIGHT_COMPRESS_QUALITY
      const candidate = await renderCanvasBlob(source, target.width, target.height, mainMime, quality)
      if (candidate && candidate.size < file.size) {
        mainBlob = candidate
        finalWidth = target.width
        finalHeight = target.height
        compressed = true
      }
    }

    // 2. 生成小体积 WebP 缩略图（640px q=0.74）
    const thumbSize = fitDimensions(finalWidth, finalHeight, THUMB_MAX_PX)
    let thumbBlob = await renderCanvasBlob(source, thumbSize.width, thumbSize.height, 'image/webp', THUMB_QUALITY)
    if (thumbBlob && thumbBlob.size > THUMB_MAX_BYTES) {
      thumbBlob = null
    }

    // 3. 画廊额外生成灯箱展示图（1600px q=0.78）
    let displayBlob: Blob | null = null
    if (options.purpose === 'gallery') {
      const displaySize = fitDimensions(finalWidth, finalHeight, DISPLAY_MAX_PX)
      displayBlob = await renderCanvasBlob(source, displaySize.width, displaySize.height, 'image/webp', DISPLAY_QUALITY)
      if (displayBlob && displayBlob.size > DISPLAY_MAX_BYTES) {
        displayBlob = null
      }
    }

    const clientProcessed = Boolean(thumbBlob && (options.purpose !== 'gallery' || displayBlob))

    return {
      mainBlob,
      mainMime,
      mainFilename: file.name,
      originalBytes: file.size,
      mainBytes: mainBlob.size,
      compressed,
      width: finalWidth,
      height: finalHeight,
      thumbBlob,
      displayBlob,
      clientProcessed,
    }
  } catch {
    return fallback
  } finally {
    decoded.release()
  }
}
