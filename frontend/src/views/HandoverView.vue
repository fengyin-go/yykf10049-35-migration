<template>
  <section class="page" data-module="handover">
    <header class="page-head">
      <div>
        <h2>影像存量交接</h2>
        <p class="page-desc">
          现场拍照与地质素描的存量记录已迁入 IndexedDB；在此按旧编号核对迁移断点、裁定旧标签迟到写入，并办理素描确认。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" data-testid="rescan-reconcile" type="button" @click="rescan">重新核对旧标签写入</button>
        <button class="btn" data-testid="refresh-handover" type="button" @click="reload">刷新交接清单</button>
      </div>
    </header>

    <!-- 迁移进度：断点与已迁旧编号可查，中断后从此处继续 -->
    <article class="handover-panel" data-testid="migration-panel">
      <h3>迁移断点</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>模块</th><th>阶段</th><th>断点 / 总量</th><th>已迁旧编号</th><th>完成时间</th><th>中断演练</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="state in migrationStates" :key="state.module" :data-testid="`migration-${state.module}`">
              <td>{{ state.module === 'photo' ? '现场拍照' : '地质素描' }}</td>
              <td :data-testid="`migration-stage-${state.module}`">{{ stageText(state.stage) }}</td>
              <td>{{ state.nextCursor }} / {{ state.total }}</td>
              <td>{{ state.migratedKeys.length }}</td>
              <td>{{ state.finishedAt ? new Date(state.finishedAt).toLocaleString() : '—' }}</td>
              <td class="row-actions">
                <button
                  class="link"
                  type="button"
                  data-testid="step-photo"
                  :disabled="state.module !== 'photo' || state.stage === 'completed'"
                  @click="step('photo')"
                >
                  照片再迁1条
                </button>
                <button
                  class="link"
                  type="button"
                  data-testid="step-geo"
                  :disabled="state.module !== 'geo_desc' || state.stage === 'completed'"
                  @click="step('geo_desc')"
                >
                  素描再迁1条
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>

    <!-- 旧标签迟到写入：新旧两版都在，必须人工裁定，旧写入不会悄悄消失 -->
    <article class="handover-panel" data-testid="reconcile-panel">
      <h3>
        旧标签写入核对
        <span class="badge" :data-testid="'reconcile-pending-badge'">{{ pendingCount }} 笔待裁定</span>
      </h3>
      <p v-if="!reconcileEvents.length" class="page-desc" data-testid="reconcile-empty">
        暂无旧标签迟到写入。
      </p>
      <div v-for="event in reconcileEvents" :key="event.id" class="reconcile-card" :data-testid="`reconcile-${event.id}`" :data-status="event.status">
        <div class="reconcile-head">
          <strong>{{ event.module === 'photo' ? '照片' : '地质素描' }}旧编号 {{ event.entryKey }}</strong>
          <span class="badge">{{ eventText(event) }}</span>
          <span class="page-desc">发现于 {{ new Date(event.detectedAt).toLocaleString() }}</span>
        </div>
        <div class="reconcile-versions">
          <div class="version-box legacy">
            <h4>旧标签 localStorage 版本</h4>
            <pre>{{ JSON.stringify(event.legacySnapshot, null, 2) }}</pre>
          </div>
          <div class="version-box current">
            <h4>IndexedDB 现行版本</h4>
            <pre>{{ event.currentSnapshot ? JSON.stringify(event.currentSnapshot, null, 2) : '（现行库尚无此编号）' }}</pre>
          </div>
        </div>
        <p class="decision-note" data-testid="decision-note">{{ event.decisionNote }}</p>
        <div v-if="event.status === 'pending'" class="row-actions">
          <button
            v-if="event.type === 'legacy-missing'"
            class="btn primary"
            type="button"
            :data-testid="`reconcile-import-${event.id}`"
            @click="decide(event.id as number, 'import')"
          >
            按旧标签版本补登
          </button>
          <button
            v-if="event.type === 'legacy-conflict'"
            class="btn primary"
            type="button"
            :data-testid="`reconcile-take-${event.id}`"
            @click="decide(event.id as number, 'take-legacy')"
          >
            采用旧标签版本（升版本号）
          </button>
          <button
            v-if="event.type === 'legacy-conflict'"
            class="btn"
            type="button"
            :data-testid="`reconcile-keep-${event.id}`"
            @click="decide(event.id as number, 'keep-current')"
          >
            保留现行版本（旧版留证不生效）
          </button>
          <button
            v-if="event.type === 'legacy-missing'"
            class="btn"
            type="button"
            :data-testid="`reconcile-keep-${event.id}`"
            @click="decide(event.id as number, 'keep-current')"
          >
            不补登（旧写入留证不生效）
          </button>
        </div>
      </div>
    </article>

    <!-- 按旧编号恢复核对 -->
    <article class="handover-panel">
      <form class="filter-bar" @submit.prevent="lookup">
        <label class="filter-item">
          <span>按旧编号恢复核对（照片编号 / 素描编号 / id）</span>
          <input v-model="lookupNo" data-testid="lookup-input" placeholder="如 PHOT-0006 或 GEO_-0006" />
        </label>
        <button class="btn primary" data-testid="lookup-submit" type="submit">定位</button>
      </form>
      <div v-if="lookupResult" class="lookup-result" data-testid="lookup-result">
        <p>
          照片旧编号 <strong>{{ lookupResult.photoNo }}</strong>（id {{ lookupResult.photoId }}）当前确认结果：
          <span :data-testid="'lookup-status'">{{ lookupResult.photoStatus }}</span>
          ，版本 v{{ lookupResult.version }}
        </p>
        <p v-if="lookupResult.sketchNo">
          关联地质素描旧编号 <strong>{{ lookupResult.sketchNo }}</strong>，素描状态：{{ lookupResult.sketchStatus }}
        </p>
        <p v-else class="page-desc">该照片尚未由地质素描办理确认。</p>
      </div>
      <p v-else-if="lookupTried" class="error-text" data-testid="lookup-miss">没有找到该旧编号对应的交接记录</p>
    </article>

    <!-- 交接清单 -->
    <article class="handover-panel">
      <h3>交接清单（现行唯一版本，来源 IndexedDB）</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>照片旧编号</th><th>拍摄时间</th><th>拍摄对象</th><th>照片确认状态</th>
              <th>素描旧编号</th><th>素描状态</th><th>版本</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in handoverRows" :key="row.photoId" :data-testid="`handover-row-${row.photoId}`" :data-status="row.photoStatus">
              <td>{{ row.photoNo }}</td>
              <td>{{ row.photoFields['拍摄时间'] ?? '—' }}</td>
              <td>{{ row.photoFields['拍摄对象'] ?? '—' }}</td>
              <td data-testid="photo-status">{{ row.photoStatus }}</td>
              <td>{{ row.sketchNo ?? '—' }}</td>
              <td>{{ row.sketchStatus ?? '—' }}</td>
              <td>v{{ row.version }}</td>
              <td class="row-actions">
                <button class="link" type="button" :data-testid="`photo-confirm-${row.photoId}`" @click="doPhotoConfirm(row.photoId)">
                  照片确认
                </button>
                <button class="link" type="button" :data-testid="`sketch-confirm-open-${row.photoId}`" @click="openSketch(row.photoId)">
                  素描办理确认
                </button>
              </td>
            </tr>
            <tr v-if="!handoverRows.length">
              <td colspan="8" class="empty-state">暂无已迁入的照片记录</td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>

    <!-- 迁移日志 -->
    <article class="handover-panel">
      <h3>迁移与裁定日志</h3>
      <div class="timeline-log" data-testid="migration-log">
        <div v-for="(log, index) in migrationLogs" :key="index" :data-testid="`log-${index}`">
          {{ new Date(log.at).toLocaleString() }} [{{ log.module }}]{{ log.entryKey ? ' ' + log.entryKey : '' }} — {{ log.event }}：{{ log.detail }}
        </div>
      </div>
    </article>

    <!-- 素描选择弹窗 -->
    <div v-if="sketchModal.photoId !== null" class="modal-backdrop" data-testid="sketch-modal">
      <form class="modal" @submit.prevent="submitSketch">
        <h3>为照片 {{ sketchModal.photoNo }} 办理地质素描确认</h3>
        <label class="create-field">
          <span>选择已迁入的地质素描（按旧编号）</span>
          <select v-model="sketchModal.sketchId" data-testid="sketch-select">
            <option :value="null" disabled>请选择素描旧编号</option>
            <option v-for="sketch in sketchOptions" :key="Number(sketch.id)" :value="Number(sketch.id)">
              {{ String(sketch['素描编号']) }}（{{ sketch.status }}）
            </option>
          </select>
        </label>
        <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="sketchModal.photoId = null">取消</button>
          <button class="btn primary" data-testid="sketch-submit" type="submit">办理确认并回写照片</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>现行数据仅以 IndexedDB 为准；旧 localStorage 原库保留作核对来源，不会被新代码改写</span>
      <span v-if="message" class="decision-note">{{ message }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

import { listRows } from '@/data/local-store'
import {
  getMigrationLogs,
  getMigrationStates,
  listReconcileEvents,
  migrateModuleStep,
  resolveReconcile,
  scanReconcileAll,
  subscribeStorageChanges,
  type MigratedModule,
  type ReconcileDecision,
} from '@/data/migration'
import type { EntryRow, MigrationLog, MigrationState, ReconcileEvent } from '@/data/types'
import {
  confirmPhoto,
  confirmSketchForPhoto,
  findByLegacyNo,
  listHandover,
  type HandoverRow,
} from '@/domain/handover'

const migrationStates = ref<MigrationState[]>([])
const reconcileEvents = ref<ReconcileEvent[]>([])
const pendingCount = ref(0)
const handoverRows = ref<HandoverRow[]>([])
const migrationLogs = ref<MigrationLog[]>([])
const sketchOptions = ref<EntryRow[]>([])
const lookupNo = ref('')
const lookupResult = ref<HandoverRow | null>(null)
const lookupTried = ref(false)
const errorMessage = ref('')
const message = ref('')
const sketchModal = ref<{ photoId: number | null; photoNo: string; sketchId: number | null }>({
  photoId: null,
  photoNo: '',
  sketchId: null,
})

function stageText(stage: string): string {
  if (stage === 'completed') return '已完成'
  if (stage === 'running') return '可续迁'
  return '未开始'
}

function eventText(event: ReconcileEvent): string {
  if (event.status !== 'pending') return event.decisionNote
  return event.type === 'legacy-conflict' ? '迟到写入·版本冲突' : '迟到写入·现行库缺号'
}

async function reload() {
  const [states, events, rows, logs, sketches] = await Promise.all([
    getMigrationStates(),
    listReconcileEvents(),
    listHandover(),
    getMigrationLogs(),
    listRows('geo_desc'),
  ])
  migrationStates.value = states
  reconcileEvents.value = events
  pendingCount.value = events.filter((event) => event.status === 'pending').length
  handoverRows.value = rows
  migrationLogs.value = logs
  sketchOptions.value = sketches
}

async function rescan() {
  await scanReconcileAll()
  await reload()
}

async function step(module: MigratedModule) {
  await migrateModuleStep(module, 1)
  await reload()
}

async function decide(eventId: number, decision: ReconcileDecision) {
  const result = await resolveReconcile(eventId, decision)
  message.value = result.decisionNote
  await reload()
}

async function lookup() {
  lookupTried.value = true
  lookupResult.value = await findByLegacyNo(lookupNo.value)
}

async function doPhotoConfirm(photoId: number) {
  errorMessage.value = ''
  const result = await confirmPhoto(photoId)
  if (!result.ok) {
    errorMessage.value = result.message
  } else {
    message.value = result.message
  }
  await reload()
}

function openSketch(photoId: number) {
  const row = handoverRows.value.find((item) => item.photoId === photoId)
  errorMessage.value = ''
  sketchModal.value = { photoId, photoNo: row?.photoNo ?? String(photoId), sketchId: null }
}

async function submitSketch() {
  if (sketchModal.value.photoId === null || sketchModal.value.sketchId === null) {
    errorMessage.value = '请先选择一条地质素描旧编号'
    return
  }
  const result = await confirmSketchForPhoto(sketchModal.value.photoId, sketchModal.value.sketchId)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  message.value = result.message
  sketchModal.value.photoId = null
  await reload()
}

const unsubscribe = subscribeStorageChanges(() => {
  void reload()
})

onMounted(reload)
onUnmounted(unsubscribe)
</script>

<style scoped>
.handover-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 16px;
  margin-bottom: 16px;
}
.handover-panel h3 {
  margin: 0 0 10px;
  font-size: 16px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.badge {
  background: #fef3c7;
  color: #92400e;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 400;
}
.reconcile-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  margin-bottom: 10px;
  background: #fcfdfc;
}
.reconcile-card[data-status='pending'] {
  border-color: #d97706;
}
.reconcile-head {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.reconcile-versions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.version-box {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
  min-width: 0;
}
.version-box.legacy {
  background: #fff7ed;
}
.version-box.current {
  background: #f0fdf4;
}
.version-box h4 {
  margin: 0 0 6px;
  font-size: 13px;
}
.version-box pre {
  margin: 0;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow: auto;
}
.decision-note {
  font-size: 12px;
  color: var(--muted);
  margin: 8px 0;
}
.lookup-result {
  background: #f0fdf4;
  border: 1px solid #86efac;
  border-radius: 8px;
  padding: 10px 12px;
}
@media (max-width: 720px) {
  .reconcile-versions {
    grid-template-columns: 1fr;
  }
}
</style>
