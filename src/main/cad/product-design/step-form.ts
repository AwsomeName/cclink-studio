import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { FormFrame, FormCurves, FormReport } from '../../../shared/cad/outer-form'
import {
  cadScriptRevision,
  CAD_SCRIPT_REVISION_KIND,
  type CadScriptMeasurements,
  type CadScriptWorkerSuccess,
} from '../../../shared/cad/cad-script'
import {
  type DesignAction,
  type DesignJob,
  type DesignResult,
} from '../../../shared/cad/speaker-fit'
import {
  assemblyBaseline,
  instanceName,
  type AssemblyInstance,
} from '../../../shared/cad/product-design/assembly'
import { CAD_SCRIPT_TIMEOUT_MS, type CadScriptExecutor } from '../cad-script/service'
import { shapeInBlender } from '../product-shape/outer-form'
import type { FileService, AuthorizedFileSnapshot } from '../../fs/file-service'
import { checkAssembly } from './step-assembly'
import type { DesignDocuments } from './design-documents'

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
type Request = Extract<DesignAction, { kind: 'formDraft' | 'formCad' | 'formSave' }>
interface Context {
  files: FileService
  tasks: DesignDocuments
  root: string
  dir: string
  assembly: AssemblyInstance[]
  versions: import('../../../shared/cad/product-design/design-data').AdoptedVersion[]
  action: Request
  signal: AbortSignal
  execute: CadScriptExecutor
}

// One disposable, main-process-only preview per Studio service. It confers
// no write authority: every use goes through fresh authorized snapshots.
interface VerifiedCandidate {
  step: Buffer
  digest: string
  stl: Buffer
  proof: string
  report: FormReport
  engine: string
  measurements: CadScriptMeasurements
}
interface Exterior {
  bytes: Buffer
  digest: string
  report: FormReport
}
interface Preview {
  rise: number
  exterior?: Exterior
  key: string
  skinKey: string
  formFrame?: FormFrame
  reference: Buffer
  patch: Buffer
  rows: FormCurves
  backend: string
  draft: string
  candidate?: VerifiedCandidate
}
function draftProof(
  key: string,
  frame: FormFrame | undefined,
  rows: FormCurves,
  backend: string,
  reference: Buffer,
  patch: Buffer,
) {
  return hash(
    JSON.stringify([
      key,
      frame,
      rows,
      backend,
      hash(reference.subarray(80)),
      hash(patch.subarray(80)),
    ]),
  )
}
type Basis = NonNullable<CadScriptWorkerSuccess['formBasis']>
const imports = new WeakMap<
  DesignDocuments,
  { path: string; basis: Basis; timer: NodeJS.Timeout }
>()
export function rememberFormBasis(tasks: DesignDocuments, path: string, basis: Basis) {
  clearTimeout(imports.get(tasks)?.timer)
  const timer = setTimeout(() => imports.delete(tasks), 10 * 60 * 1000)
  timer.unref()
  imports.set(tasks, { path, basis, timer })
}
const previews = new WeakMap<DesignDocuments, { value: Preview; timer: NodeJS.Timeout }>()
function forget(tasks: DesignDocuments) {
  const entry = previews.get(tasks)
  if (entry) clearTimeout(entry.timer)
  previews.delete(tasks)
}
function remember(tasks: DesignDocuments, value: Preview) {
  const size =
    value.patch.length +
    value.reference.length +
    (value.exterior?.bytes.length ?? 0) +
    (value.candidate ? value.candidate.step.length + value.candidate.stl.length : 0)
  forget(tasks)
  if (size > 64 * 1024 * 1024) return
  const timer = setTimeout(() => previews.delete(tasks), 10 * 60 * 1000)
  timer.unref()
  previews.set(tasks, { value, timer })
}
export async function designOuterForm(ctx: Context): Promise<DesignResult> {
  const { files, tasks, root, dir, assembly, action, signal, execute } = ctx
  const { form, path, expectedHash } = action
  const history = ctx.versions
  const last = history.at(-1)
  const jobDir = await mkdtemp(join(tmpdir(), 'studio-outer-'))
  const snapshots: AuthorizedFileSnapshot[] = []
  const take = async (name: string) => {
    const s = await files.createAuthorizedFileSnapshot(join(dir, name))
    snapshots.push(s)
    if (s.size > 64 * 1024 * 1024) throw Error('造型文件超过 64 MB')
    return s
  }
  const verify = async () => {
    await checkAssembly(files, root, assembly, signal)
    for (const snap of snapshots) await snap.verifyUnchanged()
    if (
      (await tasks.read(path, root)).hash !== expectedHash ||
      files.getCurrentAccessRoot() !== root
    )
      throw Error('工作已切换或变化，请重新预览')
    signal.throwIfAborted()
  }
  try {
    const working = await take('model.step')
    const preview = await take('model.stl')
    if (preview.hash !== action.previewHash) throw Error('视图已过期，请重新打开工作件')
    const meta = await take('revision.json').catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    })
    const parent = meta
      ? cadScriptRevision.parse(JSON.parse(await readFile(meta.snapshotPath, 'utf8')))
      : null
    if (
      (parent && parent.id !== last?.revision) ||
      (parent && (parent.outputHash !== working.hash || parent.previewHash !== preview.hash)) ||
      (last && (working.hash !== last.hash || (await take(last.file)).hash !== last.hash))
    )
      throw Error('请先核对并保存当前 CAD 修改，再调整外形')
    const prior = parent?.outerForm
    if (
      action.resume &&
      (!prior || (prior.form.rise !== 0 && form.point.some((x, i) => x !== prior.form.point[i])))
    )
      throw Error('原外形锚点已变化')
    // Repeat edits replace the previous rise on its immutable input, never add it twice.
    const source = action.resume ? await take('form-' + prior!.source + '.step') : working
    if (action.resume && source.hash !== prior!.source) throw Error('外形基准已变化，请重新点选')
    const reference = async (rel?: string) => {
      if (!rel) return undefined
      const file = join(root, rel)
      if ((await realpath(file)) !== join(await realpath(root), rel)) throw Error('参照不支持链接')
      const snap = await files.createAuthorizedFileSnapshot(file)
      snapshots.push(snap)
      if (snap.size > 64 * 1024 * 1024 || snap.hash === source.hash || snap.hash === working.hash)
        throw Error('请提供独立盖板或镜框 STEP，最大 64 MB')
      return snap
    }
    const lid = await reference(form.fit?.lid?.path)
    const frame = await reference(form.fit?.hinge?.path)
    if (lid && lid.hash === frame?.hash) throw Error('请使用不同的镜框与盖板')
    const imported = imports.get(tasks)
    const basis =
      imported?.path === path &&
      imported.basis.step === source.hash &&
      imported.basis.mesh === preview.hash
        ? imported.basis
        : undefined
    const run = async (design: DesignJob, basePath = source.snapshotPath) => {
      const result = await execute(
        {
          design,
          formBasis: design.kind === 'formFrame' ? basis : undefined,
          basePath,
          lidPath: lid?.snapshotPath,
          framePath: frame?.snapshotPath,
          jobDir,
          code: '',
          timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
        },
        signal,
      )
      if (!result.ok) throw Error(result.message)
      return result
    }
    const identity = [
      root,
      path,
      dir,
      expectedHash,
      action.resume,
      working.hash,
      preview.hash,
      meta?.hash,
      source.hash,
      lid?.hash,
      frame?.hash,
    ]
    const key = hash(JSON.stringify([...identity, form]))
    // Keep the reference mesh and tangent grid when adjusting just the amount
    // or slot depth. A new point, footprint, orientation or fit needs new checks.
    const skinKey = hash(
      JSON.stringify([
        root,
        dir,
        path,
        source.hash,
        lid?.hash,
        frame?.hash,
        { ...form, rise: !!form.rise, fit: form.fit && { ...form.fit, depth: undefined } },
      ]),
    )
    const priorPreview = previews.get(tasks)?.value
    if (
      action.kind !== 'formDraft' &&
      priorPreview &&
      priorPreview.key !== key &&
      action.draft === priorPreview.draft
    )
      throw Error('外形草案已变化，请刷新 Blender 预览')
    const createPreview = async (): Promise<Preview> => {
      const reuse = priorPreview?.skinKey === skinKey ? priorPreview : undefined
      if (reuse && reuse.rise === form.rise) {
        // Slot depth does not affect the Blender patch. Carry forward only
        // the uncut, verified exterior. All pocket checks run again.
        const { formFrame, rows, backend, reference, patch, exterior } = reuse
        return {
          key,
          skinKey,
          rise: form.rise,
          formFrame,
          rows,
          backend,
          reference,
          patch,
          exterior,
          draft: draftProof(key, formFrame, rows, backend, reference, patch),
        }
      }
      const formFrame = form.rise
        ? (reuse?.formFrame ?? (await run({ kind: 'formFrame', form })).formFrame)
        : undefined
      if (form.rise && !formFrame) throw Error('缺少外形基准')
      const meshPath = join(jobDir, 'reference.stl')
      if (formFrame && (reuse || basis))
        await writeFile(meshPath, reuse?.reference ?? (await readFile(preview.snapshotPath)))
      const { rows, backend } = formFrame
        ? await shapeInBlender(jobDir, form, formFrame, signal)
        : { rows: [], backend: 'CAD' }
      const reference = formFrame
        ? (reuse?.reference ?? (await readFile(meshPath)))
        : Buffer.alloc(0)
      const patch = formFrame ? await readFile(join(jobDir, 'draft.stl')) : Buffer.alloc(0)
      const draft = draftProof(key, formFrame, rows, backend, reference, patch)
      return { key, skinKey, rise: form.rise, formFrame, reference, patch, rows, backend, draft }
    }
    const selection = priorPreview?.key === key ? priorPreview : await createPreview()
    const { draft, backend, rows, formFrame } = selection
    const common = { kind: 'outerForm' as const, backend, input: source.hash }
    if (action.kind === 'formDraft') {
      await verify()
      remember(tasks, selection)
      return {
        ...common,
        proof: draft,
        stl: selection.patch.toString('base64'),
        reference:
          action.resume && form.rise !== 0 ? selection.reference.toString('base64') : undefined,
      }
    }
    if (action.draft !== draft) throw Error('外形草案已变化，请刷新 Blender 预览')
    const build = async (): Promise<{ candidate: VerifiedCandidate; exterior?: Exterior }> => {
      const exteriorPath = join(jobDir, 'exterior.step')
      const cached = selection.exterior
      if (cached) {
        if (!form.fit || !form.rise || hash(cached.bytes) !== cached.digest)
          throw Error('外壁基准已变化，请重新预览')
        await writeFile(exteriorPath, cached.bytes, { flag: 'wx' })
      }
      const built = cached
        ? await run({ kind: 'formBuild', form: { ...form, rise: 0 }, curves: [] }, exteriorPath)
        : await run({ kind: 'formBuild', form, curves: rows, frame: formFrame })
      const { formReport, engine, measurements } = built
      if (
        !formReport ||
        (form.fit && !formReport.pocket) ||
        !measurements.valid ||
        measurements.solidCount !== 1
      )
        throw Error('缺少外形回读检查')
      const report = cached ? { ...cached.report, pocket: formReport.pocket } : formReport
      let exterior = cached
      if (!cached && form.rise && form.fit) {
        const bytes = await readFile(exteriorPath).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e
          return undefined
        })
        if (bytes)
          exterior = { bytes, digest: hash(bytes), report: { ...report, pocket: undefined } }
      }
      const stl = await readFile(join(jobDir, 'model.stl'))
      const step = await readFile(join(jobDir, 'model.step'))
      const digest = hash(step)
      const data = step.indexOf('\nDATA;')
      if (data < 0) throw Error('STEP 数据段缺失')
      const proof = hash(
        JSON.stringify([
          draft,
          engine,
          measurements,
          report,
          hash(stl.subarray(80)),
          hash(step.subarray(data)),
        ]),
      )
      return { candidate: { report, engine, measurements, stl, step, digest, proof }, exterior }
    }
    const { candidate: built, exterior } = selection.candidate
      ? { candidate: selection.candidate, exterior: selection.exterior }
      : await build()
    const { stl, step, digest, proof, report } = built
    await verify()
    if (action.kind === 'formCad') {
      remember(tasks, { ...selection, candidate: built, exterior })
      return { ...common, proof, report: structuredClone(report), stl: stl.toString('base64') }
    }
    if (action.proof !== proof || hash(step) !== digest)
      throw Error('CAD 结果已变化，请重新核对结构')
    const id = randomUUID()
    const file =
      'V' + (last ? Number(last.file.slice(1, -5)) + 1 : assemblyBaseline(assembly) + 1) + '.step'
    const code = '// 已采纳的 Blender 外形与原内部结构已固化至 base.step\nreturn base\n'
    const brief = [
      report.rise &&
        'Blender ' +
          (report.rise > 0 ? '外扩 ' : '内收 ') +
          Math.abs(report.rise) +
          ' mm · ' +
          form.length +
          ' × ' +
          form.width +
          ' mm · ' +
          (report.faces && report.faces > 1 ? '跨 ' + report.faces + ' 面 · ' : '') +
          report.samples +
          ' 点最大偏差 ' +
          report.deviation +
          ' mm',
      report.pocket &&
        '喇叭槽深 ' +
          report.pocket.depth +
          ' mm · 中心余厚 ' +
          report.pocket.wall +
          ' mm · 喇叭重叠 ' +
          report.pocket.overlapAfter +
          ' mm³',
    ]
      .filter(Boolean)
      .join(' · ')
    const revision = cadScriptRevision.parse({
      kind: CAD_SCRIPT_REVISION_KIND,
      id,
      parentId: parent?.id ?? null,
      partName: instanceName(assembly.find((i) => i.role === 'target')!).slice(0, 60),
      generation: (parent?.generation ?? 0) + 1,
      brief,
      createdAt: new Date().toISOString(),
      outputHash: digest,
      previewHash: hash(stl),
      codeHash: hash(code),
      base: { sourcePath: relative(root, join(dir, file)), hash: digest },
      outerForm: { form, source: source.hash },
      engine: form.rise ? 'Blender ' + backend + ' / ' + built.engine : built.engine,
      measurements: built.measurements,
    })
    const updates: Record<string, Buffer | string> = {
      'base.step': step,
      'model.js': code,
      'model.stl': stl,
      'model.step': step,
      'revision.json': JSON.stringify(revision, null, 2),
    }
    const originals = new Map<string, AuthorizedFileSnapshot>([
      ['model.step', working],
      ['model.stl', preview],
    ])
    if (meta) {
      originals.set('revision.json', meta)
      const js = await take('model.js')
      const base = await take('base.step')
      if (js.hash !== parent!.codeHash || base.hash !== parent!.base?.hash)
        throw Error('建模脚本或基体已变动，请重新核对')
      originals.set('model.js', js)
      originals.set('base.step', base)
    }
    await verify()
    const created: string[] = []
    const backups = new Map<string, string>()
    let committed = false
    try {
      if (!action.resume) {
        const name = 'form-' + source.hash + '.step'
        created.push(await files.publishAuthorizedFile(source.snapshotPath, join(dir, name)))
      }
      created.push(await files.writeAuthorizedFile(join(dir, file), step, { exclusive: true }))
      if ((await take(file)).hash !== digest) throw Error('版本回读不一致')
      for (const [name, data] of Object.entries(updates)) {
        const dest = join(dir, name)
        const existing = originals.get(name)
        if (existing) {
          await existing.verifyUnchanged()
          const backup = join(dir, '.' + id + '-' + name)
          await files.rename(dest, backup)
          backups.set(dest, backup)
        }
        created.push(await files.writeAuthorizedFile(dest, data, { exclusive: true }))
        if ((await take(name)).hash !== hash(data)) throw Error('工作件写入不一致')
      }
      await checkAssembly(files, root, assembly, signal)
      signal.throwIfAborted()
      if (files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间')
      await lid?.verifyUnchanged()
      await frame?.verifyUnchanged()
      await tasks.adopt(path, root, expectedHash, {
        file,
        revision: id,
        hash: digest,
        detail: brief,
      })
      if (previews.get(tasks)?.value.key === key)
        remember(tasks, { ...selection, exterior, candidate: undefined })
      committed = true
      return { kind: 'saveVersion', file, hash: digest }
    } finally {
      if (committed) await Promise.allSettled([...backups.values()].map((p) => files.delete(p)))
      else {
        await Promise.allSettled(created.map((p) => files.delete(p)))
        for (const [dest, backup] of backups) await files.rename(backup, dest)
      }
    }
  } finally {
    await Promise.allSettled(snapshots.map((s) => s.cleanup()))
    await rm(jobDir, { recursive: true, force: true })
  }
}
