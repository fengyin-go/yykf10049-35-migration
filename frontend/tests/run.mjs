// 验证套件运行器：用 esbuild 把 TS 测试和源码打成 ESM 后交给 Node 执行。
// 用法：node tests/run.mjs
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const entry = path.join(here, 'migration.test.ts')
const outfile = path.join(here, '.build', 'migration.test.mjs')

await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  logLevel: 'info',
  alias: {
    '@': path.join(root, 'src'),
  },
})

await import(path.resolve(outfile))
