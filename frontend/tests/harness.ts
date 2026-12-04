// Node 验证套件的浏览器环境垫片：localStorage / indexedDB / window。
// 与被测源码分目录存放，不进入应用构建。
import 'fake-indexeddb/auto'

type StorageMap = Record<string, string>

const memory: StorageMap = {}

class MemoryStorage {
  getItem(key: string): string | null {
    return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null
  }
  setItem(key: string, value: string): void {
    memory[key] = String(value)
  }
  removeItem(key: string): void {
    delete memory[key]
  }
  clear(): void {
    for (const key of Object.keys(memory)) delete memory[key]
  }
  key(index: number): string | null {
    return Object.keys(memory)[index] ?? null
  }
  get length(): number {
    return Object.keys(memory).length
  }
}

const storageListeners: ((event: StorageEvent) => void)[] = []

const storageShim = new MemoryStorage()

;(globalThis as Record<string, unknown>).localStorage = storageShim
;(globalThis as Record<string, unknown>).window = {
  localStorage: storageShim,
  addEventListener: (_type: string, listener: (event: StorageEvent) => void) => {
    storageListeners.push(listener)
  },
}

/** 模拟旧标签改 localStorage：真实浏览器会派发 storage 事件，这里同步派发。 */
export function emitStorageEvent(key: string): void {
  for (const listener of storageListeners) {
    listener({ key } as StorageEvent)
  }
}

export function rawLegacy(): Record<string, unknown> {
  const raw = storageShim.getItem('field-sampler:entries')
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

export function writeLegacy(data: Record<string, unknown>): void {
  storageShim.setItem('field-sampler:entries', JSON.stringify(data))
}

let passed = 0
const failures: string[] = []

export function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

export function checkEqual(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(name, ok, ok ? '' : `实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`)
}

export function report(): never {
  console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`)
  if (failures.length) {
    console.error('失败项：\n' + failures.map((item) => ` - ${item}`).join('\n'))
    process.exit(1)
  }
  process.exit(0)
}
