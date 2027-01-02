import { ProjectFiles } from '../../fs/project-files'
import type { ProjectFileSource } from '../../fs/project-file-source'
import { designAccess, designRelative, designGuard, listDesigns } from './design-source'
import { modelUnsupported, remoteViewOnly } from '../../../shared/project-view'
import { inspectSteps } from './step-assembly'
import { benchTag, benchScope, validateBench } from '../../../shared/cad/cable-bench'
import { motionBlocked } from '../../../shared/cad/hinge'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import {
  type DesignAction,
  type DesignJob,
  type DesignResult,
  type FitRecord,
} from '../../../shared/cad/speaker-fit'
import { projectResourcePath } from '../../../shared/project-resource-path'
import type { FileService, AuthorizedFileSnapshot } from '../../fs/file-service'
import {
  workerExecutor,
  CAD_SCRIPT_TIMEOUT_MS,
  type CadScriptExecutor,
} from '../cad-script/service'
import type { DesignDocuments } from './design-documents'

import { designOuterForm, rememberFormBasis } from './step-form'
import { checkAssembly, saveStepVersion } from './step-assembly'
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const busy = new Set<string>()

// Picks are independent, even on identical STEP bytes. Admit one at a time
// before downloading a snapshot and hold the slot through worker termination.
const measurements = new Set<() => void>()
async function measureStep<T>(signal: AbortSignal, run: () => Promise<T>) {
  let start!: () => void
  const ready = new Promise<void>((resolve, reject) => {
    const cancel = () => {
      measurements.delete(start)
      reject(Error('测量已取消'))
    }
    start = () => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    measurements.add(start)
    if (measurements.size === 1) start()
    else signal.addEventListener('abort', cancel, { once: true })
  })
  await ready
  try {
    return await run()
  } finally {
    measurements.delete(start)
    measurements.values().next().value?.()
  }
}

/** Always operate on an authorized snapshot. A trial export never replaces the shell or agent revision. */
export async function designStep(
  files: FileService,
  tasks: DesignDocuments,
  root: string,
  action: DesignAction,
  signal: AbortSignal,
  execute: CadScriptExecutor = workerExecutor(join(__dirname, 'cad-script-worker.js')),
  project?: ProjectFileSource,
): Promise<DesignResult> {
  if (
    action.kind === 'listDesigns' ||
    action.kind === 'readDesign' ||
    action.kind === 'inspectAssembly' ||
    (action.kind === 'measure' && /\.ste?p$/i.test(action.path))
  ) {
    const source = project ?? new ProjectFiles(files).open({ kind: 'local', path: root })
    signal = source.scope(signal)
    const guard = () => designGuard(source, signal)
    if (action.kind === 'listDesigns') return listDesigns(source, signal, action.folder)
    const { canReadBinary } = await designAccess(source, signal)
    guard()
    if (action.kind === 'readDesign') {
      const { document, hash, data } = await tasks.read(action.path, root, source, signal)
      guard()
      const result: Extract<DesignResult, { kind: 'readDesign' }> = {
        kind: 'readDesign',
        document,
        hash,
        canReadBinary,
      }
      if (!canReadBinary) return { ...result, modelError: modelUnsupported }
      if (!action.view) return result
      const version = action.view.version
      const path = designRelative(source, action.path).replace(
        /design\.json$/,
        version ?? 'model.step',
      )
      try {
        const model = await inspectSteps(source, path, signal, execute, { data, version })
        guard()
        if (model.kind !== 'geometry') throw Error('模型返回结果无效')
        result.geometry = model.geometry
      } catch (e) {
        guard()
        result.modelError = e instanceof Error ? e.message : '模型读取失败'
      }
      const latest = await tasks.read(action.path, root, source, signal)
      guard()
      if (latest.hash !== hash) throw Error('设计清单已变化，请刷新')
      return result
    }
    if (!canReadBinary) throw Error(modelUnsupported)
    const path = designRelative(source, action.path)
    const result =
      action.kind === 'measure'
        ? await measureStep(signal, () =>
            inspectSteps(source, path, signal, execute, undefined, action),
          )
        : await inspectSteps(source, path, signal, execute)
    guard()
    if (result.kind === 'geometry') throw Error('模型返回结果无效')
    return result
  }
  if (project?.project.ref.kind === 'remote') throw Error(remoteViewOnly)
  if (action.kind === 'openBambu') {
    if (!project || !tasks.bambu) throw Error('打开服务不可用')
    return tasks.bambu.open(project, action.path, action.version.file, signal, action.version)
  }
  const key = join(root, relative(root, action.path))
  if (busy.has(key)) throw Error('该设计正在计算，请稍候')
  busy.add(key)
  try {
    signal.throwIfAborted()
    if (action.kind === 'migrate')
      return await tasks.migrate(root, action, signal, async (basePath, placement) => {
        const jobDir = await mkdtemp(join(tmpdir(), 'studio-migration-'))
        try {
          const r = await execute(
            {
              design: { kind: 'baseline', placement },
              basePath,
              jobDir,
              code: '',
              timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
            },
            signal,
          )
          if (!r.ok) throw Error('几何核验失败：' + r.message)
        } finally {
          await rm(jobDir, { recursive: true, force: true })
        }
      })
    if (action.kind === 'relink') {
      const { data, hash } = await tasks.read(action.path, root)
      if (hash !== action.expectedHash) throw Error('设计已变化，请重新核对')
      await tasks.validate(root, action.path, data, signal, action.replacement)
      if (action.replacement)
        await tasks.update(action.path, root, hash, (d) => Object.assign(d, data))
      return { kind: 'relink' }
    }
    const current = async () => {
      if (action.kind === 'import') throw Error('请选择设计')
      const snap = await tasks.read(action.path, root)
      if (snap.hash !== action.expectedHash) throw Error('设计已变化，请重新打开并核对')
      if (['formSave', 'export', 'bench', 'trial'].includes(action.kind))
        await tasks.validate(root, action.path, snap.data, signal)
      const { records, assembly, versions, trials } = snap.document
      const dir = join(root, snap.document.properties.resources[0].path)
      return { dir, records, assembly, versions, trials }
    }
    const context = action.kind === 'import' ? null : await current()
    if (action.kind === 'formDraft' || action.kind === 'formCad' || action.kind === 'formSave') {
      const { dir, assembly } = context!
      if (!assembly) throw Error('请从项目文件选择 STEP 并指定修改件')
      return await designOuterForm({
        files,
        tasks,
        root,
        dir,
        assembly,
        versions: context!.versions,
        action,
        signal,
        execute,
      })
    }
    if (action.kind === 'saveVersion' || action.kind === 'verifyVersion')
      return await saveStepVersion(files, tasks, root, context!.dir, action, signal, execute)
    if (action.kind === 'trial') {
      const record = context!.trials.at(-1)?.receipt
      if (!record || record.output !== action.output || record.file !== action.file)
        throw Error('请核对试装版本')
      const output = await files.createAuthorizedFileSnapshot(join(context!.dir, record.file))
      try {
        if (record.output !== output.hash) throw Error('试装件已被外部改动，请重新核对')
        await tasks.appendRecord(
          action.path,
          root,
          `实物试装 · ${action.outcome} · ${record.file} · SHA-256 ${record.output} · 批次/配件 ${action.batch} · ${action.note}`,
          action.expectedHash,
        )
        return { kind: 'trial' }
      } finally {
        await output.cleanup()
      }
    }
    const piece =
      action.kind === 'bench'
        ? action.scope.file
        : action.kind === 'motion'
          ? action.trial
          : undefined
    const trial =
      piece && piece !== 'model.step'
        ? context!.trials.map((t) => t.receipt).find((item) => item.file === piece)
        : undefined
    const hinge =
      action.kind === 'bench'
        ? action.scope.hinge
        : action.kind === 'motion'
          ? action.hinge
          : 'fit' in action
            ? action.fit.hinge
            : undefined
    if (
      piece &&
      piece !== 'model.step' &&
      (!trial ||
        !trial.fit.hinge?.cable ||
        JSON.stringify(hinge) !== JSON.stringify(trial.fit.hinge))
    )
      throw Error('试装件与软线设置不匹配，请重新选择')
    const path = context ? join(context.dir, trial?.file ?? 'model.step') : action.path
    const sourceRel = projectResourcePath.parse(relative(root, path).split(sep).join('/'))
    const source = await files.createAuthorizedFileSnapshot(path)
    let scratch: string | undefined
    let lid: AuthorizedFileSnapshot | undefined
    let frame: AuthorizedFileSnapshot | undefined
    try {
      if (action.kind === 'export' && source.hash !== action.input)
        throw Error('模型已改变，请重新预览')
      if (source.size > 64 * 1024 * 1024) throw Error('请提供 64 MB 以内的单件 STEP')
      if (trial && trial.output !== source.hash) throw Error('试装件已被外部改动，请重新核对')
      const cover = trial?.fit.lid ?? ('fit' in action ? action.fit.lid : undefined)
      if (cover) {
        const lidPath = join(root, projectResourcePath.parse(cover.path))
        lid = await files.createAuthorizedFileSnapshot(lidPath)
        if (lid.size > 64 * 1024 * 1024 || lid.hash === source.hash)
          throw Error('请选择独立的盖板 STEP，最大 64 MB')
      }
      if (hinge) {
        frame = await files.createAuthorizedFileSnapshot(
          join(root, projectResourcePath.parse(hinge.path)),
        )
        if (frame.size > 64 * 1024 * 1024 || frame.hash === source.hash || frame.hash === lid?.hash)
          throw Error('请选与镜腿及盖板不同的固定件，最大 64 MB')
      }
      if (trial && (trial.frameHash !== frame?.hash || trial.lidHash !== lid?.hash))
        throw Error('试装参照已改变，请复核镜框和盖板')
      const scope =
        hinge?.cable && frame
          ? benchScope.parse({
              file: trial?.file ?? 'model.step',
              shell: source.hash,
              frame: frame.hash,
              lid: lid?.hash,
              hinge,
            })
          : undefined
      if (action.kind === 'bench') {
        if (
          !scope ||
          scope.shell !== action.scope.shell ||
          scope.frame !== action.scope.frame ||
          scope.lid !== action.scope.lid
        )
          throw Error('结构或参照已变化，请重新检查软线')
        const { force, life } = validateBench(action.data, scope.hinge.angle)
        const created = new Date().toISOString()
        const payload = JSON.stringify({ scope, data: action.data, created }).replace(
          /[<>\u2028\u2029试]/g,
          (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
        )
        await source.verifyUnchanged()
        await frame!.verifyUnchanged()
        await lid?.verifyUnchanged()
        signal.throwIfAborted()
        if (files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间')
        const note = [
          '跨铰链软线试验',
          scope.file,
          force
            ? '采样峰值 ' +
              force.peak.force +
              ' N' +
              (force.issues.length ? '（待复核）' : '') +
              (force.over.length ? ' · 超限 ' + force.over.length + ' 点' : '')
            : '拉力未测',
          life ? '循环记录 ' + life.rows.length + ' 件' : '寿命未测',
        ].join(' · ')
        const saved = await tasks.appendRecord(
          action.path,
          root,
          note + benchTag + payload,
          action.expectedHash,
        )
        return { kind: 'bench', hash: saved.hash, created }
      }
      const setup = action.kind === 'import' ? action.setup : undefined
      const placement = setup?.assembly.find((item) => item.role === 'target')
      if (setup) {
        if (placement?.path !== sourceRel || placement.hash !== source.hash)
          throw Error('所选修改件已变化，请重新选择')
        await checkAssembly(files, root, setup.assembly, signal)
      }
      const design: DesignJob =
        action.kind === 'motion'
          ? { kind: 'motion', hinge: action.hinge, fit: trial?.fit }
          : action.kind === 'import'
            ? { kind: 'baseline', placement }
            : action.kind === 'surface'
              ? { kind: 'surface', point: action.point }
              : action.kind === 'measure'
                ? { kind: 'measure', axis: action.axis, point: action.point }
                : { kind: action.kind === 'check' ? 'check' : 'pocket', fit: action.fit }
      scratch = await mkdtemp(join(tmpdir(), 'studio-step-design-'))
      const result = await execute(
        {
          design,
          basePath: source.snapshotPath,
          lidPath: lid?.snapshotPath,
          framePath: frame?.snapshotPath,
          code: '',
          timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
          jobDir: scratch,
        },
        signal,
      )
      if (!result.ok) throw Error(result.message)
      if (files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间，请重新打开设计')
      await source.verifyUnchanged()
      await lid?.verifyUnchanged()
      await frame?.verifyUnchanged()
      signal.throwIfAborted()
      if (action.kind === 'import') {
        const name =
          /^model\.ste?p$/i.test(basename(path)) && dirname(path) !== root
            ? basename(dirname(path)).slice(0, 50) + ' 副本'
            : basename(path)
                .replace(/\.ste?p$/i, '')
                .slice(0, 88)
        const label =
          (setup?.title ?? name)
            .replace(/[^\p{L}\p{N} _-]/gu, '_')
            .trim()
            .slice(0, 60) || '零件'
        const folder = join(root, '产品设计')
        const dest = join(
          folder,
          placement?.adopted ? label + ' · V' + placement.adopted.version : label,
        )
        const stage = join(folder, '.import-' + randomUUID())
        if ((await files.readDir(root)).some((e) => e.name === '产品设计' && e.symbolicLink))
          throw Error('产品设计目录不能经过链接')
        if (
          await lstat(dest).then(
            () => true,
            (e) => {
              if (e.code === 'ENOENT') return false
              throw e
            },
          )
        ) {
          const existing = await tasks.read(join(dest, 'design.json'), root).catch(() => null)
          if (
            !setup &&
            existing &&
            !existing.data.assembly &&
            existing.data.source.path === sourceRel &&
            existing.data.source.hash === source.hash
          )
            return { kind: 'import', path: existing.path, title: existing.data.title }
          throw Error('零件目录已存在，请打开已有设计或为原件选择其他名称；不会覆盖已有文件')
        }
        const created: string[] = []
        let moved = false
        try {
          created.push(
            await files.publishAuthorizedFile(
              placement ? join(scratch, 'model.step') : source.snapshotPath,
              join(stage, 'model.step'),
            ),
          )
          created.push(
            await files.publishAuthorizedFile(join(scratch, 'model.stl'), join(stage, 'model.stl')),
          )
          await source.verifyUnchanged()
          signal.throwIfAborted()
          await files.rename(stage, dest)
          moved = true
          const title = setup?.title ?? name
          const task = await tasks.create(root, dest, {
            title,
            source: { path: sourceRel, hash: source.hash },
            assembly: setup?.assembly,
          })
          if (result.formBasis) rememberFormBasis(tasks, task.path, result.formBasis)
          return { kind: 'import', path: task.path, title }
        } catch (error) {
          const target = moved ? dest : stage
          await Promise.allSettled(created.map((f) => files.delete(join(target, basename(f)))))
          await files
            .assertWritableTarget(target)
            .then((p) => rmdir(p))
            .catch(() => {})
          throw error
        }
      }
      await current()
      if (action.kind === 'surface') {
        if (!result.surface) throw Error('未找到安装面')
        return { kind: 'surface', ...result.surface }
      }
      const frameStl =
        frame && action.kind !== 'export'
          ? (await readFile(join(scratch, 'frame.stl'))).toString('base64')
          : undefined
      const lidStl =
        lid && action.kind !== 'export'
          ? (await readFile(join(scratch, 'lid.stl'))).toString('base64')
          : undefined
      if (action.kind === 'motion') {
        if (!result.motion || !frameStl || (scope && !result.motion.cable))
          throw Error('缺少开合检查结果')
        const trialStl = trial
          ? (await readFile(join(scratch, 'trial.stl'))).toString('base64')
          : undefined
        return { kind: 'motion', motion: result.motion, frameStl, scope, trialStl, lidStl }
      }
      if (action.kind === 'measure')
        return { kind: 'measure', sections: result.sections ?? [], input: source.hash }
      if (action.kind === 'check') {
        if (!result.contact) throw Error('缺少实体配合检查结果')
        return { ...result.contact, lidStl, frameStl }
      }
      const report = result.fitReport
      if (!report) throw Error('缺少回读结果')
      if (hinge && !report.motion) throw Error('缺少候选开合报告')
      if (hinge?.cable && !report.motion?.cable) throw Error('缺少跨铰链软线检查结果')
      if (action.kind === 'export' && motionBlocked(report.motion))
        throw Error('开合有风险或尚未排除干涉，请调整再预览')
      const proof = hash(
        JSON.stringify([
          source.hash,
          lid?.hash,
          frame?.hash,
          action.fit,
          report,
          result.measurements,
        ]),
      )
      if (action.kind === 'preview') {
        const stl = (await readFile(join(scratch, 'model.stl'))).toString('base64')
        return { kind: 'preview', lidStl, frameStl, report, input: source.hash, proof, stl }
      }
      if (proof !== action.proof) throw Error('参数或计算结果改变，请重新预览')
      const file = '试装-' + (action.label || randomUUID()) + '.step'
      const step = join(scratch, 'model.step')
      const record: FitRecord = {
        file,
        input: source.hash,
        lidHash: lid?.hash,
        frameHash: frame?.hash,
        output: hash(await readFile(step)),
        fit: action.fit,
      }
      signal.throwIfAborted()
      const output = await files.publishAuthorizedFile(step, join(context!.dir, file))
      const check = await files.createAuthorizedFileSnapshot(output)
      try {
        if (check.hash !== record.output) throw Error('导出件回读不一致，请勿使用')
      } finally {
        await check.cleanup()
      }
      try {
        await tasks.trial(
          action.path,
          root,
          action.expectedHash,
          record,
          `仅供试配 · 中心余厚 ${report.wall} mm · ${report.closure ? '盖板静态检查 · 喇叭间距 ' + report.closure.speaker.distance + ' mm · 线束间距 ' + (report.closure.wire?.distance ?? '未建模') + ' mm' : '未选盖板'} · 手填合盖余量 ${report.coverGap === null ? '未核验' : report.coverGap + ' mm'} · ${report.motion ? '镜框开合 · ' + report.motion.parts.join('、') + ' · 抽测最小间距 ' + report.motion.worst.gap + ' mm' : '未检查镜框开合'} · ${report.motion?.cable ? '跨铰链软线 · 抽测最小单侧余量 ' + report.motion.cable.closest.clearance.toFixed(4) + ' mm' : '跨铰链软线未检查'} · 去料 ${report.removed} mm³ · `,
        )
        return { kind: 'export', record, path: output }
      } catch {
        return {
          kind: 'export',
          record,
          path: output,
          warning: '副本已生成，试装记录写入失败。请保留路径并核对 design.json。',
        }
      }
    } finally {
      await Promise.all([source.cleanup(), lid?.cleanup(), frame?.cleanup()])
      if (scratch) await rm(scratch, { recursive: true, force: true })
    }
  } finally {
    busy.delete(key)
  }
}
