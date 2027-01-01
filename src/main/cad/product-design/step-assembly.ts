import type { AssemblyPreview, DesignGeometry } from '../../../shared/cad/speaker-fit'
import type { DesignData } from '../../../shared/cad/product-design/design-data'
import type { ProjectFileSource, ProjectFileStat } from '../../fs/project-file-source'
import { StepProjections, stepLimit } from '../remote-step-conversion'
import { designGuard } from './design-source'

import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, mkdir, lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cadScriptRevision } from '../../../shared/cad/cad-script'
import { type DesignAction, type DesignResult } from '../../../shared/cad/speaker-fit'
import { type AssemblyInstance } from '../../../shared/cad/product-design/assembly'
import type { FileService, AuthorizedFileSnapshot } from '../../fs/file-service'
import type { DesignDocuments } from './design-documents'

export async function checkAssembly(
  files: FileService,
  root: string,
  items: AssemblyInstance[],
  signal: AbortSignal,
) {
  const hashes = new Map<string, string>()
  const realRoot = await realpath(root)
  for (const item of items) {
    signal.throwIfAborted()
    if (!hashes.has(item.path)) {
      const path = join(root, item.path)
      if ((await realpath(path)) !== join(realRoot, item.path))
        throw Error('请选择项目中的 STEP 原件，不支持链接')
      const snap = await files.createAuthorizedFileSnapshot(path)
      try {
        hashes.set(item.path, snap.hash)
      } finally {
        await snap.cleanup()
      }
    }
    if (hashes.get(item.path) !== item.hash) throw Error('装配原件已变化，请重新核对：' + item.path)
  }
}

import { tmpdir } from 'node:os'
import { nextVersion } from '../../../shared/cad/product-design/design-data'
import { CAD_SCRIPT_TIMEOUT_MS, type CadScriptExecutor } from '../cad-script/service'
export async function saveStepVersion(
  files: FileService,
  tasks: DesignDocuments,
  root: string,
  dir: string,
  action: Extract<DesignAction, { kind: 'saveVersion' | 'verifyVersion' }>,
  signal: AbortSignal,
  execute: CadScriptExecutor,
): Promise<DesignResult> {
  const { path, expectedHash, wall } = action
  const { data, hash } = await tasks.read(path, root)
  if (hash !== expectedHash) throw Error('设计已变化，请重新打开核对')
  const file = 'V' + nextVersion(data) + '.step'
  const jobDir = await mkdtemp(join(tmpdir(), 'studio-version-'))
  const snapshots: AuthorizedFileSnapshot[] = []
  async function take(name: string) {
    const target = join(dir, name)
    if (!(await lstat(target)).isFile()) throw Error('请使用普通文件：' + name)
    const snap = await files.createAuthorizedFileSnapshot(target)
    snapshots.push(snap)
    return snap
  }
  try {
    const step = await take('model.step')
    const preview = await take('model.stl')
    const meta = await take('revision.json').catch((e) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
    const revision = meta
      ? cadScriptRevision.parse(JSON.parse(await readFile(meta.snapshotPath, 'utf8')))
      : null
    if (
      !revision &&
      (data.initialCopy?.step !== step.hash || data.initialCopy.preview !== preview.hash)
    )
      throw Error('缺少与工作副本匹配的修订记录，请重新生成候选')
    if (
      revision &&
      (revision.outputHash !== step.hash ||
        revision.previewHash !== preview.hash ||
        !revision.measurements.valid ||
        revision.measurements.solidCount !== 1)
    )
      throw Error('预览与 STEP 不一致，请重新生成候选')
    if (data.versions.some((v) => v.hash === step.hash || v.revision === revision?.id))
      throw Error('已采纳该版本，请先修改工作副本')
    const proof = createHash('sha256')
      .update(JSON.stringify([hash, step.hash, preview.hash, meta?.hash, wall]))
      .digest('hex')
    if (
      action.kind === 'saveVersion' &&
      (proof !== action.proof || (revision && revision.id !== action.revision))
    )
      throw Error('候选已变化，请重新核验几何')
    await tasks.validate(root, path, data, signal)
    const references: string[] = []
    for (const placement of data.assembly ?? []) {
      if (placement.role !== 'reference') continue
      const folder = join(jobDir, String(references.length))
      await mkdir(folder)
      await tasks.inspectFile(
        root,
        join(root, placement.path),
        placement.hash,
        async (basePath) => {
          const r = await execute(
            {
              design: { kind: 'baseline', placement },
              code: '',
              basePath,
              jobDir: folder,
              timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
            },
            signal,
          )
          if (!r.ok) throw Error(r.message)
        },
      )
      references.push(join(folder, 'model.step'))
    }
    const result = await execute(
      {
        design: { kind: 'verify', references, wall },
        code: '',
        basePath: step.snapshotPath,
        jobDir,
        timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
      },
      signal,
    )
    if (!result.ok) throw Error(result.message)
    for (const snap of snapshots) await snap.verifyUnchanged()
    await tasks.validate(root, path, data, signal)
    if (files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间')
    if (action.kind === 'verifyVersion')
      return {
        kind: 'verifyVersion',
        file,
        proof,
        revision: revision?.id ?? randomUUID(),
        measurements: result.measurements,
      }
    const output = await files.publishAuthorizedFile(step.snapshotPath, join(dir, file))
    try {
      const check = await take(file)
      if (check.hash !== step.hash) throw Error('保存后校验失败')
      await tasks.adopt(path, root, expectedHash, {
        file,
        revision: action.revision,
        hash: step.hash,
        detail: revision?.brief,
      })
    } catch (error) {
      const disk = await files.createAuthorizedFileSnapshot(output)
      try {
        if (disk.hash === step.hash) await files.delete(output)
      } finally {
        await disk.cleanup()
      }
      throw error
    }
    return { kind: 'saveVersion', file, hash: step.hash }
  } finally {
    await Promise.all(snapshots.map((s) => s.cleanup()))
    await rm(jobDir, { recursive: true, force: true })
  }
}

const solids = new StepProjections<AssemblyPreview['parts']>()

// Pin metadata for the entire set before the first download, verify every
// snapshot, then close the interval by checking all versions once more.
export async function inspectSteps(
  source: ProjectFileSource,
  path: string,
  signal: AbortSignal,
  execute: CadScriptExecutor,
  design?: { data: DesignData; version?: string },
  measure?: Extract<DesignAction, { kind: 'measure' }>,
): Promise<
  | Extract<DesignResult, { kind: 'inspectAssembly' | 'measure' }>
  | { kind: 'geometry'; geometry: DesignGeometry }
> {
  const guard = () => designGuard(source, signal)
  const items = design?.data.assembly ?? []
  const version = design?.data.versions.find((v) => v.file === design.version)
  if (design?.version && !version) throw Error('版本未登记，请刷新设计')
  const paths = new Set([path, ...items.map((item) => item.path)])
  const stats = new Map<string, ProjectFileStat>()
  const inspectStat = async (key: string) => {
    const meta = await source.stat(key, signal)
    guard()
    if (!meta?.version || meta.size === undefined) throw Error(key + ' 无法核对文件版本')
    if (meta.size > stepLimit) throw Error(key + ' 超过单个 STEP 64 MiB 上限')
    const before = stats.get(key)
    if (before && (meta.version !== before.version || meta.size !== before.size))
      throw Error('装配文件已变化，请刷新：' + key)
    stats.set(key, meta)
  }
  async function checkSet() {
    const queue = [...paths]
    while (queue.length) {
      guard()
      await Promise.all(queue.splice(0, 4).map(inspectStat))
      guard()
    }
  }
  await checkSet()
  guard()
  let total = 0
  const selected = new Map<string, AssemblyPreview['parts'][number]>()
  let first: AssemblyPreview | undefined
  for (const key of paths) {
    guard()
    // The first reader lends its snapshot directory to the shared worker.
    // Keep cancellation live during download and verification, but never
    // remove the worker's input or outputs while other readers need them.
    const input = new AbortController()
    let building = false
    const cancel = () => {
      if (!building) input.abort(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    let cleanup: AuthorizedFileSnapshot['cleanup'] | undefined
    try {
      const snap = await source.snapshot(key, stepLimit, input.signal)
      cleanup = snap.cleanup
      guard()
      if (snap.size !== stats.get(key)?.size) throw Error(key + ' 未完整读取')
      if (key === path && version && version.hash !== snap.hash)
        throw Error('版本文件已变化：' + key)
      const placements = items.filter((i) => i.path === key)
      if (placements.some((i) => i.hash !== snap.hash)) throw Error('装配原件已变化：' + key)
      const job = {
        basePath: snap.snapshotPath,
        jobDir: dirname(snap.snapshotPath),
        code: '',
        timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
      }
      if (measure) {
        if (
          snap.hash !== measure.expectedHash ||
          (measure.placement &&
            (measure.placement.path !== key || measure.placement.hash !== snap.hash))
        )
          throw Error('模型已变化，请刷新后重新测量')
        const result = await execute(
          {
            ...job,
            design: {
              kind: 'measure',
              axis: measure.axis,
              point: measure.point,
              placement: measure.placement,
            },
          },
          signal,
        )
        guard()
        if (!result.ok) throw Error(result.message)
        await snap.verifyUnchanged()
        guard()
        return { kind: 'measure', input: snap.hash, sections: result.sections ?? [] }
      }
      const { value: parts } = await solids.convert(
        source.project.key,
        key,
        snap.hash,
        async (_, workerSignal) => {
          building = true
          try {
            const result = await execute(
              { ...job, design: { kind: 'inspectAssembly' } },
              workerSignal,
            )
            designGuard(source, workerSignal)
            if (!result.ok) throw Error(result.message)
            if (!result.assemblySizes?.length || result.assemblySizes.length > 32)
              throw Error('请选择包含 1–32 个实体的 STEP')
            const value: AssemblyPreview['parts'] = []
            let size = 0
            for (const [i, bounds] of result.assemblySizes.entries()) {
              const bytes = await readFile(join(job.jobDir, i + '.stl'), { signal: workerSignal })
              designGuard(source, workerSignal)
              size += bytes.length
              if (size > stepLimit) throw Error('装配网格超过 64 MiB')
              value.push({ size: bounds, stl: bytes.toString('base64') })
            }
            return { value, size: value.reduce((n, p) => n + p.stl.length, 0) }
          } finally {
            building = false
            if (signal.aborted) await snap.cleanup()
          }
        },
        async () => {
          guard()
          await snap.verifyUnchanged()
          guard()
        },
        signal,
      )
      guard()
      if (key === path) first = { hash: snap.hash, parts }
      for (const placement of placements) {
        const mesh = parts[placement.solid]
        if (!mesh) throw Error(key + ' 缺少指定实体')
        selected.set(key + '#' + placement.solid, mesh)
        total += Buffer.byteLength(mesh.stl, 'base64')
      }
      if (key === path && design) total += Buffer.byteLength(parts[0].stl, 'base64')
      if (total > stepLimit) throw Error('装配网格超过 64 MiB，请分组查看')
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!building) await cleanup?.()
    }
    guard()
  }
  await checkSet()
  guard()
  if (!design) return { kind: 'inspectAssembly', ...first! }
  if (first!.parts.length !== 1) throw Error('设计工作件必须为单实体 STEP')
  return {
    kind: 'geometry',
    geometry: {
      path,
      hash: first!.hash,
      target: first!.parts[0],
      instances: items.map((i) => selected.get(i.path + '#' + i.solid)!),
    },
  }
}
