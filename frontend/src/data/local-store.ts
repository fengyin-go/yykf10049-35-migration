import { STORE, getEntryByKey, listEntriesByModule, tx } from './idb'
import { MIGRATED_MODULES, STORAGE_KEY, bootstrapStorage, entryKeyOf } from './migration'
import { SEED_ROWS } from './seed'
import type { EntryRow, IDBEntry } from './types'

// 本地持久化：
// - 现场拍照(photo)、地质素描(geo_desc) 已迁到 IndexedDB，是唯一现行版本；
// - 其余模块仍保存在 localStorage 的 field-sampler:entries 里。
// 旧 localStorage 原库在切换期保留不删，作为旧标签迟到写入的核对来源。

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function isMigratedModule(key: string): boolean {
  return (MIGRATED_MODULES as readonly string[]).includes(key)
}

function readLegacyStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

function stripMeta(row: IDBEntry): EntryRow {
  const { _id, _key, _module, _source, _sourceVersion, _legacyHash, _updatedAt, ...business } = row
  void _id
  void _key
  void _module
  void _source
  void _sourceVersion
  void _legacyHash
  void _updatedAt
  return business as EntryRow
}

// ---------- localStorage（非迁移模块） ----------

let cache: Record<string, EntryRow[]> | null = null

function legacyRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readLegacyStorage()
  }
  return cache
}

function saveLegacyRows(key: string, rows: EntryRow[]): void {
  const next = { ...legacyRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

// ---------- IndexedDB（迁移模块） ----------

async function readIdbRows(key: string): Promise<EntryRow[]> {
  const rows = await listEntriesByModule(key)
  return rows
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((row) => stripMeta(row))
}

async function writeIdbRows(key: string, rows: EntryRow[]): Promise<void> {
  // 整模块一次事务：全量比对旧集合，删差集 + upsert，保证「P6 只出现一次」。
  await tx(STORE.entries, 'readwrite', async (api) => {
    const existing = (await api.indexGetAll(STORE.entries, 'module', key)) as IDBEntry[]
    const incomingKeys = new Set(rows.map((row) => entryKeyOf(key, row)))
    for (const old of existing) {
      if (!incomingKeys.has(old._key)) {
        await api.delete(STORE.entries, old._id as IDBValidKey)
      }
    }
    for (const row of rows) {
      const recordKey = entryKeyOf(key, row)
      const old = existing.find((item) => item._key === recordKey)
      const record: IDBEntry = {
        ...row,
        _key: recordKey,
        _module: key,
        _source: old?._source === 'legacy-migration' ? 'legacy-migration' : old?._source ?? 'local-edit',
        _sourceVersion: old ? old._sourceVersion + 1 : 1,
        // 始终保留迁入时的旧库哈希：本地改完后哈希对不上，scanReconcile 才能把旧标签迟到写入留成冲突凭证。
        _legacyHash: old?._legacyHash ?? null,
        _updatedAt: Date.now(),
      }
      if (old?._id !== undefined) record._id = old._id
      await api.put(STORE.entries, record)
    }
  })
}

// ---------- 统一门面（全部异步，localStorage 模块也包一层 Promise） ----------

export function bootstrap(): Promise<void> {
  return bootstrapStorage()
}

export async function allRows(): Promise<Record<string, EntryRow[]>> {
  const base = legacyRows()
  const out: Record<string, EntryRow[]> = {}
  for (const key of Object.keys(base)) {
    out[key] = isMigratedModule(key) ? await readIdbRows(key) : base[key]
  }
  for (const key of MIGRATED_MODULES) {
    if (!(key in out)) out[key] = await readIdbRows(key)
  }
  return out
}

export async function listRows(key: string): Promise<EntryRow[]> {
  if (isMigratedModule(key)) return readIdbRows(key)
  return legacyRows()[key] ?? []
}

export async function saveRows(key: string, rows: EntryRow[]): Promise<void> {
  if (isMigratedModule(key)) {
    await writeIdbRows(key, rows)
    return
  }
  saveLegacyRows(key, rows)
}

export async function resetRows(key: string): Promise<EntryRow[]> {
  const rows = clone(SEED_ROWS[key] ?? [])
  if (isMigratedModule(key)) {
    const existing = await listEntriesByModule(key)
    await tx(STORE.entries, 'readwrite', async (api) => {
      for (const old of existing) {
        await api.delete(STORE.entries, old._id as IDBValidKey)
      }
      for (const row of rows) {
        const recordKey = entryKeyOf(key, row)
        await api.put(STORE.entries, {
          ...row,
          _key: recordKey,
          _module: key,
          _source: 'local-edit',
          _sourceVersion: 1,
          _legacyHash: null,
          _updatedAt: Date.now(),
        })
      }
    })
    return rows
  }
  saveLegacyRows(key, rows)
  return rows
}

export async function findMigratedRow(key: string, recordKey: string): Promise<IDBEntry | null> {
  if (!isMigratedModule(key)) return null
  return getEntryByKey(key, recordKey)
}

export function storageKey(): string {
  return STORAGE_KEY
}

/** 仅供 Node 验证套件使用：清掉 localStorage 内存缓存，模拟重开页面。 */
export function __resetLegacyCacheForTests(): void {
  cache = null
}
