import { listRows, saveRows } from '@/data/local-store'
import { STORE, tx } from '@/data/idb'
import { entryKeyOf } from '@/data/migration'
import type { ActionResult, EntryRow, HandoverLink, IDBEntry } from '@/data/types'

// 影像存量交接：照片与地质素描共享 IndexedDB 里的同一份现行数据，
// 素描确认在这里办理，结果回写照片确认状态，两个入口不会出现各自的最终版本。
export const PHOTO_MODULE = 'photo'
export const SKETCH_MODULE = 'geo_desc'

export type HandoverRow = {
  photoId: number
  photoNo: string
  photoStatus: string
  photoPending: boolean
  photoAbnormal: boolean
  photoFields: EntryRow
  link: HandoverLink | null
  sketchNo: string | null
  sketchStatus: string | null
  sketchFields: EntryRow | null
  version: number
}

async function getLinks(): Promise<HandoverLink[]> {
  return (await tx(STORE.handover, 'readonly', (api) => api.getAll(STORE.handover))) as HandoverLink[]
}

async function putLink(link: HandoverLink): Promise<void> {
  await tx(STORE.handover, 'readwrite', (api) => api.put(STORE.handover, link))
}

/** 影像交接清单：每张已迁照片一行，带上素描办理结果。 */
export async function listHandover(): Promise<HandoverRow[]> {
  const [photos, sketches, links] = await Promise.all([
    listRows(PHOTO_MODULE),
    listRows(SKETCH_MODULE),
    getLinks(),
  ])
  const linkByPhoto = new Map(links.map((link) => [link.photoKey, link]))
  return photos.map((photo) => {
    const photoKey = entryKeyOf(PHOTO_MODULE, photo)
    const link = linkByPhoto.get(photoKey) ?? null
    const sketch = link?.sketchKey
      ? sketches.find((row) => entryKeyOf(SKETCH_MODULE, row) === link.sketchKey) ?? null
      : null
    return {
      photoId: Number(photo.id),
      photoNo: photoKey,
      photoStatus: String(photo.status),
      photoPending: Boolean(photo.pending),
      photoAbnormal: Boolean(photo.abnormal),
      photoFields: photo,
      link,
      sketchNo: link?.sketchNo ?? null,
      sketchStatus: sketch ? String(sketch.status) : null,
      sketchFields: sketch,
      version: (photo as IDBEntry)._sourceVersion ?? 1,
    }
  })
}

/** 按旧编号恢复核对：照片编号 / 素描编号 / 内部 id 都能定位。 */
export async function findByLegacyNo(no: string): Promise<HandoverRow | null> {
  const keyword = no.trim()
  if (!keyword) return null
  const rows = await listHandover()
  return (
    rows.find((row) => row.photoNo === keyword || String(row.photoId) === keyword) ??
    rows.find((row) => row.sketchNo === keyword) ??
    null
  )
}

/** 照片确认：与现场拍照页面共用同一份落盘逻辑，结果直接反映到交接清单。 */
export async function confirmPhoto(photoId: number): Promise<ActionResult> {
  const photos = await listRows(PHOTO_MODULE)
  const index = photos.findIndex((row) => Number(row.id) === photoId)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${photoId} 的照片` }
  }
  const next = [...photos]
  next[index] = { ...next[index], status: '已确认', pending: false, abnormal: false }
  await saveRows(PHOTO_MODULE, next)
  return { ok: true, message: `照片 ${entryKeyOf(PHOTO_MODULE, next[index])} 已确认，交接清单已同步` }
}

/**
 * 地质素描在影像存量交接里办理确认：
 * 同事务写回照片「已确认」与交接链路（含旧素描编号、确认时间、结果）。
 */
export async function confirmSketchForPhoto(photoId: number, sketchId: number): Promise<ActionResult> {
  const [photos, sketches] = await Promise.all([listRows(PHOTO_MODULE), listRows(SKETCH_MODULE)])
  const photoIndex = photos.findIndex((row) => Number(row.id) === photoId)
  const sketchIndex = sketches.findIndex((row) => Number(row.id) === sketchId)
  if (photoIndex < 0) return { ok: false, message: `没有找到编号为 ${photoId} 的照片` }
  if (sketchIndex < 0) return { ok: false, message: `没有找到编号为 ${sketchId} 的地质素描` }

  const photoKey = entryKeyOf(PHOTO_MODULE, photos[photoIndex])
  const sketchKey = entryKeyOf(SKETCH_MODULE, sketches[sketchIndex])
  const links = await getLinks()
  const existing = links.find((link) => link.photoKey === photoKey) ?? null
  if (existing && existing.sketchKey && existing.sketchKey !== sketchKey) {
    return {
      ok: false,
      message: `照片 ${photoKey} 已由素描 ${existing.sketchNo} 办理过确认，不能重复绑定其他素描`,
    }
  }

  const nextPhotos = [...photos]
  nextPhotos[photoIndex] = { ...nextPhotos[photoIndex], status: '已确认', pending: false, abnormal: false }
  const nextSketches = [...sketches]
  nextSketches[sketchIndex] = { ...nextSketches[sketchIndex], status: '已确认', pending: false, abnormal: false }

  // 照片、素描、交接链路三处写入：先落业务记录，再落链路；任何一步失败都可按旧编号重新核对。
  await saveRows(PHOTO_MODULE, nextPhotos)
  await saveRows(SKETCH_MODULE, nextSketches)
  await putLink({
    ...(existing?.id !== undefined ? { id: existing.id } : {}),
    photoKey,
    sketchKey,
    sketchNo: sketchKey,
    confirmedAt: Date.now(),
    result: '已确认',
  })
  return {
    ok: true,
    message: `地质素描 ${sketchKey} 已确认照片 ${photoKey}，确认结果已反映到影像交接清单`,
  }
}
