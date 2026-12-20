// Opt-in audit. Does not change the normal test suite or mark known failures as successful.
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
const root = resolve(import.meta.dirname, '../..')
export default defineConfig({
  root,
  resolve: {
    alias: { '@shared': resolve(root, 'src/shared'), '@': resolve(root, 'src/renderer/src') },
  },
  server: { fs: { allow: [root, realpathSync(resolve(root, 'node_modules'))] } },
  test: { include: ['scripts/markdown-stability/*.spec.ts'], maxWorkers: 2, testTimeout: 20000 },
})
