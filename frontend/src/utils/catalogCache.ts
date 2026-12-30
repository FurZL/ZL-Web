/**
 * 选课大目录（数 MB 课程表）IndexedDB 持久化缓存：
 * - 避开 localStorage 5MB 配额与主线程 JSON 阻塞；
 * - 按 (ownerId, term) 隔离存储，并绑定服务端权威 ETag（W/"cat-{term}-r{rev}-{hash}"）；
 * - 每次加载仅发轻量 If-None-Match 条件请求：命中 304 Not Modified 时 0 字节秒开，
 *   目录变动时立即返回 200 新版并覆盖缓存；
 * - 登出或清理缓存时全量清空，严格保持跨账号隔离。
 */
import type { CourseOption, SelectionNotice } from '@/api/preselection'

const DB_NAME = 'furzl_catalog_cache_v1'
const DB_VERSION = 1
const STORE_NAME = 'catalogs'
const MAX_STORED_TERMS = 6

export interface CachedCatalogEntry {
  key: string
  ownerId: string
  term: string
  etag: string
  savedAt: number
  notice: SelectionNotice
  courses: CourseOption[]
}

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function openDB(): Promise<IDBDatabase | null> {
  if (!hasIndexedDB()) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function readCachedCatalog(ownerId: string, term: string): Promise<CachedCatalogEntry | null> {
  if (!ownerId || !term) return null
  const db = await openDB()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(`${ownerId}:${term}`)
      req.onsuccess = () => {
        const row = req.result as CachedCatalogEntry | undefined
        if (row && row.ownerId === ownerId && row.term === term && row.etag && Array.isArray(row.courses)) {
          resolve(row)
        } else {
          resolve(null)
        }
      }
      req.onerror = () => resolve(null)
      tx.oncomplete = () => db.close()
      tx.onerror = () => db.close()
    } catch {
      db.close()
      resolve(null)
    }
  })
}

export async function writeCachedCatalog(
  ownerId: string,
  term: string,
  etag: string,
  notice: SelectionNotice,
  courses: CourseOption[],
): Promise<void> {
  if (!ownerId || !term || !etag) return
  const db = await openDB()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const entry: CachedCatalogEntry = {
        key: `${ownerId}:${term}`,
        ownerId,
        term,
        etag,
        savedAt: Date.now(),
        notice,
        courses,
      }
      store.put(entry)

      // 保持缓存条目有界（最多保留最近 6 个学期目录）
      const allReq = store.getAll()
      allReq.onsuccess = () => {
        const all = (allReq.result as CachedCatalogEntry[] | undefined) || []
        if (all.length > MAX_STORED_TERMS) {
          all.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0))
          for (const old of all.slice(0, all.length - MAX_STORED_TERMS)) {
            if (old.key !== entry.key) {
              store.delete(old.key)
            }
          }
        }
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

export async function clearCachedCatalogs(): Promise<void> {
  const db = await openDB()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).clear()
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

export async function estimateCatalogCacheBytes(): Promise<number> {
  const db = await openDB()
  if (!db) return 0
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onsuccess = () => {
        const rows = (req.result as CachedCatalogEntry[] | undefined) || []
        let total = 0
        for (const r of rows) {
          try {
            total += JSON.stringify(r).length
          } catch {
            // ignore
          }
        }
        resolve(total)
      }
      req.onerror = () => resolve(0)
      tx.oncomplete = () => db.close()
      tx.onerror = () => db.close()
    } catch {
      db.close()
      resolve(0)
    }
  })
}
