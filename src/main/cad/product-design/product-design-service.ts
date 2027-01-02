import type { ProjectFileSource } from '../../fs/project-file-source'
import { designGuard, designRelative, parseDesign, manifestLimit } from './design-source'
import { dirname, join, relative, sep } from 'node:path'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { projectResourcePath } from '../../../shared/project-resource-path'
import {
  designData,
  type DesignData,
  type AdoptedVersion,
} from '../../../shared/cad/product-design/design-data'
import { HISTORY_RECORD_HEADING, parseHistoryFile } from '../../../shared/history/history-file'
import { trialFits, savedSteps, type FitRecord } from '../../../shared/cad/speaker-fit'
import type { FileService } from '../../fs/file-service'
import type { AssemblyInstance } from '../../../shared/cad/product-design/assembly'
import { checkAssembly } from './step-assembly'

const rel = (root: string, path: string) =>
  projectResourcePath.parse(relative(root, path).split(sep).join('/'))
async function local(root: string, path: string) {
  const p = rel(root, path)
  if ((await realpath(path)) !== join(await realpath(root), p))
    throw Error('请使用项目内的实际文件，不支持链接：' + p)
  return p
}
async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false
      throw e
    },
  )
}
function addTrial(data: DesignData, receipt: FitRecord, detail: string) {
  if (data.trials.some((t) => t.receipt.file === receipt.file))
    throw Error('重复的试装件记录：' + receipt.file)
  data.trials.push({ receipt, detail, results: [] })
}
function addOutcome(data: DesignData, text: string) {
  const match =
    /实物试装 · (通过|退回|待补件) · (试装-.+?\.step) · SHA-256 ([a-f0-9]{64}) · 批次\/配件 (.+)$/.exec(
      text,
    )
  const trial =
    match && data.trials.find((t) => t.receipt.file === match[2] && t.receipt.output === match[3])
  if (!match || !trial) throw Error('实物试装记录缺少对应凭据，请核对试装件和哈希')
  trial.results.push({ outcome: match[1] as '通过' | '退回' | '待补件', detail: match[4] })
}
function importRecords(data: DesignData, records: { text: string }[]) {
  for (const { text } of records) {
    if (text.includes('实物试装')) addOutcome(data, text)
    else if (text.includes('试装件凭据') || text.includes('仅供试配')) {
      const fits = trialFits([{ text }])
      if (fits.length !== 1 || text.split('试装件凭据').length !== 2)
        throw Error('试装件凭据含糊，请核对原始记录')
      addTrial(data, fits[0], text.split('试装件凭据')[0])
    } else if (/采纳零件|V\d+\.step|\bV\d+\b/i.test(text)) {
      const [version] = savedSteps([{ text }])
      if (
        !version ||
        text.split('采纳零件').length !== 2 ||
        text.match(/V\d+\.step/gi)?.length !== 1
      )
        throw Error('版本采纳记录含糊，请核对文件名、修订 ID 和哈希：' + text.slice(0, 120))
      data.versions.push({ ...version, detail: text.split('采纳零件')[0] })
    } else data.notes.push(text)
  }
}
function projection(data: DesignData, dir: string, access: 'read' | 'write' = 'write') {
  const reads = data.assembly
    ? Array.from(new Set(data.assembly.filter((i) => i.role === 'reference').map((i) => i.path)))
    : [data.source.path]
  const records = [
    ...data.notes,
    ...data.trials.flatMap((t) => [
      t.detail + '试装件凭据 ' + JSON.stringify(t.receipt),
      ...t.results.map(
        (r) =>
          '实物试装 · ' +
          r.outcome +
          ' · ' +
          t.receipt.file +
          ' · SHA-256 ' +
          t.receipt.output +
          ' · 批次/配件 ' +
          r.detail,
      ),
    ]),
  ].map((text) => ({ text }))
  return {
    properties: {
      title: data.title,
      assembly: data.assembly,
      resources: [
        { path: dir, access },
        ...reads.map((path) => ({ path, access: 'read' as const })),
      ],
    },
    records,
    ...data,
  }
}
export class ProductDesignService {
  constructor(
    private readonly files: FileService,
    readonly bambu?: import('./open-bambu').BambuOpenService,
  ) {}
  private async folder(root: string, path: string) {
    const dir = await local(root, dirname(path))
    if (!/^产品设计\/[^/]+$/.test(dir) || path !== join(root, dir, 'design.json'))
      throw Error('请选择产品设计内的零件目录')
    return dir
  }
  async read(path: string, root: string, source?: ProjectFileSource, signal?: AbortSignal) {
    if (source && signal) {
      const key = designRelative(source, path)
      if (!/^产品设计\/[^/]+\/design\.json$/.test(key)) throw Error('请选择产品设计内的零件目录')
      const bytes = await source.readGroup(
        [{ path: key, maxBytes: manifestLimit }],
        manifestLimit,
        signal,
      )
      designGuard(source, signal)
      const { data, hash } = parseDesign(bytes.get(key)!)
      return {
        path,
        hash,
        data,
        document: projection(
          data,
          key.slice(0, -'/design.json'.length),
          source.project.ref.kind === 'remote' ? 'read' : 'write',
        ),
      }
    }
    const dir = await this.folder(root, path)
    await local(root, path)
    const file = await this.files.readTextDocument(path)
    const data = designData.parse(JSON.parse(file.content))
    return { path, hash: file.hash, data, document: projection(data, dir) }
  }
  private async save(root: string, path: string, data: DesignData, hash: string | null) {
    await this.folder(root, path)
    if (this.files.getCurrentAccessRoot() !== root) throw Error('已切换工作空间')
    if (hash) await local(root, path)
    else if (await exists(path)) throw Error('已有 design.json 冲突，请打开已有设计核对来源')
    const result = await this.files.saveTextDocument({
      filePath: path,
      content: JSON.stringify(designData.parse(data), null, 2) + '\n',
      expectedHash: hash,
    })
    if (result.status !== 'saved') throw Error('design.json 已变化，请重新打开核对')
    return { path, hash: result.snapshot.hash }
  }
  async create(
    root: string,
    dir: string,
    initial: Pick<DesignData, 'source' | 'assembly' | 'title'>,
  ) {
    const initialCopy = {
      step: await this.inspectFile(root, join(dir, 'model.step')),
      preview: await this.inspectFile(root, join(dir, 'model.stl')),
    }
    return this.save(
      root,
      join(dir, 'design.json'),
      { ...initial, initialCopy, format: 'cclink-design/1', versions: [], trials: [], notes: [] },
      null,
    )
  }
  async update(
    path: string,
    root: string,
    expectedHash: string,
    change: (data: DesignData) => void,
  ) {
    const { hash, data } = await this.read(path, root)
    if (hash !== expectedHash) throw Error('设计已变化，请重新打开核对')
    change(data)
    return this.save(root, path, data, hash)
  }
  async adopt(path: string, root: string, hash: string, version: AdoptedVersion) {
    return this.update(path, root, hash, (d) => {
      d.versions.push(version)
    })
  }
  async appendRecord(path: string, root: string, text: string, hash: string) {
    return this.update(path, root, hash, (d) => {
      if (text.startsWith('实物试装')) addOutcome(d, text)
      else d.notes.push(text)
    })
  }
  async trial(path: string, root: string, hash: string, receipt: FitRecord, detail: string) {
    return this.update(path, root, hash, (d) => addTrial(d, receipt, detail))
  }
  async inspectFile(
    root: string,
    path: string,
    expected?: string,
    geometry?: (snapshot: string, placement?: AssemblyInstance) => Promise<void>,
  ) {
    await local(root, path)
    const snap = await this.files.createAuthorizedFileSnapshot(path)
    try {
      if (expected && snap.hash !== expected)
        throw Error(rel(root, path) + ' 哈希不一致，文件已变化，请核对外部改动')
      if (geometry) await geometry(snap.snapshotPath)
      await snap.verifyUnchanged()
      return snap.hash
    } finally {
      await snap.cleanup()
    }
  }
  async validate(
    root: string,
    path: string,
    data: DesignData,
    signal: AbortSignal,
    replacement?: string,
    geometry?: (snapshot: string, placement?: AssemblyInstance) => Promise<void>,
  ) {
    const dir = dirname(path)
    const source = join(root, data.source.path)
    if (source.startsWith(dir + sep)) throw Error('原件必须位于工作副本目录之外')
    if (!(await exists(source))) {
      if (!replacement) throw Error('原件路径缺失，请重新指定原件：' + data.source.path)
      const next = projectResourcePath.parse(replacement)
      if (!/\.ste?p$/i.test(next) || join(root, next).startsWith(dir + sep))
        throw Error('请选择原始 STEP 文件')
      await this.inspectFile(root, join(root, next), data.source.hash)
      for (const item of data.assembly ?? []) if (item.path === data.source.path) item.path = next
      data.source.path = next
    } else {
      if (replacement && data.source.path !== replacement) throw Error('原路径仍存在，不能重指原件')
      try {
        await this.inspectFile(root, source, data.source.hash)
      } catch (e) {
        throw Error('原件已变化，请恢复原件后重试。' + String(e))
      }
    }
    if (data.assembly) {
      const target = data.assembly.find((i) => i.role === 'target')
      if (target?.path !== data.source.path || target.hash !== data.source.hash)
        throw Error('装配修改件与原件不一致')
      await checkAssembly(this.files, root, data.assembly, signal)
      if (geometry)
        for (const item of data.assembly) {
          await this.inspectFile(root, join(root, item.path), item.hash, (snapshot) =>
            geometry(snapshot, item),
          )
        }
    }
    const disk = (await readdir(dir)).filter((f) => /^V.*\.ste?p$/i.test(f))
    const seen = new Set<string>()
    let last = 0
    for (const v of data.versions) {
      const no = Number(v.file.slice(1, -5))
      if (
        (last && no !== last + 1) ||
        (!last &&
          no !== 1 &&
          (!data.assembly ||
            no !== Math.max(1, ...data.assembly.map((i) => i.adopted?.version ?? 1)) + 1)) ||
        seen.has(v.revision) ||
        !disk.includes(v.file)
      )
        throw Error('版本缺失、重复或记录顺序含糊：' + v.file)
      seen.add(v.revision)
      last = no
      await this.inspectFile(root, join(dir, v.file), v.hash, geometry)
    }
    if (disk.length !== data.versions.length)
      throw Error('存在未登记的版本文件，不能覆盖：' + disk.join('、'))
    await this.inspectFile(root, join(dir, 'model.step'), undefined, geometry)
    for (const t of data.trials)
      await this.inspectFile(root, join(dir, t.receipt.file), t.receipt.output, geometry)
    signal.throwIfAborted()
  }
  async migrate(
    root: string,
    input: { path: string; expectedHash: string; preview?: boolean; replacement?: string },
    signal: AbortSignal,
    geometry: (snapshot: string, placement?: AssemblyInstance) => Promise<void>,
  ) {
    const { path, expectedHash } = input
    const legacy = await local(root, path)
    const file = await this.files.readTextDocument(path)
    if (file.hash !== expectedHash) throw Error('旧文件已变化，请重新核对')
    const parsed = parseHistoryFile(file.content)
    if (!parsed.ok || parsed.document.properties.mode !== 'part-edit')
      throw Error('请核对旧结构设计文件的格式')
    const { properties: props, goal, records, body } = parsed.document
    const folders = props.resources.filter((i) => i.access === 'write')
    if (folders.length !== 1) throw Error('零件目录记录含糊，请核对旧文件')
    const dest = join(root, folders[0].path, 'design.json')
    await this.folder(root, dest)
    const existing = await exists(dest)
    let previousHash: string | null = null
    let data: DesignData
    if (existing) {
      const current = await this.read(dest, root).catch(() => {
        throw Error('已有 design.json 冲突或损坏，请核对目标目录')
      })
      previousHash = current.hash
      data = current.data
      if (data.migratedFromLegacyPath !== legacy || data.migratedFromLegacyHash !== file.hash)
        throw Error('已有 design.json 来源冲突，旧文件路径或哈希不一致，请核对目录')
    } else {
      const sources = [...goal.matchAll(/原件 ([^\r\n]+?\.ste?p)（SHA-256 ([a-f0-9]{64})）/gi)]
      if (sources.length !== 1) throw Error('原件路径或哈希记录含糊，请核对旧文件')
      const source = { path: projectResourcePath.parse(sources[0][1]), hash: sources[0][2] }
      if (
        !props.assembly &&
        !props.resources.some((i) => i.access === 'read' && i.path === source.path)
      )
        throw Error('原件与资源记录不一致')
      const sections = body.split(HISTORY_RECORD_HEADING)
      if (
        sections.length > 2 ||
        body.split('采纳零件').length - 1 !==
          records.filter((r) => r.text.includes('采纳零件')).length
      )
        throw Error('版本记录含糊，请核对旧文件')
      data = {
        format: 'cclink-design/1',
        title: props.title,
        source,
        assembly: props.assembly,
        versions: [],
        trials: [],
        notes: [],
        migratedFromLegacyPath: legacy,
        migratedFromLegacyHash: file.hash,
      }
      importRecords(data, records)
      // The history reader only extracts "- " bullets in the first record section.
      // Never silently drop a trial from another section or a reformatted list.
      const recordText = sections[1] ?? body
      // Free-form goals can mention a receipt. A structured receipt or result
      // outside the record section must never be silently discarded.
      if (sections.length === 2 && /试装件凭据\s*\{|实物试装\s*·/.test(sections[0]))
        throw Error('试装记录位于记录区之外，请核对旧文件')
      const receipts = recordText.match(/试装件凭据/g)?.length ?? 0
      const outcomes = recordText.match(/实物试装\s*·/g)?.length ?? 0
      if (
        receipts !== data.trials.length ||
        outcomes !== data.trials.reduce((count, t) => count + t.results.length, 0)
      )
        throw Error('试装记录含糊，请核对旧文件中的试装件凭据和实物试装结果')
      const dir = dirname(dest)
      const registered = new Set(data.trials.map((t) => t.receipt.file))
      const orphan = (await readdir(dir)).find(
        (name) => /^试装-.*\.ste?p$/i.test(name) && !registered.has(name),
      )
      if (orphan) throw Error('试装件缺少对应凭据，请核对旧文件：' + orphan)
      if (await exists(join(dir, 'model.stl')))
        data.initialCopy = {
          step: await this.inspectFile(root, join(dir, 'model.step')),
          preview: await this.inspectFile(root, join(dir, 'model.stl')),
        }
    }
    await this.validate(
      root,
      dest,
      data,
      signal,
      input.replacement,
      existing ? undefined : geometry,
    )
    if ((!existing || input.replacement) && !input.preview) {
      if ((await this.files.readTextDocument(path)).hash !== file.hash)
        throw Error('旧文件已变化，请重新核对')
      await this.validate(root, dest, data, signal)
      await this.save(root, dest, data, previousHash)
    }
    return { kind: 'migrate' as const, existing, path: dest, data }
  }
}
