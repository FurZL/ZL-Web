import assert from 'node:assert/strict'
import test from 'node:test'
import { extractPrivateMediaKey } from '../src/utils/privateMediaCache.ts'

test('extractPrivateMediaKey 剥离短期 ticket 并按用户域隔离私有图片键', () => {
  const id = '11111111-2222-3333-4444-555555555555'
  const urlA = `https://api.furzl.cn/api/v1/profile/media/${id}/thumb?ticket=eyJ1.a.b`
  const urlB = `https://api.furzl.cn/api/v1/profile/media/${id}/thumb?ticket=eyJ2.c.d`
  const orig = `https://api.furzl.cn/api/v1/profile/media/${id}/original?ticket=eyJ3.e.f`

  assert.equal(extractPrivateMediaKey(urlA, 'user-1'), extractPrivateMediaKey(urlB, 'user-1'))
  assert.equal(extractPrivateMediaKey(urlA, 'user-1'), `user-1:${id}:thumb`)
  assert.notEqual(extractPrivateMediaKey(urlA, 'user-1'), extractPrivateMediaKey(urlA, 'user-2'))
  assert.notEqual(extractPrivateMediaKey(urlA, 'user-1'), extractPrivateMediaKey(orig, 'user-1'))

  // 公开 COS 图与非私有路径返回 null
  assert.equal(extractPrivateMediaKey('https://cos.ap-zl.furzl.cn/public/gallery/derived/2026/12/x/thumb_800.webp', 'user-1'), null)
  assert.equal(extractPrivateMediaKey(null, 'user-1'), null)
})
