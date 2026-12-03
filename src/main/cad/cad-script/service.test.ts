import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../../fs/file-service'
import { cadScriptRevision } from '../../../shared/cad/cad-script'
import { runCadScript } from './runner'
import { CadScriptService, type CadScriptExecutor } from './service'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

// Runs the real OpenCascade kernel in-process; the worker wrapper only adds isolation.
const inProcess: CadScriptExecutor = (job) => runCadScript(job)

const BOX = `
let s = makeBaseBox(60, 40, 20).fillet(2, (e) => e.inDirection('Z'))
for (const [x, y] of [[-25, -15], [25, -15], [-25, 15], [25, 15]]) {
  s = s.cut(makeCylinder(1.6, 30, [x, y, -5]))
}
console.log('holes done')
return s`

describe('cad_run_script', () => {
  let root: string
  let files: FileService
  let service: CadScriptService
  const run = (params: Record<string, unknown>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, () =>
      service.execute(params, root),
    )
  const versions = async () =>
    (await readdir(join(root, '产品造型')).catch(() => [])).filter((name) => !name.startsWith('.'))

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-cad-script-'))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    service = new CadScriptService(files, inProcess)
  })
  afterEach(async () => {
    service.destroy()
    await rm(root, { recursive: true, force: true })
  })

  it('saves a measured STEP version and chains a revision to it', { timeout: 60_000 }, async () => {
    const first = await run({ brief: '60×40×20 盒子，四角 M3 孔', partName: '底座', code: BOX })
    expect(first.versionLabel).toBe('底座·第1版')
    expect(first.measurements.bounds.size).toEqual({ x: 60, y: 40, z: 20 })
    expect(first.measurements.valid).toBe(true)
    expect(first.measurements.solidCount).toBe(1)
    expect(first.measurements.volumeMm3).toBeLessThan(60 * 40 * 20)
    expect(first.logs).toEqual(['holes done'])
    expect((await readFile(first.stepPath, 'utf8')).startsWith('ISO-10303-21;')).toBe(true)
    expect(await readFile(first.scriptPath, 'utf8')).toBe(BOX)

    const second = await run({
      brief: '侧面开 USB-C 口',
      sourceId: first.versionId,
      code: BOX.replace(
        'return s',
        "return s.cut(drawRoundedRectangle(9, 3.5, 1.5).sketchOnPlane('XZ', [0, 22, 10]).extrude(5))",
      ),
    })
    expect(second.versionLabel).toBe('底座·第2版')
    expect(second.parentId).toBe(first.versionId)
    expect(second.measurements.volumeMm3).toBeLessThan(first.measurements.volumeMm3)
    const manifest = cadScriptRevision.parse(
      JSON.parse(await readFile(join(root, '产品造型', second.versionId, 'revision.json'), 'utf8')),
    )
    expect(manifest.generation).toBe(2)
    expect(await versions()).toHaveLength(2)
  })

  it(
    'modifies an existing STEP as `base` and carries it to child versions',
    { timeout: 60_000 },
    async () => {
      const supplier = await run({
        brief: '供应商件',
        partName: '支架',
        code: 'return makeBaseBox(30, 30, 10)',
      })
      const modified = await run({
        brief: '中间打一个 10mm 通孔',
        partName: '支架改',
        baseStepPath: supplier.stepPath,
        code: 'return base.cut(makeCylinder(5, 30, [0, 0, -10]))',
      })
      expect(modified.base?.sourcePath).toBe(join('产品造型', supplier.versionId, 'model.step'))
      expect(modified.measurements.volumeMm3).toBeCloseTo(30 * 30 * 10 - Math.PI * 25 * 10, 0)
      const child = await run({
        brief: '顶边倒 1mm 角',
        sourceId: modified.versionId,
        code: "return base.cut(makeCylinder(5, 30, [0, 0, -10])).chamfer(1, (e) => e.inPlane('XY', 10))",
      })
      expect(child.base).toEqual(modified.base)
      expect(child.measurements.valid).toBe(true)
    },
  )

  it(
    'reports kernel, script and contract failures without creating a version',
    { timeout: 60_000 },
    async () => {
      await expect(
        run({ brief: 'x', partName: 'p', code: 'return makeBaseBox(10, 10, 10).fillet(50)' }),
      ).rejects.toThrow(/几何内核拒绝/)
      await expect(run({ brief: 'x', partName: 'p', code: 'return 42' })).rejects.toThrow(
        /必须 return 一个实体/,
      )
      await expect(
        run({ brief: 'x', partName: 'p', code: 'const a = \nreturn a.b.c' }),
      ).rejects.toThrow(/SyntaxError|TypeError/)
      await expect(
        run({ brief: 'x', partName: 'p', code: "return require('fs')" }),
      ).rejects.toThrow(/require is not defined/)
      await expect(run({ brief: 'x', code: 'return makeBaseBox(1, 1, 1)' })).rejects.toThrow(
        /partName/,
      )
      expect(await versions()).toEqual([])
    },
  )

  it('stops a synchronous runaway script', { timeout: 30_000 }, async () => {
    const jobDir = await mkdtemp(join(tmpdir(), 'studio-cad-loop-'))
    try {
      const result = await runCadScript({ code: 'while (true) {}', jobDir, timeoutMs: 300 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.message).toMatch(/timed out/)
    } finally {
      await rm(jobDir, { recursive: true, force: true })
    }
  })

  it(
    'edits a part directory in place, chaining the revision and keeping no staging files',
    { timeout: 90_000 },
    async () => {
      const first = await run({ brief: '盒子', partName: '底座', code: BOX })
      const partDir = join(root, '结构设计', '底座')
      await files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, async () => {
        for (const name of ['model.step', 'model.stl', 'model.js', 'revision.json'])
          await files.publishAuthorizedFile(
            join(root, '产品造型', first.versionId, name),
            join(partDir, name),
          )
      })
      const wider = await run({
        brief: '右边加宽 5 mm',
        partDir: '结构设计/底座',
        code: BOX.replace('makeBaseBox(60, 40, 20)', 'makeBaseBox(65, 40, 20)'),
      })
      expect('inPlace' in wider && wider.inPlace).toBe(true)
      expect(wider.versionLabel).toBe('底座·第2版')
      expect(wider.parentId).toBe(first.versionId)
      expect(wider.measurements.bounds.size.x).toBeCloseTo(65)
      expect(wider.stepPath).toBe(join(partDir, 'model.step'))
      expect((await readdir(partDir)).sort()).toEqual([
        'model.js',
        'model.step',
        'model.stl',
        'revision.json',
      ])
      expect(await versions()).toHaveLength(1)

      // A failing script leaves the part exactly as it was.
      const before = await readFile(join(partDir, 'model.step'), 'utf8')
      await expect(
        run({ brief: '坏脚本', partDir: '结构设计/底座', code: 'return 1' }),
      ).rejects.toThrow('零件没有改动')
      expect(await readFile(join(partDir, 'model.step'), 'utf8')).toBe(before)
      expect(await readdir(partDir)).toHaveLength(4)
    },
  )

  it('treats a STEP-only part as the base on its first edit', { timeout: 90_000 }, async () => {
    const first = await run({ brief: '盒子', partName: '供应商件', code: BOX })
    const partDir = join(root, '外购件')
    await files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, () =>
      files.publishAuthorizedFile(first.stepPath, join(partDir, 'model.step')),
    )
    const drilled = await run({
      brief: '中间开孔',
      partDir,
      code: 'return base.cut(makeCylinder(5, 50, [0, 0, -10]))',
    })
    expect(drilled.versionLabel).toBe('外购件·第1版')
    expect(drilled.base?.sourcePath).toBe('外购件/model.step')
    expect(drilled.measurements.volumeMm3).toBeLessThan(first.measurements.volumeMm3)
    expect((await readdir(partDir)).sort()).toContain('base.step')
    await expect(
      run({ brief: 'x', partDir, sourceId: first.versionId, code: 'return base' }),
    ).rejects.toThrow('不能和 sourceId')
  })
})
