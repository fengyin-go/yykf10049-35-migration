/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean | null | undefined
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** IndexedDB 里的模块记录：在业务字段外带迁移与版本溯源字段。 */
export type IDBEntry = EntryRow & {
  _id?: number
  _key: string
  _module: string
  _source: 'legacy-migration' | 'reconcile-import' | 'reconcile-take-legacy' | 'local-edit'
  _sourceVersion: number
  _legacyHash: string | null
  _updatedAt: number
}

export type MigrationStage = 'idle' | 'running' | 'completed'

/** 每个模块一份的迁移断点：按条目幂等推进，中断后从断点继续核对。 */
export type MigrationState = {
  module: string
  stage: MigrationStage
  nextCursor: number
  total: number
  migratedKeys: string[]
  updatedAt: number
  finishedAt: number | null
}

export type MigrationLog = {
  seq?: number
  module: string
  entryKey: string | null
  event: string
  detail: string
  at: number
}

export type ReconcileEventType = 'legacy-missing' | 'legacy-conflict'
export type ReconcileStatus = 'pending' | 'taken-legacy' | 'kept-current' | 'imported'

/** 旧标签迟到写入的核对凭证：新旧两版都留痕，不能悄悄消失。 */
export type ReconcileEvent = {
  id?: number
  module: string
  entryKey: string
  type: ReconcileEventType
  status: ReconcileStatus
  legacySnapshot: EntryRow
  legacyHash: string
  currentSnapshot: EntryRow | null
  detectedAt: number
  resolvedAt: number | null
  decisionNote: string
}

/** 影像存量交接：照片与地质素描确认之间的交接链路。 */
export type HandoverLink = {
  id?: number
  photoKey: string
  sketchKey: string | null
  sketchNo: string | null
  confirmedAt: number | null
  result: string | null
}
