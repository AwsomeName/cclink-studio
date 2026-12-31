import { outerForm } from '../../shared/cad/outer-form'
import { createHash } from 'node:crypto'
import { benchHistory, sameScope, type BenchData } from '../../shared/cad/cable-bench'
import { mkdir, mkdtemp, readFile, rm, writeFile, copyFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { WorkTaskAgentBinding } from '../work-task/work-task-agent-binding'
import { workTaskDenialFor } from '../agent-core/tools/work-task-write-policy'
import { CadScriptService } from '../cad/cad-script/service'
import { FileService } from '../fs/file-service'
import { WorkTaskService } from '../work-task/work-task-service'
import { runCadScript } from '../cad/cad-script/runner'
import { designStep } from '../cad/product-design/step-design'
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
    files: FileService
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
      run({ action, root, tasks, path, files }),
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

it('assembles project STEP instances, edits only the positioned target with cad_run_script and saves a verified version', async () => {
  await sample(fixture, async ({ action, path, root, tasks, files }) => {
    const lid = join(root, '盖板.step')
    await copyFile(path, lid)
    const preview = await action({ kind: 'inspectAssembly', path })
    if (preview.kind !== 'inspectAssembly') throw Error('no assembly')
    expect(preview.parts).toHaveLength(1)
    const item = {
      path: '结构/原件 A.STP',
      hash: preview.hash,
      solid: 0,
      offset: [15, 2, 1],
      rotation: [0, 0, 90],
      role: 'target',
    } as const
    const setup = {
      title: '装配测试',
      goal: '将零件顶部加高',
      assembly: [item, { ...item, path: '盖板.step', role: 'reference', offset: [0, 0, 0] }],
    }
    const input = designAction.parse({ kind: 'import', path, setup })
    const result = await action(input)
    if (result.kind !== 'import') throw Error('no task')
    const task = await tasks.read(result.path, root)
    expect(task.document?.properties.assembly).toEqual(setup.assembly)
    const dir = task.document!.properties.resources[0].path
    expect(task.document!.properties.resources).toEqual([
      { path: dir, access: 'write' },
      { path: '盖板.step', access: 'read' },
    ])
    const binding = new WorkTaskAgentBinding({
      files,
      service: tasks,
      storePath: join(root, 'profile', 'session.json'),
    })
    await binding.bindSession(task, root, 'assembly')
    const prepared = await binding.prepareRun({
      conversationId: 'assembly',
      runId: 'cad',
      workspacePath: root,
    })
    expect(prepared?.contextText).toContain('目标副本已完成定位')
    expect(
      workTaskDenialFor({ workTaskPolicy: prepared!.policy }, 'cad_run_script', { partDir: dir }),
    ).toBeNull()
    expect(
      workTaskDenialFor({ workTaskPolicy: prepared!.policy }, 'cad_run_script', {
        partDir: '结构',
      }),
    ).toContain('不在可写资源')

    const cad = new CadScriptService(files, (job) => runCadScript(job))
    const rev = await cad.execute(
      { partDir: dir, brief: '加高', code: 'return base.fuse(makeBox([14,1,20],[16,3,24]))' },
      root,
    )
    expect(rev.measurements.bounds.max.z).toBeCloseTo(24)
    expect(rev.measurements.solidCount).toBe(1)
    await binding.finishRun({ runId: 'cad', failed: false })
    const waiting = await tasks.read(result.path, root)
    const save = designAction.parse({
      kind: 'saveVersion',
      path: result.path,
      expectedHash: waiting.hash,
      revision: rev.versionId,
    })
    await writeFile(lid, 'changed')
    await expect(action(save)).rejects.toThrow('装配原件已变化')
    await copyFile(path, lid)
    const saved = await action(save)
    expect(saved).toMatchObject({ kind: 'saveVersion', file: 'V2.step' })
    expect(await readFile(join(root, dir, 'V2.step'))).toEqual(
      await readFile(join(root, dir, 'model.step')),
    )
    await expect(action(save)).rejects.toThrow('工作已变化')
    expect(
      await action({ kind: 'inspectAssembly', path: join(root, dir, 'V2.step') }),
    ).toMatchObject({ parts: [{ size: [expect.any(Number), expect.any(Number), 23] }] })
    if (saved.kind !== 'saveVersion') throw Error('no version')
    const inherited = {
      ...item,
      adopted: { name: '原件 A · 1', version: 2 },
      path: dir + '/V2.step',
      hash: saved.hash,
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    }
    const follow = await action(
      designAction.parse({
        kind: 'import',
        path: join(root, inherited.path),
        setup: { ...setup, assembly: [inherited, setup.assembly[1]] },
      }),
    )
    if (follow.kind !== 'import') throw Error('no followup')
    const next = await tasks.read(follow.path, root)
    await binding.bindSession(next, root, 'next-session')
    await binding.prepareRun({ conversationId: 'next-session', runId: 'cad3', workspacePath: root })
    const nextDir = next.document!.properties.resources[0].path
    const v3 = await cad.execute(
      {
        partDir: nextDir,
        brief: '再次加高',
        code: 'return base.fuse(makeBox([14,1,23],[16,3,25]))',
      },
      root,
    )
    await binding.finishRun({ runId: 'cad3', failed: false })
    const updated = await tasks.read(follow.path, root)
    const adopt = {
      kind: 'saveVersion' as const,
      path: follow.path,
      expectedHash: updated.hash,
      revision: v3.versionId,
    }
    const candidate = join(root, nextDir, 'model.step')
    const generated = await readFile(candidate)
    await writeFile(candidate, 'changed')
    await expect(action(adopt)).rejects.toThrow('预览与 STEP 不一致')
    await writeFile(candidate, generated)
    expect(await action(adopt)).toMatchObject({ kind: 'saveVersion', file: 'V3.step' })
    expect(await readFile(join(root, dir, 'V2.step'))).toEqual(
      await readFile(join(root, dir, 'model.step')),
    )
    const multi = await cad.execute(
      {
        partName: '总装',
        brief: '左右',
        code: 'return makeCompound([makeBox([0,0,0],[4,8,12]),makeBox([10,0,0],[12,3,5])])',
      },
      root,
    )
    const both = await action({ kind: 'inspectAssembly', path: multi.stepPath })
    if (both.kind !== 'inspectAssembly') throw Error('no solids')
    expect(both.parts.map((p) => p.size)).toEqual([
      [4, 8, 12],
      [2, 3, 5],
    ])
    cad.destroy()
  })
}, 60000)

it('reuses a verified slot preview but rechecks source files, parameters and proof at save', async () => {
  await sample(fixture, async ({ action, root, tasks, files, path: original }) => {
    const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
    const source = await readFile(original)
    const imported = await action({
      kind: 'import',
      path: original,
      setup: {
        title: '试装',
        goal: '开槽',
        assembly: [
          {
            path: '结构/原件 A.STP',
            solid: 0,
            role: 'target',
            hash: digest(source),
            rotation: [0, 0, 0],
            offset: [0, 0, 0],
          },
        ],
      },
    })
    if (imported.kind !== 'import') throw Error('no task')
    const { path } = imported
    const task = await tasks.read(path, root)
    const dir = join(
      root,
      task.document!.properties.resources.find((r) => r.access === 'write')!.path,
    )
    const form = outerForm.parse({
      point: [0, 0, 20],
      length: 10,
      width: 4,
      rise: 0,
      angle: 0,
      fit,
    })
    const req = {
      form,
      path,
      expectedHash: task.hash,
      resume: false,
      previewHash: digest(await readFile(join(dir, 'model.stl'))),
    }
    const execute = vi.fn((job: Parameters<typeof runCadScript>[0]) => runCadScript(job))
    const send = (a: DesignAction) =>
      designStep(files, tasks, root, designAction.parse(a), new AbortController().signal, execute)
    const draft = await send({ kind: 'formDraft', ...req })
    if (draft.kind !== 'outerForm') throw Error('no draft')
    const cad = { kind: 'formCad' as const, ...req, draft: draft.proof }
    const preview = await send(cad)
    if (preview.kind !== 'outerForm' || !preview.report?.pocket) throw Error('no preview')
    preview.report.pocket.wall = 999
    expect(await send(cad)).toMatchObject({
      proof: preview.proof,
      report: { pocket: { wall: 17 } },
    })
    const save = { ...cad, kind: 'formSave' as const, proof: preview.proof }
    await expect(send({ ...save, proof: 'a'.repeat(64) })).rejects.toThrow('CAD 结果已变化')
    await expect(send({ ...save, form: { ...form, fit: { ...fit, depth: 2 } } })).rejects.toThrow(
      '草案已变化',
    )
    await writeFile(original, 'changed')
    await expect(send(save)).rejects.toThrow('原件已变化')
    await writeFile(original, source)
    expect(await readdir(dir)).not.toContain('V2.step')
    const saved = await send(save)
    expect(saved).toMatchObject({
      file: 'V2.step',
      hash: digest(await readFile(join(dir, 'V2.step'))),
    })
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(send(save)).rejects.toThrow('变化')
  })
}, 60000)

it.runIf(process.env.CCLINK_FORM_STEP)(
  'round trips a local STEP via real Blender and CAD in one work, resuming the same feature without stacking',
  async () => {
    await sample(process.env.CCLINK_FORM_STEP!, async ({ action, path: original, tasks, root }) => {
      const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
      const source = await action({ kind: 'inspectAssembly', path: original })
      if (source.kind !== 'inspectAssembly') throw Error('no source')
      const imported = await action({
        kind: 'import',
        path: original,
        setup: {
          title: '外形',
          goal: '核对',
          assembly: [
            {
              path: '结构/原件 A.STP',
              solid: 0,
              role: 'target',
              hash: source.hash,
              rotation: [0, 0, 0],
              offset: [0, 0, 0],
            },
          ],
        },
      })
      if (imported.kind !== 'import') throw Error('import')
      const { path } = imported
      const target = join(
        root,
        (await tasks.read(path, root)).document!.properties.resources.find(
          (r) => r.access === 'write',
        )!.path,
      )
      const read = (f: string) => readFile(join(target, f))
      let previous = ''
      const linked = process.env.CCLINK_FORM_LINKED
        ? outerForm.parse(JSON.parse(process.env.CCLINK_FORM_LINKED))
        : null
      if (linked && !linked.fit) throw Error('CCLINK_FORM_LINKED requires a speaker slot')
      for (const [n, rise] of (linked ? [linked.rise, -0.2] : [0.4, 0.55]).entries()) {
        const task = await tasks.read(path, root)
        const form = {
          point: JSON.parse(process.env.CCLINK_FORM_POINT ?? '[0,0,20]'),
          length: 3,
          width: 1.5,
          angle: 0,
          ...linked,
          ...(linked?.fit && n ? { fit: { ...linked.fit, depth: 0.25 } } : {}),
          rise,
        }
        const req = {
          path,
          expectedHash: task.hash,
          form,
          resume: !!n,
          previewHash: digest(await read('model.stl')),
        }
        const draft = await action({ kind: 'formDraft', ...req })
        if (draft.kind !== 'outerForm') throw Error('draft')
        const result = await action({ kind: 'formCad', ...req, draft: draft.proof })
        if (result.kind !== 'outerForm') throw Error('cad')
        expect(result.report?.rise).toBeCloseTo(rise, 3)
        if (linked) {
          console.info('Linked STEP readback', result.report)
          expect(result.report?.faces).toBeGreaterThan(1)
          expect(result.report?.samples).toBeGreaterThan(9)
          expect(result.report?.pocket?.overlapAfter).toBe(0)
          expect(result.report?.pocket?.wall).toBeGreaterThanOrEqual(linked.fit!.minWall)
        }
        const save = { kind: 'formSave' as const, ...req, draft: draft.proof, proof: result.proof }
        const saved = await action(save)
        if (saved.kind !== 'saveVersion') throw Error('save')
        expect(saved.file).toBe('V' + (n + 2) + '.step')
        expect(digest(await read('model.step'))).toBe(saved.hash)
        expect(digest(await read('base.step'))).toBe(saved.hash)
        expect((await tasks.read(path, root)).document?.properties.status).toBe('waiting')
        await expect(action(save)).rejects.toThrow('变化')
        if (n) expect(digest(await read('V2.step'))).toBe(previous)
        previous = saved.hash
      }
    })
  },
  process.env.CCLINK_FORM_LINKED ? 1800000 : 240000,
)
