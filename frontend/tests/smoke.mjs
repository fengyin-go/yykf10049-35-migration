// 浏览器环境冒烟测试：jsdom + fake-indexeddb 加载生产构建产物，
// 验证真实启动引导（main.ts）能完成迁移、挂载页面，并跑通交接页交互。
import { JSDOM } from 'jsdom'
import 'fake-indexeddb/auto'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const assetsDir = path.join(root, 'dist', 'assets')
const bundle = readdirSync(assetsDir).find((name) => name.endsWith('.js') && name.startsWith('index-'))
if (!bundle) throw new Error('未找到生产构建产物，请先 npm run build')
const bundleUrl = pathToFileURL(path.join(assetsDir, bundle)).href

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  url: 'http://127.0.0.1:4173/',
  pretendToBeVisual: true,
})
const { window } = dom

// 把 jsdom 环境铺成全局，供 Vue / 应用代码使用
for (const key of [
  'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement',
  'Text', 'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle',
  'XMLHttpRequest', 'CSSStyleDeclaration', 'MutationObserver', 'requestAnimationFrame',
  'cancelAnimationFrame', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLFormElement',
  'HTMLButtonElement', 'HTMLAnchorElement', 'Document', 'DOMTokenList', 'Blob', 'URL',
  'location', 'history',
]) {
  try {
    Object.defineProperty(globalThis, key, {
      value: window[key],
      configurable: true,
      writable: true,
    })
  } catch {
    // Node 内置只读属性（如 navigator）跳过，应用不依赖该全局覆盖
  }
}
globalThis.localStorage = window.localStorage
window.indexedDB = globalThis.indexedDB

function row(id, noField, no, status, module) {
  const base = {
    id,
    status,
    pending: status !== '已确认',
    abnormal: false,
    附注: '',
    负责人: '采样员甲',
  }
  return module === 'photo'
    ? { ...base, 照片编号: no, 拍摄时间: `2026-09-0${id}`, 拍摄对象: `对象${id}`, 拍摄方位: '东' }
    : { ...base, 素描编号: no, 素描对象: `对象${id}`, 岩石类型: '花岗岩', 构造特征: '节理' }
}

const photos = [1, 2, 3, 4, 5, 6].map((id) =>
  row(id, `照片编号`, `PHOT-000${id}`, id === 6 ? '已确认' : '待确认', 'photo'),
)
const sketches = [1, 2, 3, 4, 5, 6].map((id) =>
  row(id, `素描编号`, `GEO_-000${id}`, id === 6 ? '已确认' : '待确认', 'geo_desc'),
)
// 启动前旧库只有 P1..P6 / G1..G6；P7 稍后由「旧标签」迟到写入
window.localStorage.setItem(
  'field-sampler:entries',
  JSON.stringify({ photo: photos, geo_desc: sketches }),
)

await import(bundleUrl)

async function waitFor(text, timeoutMs = 5000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (window.document.body.textContent?.includes(text)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`等待页面文本「${text}」超时`)
}

const failures = []
function check(name, condition, detail = '') {
  if (condition) console.log(`  ✓ ${name}`)
  else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

await waitFor('影像存量交接')
check('应用挂载且出现影像存量交接入口', window.document.body.textContent.includes('影像存量交接'))

// 直接读 IndexedDB 验证迁移结果
const db = await new Promise((resolve, reject) => {
  const req = indexedDB.open('field-sampler')
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
function all(storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const req = tx.objectStore(storeName).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
const idbPhotos = await all('entries')
const photoRows = idbPhotos.filter((r) => r._module === 'photo')
const sketchRows = idbPhotos.filter((r) => r._module === 'geo_desc')
check('IndexedDB 照片 6 条', photoRows.length === 6)
check('P6 仅一条且保持已确认', photoRows.filter((r) => r._key === 'PHOT-0006').length === 1 && photoRows.find((r) => r._key === 'PHOT-0006').status === '已确认')
check('G6 已迁入且保持已确认', sketchRows.some((r) => r._key === 'GEO_-0006' && r.status === '已确认'))
let events = await all('reconcile_events')
check('迁移刚完成时没有待裁定凭证', events.length === 0)
const states = await all('migration_state')
check('两个模块断点均完成', states.length === 2 && states.every((s) => s.stage === 'completed'))

// 旧标签在迁移完成后迟到确认 P7：只写 localStorage，再触发重新核对
const legacy = JSON.parse(window.localStorage.getItem('field-sampler:entries'))
legacy.photo.push(row(7, '照片编号', 'PHOT-0007', '已确认', 'photo'))
window.localStorage.setItem('field-sampler:entries', JSON.stringify(legacy))

// 路由跳转：点击导航进入影像存量交接
const handoverLink = [...window.document.querySelectorAll('a')].find((a) => a.textContent?.includes('影像存量交接'))
handoverLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('迁移断点')
window.document.querySelector('[data-testid="rescan-reconcile"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('1 笔待裁定')
const bodyText = () => window.document.body.textContent ?? ''
check('交接页展示迁移断点面板', bodyText().includes('迁移断点'))
check('交接页展示 1 笔待裁定', bodyText().includes('1 笔待裁定'))
check('交接页列出旧标签 P7 快照', bodyText().includes('PHOT-0007'))
events = await all('reconcile_events')
check('P7 迟到写入有待裁定凭证', events.some((e) => e.entryKey === 'PHOT-0007' && e.status === 'pending' && e.type === 'legacy-missing'))

// 按旧编号恢复核对
const input = window.document.querySelector('[data-testid="lookup-input"]')
input.value = 'PHOT-0006'
input.dispatchEvent(new window.Event('input', { bubbles: true }))
window.document.querySelector('[data-testid="lookup-submit"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('当前确认结果')
check('旧编号定位到 P6 且显示当前已确认', bodyText().includes('PHOT-0006') && bodyText().includes('已确认'))
check('素描办理前显示尚未关联', (window.document.querySelector('[data-testid="lookup-result"]')?.textContent ?? '').includes('尚未由地质素描办理确认'))

// 素描办理确认：打开弹窗、选 G6、提交，链路建立后再回查旧编号
window.document.querySelector('[data-testid="sketch-confirm-open-6"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('办理地质素描确认')
const select = window.document.querySelector('[data-testid="sketch-select"]')
select.value = '6'
select.dispatchEvent(new window.Event('change', { bubbles: true }))
window.document.querySelector('[data-testid="sketch-submit"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await new Promise((resolve) => setTimeout(resolve, 300))
const links = await all('handover_links')
check('素描确认写回交接链路（照片 P6 ↔ 素描 G6）', links.some((l) => l.photoKey === 'PHOT-0006' && l.sketchKey === 'GEO_-0006' && l.result === '已确认'))

// 再按旧编号恢复核对，确认结果与关联素描都能查到
input.value = 'PHOT-0006'
input.dispatchEvent(new window.Event('input', { bubbles: true }))
window.document.querySelector('[data-testid="lookup-submit"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('关联地质素描旧编号')
check('按旧编号查到 P6 当前确认结果与关联素描 G6', (window.document.querySelector('[data-testid="lookup-result"]')?.textContent ?? '').includes('GEO_-0006'))

// 进入现场拍照工作台，验证同一现行版本
const photoNav = [...window.document.querySelectorAll('a')].find((a) => a.textContent?.trim() === '现场拍照')
photoNav.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('本模块已迁至 IndexedDB')
check('现场拍照页出现迁移提示横幅', bodyText().includes('本模块已迁至 IndexedDB'))
check('现场拍照页提示 1 笔旧标签写入待裁定', bodyText().includes('1 笔旧标签迟到写入待裁定'))
const photoTableText = [...window.document.querySelectorAll('tr')].map((tr) => tr.textContent).join('|')
check('现场拍照表中 P6 状态为已确认且只出现一次', (photoTableText.match(/PHOT-0006/g) || []).length === 1 && photoTableText.includes('已确认'))
check('现场拍照表中没有 P7（旧写入未生效）', !photoTableText.includes('PHOT-0007'))

// 非迁移模块仍走 localStorage：采样点位工作台能读能写
const locNav = [...window.document.querySelectorAll('a')].find((a) => a.textContent?.trim() === '采样点位')
locNav.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await waitFor('登记采样点位')
check('非迁移模块（采样点位）工作台正常渲染', bodyText().includes('LOCA-0001'))
const firstAction = window.document.querySelector('[data-testid^="action-1-"]')
firstAction.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
await new Promise((resolve) => setTimeout(resolve, 200))
const legacyAfter = JSON.parse(window.localStorage.getItem('field-sampler:entries'))
check('非迁移模块动作仍落 localStorage', Array.isArray(legacyAfter.location) && legacyAfter.location.length === 3)

console.log(`\n冒烟测试通过 ${failures.length === 0 ? '全部' : `但有 ${failures.length} 项失败`}`)
if (failures.length) {
  console.error(failures.map((f) => ` - ${f}`).join('\n'))
  process.exit(1)
}
db.close()
process.exit(0)
