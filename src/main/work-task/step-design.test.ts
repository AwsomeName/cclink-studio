import { benchHistory, sameScope, type BenchData } from '../../shared/cad/cable-bench'
import { mkdir, mkdtemp, readFile, rm, writeFile, copyFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { WorkTaskService } from './work-task-service'
import { runCadScript } from '../cad/cad-script/runner'
import { designStep } from './step-design'
import {
  designAction,
  lastFit,
  readSpeakerSuggestion,
  type DesignAction,
  type SpeakerFit,
} from '../../shared/cad/speaker-fit'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))
const fit: SpeakerFit = {
  shape: 'box',
  width: 10,
  length: 12,
  height: 4,
  x: 0,
  y: 0,
  z: 20,
  axis: '+Z',
  turn: 30,
  clearance: 0.2,
  depth: 3,
  minWall: 1,
  cover: 2,
  source: '卡尺',
}
const fixture = 'scripts/fixtures/part-edit/底座/model.step'
async function sample(
  source: string,
  run: (api: {
    root: string
    action: (request: DesignAction) => ReturnType<typeof designStep>
    tasks: WorkTaskService
    path: string
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'step-assembly-'))
  try {
    profile.path = root
    const files = new FileService({ getActiveWorkspace: () => root })
    const tasks = new WorkTaskService(files)
    const path = join(root, '结构', '原件 A.STP')
    await mkdir(join(root, '结构'))
    await copyFile(source, path)
    const action = (a: DesignAction) =>
      designStep(files, tasks, root, designAction.parse(a), new AbortController().signal, (job) =>
        runCadScript(job),
      )
    await files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, () =>
      run({ action, root, tasks, path }),
    )
    expect((await readFile(path)).equals(await readFile(source))).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
it('imports original STEP, measures, previews, exports only the shell, reopens and binds trial to bytes', async () => {
  await sample(fixture, async ({ action, path: original, tasks, root }) => {
    const start = await action({ kind: 'import', path: original })
    if (start.kind !== 'import') throw Error('no task')
    const path = start.path
    const snap = await tasks.read(path, root)
    const target = join(root, snap.document!.properties.resources[0].path)
    const ctx = { path, expectedHash: snap.hash }
    expect(await action({ ...ctx, kind: 'measure', point: [0, 0, 20], axis: '+Z' })).toMatchObject({
      sections: [[0, 20]],
    })
    const view = await action({ ...ctx, kind: 'preview', fit })
    if (view.kind !== 'preview') throw Error('no preview')
    expect(view.report.wall).toBe(17)
    const publish = { ...ctx, kind: 'export' as const, input: view.input, proof: view.proof, fit }
    await expect(action({ ...publish, fit: { ...fit, width: 9 } })).rejects.toThrow('重新预览')
    expect((await readdir(target)).sort()).toEqual(['model.step', 'model.stl'])
    const output = await action({ ...publish, label: '右镜腿-B' })
    if (output.kind !== 'export') throw Error('no STEP')
    expect(output.warning).toBeUndefined()
    expect(output.record.file).toBe('试装-右镜腿-B.step')
    const after = await tasks.read(path, root)
    const record = lastFit(after.document!.records)
    expect(record).toEqual(output.record)
    expect(record?.input).not.toBe(record?.output)
    await expect(action(publish)).rejects.toThrow('工作已变化')
    await expect(
      action({ ...publish, label: '右镜腿-B', expectedHash: after.hash }),
    ).rejects.toThrow(/EEXIST|已存在/)
    const trial = {
      kind: 'trial' as const,
      path,
      expectedHash: after.hash,
      file: output.record.file,
      output: output.record.output,
      batch: 'B03',
      outcome: '退回' as const,
      note: '合盖压线',
    }
    await action(trial)
    const next = await tasks.read(path, root)
    expect(next.document?.records.at(-1)?.text).toContain('合盖压线')
    expect(await action({ kind: 'import', path: output.path })).toMatchObject({ kind: 'import' })
    await writeFile(output.path, 'bad')
    await expect(action({ ...trial, expectedHash: next.hash })).rejects.toThrow('外部改动')
    expect((await readFile(join(target, 'model.step'))).equals(await readFile(original))).toBe(true)
  })
}, 60000)
it('rejects non-STEP, out-of-range, arbitrary file names and executable payloads', () => {
  const base = { kind: 'preview', fit, path: '/a.work.md', expectedHash: 'c'.repeat(64) }
  for (const bad of [
    { kind: 'import', path: '/a.stl' },
    { ...base, fit: { ...fit, width: NaN } },
    { ...base, fit: { ...fit, depth: -1 } },
    { ...base, code: 'bad' },
    { ...base, fit: { ...fit, axis: 'X' } },
    { ...base, fit: { ...fit, curve: { normal: [0, 0, 0], relief: 0.2 } } },
    { ...base, fit: { ...fit, wire: { width: 1, length: 4, depth: -1, thickness: 2, gap: 0 } } },
    { ...base, fit: { ...fit, lid: { path: '../other.step', gap: 0 } } },
    { ...base, fit: { ...fit, lid: { path: '/absolute/other.step', gap: 1 } } },
    { ...base, fit: { ...fit, lid: { path: 'top.stl', gap: 1 } } },
  ])
    expect(designAction.safeParse(bad).success).toBe(false)
})
it.runIf(process.env.CCLINK_CAD_REAL_STEP)(
  'imports a local single solid eyewear copy and inspects an axis',
  async () => {
    await sample(process.env.CCLINK_CAD_REAL_STEP!, async ({ action, path, tasks, root }) => {
      const task = await action({ kind: 'import', path })
      if (task.kind !== 'import') throw Error('no task')
      const snap = await tasks.read(task.path, root)
      expect(snap.document?.goal).toContain('SHA-256')
      expect(
        await action({
          kind: 'measure',
          path: task.path,
          expectedHash: snap.hash,
          point: [0, 0, 0],
          axis: '+Z',
        }),
      ).toMatchObject({ kind: 'measure' })
    })
  },
  90000,
)

it('requires one complete measured proposal without actions or assumed lengths', () => {
  const round = 'SPEAKER {"shape":"round","width":9.2,"height":3}'
  expect(readSpeakerSuggestion('卡尺尺寸\n' + round)).toEqual({
    shape: 'round',
    width: 9.2,
    height: 3,
  })
  expect(
    readSpeakerSuggestion('SPEAKER {"shape":"box","width":9.2,"height":3,"length":12}').length,
  ).toBe(12)
  for (const bad of [
    round.replace('round', 'box'),
    round + '\n' + round,
    round.replace('9.2', '0'),
    round.replace('3}', '3,"depth":2}'),
    '无读数',
  ])
    expect(() => readSpeakerSuggestion(bad)).toThrow()
})

it('rechecks the cable on export, blocks a cable-only failure, and binds the frame bytes', async () => {
  await sample(fixture, async ({ action, root, tasks, path: original }) => {
    const start = await action({ kind: 'import', path: original })
    if (start.kind !== 'import') throw Error('import failed')
    const path = start.path,
      snap = await tasks.read(path, root)
    const ctx = { path, expectedHash: snap.hash }
    const makeFrame = async (z: number) => {
      const made = await runCadScript({
        jobDir: root,
        code: 'return makeCylinder(1,2,[0,0,' + z + '])',
        timeoutMs: 90000,
      })
      if (!made.ok) throw Error(made.message)
      await copyFile(join(root, 'model.step'), join(root, 'reference.step'))
    }
    await makeFrame(27)
    const check = async (length: number) => {
      const setup: SpeakerFit = {
        ...fit,
        hinge: {
          path: 'reference.step',
          from: [0, 0, 0],
          to: [0, 0, 1],
          angle: 12,
          gap: 0.1,
          cable: {
            fixed: [-6, 0, 23],
            moving: [6, 0, 23],
            bow: 'left',
            exitA: 'free',
            exitB: 'free',
            diameter: 0.8,
            margin: 0.2,
            radius: 2,
            length,
            space: 4,
          },
        },
      }
      const preview = await action({ ...ctx, kind: 'preview', fit: setup })
      if (preview.kind !== 'preview') throw Error('preview failed')
      expect(preview.report.motion?.bands).toEqual([])
      return {
        cable: preview.report.motion!.cable!,
        publish: {
          ...ctx,
          kind: 'export' as const,
          label: '复核',
          fit: setup,
          input: preview.input,
          proof: preview.proof,
        },
      }
    }
    const unsafe = await check(11)
    expect(unsafe.cable.bands.some((b) => b.issue === 'short')).toBe(true)
    await expect(action(unsafe.publish)).rejects.toThrow('开合有风险')
    const safe = await check(12.3)
    expect(safe.cable.bands).toEqual([])
    await makeFrame(28)
    await expect(action(safe.publish)).rejects.toThrow('重新预览')
    expect((await readdir(join(root, snap.document!.properties.resources[0].path))).sort()).toEqual(
      ['model.step', 'model.stl'],
    )
    const exported = await action((await check(12.3)).publish)
    if (exported.kind !== 'export') throw Error('缺少试装件')
    const { record } = exported
    const version = { path, expectedHash: (await tasks.read(path, root)).hash }
    const inspect = {
      kind: 'motion' as const,
      ...version,
      trial: record.file,
      hinge: record.fit.hinge!,
    }
    await expect(action({ ...inspect, hinge: { ...inspect.hinge, angle: 15 } })).rejects.toThrow(
      /不匹配/,
    )
    const loaded = await action(inspect)
    if (loaded.kind !== 'motion' || !loaded.scope) throw Error('缺少版本')
    expect(loaded.scope.shell).toEqual(record.output)
    expect(loaded.trialStl).toBeTruthy()
    expect(loaded.motion.cable).toBeTruthy()
    const scope = loaded.scope
    const data: BenchData = {
      batch: '试装件凭据 1',
      condition: '断路',
      sample: 'A',
      end: 'A',
      unit: 'N',
      instrument: '',
      checked: false,
      range: null,
      limit: null,
      limitSource: '',
      target: 10000,
      readings: '0,0,0\n12,0.8,0.7',
      trials: 'A,2000,失效,断路',
    }
    const save = { ...version, kind: 'bench' as const, scope, data }
    await expect(action({ ...save, scope: { ...scope, frame: '0'.repeat(64) } })).rejects.toThrow(
      /已变化/,
    )
    await expect(action({ ...save, data: { ...data, readings: '20,1,2' } })).rejects.toThrow(/角度/)
    const saved = await action(save)
    if (saved.kind !== 'bench') throw Error('未保存')
    const reopened = await tasks.read(path, root)
    expect(saved.hash).toBe(reopened.hash)
    const [entry] = benchHistory(reopened.document!.records)
    expect(entry.data).toEqual(data)
    expect(sameScope(entry.scope, scope)).toBe(true)
    expect(lastFit(reopened.document!.records)).toEqual(record)
    await expect(action(save)).rejects.toThrow(/工作已变化/)
    await makeFrame(29)
    await expect(action({ ...save, expectedHash: saved.hash })).rejects.toThrow(/参照已改变/)
    await writeFile(exported.path, 'changed')
    await expect(action({ ...save, expectedHash: saved.hash })).rejects.toThrow(/外部改动/)
  })
}, 90000)
