import { check, checkEqual, emitStorageEvent, rawLegacy, report, writeLegacy } from './harness'

import { bootstrap, listRows, saveRows, __resetLegacyCacheForTests } from '../src/data/local-store'
import {
  getMigrationStates,
  listReconcileEvents,
  migrateModuleStep,
  reopenStorageForTests,
  resetStorageForTests,
  resolveReconcile,
  scanReconcileAll,
  stableHash,
} from '../src/data/migration'
import { STORE, tx } from '../src/data/idb'
import { confirmSketchForPhoto, findByLegacyNo, listHandover } from '../src/domain/handover'
import { runAction } from '../src/api/local-service'
import type { EntryRow } from '../src/data/types'

// ---------- 造数：P1..P7 照片、G1..G7 地质素描，P6/G6 已确认 ----------

function photo(id: number, no: string, status: string, pending = status !== '已确认', abnormal = false): EntryRow {
  return {
    id,
    status,
    pending,
    abnormal,
    照片编号: no,
    拍摄时间: `2026-09-${String(id).padStart(2, '0')}`,
    拍摄对象: `拍摄对象${id}`,
    拍摄方位: '东',
    负责人: '采样员甲',
    附注: '',
  }
}

function sketch(id: number, no: string, status: string, pending = status !== '已确认', abnormal = false): EntryRow {
  return {
    id,
    status,
    pending,
    abnormal,
    素描编号: no,
    素描对象: `素描对象${id}`,
    岩石类型: '花岗岩',
    构造特征: '节理',
    负责人: '采样员甲',
    附注: '',
  }
}

function photoSet(ids: number[], confirmed: number[] = [6]): EntryRow[] {
  return ids.map((id) =>
    photo(id, `PHOT-000${id}`, confirmed.includes(id) ? '已确认' : id === 1 ? '草稿' : '待确认'),
  )
}

function sketchSet(ids: number[], confirmed: number[] = [6]): EntryRow[] {
  return ids.map((id) =>
    sketch(id, `GEO_-000${id}`, confirmed.includes(id) ? '已确认' : id === 1 ? '草稿' : '待确认'),
  )
}

function seedLegacy(photos: EntryRow[], sketches: EntryRow[]): void {
  const current = (rawLegacy() ?? {}) as Record<string, EntryRow[]>
  writeLegacy({ ...current, photo: photos, geo_desc: sketches })
}

async function idbPhotoKeys(): Promise<string[]> {
  const rows = (await tx(STORE.entries, 'readonly', (api) =>
    api.indexGetAll(STORE.entries, 'module', 'photo'),
  )) as { _key: string }[]
  return rows.map((row) => row._key).sort()
}

async function idbSketchKeys(): Promise<string[]> {
  const rows = (await tx(STORE.entries, 'readonly', (api) =>
    api.indexGetAll(STORE.entries, 'module', 'geo_desc'),
  )) as { _key: string }[]
  return rows.map((row) => row._key).sort()
}

async function reopen(): Promise<void> {
  // 模拟「关掉页面再重开」：断开 IndexedDB 连接、清 localStorage 内存缓存、重新走启动引导。
  await reopenStorageForTests()
  __resetLegacyCacheForTests()
  await bootstrap()
}

// ---------- 场景一：P6、G6 全量导入，重开后两页内容与状态一致 ----------

async function scenarioFullMigrationAndReopen(): Promise<void> {
  console.log('\n场景一：已确认 P6/G6 全量导入，重开后现场拍照与地质素描一致')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  seedLegacy(photoSet([1, 2, 3, 4, 5, 6]), sketchSet([1, 2, 3, 4, 5, 6]))

  await bootstrap()

  const states = await getMigrationStates()
  checkEqual(
    '两个模块迁移断点均为完成态',
    states.map((state) => [state.module, state.stage, state.nextCursor, state.total]),
    [
      ['photo', 'completed', 6, 6],
      ['geo_desc', 'completed', 6, 6],
    ],
  )

  const photos = await listRows('photo')
  const p6 = photos.find((row) => row['照片编号'] === 'PHOT-0006')
  check('照片共 6 条且 P6 存在', photos.length === 6 && Boolean(p6))
  checkEqual('P6 确认状态与字段保持', [p6?.status, p6?.pending, p6?.拍摄对象], ['已确认', false, '拍摄对象6'])

  const sketches = await listRows('geo_desc')
  const g6 = sketches.find((row) => row['素描编号'] === 'GEO_-0006')
  checkEqual('G6 确认状态保持', [g6?.status, g6?.pending], ['已确认', false])

  // 重开两个页面：同一个 IndexedDB，只有一个最终版本
  await reopen()
  const photosAgain = await listRows('photo')
  const sketchesAgain = await listRows('geo_desc')
  checkEqual('重开后照片清单完全一致', photosAgain, photos)
  checkEqual('重开后素描清单完全一致', sketchesAgain, sketches)
  checkEqual('重开后 P6 仍只出现一次', photosAgain.filter((row) => row['照片编号'] === 'PHOT-0006').length, 1)

  // 非迁移模块仍读 localStorage，不受影响
  const locations = await listRows('location')
  check('非迁移模块仍可从 localStorage 读取种子数据', locations.length === 3)
}

// ---------- 场景二：照片迁完即关页面，重开 P6 只一次、G6 仍可读，再续迁不重复 ----------

async function scenarioInterruptedAtPhotoBoundary(): Promise<void> {
  console.log('\n场景二：迁移到照片结束立即关闭页面，重开断点恢复、无重复登记')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  seedLegacy(photoSet([1, 2, 3, 4, 5, 6]), sketchSet([1, 2, 3, 4, 5, 6]))

  // 只迁照片、且每次一条，模拟逐步迁移
  for (let i = 0; i < 6; i += 1) {
    await migrateModuleStep('photo', 1)
  }
  // 「立即关闭页面」：此时地质素描一条都没迁，断点记录尚未生成
  const beforeClose = await getMigrationStates()
  checkEqual(
    '关闭前照片完成、素描尚无断点（未开始）',
    beforeClose.map((state) => [state.module, state.stage, state.nextCursor]),
    [['photo', 'completed', 6]],
  )

  await reopen()
  const photos = await listRows('photo')
  checkEqual('重开后 P6 只出现一次', photos.filter((row) => row['照片编号'] === 'PHOT-0006').length, 1)
  checkEqual('重开后照片仍是 6 条', photos.length, 6)

  const sketches = await listRows('geo_desc')
  const g6 = sketches.find((row) => row['素描编号'] === 'GEO_-0006')
  check('重开后 G6 可读且保持已确认', sketches.length === 6 && g6?.status === '已确认')

  // 幂等：再触发一次照片迁移不会重复登记
  await migrateModuleStep('photo', 1)
  checkEqual('已迁照片不会重复登记', await idbPhotoKeys(), photoSet([1, 2, 3, 4, 5, 6]).map((row) => row['照片编号']).sort())

  const states = await getMigrationStates()
  checkEqual(
    '断点全部到完成态',
    states.map((state) => [state.module, state.stage, state.nextCursor]),
    [
      ['photo', 'completed', 6],
      ['geo_desc', 'completed', 6],
    ],
  )
}

// ---------- 场景三：G6 迁移途中浏览器被关，旧标签迟到确认 P7，重开可裁定且旧写入不消失 ----------

async function scenarioInterruptedWithLateLegacyWrite(): Promise<void> {
  console.log('\n场景三：素描迁移中断 + 旧标签迟到确认 P7，证据可查、可裁定、不丢失')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  seedLegacy(photoSet([1, 2, 3, 4, 5, 6]), sketchSet([1, 2, 3, 4, 5, 6]))

  // 照片全部迁完
  await migrateModuleStep('photo')
  // 素描只迁一半（G1..G3），浏览器被关
  await migrateModuleStep('geo_desc', 3)
  const midStates = await getMigrationStates()
  checkEqual('素描中断在断点 3/6', [midStates[1].stage, midStates[1].nextCursor], ['running', 3])

  // 旧标签还开着：在 localStorage 里把 P7 补进来并确认；同时旧库出现完整 G7
  const legacy = rawLegacy() as Record<string, EntryRow[]>
  legacy.photo = [...photoSet([1, 2, 3, 4, 5, 6]), photo(7, 'PHOT-0007', '已确认', false)]
  legacy.geo_desc = [...sketchSet([1, 2, 3, 4, 5, 6]), sketch(7, 'GEO_-0007', '待确认')]
  writeLegacy(legacy)
  emitStorageEvent('field-sampler:entries')

  // 重开：素描从断点续迁，随后全量核对旧标签迟到写入
  await reopen()

  const states = await getMigrationStates()
  checkEqual('重开后素描从中断点续到完成', [states[1].stage, states[1].nextCursor, states[1].total], ['completed', 7, 7])
  check('G6 没有丢、未迁素描补齐', (await listRows('geo_desc')).some((row) => row['素描编号'] === 'GEO_-0006'))

  const events = await listReconcileEvents('photo')
  const p7Event = events.find((event) => event.entryKey === 'PHOT-0007')
  check('P7 迟到写入生成「现行库缺号」待裁定凭证', Boolean(p7Event) && p7Event?.status === 'pending' && p7Event.type === 'legacy-missing')
  checkEqual('凭证保留旧标签 P7 已确认快照', [p7Event?.legacySnapshot.status, p7Event?.legacySnapshot.照片编号], ['已确认', 'PHOT-0007'])

  // 裁定前：现行版本里没有 P7，旧写入未生效也没消失
  const beforeResolve = await listRows('photo')
  check('裁定前现行库不存在 P7（旧写入尚未生效）', !beforeResolve.some((row) => row['照片编号'] === 'PHOT-0007'))

  // 按旧标签版本补登
  const resolved = await resolveReconcile(p7Event!.id!, 'import')
  checkEqual('P7 凭证裁定结果为 imported', resolved.status, 'imported')
  const afterResolve = await listRows('photo')
  const p7 = afterResolve.find((row) => row['照片编号'] === 'PHOT-0007')
  checkEqual('补登后 P7 带上旧编号与已确认状态', [p7?.照片编号, p7?.status, p7?.pending], ['PHOT-0007', '已确认', false])

  // 再扫描不再重复开单
  await scanReconcileAll()
  const eventsAgain = await listReconcileEvents('photo')
  checkEqual('同一笔旧写入不重复登记凭证', eventsAgain.filter((event) => event.entryKey === 'PHOT-0007').length, 1)

  // 旧 localStorage 原库保持不动，仍是证据来源
  const legacyNow = rawLegacy() as Record<string, EntryRow[]>
  check('旧 localStorage 原库未被新代码改写', legacyNow.photo.some((row) => row['照片编号'] === 'PHOT-0007' && row.status === '已确认'))
}

// ---------- 场景四：旧标签修改已迁照片（版本冲突），两种裁定都可交代 ----------

async function scenarioConflictBothDecisions(): Promise<void> {
  console.log('\n场景四：旧标签迟到修改已迁 P6，新旧两版留痕，两种裁定均有据可查')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  seedLegacy(photoSet([1, 2, 3, 4, 5, 6]), sketchSet([1, 2, 3, 4, 5, 6]))
  await bootstrap()

  // 新入口先把 P6 的附注改了（产生本地新版本）
  let photos = await listRows('photo')
  photos = photos.map((row) =>
    row['照片编号'] === 'PHOT-0006' ? { ...row, 附注: '新入口补记：镜头已校准' } : row,
  )
  await saveRows('photo', photos)

  // 旧标签把 P7 补登，并把 P6 改成撤回
  const legacy = rawLegacy() as Record<string, EntryRow[]>
  legacy.photo = [
    ...photoSet([1, 2, 3, 4, 5, 6]),
    photo(7, 'PHOT-0007', '已确认', false),
  ].map((row) => (row['照片编号'] === 'PHOT-0006' ? { ...row, status: '已撤回', pending: false, abnormal: true } : row))
  writeLegacy(legacy)
  await scanReconcileAll()

  const events = await listReconcileEvents('photo')
  const p6Conflict = events.find((event) => event.entryKey === 'PHOT-0006')
  const p7Missing = events.find((event) => event.entryKey === 'PHOT-0007')
  check('P6 形成版本冲突凭证', p6Conflict?.type === 'legacy-conflict' && p6Conflict.status === 'pending')
  check('冲突凭证同时保留新旧两版', p6Conflict?.legacySnapshot.status === '已撤回' && p6Conflict?.currentSnapshot?.附注 === '新入口补记：镜头已校准')
  check('P7 形成缺号凭证', p7Missing?.type === 'legacy-missing')

  // P6 采用旧标签版本：版本号 +1，内容换成旧版，凭证状态 taken-legacy
  const take = await resolveReconcile(p6Conflict!.id!, 'take-legacy')
  checkEqual('P6 裁定为 taken-legacy', take.status, 'taken-legacy')
  const afterTake = await listRows('photo')
  const p6Row = afterTake.find((row) => row['照片编号'] === 'PHOT-0006')
  checkEqual('P6 已按旧版撤回', [p6Row?.status, p6Row?.abnormal], ['已撤回', true])
  check('P6 仍只有一条（不重复登记）', afterTake.filter((row) => row['照片编号'] === 'PHOT-0006').length === 1)

  // P7 保留现行（不补登）：旧写入留证不生效
  const keep = await resolveReconcile(p7Missing!.id!, 'keep-current')
  checkEqual('P7 裁定为 kept-current', keep.status, 'kept-current')
  const afterKeep = await listRows('photo')
  check('P7 未进入现行库但凭证仍在', !afterKeep.some((row) => row['照片编号'] === 'PHOT-0007'))
  const keptEvent = (await listReconcileEvents('photo')).find((event) => event.entryKey === 'PHOT-0007')
  check('P7 凭证记录了「未生效」结论', keptEvent?.status === 'kept-current' && Boolean(keptEvent?.resolvedAt))
}

// ---------- 场景五：地质素描读取已迁 P6 办理确认，结果回写照片，可按旧编号查到 ----------

async function scenarioSketchConfirmHandover(): Promise<void> {
  console.log('\n场景五：地质素描在影像存量交接确认 P6，照片清单同步、按旧编号可恢复核对')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  seedLegacy(photoSet([1, 2, 3, 4, 5, 6]), sketchSet([1, 2, 3, 4, 5, 6]))
  await bootstrap()

  // P6 初始就是已确认；先把它退回待确认，再由素描办理
  let photos = await listRows('photo')
  photos = photos.map((row) =>
    row['照片编号'] === 'PHOT-0006' ? { ...row, status: '待确认', pending: true } : row,
  )
  await saveRows('photo', photos)

  const result = await confirmSketchForPhoto(6, 6)
  check('素描确认回执成功', result.ok)

  const handover = await listHandover()
  const row = handover.find((item) => item.photoNo === 'PHOT-0006')
  checkEqual('交接清单显示 P6 已确认并关联 G6 旧编号', [row?.photoStatus, row?.sketchNo, row?.sketchStatus], ['已确认', 'GEO_-0006', '已确认'])

  // 现场拍照页面（另一入口）读到的是同一份数据
  const photoPageRows = await listRows('photo')
  const p6 = photoPageRows.find((item) => item['照片编号'] === 'PHOT-0006')
  checkEqual('现场拍照入口与交接清单状态一致（唯一最终版本）', p6?.status, '已确认')
  const sketchPageRows = await listRows('geo_desc')
  checkEqual('地质素描入口 G6 同步为已确认', sketchPageRows.find((item) => item['素描编号'] === 'GEO_-0006')?.status, '已确认')

  // 按旧编号恢复核对
  const byPhotoNo = await findByLegacyNo('PHOT-0006')
  checkEqual('按照片旧编号查到当前确认结果与关联素描', [byPhotoNo?.photoStatus, byPhotoNo?.sketchNo], ['已确认', 'GEO_-0006'])
  const bySketchNo = await findByLegacyNo('GEO_-0006')
  checkEqual('按素描旧编号也能定位到交接记录', bySketchNo?.photoNo, 'PHOT-0006')

  // 不能把同一张照片重复绑给别的素描
  const again = await confirmSketchForPhoto(6, 5)
  check('重复绑定其他素描被拒绝', !again.ok)

  // 标准动作通道（现场拍照页的照片确认）同样落在 IndexedDB
  const action = await runAction('photo', 1, '照片确认')
  check('统一动作通道写 IndexedDB 成功', action.ok)
  const p1 = (await listRows('photo')).find((row) => Number(row.id) === 1)
  checkEqual('P1 经动作通道确认', p1?.status, '已确认')
}

// ---------- 场景六：迁移幂等与哈希稳定性 ----------

async function scenarioIdempotencyAndHash(): Promise<void> {
  console.log('\n场景六：重复执行迁移幂等，业务哈希不受字段顺序影响')
  await resetStorageForTests()
  __resetLegacyCacheForTests()
  const sample = photoSet([1, 2, 3])
  seedLegacy(sample, sketchSet([1, 2, 3]))
  await bootstrap()
  await migrateModuleStep('photo')
  await migrateModuleStep('photo')
  checkEqual('重复迁移后照片仍只有 3 条', await idbPhotoKeys(), sample.map((row) => row['照片编号']).sort())
  checkEqual('重复迁移后素描仍只有 3 条', await idbSketchKeys(), sketchSet([1, 2, 3]).map((row) => row['素描编号']).sort())

  const reordered = { ...sample[0] } as Record<string, unknown>
  const entries = Object.entries(reordered).reverse()
  const rebuilt = Object.fromEntries(entries) as EntryRow
  checkEqual('字段顺序不同哈希一致（按旧编号恢复核对的基础）', stableHash(rebuilt), stableHash(sample[0]))
}

async function main(): Promise<void> {
  await scenarioFullMigrationAndReopen()
  await scenarioInterruptedAtPhotoBoundary()
  await scenarioInterruptedWithLateLegacyWrite()
  await scenarioConflictBothDecisions()
  await scenarioSketchConfirmHandover()
  await scenarioIdempotencyAndHash()
  report()
}

void main()
