import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, mkdir, lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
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
