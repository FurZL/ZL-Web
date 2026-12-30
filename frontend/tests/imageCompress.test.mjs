import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LIGHT_COMPRESS_MAX_PX,
  fitDimensions,
  formatFileSize,
  normalizeImageMime,
  shouldCompressMainInPlace,
} from '../src/utils/imageCompress.ts'

test('normalizeImageMime 保持原始格式并在缺少 MIME 时按扩展名识别', () => {
  assert.equal(normalizeImageMime({ type: 'image/jpg', name: 'a.jpg' }), 'image/jpeg')
  assert.equal(normalizeImageMime({ type: 'IMAGE/PNG', name: 'a.png' }), 'image/png')
  assert.equal(normalizeImageMime({ type: '', name: 'photo.WEBP' }), 'image/webp')
  assert.equal(normalizeImageMime({ type: '', name: 'anim.gif' }), 'image/gif')
  assert.equal(normalizeImageMime({ type: '', name: 'hdr.avif' }), 'image/avif')
})

test('fitDimensions 按比例缩放长边且不放大原图', () => {
  assert.deepEqual(fitDimensions(5712, 4284, 640), { width: 640, height: 480 })
  assert.deepEqual(fitDimensions(1200, 2400, 1600), { width: 800, height: 1600 })
  assert.deepEqual(fitDimensions(500, 400, 640), { width: 500, height: 400 })
})

test('shouldCompressMainInPlace 遵守无损开关与不改变格式约束', () => {
  // 无损开关打开时一律不压缩主图
  assert.equal(shouldCompressMainInPlace('image/jpeg', 6000, 4000, true), false)
  assert.equal(shouldCompressMainInPlace('image/png', 6000, 4000, true), false)

  // 非无损：JPEG/WebP 始终可按原格式轻度压缩；PNG 仅超分辨率时缩边；GIF/AVIF 保持原文件
  assert.equal(shouldCompressMainInPlace('image/jpeg', 1920, 1080, false), true)
  assert.equal(shouldCompressMainInPlace('image/webp', 1920, 1080, false), true)
  assert.equal(shouldCompressMainInPlace('image/png', 1920, 1080, false), false)
  assert.equal(shouldCompressMainInPlace('image/png', LIGHT_COMPRESS_MAX_PX + 100, 2000, false), true)
  assert.equal(shouldCompressMainInPlace('image/gif', 4000, 4000, false), false)
  assert.equal(shouldCompressMainInPlace('image/avif', 4000, 4000, false), false)
})

test('formatFileSize 格式化字节、KB 与 MB', () => {
  assert.equal(formatFileSize(512), '512 B')
  assert.equal(formatFileSize(57_241), '55.9 KB')
  assert.equal(formatFileSize(3 * 1024 * 1024), '3.00 MB')
})
