import type {
  HandoverLink,
  IDBEntry,
  MigrationLog,
  MigrationState,
  ReconcileEvent,
} from './types'

// 现场拍照 / 地质素描的存量数据与迁移凭证统一落在 IndexedDB，
// 与仍保留在 localStorage 的其他模块隔离，保证只有一个最终版本。
export const IDB_NAME = 'field-sampler'
export const IDB_VERSION = 1

export const STORE = {
  entries: 'entries',
  migrationState: 'migration_state',
  migrationLog: 'migration_log',
  reconcile: 'reconcile_events',
  handover: 'handover_links',
} as const

let dbPromise: Promise<IDBDatabase> | null = null

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法进入影像存量交接'))
      return
    }
    const request = indexedDB.open(IDB_NAME, IDB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE.entries)) {
        const store = db.createObjectStore(STORE.entries, { keyPath: '_id', autoIncrement: true })
        // 同一模块内业务编号唯一：重复登记在索引层就会被拒绝。
        store.createIndex('module_key', ['_module', '_key'], { unique: true })
        store.createIndex('module', '_module', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE.migrationState)) {
        db.createObjectStore(STORE.migrationState, { keyPath: 'module' })
      }
      if (!db.objectStoreNames.contains(STORE.migrationLog)) {
        db.createObjectStore(STORE.migrationLog, { keyPath: 'seq', autoIncrement: true })
      }
      if (!db.objectStoreNames.contains(STORE.reconcile)) {
        const store = db.createObjectStore(STORE.reconcile, { keyPath: 'id', autoIncrement: true })
        store.createIndex('module_entry', ['module', 'entryKey'], { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE.handover)) {
        const store = db.createObjectStore(STORE.handover, { keyPath: 'id', autoIncrement: true })
        store.createIndex('photoKey', 'photoKey', { unique: true })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 打开失败'))
    request.onblocked = () => reject(new Error('IndexedDB 升级被旧版本页面阻塞，请关闭其他旧标签后重试'))
  })
  return dbPromise
}

type StoreName = (typeof STORE)[keyof typeof STORE]
type Mode = IDBTransactionMode

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'))
  })
}

/** 在一个事务里执行多个读写；事务失败整体回滚，保证中断不产生半截数据。 */
export async function tx<T>(
  stores: StoreName | StoreName[],
  mode: Mode,
  run: (api: {
    get: (store: StoreName, key: IDBValidKey | IDBKeyRange) => Promise<unknown>
    getAll: (store: StoreName) => Promise<unknown[]>
    put: (store: StoreName, value: Record<string, unknown>) => Promise<IDBValidKey>
    delete: (store: StoreName, key: IDBValidKey | IDBKeyRange) => Promise<void>
    indexGet: (store: StoreName, index: string, key: IDBValidKey | IDBKeyRange) => Promise<unknown>
    indexGetAll: (store: StoreName, index: string, key?: IDBValidKey | IDBKeyRange) => Promise<unknown[]>
    cursor: (
      store: StoreName,
      range: IDBValidKey | IDBKeyRange,
      visit: (value: Record<string, unknown>) => Promise<void> | void,
    ) => Promise<void>
  }) => Promise<T>,
): Promise<T> {
  const db = await openDatabase()
  const names = Array.isArray(stores) ? stores : [stores]
  const transaction = db.transaction(names, mode)
  const api = {
    get: (store: StoreName, key: IDBValidKey | IDBKeyRange) =>
      requestToPromise(transaction.objectStore(store).get(key)),
    getAll: (store: StoreName) => requestToPromise(transaction.objectStore(store).getAll()),
    put: (store: StoreName, value: Record<string, unknown>) =>
      requestToPromise(transaction.objectStore(store).put(value)),
    delete: (store: StoreName, key: IDBValidKey | IDBKeyRange) =>
      requestToPromise(transaction.objectStore(store).delete(key)),
    indexGet: (store: StoreName, index: string, key: IDBValidKey | IDBKeyRange) =>
      requestToPromise(transaction.objectStore(store).index(index).get(key)),
    indexGetAll: (store: StoreName, index: string, key?: IDBValidKey | IDBKeyRange) =>
      requestToPromise(
        key === undefined
          ? transaction.objectStore(store).index(index).getAll()
          : transaction.objectStore(store).index(index).getAll(key),
      ),
    cursor: async (
      store: StoreName,
      range: IDBValidKey | IDBKeyRange,
      visit: (value: Record<string, unknown>) => Promise<void> | void,
    ) => {
      await new Promise<void>((resolve, reject) => {
        const req = transaction.objectStore(store).openCursor(range)
        req.onsuccess = () => {
          const cursor = req.result
          if (!cursor) {
            resolve()
            return
          }
          Promise.resolve(visit(cursor.value as Record<string, unknown>)).then(
            () => cursor.continue(),
            reject,
          )
        }
        req.onerror = () => reject(req.error ?? new Error('IndexedDB 游标读取失败'))
      })
    },
  }
  const result = await run(api)
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB 事务失败'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB 事务被中止'))
  })
  return result
}

export async function dbGetAll(store: StoreName): Promise<unknown[]> {
  return tx(store, 'readonly', (api) => api.getAll(store))
}

export async function dbPut(store: StoreName, value: Record<string, unknown>): Promise<IDBValidKey> {
  return tx(store, 'readwrite', (api) => api.put(store, value))
}

export async function dbClear(store: StoreName): Promise<void> {
  await tx(store, 'readwrite', async (api) => {
    const rows = (await api.getAll(store)) as { _id?: number; id?: number }[]
    await Promise.all(
      rows.map((row) => api.delete(store, (row._id ?? row.id) as IDBValidKey)),
    )
  })
}

export async function getEntryByKey(module: string, key: string): Promise<IDBEntry | null> {
  const found = await tx(STORE.entries, 'readonly', (api) =>
    api.indexGet(STORE.entries, 'module_key', [module, key]),
  )
  return (found as IDBEntry | undefined) ?? null
}

export async function listEntriesByModule(module: string): Promise<IDBEntry[]> {
  const rows = await tx(STORE.entries, 'readonly', (api) =>
    api.indexGetAll(STORE.entries, 'module', module),
  )
  return rows as IDBEntry[]
}

/** 测试 / 重开场景：关掉连接后下次访问会重新打开同一套 IndexedDB 数据。 */
export async function closeIdb(): Promise<void> {
  if (!dbPromise) return
  const db = await dbPromise
  db.close()
  dbPromise = null
}

export async function deleteIdb(): Promise<void> {
  await closeIdb()
  if (typeof indexedDB === 'undefined') return
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(IDB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 删除失败'))
    request.onblocked = () => reject(new Error('IndexedDB 删除被阻塞'))
  })
}

export type { HandoverLink, IDBEntry, MigrationLog, MigrationState, ReconcileEvent }
