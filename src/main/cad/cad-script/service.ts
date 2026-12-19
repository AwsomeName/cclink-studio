import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  CAD_SCRIPT_FOLDER,
  CAD_SCRIPT_REVISION_KIND,
  cadScriptRequest,
  cadScriptRevision,
  cadScriptVersionLabel,
  type CadScriptRequest,
  type CadScriptRevision,
  type CadScriptWorkerResult,
} from '../../../shared/cad/cad-script'
import type { AuthorizedFileSnapshot, FileService } from '../../fs/file-service'
import { FORM_PHASE_WALL_MS, formPhases, type FormPhase } from './form-phases'
import type { CadScriptJob } from './runner'

export const CAD_SCRIPT_TIMEOUT_MS = 90_000

export type CadScriptExecutor = (
  job: CadScriptJob,
  signal: AbortSignal,
) => Promise<CadScriptWorkerResult>

/** Runs each script in a throwaway worker so a runaway or crashing script cannot hang Studio. */
export function workerExecutor(workerPath: string): CadScriptExecutor {
  return (job, signal) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const worker = new Worker(workerPath, {
        workerData: job,
        resourceLimits: { maxOldGenerationSizeMb: 1024, stackSizeMb: 16 },
        stdout: true,
        stderr: true,
      })
      worker.unref()
      let settled = false
      const finish = (error: Error | null, result?: CadScriptWorkerResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        void worker.terminate().finally(() => (error ? reject(error) : resolve(result!)))
      }
      const onAbort = () => finish(new Error('建模已取消'))
      const form = job.design?.kind === 'formBuild' && !job.code ? job.design.form : null
      let phase = form?.rise === 0 ? formPhases.indexOf('开槽及槽底核对') : 0
      const timer = setTimeout(
        () =>
          finish(
            new Error(
              form
                ? `「${formPhases[phase]}」等待超过 ${FORM_PHASE_WALL_MS / 1000} 秒，已停止。请缩小选区或稍后再试。`
                : `建模脚本运行超过 ${CAD_SCRIPT_TIMEOUT_MS / 1000} 秒已停止。检查是否有死循环，或减少阵列数量和曲面细分。`,
            ),
          ),
        form ? FORM_PHASE_WALL_MS : CAD_SCRIPT_TIMEOUT_MS,
      )
      signal.addEventListener('abort', onAbort, { once: true })
      worker.on('message', (result: CadScriptWorkerResult | FormPhase) => {
        if (settled) return
        if (typeof result !== 'string') return finish(null, result)
        // Only advance once per completed check. Agent scripts always have a
        // single deadline, and linked edits are bounded by the fixed stage list.
        if (!form || result !== formPhases[phase + 1] || (!form.fit && result === '开槽及槽底核对'))
          return finish(new Error('外形重建检查顺序异常，已停止'))
        phase++
        timer.refresh()
      })
      worker.once('error', (error) =>
        finish(new Error(`建模进程失败或超出内存上限：${error.message}`)),
      )
      worker.once('exit', () => finish(new Error('建模进程意外退出（可能超出内存上限）')))
    })
}

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export class CadScriptService {
  private readonly lifetime = new AbortController()

  constructor(
    private readonly files: FileService,
    private readonly executor: CadScriptExecutor,
  ) {}

  destroy(): void {
    this.lifetime.abort()
  }

  async execute(params: Record<string, unknown>, root: string, abort?: AbortSignal) {
    const signal = abort ? AbortSignal.any([abort, this.lifetime.signal]) : this.lifetime.signal
    const input = cadScriptRequest.parse(params)
    if (input.partDir) return this.executeInPlace(input, root, signal)
    const versionsRoot = join(root, CAD_SCRIPT_FOLDER)
    const id = randomUUID()
    const folder = join(versionsRoot, id)
    const staging = join(versionsRoot, '.building-' + id)
    const scratch = await mkdtemp(join(tmpdir(), 'cclink-cad-script-'))
    const snapshots: AuthorizedFileSnapshot[] = []
    const stagedFiles: string[] = []
    let stagingStarted = false
    try {
      let parent: CadScriptRevision | null = null
      if (input.sourceId) {
        const manifest = await this.files.createAuthorizedFileSnapshot(
          join(versionsRoot, input.sourceId, 'revision.json'),
        )
        snapshots.push(manifest)
        const parsed = cadScriptRevision.safeParse(
          JSON.parse(await readFile(manifest.snapshotPath, 'utf8')),
        )
        if (!parsed.success) throw new Error('sourceId 指向的不是 cad_run_script 生成的版本')
        if (parsed.data.id !== input.sourceId) throw new Error('文件夹和版本 ID 不一致')
        parent = parsed.data
      }

      let base: CadScriptRevision['base'] = null
      const basePath = join(scratch, 'base.step')
      if (input.baseStepPath) {
        const source = await this.files.assertReadableFile(input.baseStepPath)
        if (!['.step', '.stp'].includes(extname(source).toLowerCase()))
          throw new Error('baseStepPath 必须是 .step 或 .stp 文件')
        const snapshot = await this.files.createAuthorizedFileSnapshot(source)
        snapshots.push(snapshot)
        await copyFile(snapshot.snapshotPath, basePath)
        base = { sourcePath: relative(root, source) || source, hash: snapshot.hash }
      } else if (parent?.base) {
        const snapshot = await this.files.createAuthorizedFileSnapshot(
          join(versionsRoot, parent.id, 'base.step'),
        )
        snapshots.push(snapshot)
        if (snapshot.hash !== parent.base.hash)
          throw new Error('父版的基体 STEP 已在外部被改动；请重新指定 baseStepPath')
        await copyFile(snapshot.snapshotPath, basePath)
        base = parent.base
      }

      const partName = input.partName ?? parent?.partName
      if (!partName) throw new Error('新零件需要提供 partName，例如「底座」')

      const result = await this.executor(
        {
          code: input.code,
          jobDir: scratch,
          basePath: base ? basePath : undefined,
          timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
        },
        signal,
      )
      if (!result.ok) {
        const logs = result.logs.length ? `\n脚本输出：\n${result.logs.slice(-10).join('\n')}` : ''
        throw new Error(`建模失败，未生成新版本：${result.message}${logs}`)
      }

      const revision = cadScriptRevision.parse({
        kind: CAD_SCRIPT_REVISION_KIND,
        id,
        parentId: parent?.id ?? null,
        partName,
        generation: (parent?.generation ?? 0) + 1,
        brief: input.brief,
        codeHash: sha256(input.code),
        base,
        engine: result.engine,
        createdAt: new Date().toISOString(),
        measurements: result.measurements,
      })
      await writeFile(join(scratch, 'model.js'), input.code)
      await writeFile(join(scratch, 'revision.json'), JSON.stringify(revision, null, 2))
      const artifacts = ['model.step', 'model.stl', 'model.js', 'revision.json']
      if (base) artifacts.push('base.step')

      signal.throwIfAborted()
      stagingStarted = true
      for (const name of artifacts)
        stagedFiles.push(
          await this.files.publishAuthorizedFile(join(scratch, name), join(staging, name)),
        )
      for (const source of snapshots) await source.verifyUnchanged()
      signal.throwIfAborted()
      await this.files.rename(staging, folder)
      stagingStarted = false

      return {
        kind: 'cad-script-result' as const,
        success: true as const,
        versionId: id,
        versionLabel: cadScriptVersionLabel(revision),
        parentId: revision.parentId,
        outputPath: join(folder, 'model.stl'),
        stepPath: join(folder, 'model.step'),
        scriptPath: join(folder, 'model.js'),
        files: artifacts.map((name) => join(folder, name)),
        measurements: revision.measurements,
        base: revision.base,
        logs: result.logs,
        note: '尺寸由 OpenCascade 从实体实测。请让用户看预览确认形状是否符合预期，再继续下一版。',
      }
    } finally {
      if (stagingStarted) {
        await Promise.allSettled(stagedFiles.map((file) => this.files.delete(file)))
        await this.files
          .assertWritableTarget(staging)
          .then((path) => rmdir(path))
          .catch(() => undefined)
      }
      await Promise.allSettled(snapshots.map((source) => source.cleanup()))
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /**
   * 零件修改短工作（W4, ADR 0035）: replaces the part's files in its own directory. Git keeps the
   * old shape, so no version folder is created. New files are staged next to the old ones first;
   * the old ones are replaced only after everything was built and the sources are unchanged.
   */
  private async executeInPlace(input: CadScriptRequest, root: string, signal: AbortSignal) {
    if (input.sourceId) throw new Error('partDir 不能和 sourceId 同时使用')
    const requested = input.partDir!
    const partDir = await this.files.assertWritableTarget(
      isAbsolute(requested) ? requested : join(root, requested),
    )
    if (!(await this.files.isDirectory(partDir))) throw new Error(`partDir 不是目录：${requested}`)
    const id = randomUUID()
    const scratch = await mkdtemp(join(tmpdir(), 'cclink-cad-script-'))
    const snapshots: AuthorizedFileSnapshot[] = []
    const staged: Array<{ from: string; to: string }> = []
    const exists = (name: string) =>
      this.files
        .stat(join(partDir, name))
        .then((info) => info.type === 'file')
        .catch(() => false)
    const snapshot = async (name: string) => {
      const taken = await this.files.createAuthorizedFileSnapshot(join(partDir, name))
      snapshots.push(taken)
      return taken
    }
    let swapping = false
    try {
      if (!(await exists('model.step')))
        throw new Error('partDir 里没有 model.step，不是可修改的零件目录')
      // Guards the replacement: an outside change to the current shape stops the swap.
      await snapshot('model.step')

      let parent: CadScriptRevision | null = null
      if (await exists('revision.json')) {
        const manifest = await snapshot('revision.json')
        const parsed = cadScriptRevision.safeParse(
          JSON.parse(await readFile(manifest.snapshotPath, 'utf8')),
        )
        parent = parsed.success ? parsed.data : null
      }

      let base: CadScriptRevision['base'] = null
      let writeBase = false
      const basePath = join(scratch, 'base.step')
      if (input.baseStepPath) {
        const source = await this.files.assertReadableFile(input.baseStepPath)
        if (!['.step', '.stp'].includes(extname(source).toLowerCase()))
          throw new Error('baseStepPath 必须是 .step 或 .stp 文件')
        const taken = await this.files.createAuthorizedFileSnapshot(source)
        snapshots.push(taken)
        await copyFile(taken.snapshotPath, basePath)
        base = { sourcePath: relative(root, source) || source, hash: taken.hash }
        writeBase = true
      } else if (await exists('base.step')) {
        const taken = await snapshot('base.step')
        await copyFile(taken.snapshotPath, basePath)
        base = parent?.base ?? {
          sourcePath: relative(root, join(partDir, 'base.step')),
          hash: taken.hash,
        }
      } else if (!(await exists('model.js'))) {
        // A part without a script (for example a supplier STEP): its current shape is the base.
        const taken = snapshots[0]
        await copyFile(taken.snapshotPath, basePath)
        base = { sourcePath: relative(root, join(partDir, 'model.step')), hash: taken.hash }
        writeBase = true
      }

      const result = await this.executor(
        {
          code: input.code,
          jobDir: scratch,
          basePath: base ? basePath : undefined,
          timeoutMs: CAD_SCRIPT_TIMEOUT_MS,
        },
        signal,
      )
      if (!result.ok) {
        const logs = result.logs.length ? `\n脚本输出：\n${result.logs.slice(-10).join('\n')}` : ''
        throw new Error(`建模失败，零件没有改动：${result.message}${logs}`)
      }

      const revision = cadScriptRevision.parse({
        kind: CAD_SCRIPT_REVISION_KIND,
        id,
        parentId: parent?.id ?? null,
        outputHash: sha256(await readFile(join(scratch, 'model.step'))),
        previewHash: sha256(await readFile(join(scratch, 'model.stl'))),
        partName: input.partName ?? parent?.partName ?? basename(partDir),
        generation: (parent?.generation ?? 0) + 1,
        brief: input.brief,
        codeHash: sha256(input.code),
        base,
        engine: result.engine,
        createdAt: new Date().toISOString(),
        measurements: result.measurements,
      })
      await writeFile(join(scratch, 'model.js'), input.code)
      await writeFile(join(scratch, 'revision.json'), JSON.stringify(revision, null, 2))
      const artifacts = ['model.step', 'model.stl', 'model.js', 'revision.json']
      if (writeBase) artifacts.push('base.step')

      signal.throwIfAborted()
      for (const name of artifacts) {
        const from = await this.files.publishAuthorizedFile(
          join(scratch, name),
          join(partDir, `.${name}.new-${id}`),
        )
        staged.push({ from, to: join(partDir, name) })
      }
      for (const source of snapshots) await source.verifyUnchanged()
      signal.throwIfAborted()
      swapping = true
      for (const file of staged) {
        await this.files.delete(file.to).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        })
        await this.files.rename(file.from, file.to)
      }
      staged.length = 0

      return {
        kind: 'cad-script-result' as const,
        success: true as const,
        inPlace: true as const,
        partDir,
        versionId: id,
        versionLabel: cadScriptVersionLabel(revision),
        parentId: revision.parentId,
        outputPath: join(partDir, 'model.stl'),
        stepPath: join(partDir, 'model.step'),
        scriptPath: join(partDir, 'model.js'),
        files: artifacts.map((name) => join(partDir, name)),
        measurements: revision.measurements,
        base: revision.base,
        logs: result.logs,
        note: '零件目录已原地更新，旧外形在 Git 里。尺寸由 OpenCascade 从实体实测；请用户在短工作上方对比新旧外形后确认。',
      }
    } catch (error) {
      if (swapping)
        throw new Error(
          `替换零件文件时中断，目录里可能新旧混合，可用 Git 恢复：${error instanceof Error ? error.message : String(error)}`,
        )
      throw error
    } finally {
      await Promise.allSettled(staged.map((file) => this.files.delete(file.from)))
      await Promise.allSettled(snapshots.map((source) => source.cleanup()))
      await rm(scratch, { recursive: true, force: true })
    }
  }
}
