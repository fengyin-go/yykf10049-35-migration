import {
  STORE,
  closeIdb,
  deleteIdb,
  getEntryByKey,
  listEntriesByModule,
  tx,
} from './idb'
import type {
  EntryRow,
  IDBEntry,
  MigrationLog,
  MigrationState,
  ReconcileEvent,
} from './types'

// 旧标签仍在写的 localStorage 原库键名（local-store 也从这里引用，避免循环依赖）。
export const STORAGE_KEY = 'field-sampler:entries'

// 只有这两个模块从 localStorage（field-sampler:entries）迁到 IndexedDB。
export const MIGRATED_MODULES = ['photo', 'geo_desc'] as const
export type MigratedModule = (typeof MIGRATED_MODULES)[number]

const LEGACY_NUMBER_FIELD: Record<string, string> = {
  photo: '照片编号',
  geo_desc: '素描编号',
}

const META_FIELDS = ['_id', '_key', '_module', '_source', '_sourceVersion', '_legacyHash', '_updatedAt']

const moduleLocks = new Map<string, Promise<unknown>>()
const listeners = new Set<() => void>()
let storageListenerBound = false
let bootPromise: Promise<void> | null = null

function nowTs(): number {
  return Date.now()
}

/** 旧编号优先；没有业务编号时退回内部 id，保证 key 稳定可恢复。 */
export function entryKeyOf(module: string, row: Pick<EntryRow, 'id'> & Record<string, unknown>): string {
  const no = row[LEGACY_NUMBER_FIELD[module] ?? '']
  return no === undefined || no === null || String(no) === '' ? `id:${row.id}` : String(no)
}

/** 按 key 排序的规范化 JSON 哈希：只看业务内容，不看迁移元数据。 */
export function stableHash(value: unknown): string {
  const canonical = normalize(value)
  let hash = 0x811c9dc5
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function normalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(normalize).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${normalize(obj[key])}`)
    .join(',')}}`
}

function stripMeta(row: IDBEntry): EntryRow {
  const out: Record<string, unknown> = { ...row }
  for (const field of META_FIELDS) delete out[field]
  return out as EntryRow
}

/** 读旧标签仍在使用的 localStorage 原库；解析失败按空库处理，绝不抛断迁移。 */
export function readLegacy(module: string): EntryRow[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return Array.isArray(parsed[module]) ? parsed[module] : []
  } catch {
    return []
  }
}

async function getState(module: string): Promise<MigrationState | null> {
  const found = await tx(STORE.migrationState, 'readonly', (api) =>
    api.get(STORE.migrationState, module),
  )
  return (found as MigrationState | undefined) ?? null
}

async function writeLog(module: string, event: string, detail: string, entryKey: string | null = null): Promise<void> {
  const log: MigrationLog = { module, entryKey, event, detail, at: nowTs() }
  await tx(STORE.migrationLog, 'readwrite', (api) => api.put(STORE.migrationLog, log))
}

export async function getMigrationStates(): Promise<MigrationState[]> {
  const rows = (await tx(STORE.migrationState, 'readonly', (api) =>
    api.getAll(STORE.migrationState),
  )) as MigrationState[]
  return MIGRATED_MODULES.map((module) => rows.find((row) => row.module === module)).filter(
    (row): row is MigrationState => Boolean(row),
  )
}

export async function getMigrationLogs(limit = 100): Promise<MigrationLog[]> {
  const rows = (await tx(STORE.migrationLog, 'readonly', (api) =>
    api.getAll(STORE.migrationLog),
  )) as MigrationLog[]
  return rows.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).slice(-limit)
}

function withLock<T>(module: string, task: () => Promise<T>): Promise<T> {
  const previous = moduleLocks.get(module) ?? Promise.resolve()
  const next = previous.then(task, task)
  moduleLocks.set(
    module,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

/**
 * 按条目推进迁移，每条记录一个事务（记录 + 断点 + 日志同生共死）。
 * maxRows 用于模拟「迁移到照片结束立即关闭页面」的中断验收。
 */
export function migrateModuleStep(module: MigratedModule, maxRows = Number.MAX_SAFE_INTEGER): Promise<MigrationState> {
  return withLock(module, async () => {
    const legacy = readLegacy(module)
    let state = await getState(module)
    if (!state) {
      state = {
        module,
        stage: 'idle',
        nextCursor: 0,
        total: legacy.length,
        migratedKeys: [],
        updatedAt: nowTs(),
        finishedAt: null,
      }
    } else if (state.stage === 'completed') {
      return state
    }
    state = { ...state, total: legacy.length, stage: 'running' }

    let processed = 0
    while (state.nextCursor < legacy.length && processed < maxRows) {
      const row = legacy[state.nextCursor]
      const key = entryKeyOf(module, row)
      const hash = stableHash(row)
      const entry: IDBEntry = {
        ...row,
        _key: key,
        _module: module,
        _source: 'legacy-migration',
        _sourceVersion: 1,
        _legacyHash: hash,
        _updatedAt: nowTs(),
      }
      const cursorBefore = state.nextCursor
      const stateBefore = state
      // 记录、断点、日志放进同一个事务：中途断电不会出现「登记了但断点没记」。
      await tx(
        [STORE.entries, STORE.migrationState, STORE.migrationLog],
        'readwrite',
        async (api) => {
          const existing = await api.indexGet(STORE.entries, 'module_key', [module, key])
          if (!existing) {
            await api.put(STORE.entries, entry)
            await api.put(STORE.migrationLog, {
              module,
              entryKey: key,
              event: 'migrated',
              detail: `旧编号 ${key} 迁入 IndexedDB，状态保持「${row.status}」`,
              at: nowTs(),
            })
          } else {
            await api.put(STORE.migrationLog, {
              module,
              entryKey: key,
              event: 'skipped-duplicate',
              detail: `旧编号 ${key} 已在库，跳过重复登记`,
              at: nowTs(),
            })
          }
          const next: MigrationState = {
            ...stateBefore,
            nextCursor: cursorBefore + 1,
            migratedKeys: Array.from(
              new Set([...stateBefore.migratedKeys, key]),
            ),
            updatedAt: nowTs(),
          }
          await api.put(STORE.migrationState, next)
          state = next
        },
      )
      processed += 1
    }

    if (state.nextCursor >= legacy.length) {
      const completed: MigrationState = {
        ...state,
        stage: 'completed',
        finishedAt: nowTs(),
        updatedAt: nowTs(),
      }
      state = completed
      await tx(STORE.migrationState, 'readwrite', (api) =>
        api.put(STORE.migrationState, completed),
      )
      await writeLog(module, 'completed', `模块迁移完成，共 ${completed.migratedKeys.length} 条旧编号`)
      await scanReconcile(module)
    }
    return state
  })
}

/** 全量核对：旧标签的迟到写入逐条留痕，不覆盖、不静默。 */
export async function scanReconcile(module: MigratedModule): Promise<ReconcileEvent[]> {
  const legacy = readLegacy(module)
  const idbRows = await listEntriesByModule(module)
  const byKey = new Map(idbRows.map((row) => [row._key, row]))
  const allEvents = (await tx(STORE.reconcile, 'readonly', (api) =>
    api.indexGetAll(STORE.reconcile, 'module_entry'),
  )) as ReconcileEvent[]
  const moduleEvents = allEvents.filter((event) => event.module === module)
  const pendingByKey = new Map(
    moduleEvents
      .filter((event) => event.status === 'pending')
      .map((event) => [event.entryKey, event]),
  )
  // 每个旧编号只看最新一笔核对事件：同哈希的旧写入已留过痕就不再重复开单。
  const latestByKey = new Map<string, ReconcileEvent>()
  for (const event of moduleEvents) {
    const prev = latestByKey.get(event.entryKey)
    if (!prev || (event.id ?? 0) > (prev.id ?? 0)) {
      latestByKey.set(event.entryKey, event)
    }
  }

  for (const row of legacy) {
    const key = entryKeyOf(module, row)
    const hash = stableHash(row)
    const current = byKey.get(key) ?? null
    const pending = pendingByKey.get(key)
    const latest = latestByKey.get(key)
    if (latest && latest.legacyHash === hash) {
      // 这笔旧写入（按内容哈希）已经留痕或裁定过，不重复登记凭证。
      continue
    }

    if (!current) {
      const payload: ReconcileEvent = {
        module,
        entryKey: key,
        type: 'legacy-missing',
        status: 'pending',
        legacySnapshot: row,
        legacyHash: hash,
        currentSnapshot: null,
        detectedAt: nowTs(),
        resolvedAt: null,
        decisionNote: pending?.decisionNote ?? '旧标签写入在 IndexedDB 中尚无对应记录，等待人工决定是否补登',
        ...(pending?.id !== undefined ? { id: pending.id } : {}),
      }
      await tx(STORE.reconcile, 'readwrite', (api) => api.put(STORE.reconcile, payload))
      continue
    }

    if (stableHash(stripMeta(current)) !== hash) {
      const payload: ReconcileEvent = {
        module,
        entryKey: key,
        type: 'legacy-conflict',
        status: 'pending',
        legacySnapshot: row,
        legacyHash: hash,
        currentSnapshot: stripMeta(current),
        detectedAt: nowTs(),
        resolvedAt: null,
        decisionNote:
          pending?.decisionNote ?? '旧标签对已迁移记录有迟到修改，新旧两版均已留存，需人工裁定以哪版为准',
        ...(pending?.id !== undefined ? { id: pending.id } : {}),
      }
      await tx(STORE.reconcile, 'readwrite', (api) => api.put(STORE.reconcile, payload))
    }
  }
  return listReconcileEvents(module)
}

export async function scanReconcileAll(): Promise<ReconcileEvent[]> {
  const out: ReconcileEvent[] = []
  for (const module of MIGRATED_MODULES) {
    out.push(...(await scanReconcile(module)))
  }
  return out
}

export async function listReconcileEvents(module?: string): Promise<ReconcileEvent[]> {
  const rows = (await tx(STORE.reconcile, 'readonly', (api) =>
    api.getAll(STORE.reconcile),
  )) as ReconcileEvent[]
  const filtered = module ? rows.filter((row) => row.module === module) : rows
  return filtered.sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
}

export async function pendingReconcileCount(module?: string): Promise<number> {
  const events = await listReconcileEvents(module)
  return events.filter((event) => event.status === 'pending').length
}

export type ReconcileDecision = 'import' | 'take-legacy' | 'keep-current'

/** 人工裁定：补登 / 采用旧版 / 保留现行版，决定与证据都写回核对清单。 */
export async function resolveReconcile(eventId: number, decision: ReconcileDecision): Promise<ReconcileEvent> {
  return withLock(`reconcile:${eventId}`, async () => {
    const event = (await tx(STORE.reconcile, 'readonly', (api) =>
      api.get(STORE.reconcile, eventId),
    )) as ReconcileEvent | undefined
    if (!event) throw new Error(`没有找到编号为 ${eventId} 的核对事件`)
    if (event.status !== 'pending') throw new Error('该核对事件已裁定，不能重复处理')

    let note = ''
    await tx([STORE.reconcile, STORE.entries, STORE.migrationLog], 'readwrite', async (api) => {
      if (decision === 'import') {
        const row = event.legacySnapshot
        const key = event.entryKey
        const existing = await api.indexGet(STORE.entries, 'module_key', [event.module, key])
        if (existing) throw new Error(`旧编号 ${key} 已存在，不能补登，请改用版本裁定`)
        const entry: IDBEntry = {
          ...row,
          _key: key,
          _module: event.module,
          _source: 'reconcile-import',
          _sourceVersion: 1,
          _legacyHash: event.legacyHash,
          _updatedAt: nowTs(),
        }
        await api.put(STORE.entries, entry)
        note = `已按旧标签版本补登旧编号 ${key}`
        await api.put(STORE.migrationLog, {
          module: event.module,
          entryKey: key,
          event: 'reconcile-import',
          detail: note,
          at: nowTs(),
        })
      } else if (decision === 'take-legacy') {
        const current = (await api.indexGet(STORE.entries, 'module_key', [
          event.module,
          event.entryKey,
        ])) as IDBEntry | undefined
        if (!current) throw new Error(`现行库中找不到旧编号 ${event.entryKey}，请改用补登`)
        const merged: IDBEntry = {
          ...event.legacySnapshot,
          _id: current._id,
          _key: current._key,
          _module: current._module,
          _source: 'reconcile-take-legacy',
          _sourceVersion: current._sourceVersion + 1,
          _legacyHash: event.legacyHash,
          _updatedAt: nowTs(),
        }
        await api.put(STORE.entries, merged)
        note = `旧编号 ${event.entryKey} 已采用旧标签版本，版本号升至 ${merged._sourceVersion}`
        await api.put(STORE.migrationLog, {
          module: event.module,
          entryKey: event.entryKey,
          event: 'reconcile-take-legacy',
          detail: note,
          at: nowTs(),
        })
      } else {
        note = `旧编号 ${event.entryKey} 保留 IndexedDB 现行版本，旧标签写入留存为凭证未生效`
        await api.put(STORE.migrationLog, {
          module: event.module,
          entryKey: event.entryKey,
          event: 'reconcile-keep-current',
          detail: note,
          at: nowTs(),
        })
      }
      const resolved: ReconcileEvent = {
        ...event,
        status: decision === 'import' ? 'imported' : decision === 'take-legacy' ? 'taken-legacy' : 'kept-current',
        resolvedAt: nowTs(),
        decisionNote: note,
      }
      await api.put(STORE.reconcile, resolved)
    })
    notifyListeners()
    const refreshed = (await tx(STORE.reconcile, 'readonly', (api) =>
      api.get(STORE.reconcile, eventId),
    )) as ReconcileEvent
    return refreshed
  })
}

export function subscribeStorageChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 单个页面回调失败不影响其他页面
    }
  }
}

function bindStorageListener(): void {
  if (storageListenerBound || typeof window === 'undefined' || !window.addEventListener) return
  storageListenerBound = true
  // 同一浏览器里旧标签仍写 localStorage：storage 事件触发再核对，而不是让旧写入悄悄消失。
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    void scanReconcileAll()
      .then(notifyListeners)
      .catch(() => undefined)
  })
}

/** 应用启动入口：打开 IndexedDB、按断点迁完两个模块、再核对旧标签迟到写入。 */
export function bootstrapStorage(): Promise<void> {
  if (!bootPromise) {
    bootPromise = (async () => {
      bindStorageListener()
      for (const module of MIGRATED_MODULES) {
        await migrateModuleStep(module)
      }
      await scanReconcileAll()
    })()
  }
  return bootPromise
}

export async function resetStorageForTests(): Promise<void> {
  await deleteIdb()
  moduleLocks.clear()
  bootPromise = null
}

export async function reopenStorageForTests(): Promise<void> {
  await closeIdb()
  bootPromise = null
}

export async function snapshotEntry(module: string, key: string): Promise<IDBEntry | null> {
  return getEntryByKey(module, key)
}
