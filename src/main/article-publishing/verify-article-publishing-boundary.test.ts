import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error -- JS boundary checker script exported for direct regression testing
import { inspectSourceFileBoundary } from '../../../scripts/verify-article-publishing-boundary.mjs'

const repoRoot = resolve(import.meta.dirname, '../../..')
const samplePlatformFile = resolve(
  repoRoot,
  'src/main/article-publishing/platforms/juejin/sample.ts',
)

describe('verify-article-publishing-boundary platform sandbox rules', () => {
  it('allows allowlisted external packages and same-platform/contract imports', () => {
    const { failures } = inspectSourceFileBoundary(
      samplePlatformFile,
      `
        import type { Page } from 'playwright-core'
        import MarkdownIt from 'markdown-it'
        import type { PlatformImageUploadInput } from '../../publishing-platform-contract'
        import { helper } from './helper'
        export const ok = (page: Page, md: MarkdownIt, input: PlatformImageUploadInput) => [page, md, input, helper]
      `,
      repoRoot,
    )
    expect(failures).toEqual([])
  })

  it.each([
    ['node:fs static import', `import { readFile } from 'node:fs/promises'`],
    ['node:http2 static import', `import http2 from 'node:http2'`],
    ['node:dns/promises static import', `import dns from 'node:dns/promises'`],
    ['node:worker_threads static import', `import wt from 'node:worker_threads'`],
    ['node:vm static import', `import vm from 'node:vm'`],
    ['unlisted third-party package', `import fsExtra from 'fs-extra'`],
    ['undici third-party package', `import { request } from 'undici'`],
    [
      'host publishing-adapter import',
      `import { PublishingAdapter } from '../../publishing-adapter'`,
    ],
    ['module.require bypass', `export const x = module.require('fs')`],
    ['parenthesized require bypass', `export const x = (require)('fs')`],
    ['aliased require bypass', `const r = require; export const x = r('fs')`],
    ['require.call bypass', `export const x = require.call(null, 'fs')`],
    ['globalThis.require bypass', `export const x = (globalThis as any).require('fs')`],
    ['bracket require bypass', `export const x = (globalThis as any)['require']('fs')`],
    ['process.getBuiltinModule bypass', `export const x = (process as any).getBuiltinModule('fs')`],
    [
      'bracket getBuiltinModule bypass',
      `export const x = (process as any)['getBuiltinModule']('fs')`,
    ],
    ['createRequire bypass', `export const x = createRequire(__filename)('fs')`],
    ['dynamic import variable bypass', `export const x = (m: string) => import(m)`],
    ['parenthesized bracket require bypass', `export const x = (obj as any)[('require')]('fs')`],
    [
      'concatenated bracket key bypass',
      `export const x = (obj as any)['getBuiltin' + 'Module']('fs')`,
    ],
    [
      'string property destructuring bypass',
      `export const f = (o: any) => { const { 'getBuiltinModule': g } = o; return g('fs') }`,
    ],
    [
      'identifier destructuring require bypass',
      `export const f = (o: any) => { const { require: r } = o; return r('fs') }`,
    ],
    [
      'computed destructuring bypass',
      `export const f = (o: any) => { const { ['getBuiltin' + 'Module']: g } = o; return g('fs') }`,
    ],
    ['process global bypass', `export const x = process.binding('fs')`],
    ['Reflect.get bypass', `export const x = Reflect.get(obj, 'require')`],
    ['eval escape bypass', `export const x = eval('1 + 1')`],
    ['Function constructor escape bypass', `export const x = new Function('return 1')()`],
    ['host-side globalThis bypass', `export const x = globalThis`],
    [
      'page.evaluate second-arg module bypass',
      `export const f = (page: any) => page.evaluate((x: unknown) => x, module.id)`,
    ],
    [
      'page.evaluate second-arg globalThis bypass',
      `export const f = (page: any) => page.evaluate((x: unknown) => x, globalThis.console !== undefined)`,
    ],
    [
      'page.evaluateAll third-arg globalThis bypass',
      `export const f = (page: any) => page.evaluateAll('img', (els: unknown, arg: unknown) => [els, arg], globalThis)`,
    ],
  ])('rejects %s', (_label, source) => {
    const { failures } = inspectSourceFileBoundary(samplePlatformFile, source, repoRoot)
    expect(failures.length).toBeGreaterThan(0)
  })
})
