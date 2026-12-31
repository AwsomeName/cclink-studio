import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { cadScriptRevision } from '../../../shared/cad/cad-script'
import { savedSteps, type DesignAction, type DesignResult } from '../../../shared/cad/speaker-fit'
import {
  assemblyBaseline,
  type AssemblyInstance,
} from '../../../shared/cad/product-design/assembly'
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

export async function saveStepVersion(
  files: FileService,
  tasks: DesignDocuments,
  root: string,
  dir: string,
  action: Extract<DesignAction, { kind: 'saveVersion' }>,
  signal: AbortSignal,
  verify: (path: string) => Promise<void>,
): Promise<DesignResult> {
  const task = await tasks.read(action.path, root)
  const doc = task.document
  if (
    !doc?.properties.assembly ||
    task.hash !== action.expectedHash ||
    doc.properties.status !== 'waiting'
  )
    throw Error('请等待 AI 完成并重新核对装配')
  const previous = savedSteps(doc.records)
  if (previous.some((v) => v.revision === action.revision)) throw Error('已经保存过这个版本')
  const snapshots: AuthorizedFileSnapshot[] = []
  const take = async (name: string) => {
    const snap = await files.createAuthorizedFileSnapshot(join(dir, name))
    snapshots.push(snap)
    return snap
  }
  try {
    const meta = await take('revision.json')
    const revision = cadScriptRevision.parse(JSON.parse(await readFile(meta.snapshotPath, 'utf8')))
    const step = await take('model.step')
    const preview = await take('model.stl')
    if (
      revision.id !== action.revision ||
      revision.outputHash !== step.hash ||
      revision.previewHash !== preview.hash
    )
      throw Error('预览与 STEP 不一致，请重新生成候选')
    if (!revision.measurements.valid || revision.measurements.solidCount !== 1)
      throw Error('请生成一个封闭有效的修改件')
    await verify(step.snapshotPath)
    await checkAssembly(files, root, doc.properties.assembly, signal)
    for (const snap of snapshots) await snap.verifyUnchanged()
    signal.throwIfAborted()
    if (files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间')
    const file = 'V' + (assemblyBaseline(doc.properties.assembly) + previous.length + 1) + '.step'
    const output = await files.publishAuthorizedFile(step.snapshotPath, join(dir, file))
    try {
      const check = await take(file)
      if (check.hash !== step.hash) throw Error('保存后校验失败')
      await tasks.appendRecord(
        action.path,
        root,
        '采纳零件 ' + file + ' · ' + revision.id + ' · ' + step.hash,
        action.expectedHash,
      )
    } catch (error) {
      // Only roll back our exclusive output, never overwrite an existing version.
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
  }
}
