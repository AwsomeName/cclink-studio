import { join } from 'node:path'
import { parseDocument } from 'yaml'
import type { ProductNode, ProductSnapshot } from '../../shared/app-development'
import type { FileService } from './file-service'

type ProductFiles = Pick<FileService, 'readDir' | 'readFile' | 'stat'>
type Entry = Awaited<ReturnType<ProductFiles['readDir']>>[number]
type YamlRecord = Record<string, unknown>
type YamlResult = { ok: true; data: YamlRecord } | { ok: false; reason: string }
type IdField = { state: 'valid'; value: string } | { state: 'missing' } | { state: 'invalid' }
type Round = { id: string; previousId: string | null }

/** 扫描期间的节点。bindable、featureId、roundId 在全部身份收集完后才确定。 */
interface Draft {
  node: ProductNode
  children: Draft[]
  order: string[]
  /** 最近的所属功能，功能节点指向自身。 */
  feature: Draft | null
  /** 身份不可靠，影响自身和全部后代。 */
  identityBlocked: boolean
  /** 轮次不可靠，影响本功能及其画面、场景，不影响有独立轮次的子功能。 */
  roundBlocked: boolean
  /** 影响自身和引用方，例如断引用，不影响后代。 */
  selfBlocked: boolean
}

const ROOT = 'product'
const NODE_FILE = 'node.yaml'
const PRODUCT_FILE = 'product.yaml'
const YAML_EXT = '.yaml'
const RESERVED = new Set([
  'screens',
  'scenes',
  'mockups',
  'rounds',
  'approvals',
  'dispatches',
  'cases',
  'decisions',
  'batches',
  'signoffs',
])

const MAX_DEPTH = 16
const MAX_ENTRIES = 10_000
const MAX_YAML_FILES = 3_000
const MAX_YAML_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_GLOBAL_ISSUES = 100
const MAX_ID_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 300
const MAX_LISTED_PATHS = 10

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true })

/** 只读扫描工作空间的 product/，取消时抛出 signal 的原因。诊断只含相对路径，不含底层错误原文。 */
export async function scanProduct(
  files: ProductFiles,
  workspacePath: string,
  signal?: AbortSignal,
): Promise<ProductSnapshot> {
  return new ProductScanner(files, workspacePath, signal).scan()
}

class ProductScanner {
  /** 使扫描不完整的原因，逐条保留，不受普通提示的数量上限影响。 */
  private readonly failures: string[] = []
  private readonly notices: string[] = []
  private readonly roots: Draft[] = []
  private rootOrder: string[] = []
  private productId: string | null = null
  private legacyLocalIds = false
  private complete = true
  private stopped = false
  private entryCount = 0
  private yamlCount = 0
  private byteCount = 0

  constructor(
    private readonly files: ProductFiles,
    private readonly workspacePath: string,
    private readonly signal?: AbortSignal,
  ) {}

  async scan(): Promise<ProductSnapshot> {
    const workspace = await this.list('')
    if (!workspace) return this.failure('无法读取工作空间目录')

    const root = workspace.find((entry) => entry.name === ROOT)
    if (!root) {
      this.report('未找到 product/ 目录')
      return this.snapshot('empty', [])
    }
    if (root.symbolicLink) return this.failure('product/ 是符号链接，未扫描')
    if (root.type !== 'directory') return this.failure('product 不是目录')

    const entries = await this.list(ROOT)
    if (!entries) return this.failure('无法读取 product/ 目录')

    await this.readProduct(entries.find((entry) => entry.name === PRODUCT_FILE))
    if (entries.some((entry) => entry.name === NODE_FILE)) {
      this.incomplete('product/node.yaml 位置无效，产品标识应写在 product.yaml')
    }
    await this.scanContents(ROOT, entries, null, 1)
    return this.finish()
  }

  private async readProduct(entry: Entry | undefined): Promise<void> {
    if (!entry) {
      this.report('缺少 product/product.yaml，仅供临时查看')
      return
    }
    const result = await this.readYaml(`${ROOT}/${PRODUCT_FILE}`, entry)
    if (!result.ok) {
      this.incomplete(`product/product.yaml ${result.reason}`)
      return
    }
    const primary = readId(result.data.id)
    const legacy = readId(result.data.productId)
    if (primary.state === 'invalid' || legacy.state === 'invalid') {
      this.incomplete('product/product.yaml 产品标识无效')
    } else if (
      primary.state === 'valid' &&
      legacy.state === 'valid' &&
      primary.value !== legacy.value
    ) {
      this.incomplete('product/product.yaml 的 id 与 productId 不一致')
    } else if (primary.state === 'valid') {
      this.productId = primary.value
    } else if (legacy.state === 'valid') {
      this.productId = legacy.value
      this.legacyLocalIds = result.data.schemaVersion === undefined
    } else {
      this.report('product/product.yaml 缺少产品标识')
    }
    const order = readOrder(result.data.order)
    if (order) this.rootOrder = order
    else this.report('product/product.yaml 的 order 格式无效，已按名称排序')
  }

  /** 扫描目录内容。owner 为 null 表示产品根。 */
  private async scanContents(
    path: string,
    entries: Entry[],
    owner: Draft | null,
    depth: number,
  ): Promise<void> {
    if (entries.some((entry) => entry.name === 'pending-change.yaml')) {
      if (owner) blockIdentity(owner, '变更尚未完成，等待核对')
      else this.incomplete('产品目录有未完成的变更')
    }
    for (const entry of entries) {
      if (this.stopped) return
      const childPath = `${path}/${entry.name}`
      const reserved = RESERVED.has(entry.name)

      if (entry.symbolicLink) {
        // node.yaml 和产品根的 product.yaml 已单独诊断。
        if (entry.name === NODE_FILE || (!owner && entry.name === PRODUCT_FILE)) continue
        const message = `${childPath} 是符号链接，未扫描`
        // 保留目录可能藏有对象或轮次身份，普通链接按约定不属于产品树。
        if (reserved) this.blockOwner(owner, message)
        else this.report(message)
        continue
      }
      if (entry.type !== 'directory') continue
      if (entry.name.startsWith('.')) this.report(`已排除隐藏目录 ${childPath}`)
      else if (reserved) await this.scanReserved(childPath, entry.name, owner)
      else await this.scanDirectory(childPath, entry.name, owner, depth)
    }
  }

  private async scanDirectory(
    path: string,
    name: string,
    parent: Draft | null,
    depth: number,
  ): Promise<void> {
    if (depth > MAX_DEPTH) {
      this.incomplete(`${path} 超出目录层数上限，未扫描`)
      return
    }
    const entries = await this.list(path)
    if (!entries) {
      if (!this.stopped) this.incomplete(`${path} 无法读取`)
      return
    }

    const draft = createDraft('group', name, path, parent)
    const nodeEntry = entries.find((entry) => entry.name === NODE_FILE)
    if (nodeEntry) {
      // 类型不可读时，用功能专属目录决定显示方式，此时节点不可绑定。
      const looksLikeFeature = entries.some((entry) =>
        ['screens', 'scenes', 'rounds'].includes(entry.name),
      )
      if (looksLikeFeature) draft.node.kind = 'feature'
      const data = await this.readIdentity(`${path}/${NODE_FILE}`, nodeEntry, draft)
      if (data) {
        if (data.kind === 'group' || data.kind === 'feature') draft.node.kind = data.kind
        else blockIdentity(draft, '节点类型缺失或无效')
      }
      if (draft.node.kind === 'feature') draft.feature = draft
    }

    await this.scanContents(path, entries, draft, depth + 1)
    if (nodeEntry) {
      this.attach(draft, parent)
    } else if (draft.children.length > 0 || draft.node.issues.length > 0) {
      // 下层节点有自己的标识，不因分组未登记而失去绑定。
      blockSelf(draft, '缺少 node.yaml，按下层内容推断为分组')
      this.attach(draft, parent)
    }
  }

  private async scanReserved(path: string, name: string, owner: Draft | null): Promise<void> {
    const structured = name === 'screens' || name === 'scenes' || name === 'rounds'
    const entries = await this.list(path, structured)
    if (!entries) {
      if (!this.stopped) this.blockOwner(owner, `${path} 无法读取`)
      return
    }
    if (entries.some((entry) => entry.name === NODE_FILE)) {
      this.blockOwner(owner, `${path} 使用了保留名称，但含有节点定义`)
    }
    if (!structured) return

    const records: Entry[] = []
    let skippedYaml = false
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === NODE_FILE) continue
      const yamlLike = /\.ya?ml$/i.test(entry.name)
      if (entry.name.endsWith(YAML_EXT)) records.push(entry)
      else if (entry.symbolicLink || entry.type === 'directory' || yamlLike) {
        this.report(`${path}/${entry.name} 不是受支持的 .yaml 文件，未读取`)
        if (yamlLike) skippedYaml = true
      }
    }

    if (name === 'rounds') {
      await this.scanRounds(path, records, owner, skippedYaml)
      return
    }
    for (const entry of records) {
      if (this.stopped) return
      await this.scanObject(path, entry, name === 'screens' ? 'screen' : 'scene', owner)
    }
  }

  private async scanObject(
    directory: string,
    entry: Entry,
    kind: 'screen' | 'scene',
    owner: Draft | null,
  ): Promise<void> {
    const path = `${directory}/${entry.name}`
    const draft = createDraft(kind, entry.name.slice(0, -YAML_EXT.length), path, owner)
    const data = await this.readIdentity(path, entry, draft)
    if (data && data.kind !== undefined && data.kind !== kind) {
      blockIdentity(draft, '节点类型与所在目录不一致')
    }
    if (owner?.node.kind !== 'feature') blockIdentity(draft, '不直接属于任何功能')
    this.attach(draft, owner)
  }

  /** 读取节点公共字段。身份无法判定时，整个产品根的唯一性也无法证明。 */
  private async readIdentity(path: string, entry: Entry, draft: Draft): Promise<YamlRecord | null> {
    const result = await this.readYaml(path, entry)
    if (!result.ok) {
      this.complete = false
      blockIdentity(draft, `${entry.name} ${result.reason}`)
      return null
    }
    const { data } = result
    const id = readId(data.id)
    if (id.state === 'valid') {
      draft.node.id = id.value
    } else {
      if (id.state === 'invalid') this.complete = false
      blockIdentity(draft, id.state === 'missing' ? '缺少标识' : '标识无效')
    }

    if ([data.description, data.summary].some((v) => v != null && typeof v !== 'string')) {
      blockSelf(draft, '说明正文格式无效')
    }
    draft.node.description = readDescription(data)
    const order = readOrder(data.order)
    if (order) draft.order = order
    else draft.node.issues.push('order 格式无效，已按名称排序')

    const references = readReferences(data.references)
    draft.node.references = references.ids
    if (!references.valid) blockSelf(draft, '引用格式无效')
    return data
  }

  /** skippedYaml 表示有未读取的疑似记录，此时末轮不可证明。 */
  private async scanRounds(
    path: string,
    entries: Entry[],
    owner: Draft | null,
    skippedYaml: boolean,
  ): Promise<void> {
    if (!owner || owner.node.kind !== 'feature') {
      const message = `${path} 不在功能内，轮次未采用`
      if (owner) owner.node.issues.push(message)
      else this.report(message)
      return
    }

    if (owner.node.id === null) {
      owner.node.issues.push('功能标识不可靠，轮次未采用')
      return
    }

    const rounds: Round[] = []
    let valid = !skippedYaml
    for (const entry of entries) {
      if (this.stopped) {
        valid = false
        break
      }
      const result = await this.readYaml(`${path}/${entry.name}`, entry)
      if (!result.ok) {
        valid = false
        owner.node.issues.push(`轮次 ${entry.name} ${result.reason}`)
        continue
      }
      const id = readId(result.data.id)
      const featureId = readId(result.data.featureId)
      const previous = readId(result.data.previousRoundId)
      if (id.state !== 'valid' || featureId.state !== 'valid' || previous.state === 'invalid') {
        valid = false
        owner.node.issues.push(`轮次 ${entry.name} 的标识、所属功能或前序无效`)
      } else if (featureId.value !== owner.node.id) {
        owner.node.issues.push(`轮次 ${entry.name} 属于其他功能，未采用`)
      } else {
        rounds.push({
          id: id.value,
          previousId: previous.state === 'valid' ? previous.value : null,
        })
      }
    }

    const current = valid ? resolveCurrentRound(rounds) : { id: null, issue: '记录不完整' }
    if (current.issue) {
      owner.roundBlocked = true
      owner.node.issues.push(`轮次待核对：${current.issue}`)
    } else {
      owner.node.roundId = current.id
    }
  }

  private finish(): ProductSnapshot {
    const drafts = flatten(this.roots)
    const byId = new Map<string, Draft[]>()
    for (const draft of drafts) {
      const { id } = draft.node
      if (id === null) continue
      const matches = byId.get(id)
      if (matches) matches.push(draft)
      else byId.set(id, [draft])
    }

    for (const [id, matches] of byId) {
      if (matches.length < 2) continue
      // Only the legacy productId-only format has feature-local screen and scene IDs.
      // A bare reference to two sources remains ambiguous in either format.
      if (
        this.legacyLocalIds &&
        matches.every(
          (m) =>
            (m.node.kind === 'screen' || m.node.kind === 'scene') &&
            m.feature?.node.id &&
            byId.get(m.feature.node.id)?.length === 1,
        ) &&
        new Set(matches.map((m) => m.feature?.node.id)).size === matches.length
      )
        continue
      const paths = matches.slice(0, MAX_LISTED_PATHS).map((draft) => draft.node.path)
      const suffix = matches.length > paths.length ? `等 ${matches.length} 处` : ''
      const message = `标识 ${id} 重复：${paths.join('、')}${suffix}`
      for (const draft of matches) blockIdentity(draft, message)
    }
    for (const draft of drafts) {
      for (const target of draft.node.references) {
        const count = byId.get(target)?.length ?? 0
        if (count === 0) {
          const reason = this.complete ? '不存在' : '未找到，扫描不完整'
          blockSelf(draft, `引用目标 ${target} ${reason}`)
        } else if (count > 1) {
          blockSelf(draft, `引用目标 ${target} 不唯一`)
        }
      }
    }

    const blocked = new Set<Draft>()
    collectBlocked(this.roots, false, blocked)
    blockDependents(drafts, blocked)

    const nodes: ProductNode[] = []
    this.emit(this.roots, this.rootOrder, blocked, nodes)
    if (nodes.length === 0 && this.complete) return this.snapshot('empty', nodes)
    const ready = this.complete && this.productId !== null && blocked.size === 0
    return this.snapshot(ready ? 'ready' : 'partial', nodes)
  }

  /** 按前序输出，父节点先于子节点。 */
  private emit(
    siblings: Draft[],
    order: string[],
    blocked: Set<Draft>,
    output: ProductNode[],
  ): void {
    for (const draft of sortSiblings(siblings, order)) {
      const { node, feature } = draft
      node.featureId = feature?.node.id ?? null
      node.roundId = feature?.node.roundId ?? null
      node.bindable =
        this.complete && this.productId !== null && node.id !== null && !blocked.has(draft)
      output.push(node)
      this.emit(draft.children, draft.order, blocked, output)
    }
  }

  private async list(path: string, countEntries = path !== ''): Promise<Entry[] | null> {
    if (this.stopped) return null
    const absolute = path ? this.absolute(path) : this.workspacePath
    const entries = await this.attempt(() =>
      this.files.readDir(absolute, { showHiddenFiles: true }),
    )
    if (!entries) return null
    if (countEntries) {
      this.entryCount += entries.length
      if (this.entryCount > MAX_ENTRIES) {
        this.stop(`${path} 未扫描，目录条目数量达到扫描上限`)
        return null
      }
    }
    return [...entries].sort((a, b) => compareText(a.name, b.name))
  }

  private async readYaml(path: string, entry: Entry): Promise<YamlResult> {
    if (entry.symbolicLink) return { ok: false, reason: '是符号链接，未读取' }
    if (entry.type !== 'file') return { ok: false, reason: '不是文件' }
    if (this.stopped) return { ok: false, reason: '因扫描上限未读取' }
    if (this.yamlCount >= MAX_YAML_FILES) {
      this.stop(`${path} 未读取，资料文件数量达到扫描上限`)
      return { ok: false, reason: '因扫描上限未读取' }
    }
    this.yamlCount += 1

    const absolute = this.absolute(path)
    const info = await this.attempt(() => this.files.stat(absolute))
    if (!info || info.type !== 'file') return { ok: false, reason: '无法读取' }
    if (info.size > MAX_YAML_BYTES) return { ok: false, reason: '超过文件体积上限' }
    if (this.byteCount + info.size > MAX_TOTAL_BYTES) {
      this.stop(`${path} 未读取，资料总体积达到扫描上限`)
      return { ok: false, reason: '因扫描上限未读取' }
    }

    const file = await this.attempt(() => this.files.readFile(absolute))
    if (!file || file.encoding !== 'utf-8') return { ok: false, reason: '无法读取' }
    // stat 之后文件可能变大，解析前按实际内容再核对。
    const bytes = Buffer.byteLength(file.content, 'utf8')
    this.byteCount += bytes
    if (this.byteCount > MAX_TOTAL_BYTES) {
      this.stop(path + ' 读取时超过资料总体积上限')
      return { ok: false, reason: '超过资料总体积上限' }
    }
    if (bytes > MAX_YAML_BYTES) return { ok: false, reason: '超过文件体积上限' }
    return parseYaml(file.content)
  }

  /** 普通读取失败返回 null，取消始终向外抛出。 */
  private async attempt<T>(operation: () => Promise<T>): Promise<T | null> {
    this.signal?.throwIfAborted()
    let result: T | null
    try {
      result = await operation()
    } catch {
      result = null
    }
    this.signal?.throwIfAborted()
    return result
  }

  private absolute(path: string): string {
    return join(this.workspacePath, ...path.split('/'))
  }

  private attach(draft: Draft, parent: Draft | null): void {
    ;(parent?.children ?? this.roots).push(draft)
  }

  private blockOwner(owner: Draft | null, message: string): void {
    if (owner) {
      this.complete = false
      blockIdentity(owner, message)
    } else {
      this.incomplete(message)
    }
  }

  private stop(message: string): void {
    if (this.stopped) return
    this.stopped = true
    this.incomplete(message)
  }

  private incomplete(message: string): void {
    this.complete = false
    this.failures.push(message)
  }

  private report(message: string): void {
    if (this.notices.length < MAX_GLOBAL_ISSUES) this.notices.push(message)
    else if (this.notices.length === MAX_GLOBAL_ISSUES) this.notices.push('其余提示已省略')
  }

  private failure(message: string): ProductSnapshot {
    this.incomplete(message)
    return this.snapshot('error', [])
  }

  private snapshot(status: ProductSnapshot['status'], nodes: ProductNode[]): ProductSnapshot {
    return {
      productId: this.productId,
      status,
      complete: this.complete,
      nodes,
      issues: [...this.failures, ...this.notices],
    }
  }
}

function createDraft(
  kind: ProductNode['kind'],
  name: string,
  path: string,
  parent: Draft | null,
): Draft {
  return {
    node: {
      key: path,
      id: null,
      kind,
      name,
      path,
      parentKey: parent?.node.key ?? null,
      featureId: null,
      roundId: null,
      issues: [],
      bindable: false,
      description: '',
      references: [],
    },
    children: [],
    order: [],
    feature: parent?.feature ?? null,
    identityBlocked: false,
    roundBlocked: false,
    selfBlocked: false,
  }
}

function blockIdentity(draft: Draft, message: string): void {
  draft.identityBlocked = true
  draft.node.issues.push(message)
}

function blockSelf(draft: Draft, message: string): void {
  draft.selfBlocked = true
  draft.node.issues.push(message)
}

/** 收集因自身、上级身份或所属功能轮次而受限的节点。 */
function collectBlocked(drafts: Draft[], ancestorBlocked: boolean, blocked: Set<Draft>): void {
  for (const draft of drafts) {
    const inherited = ancestorBlocked || draft.identityBlocked
    if (inherited || draft.selfBlocked || draft.feature?.roundBlocked) blocked.add(draft)
    collectBlocked(draft.children, inherited, blocked)
  }
}

/** 沿引用逐级限制使用方。每个节点最多入队一次，循环引用也会终止。 */
function blockDependents(drafts: Draft[], blocked: Set<Draft>): void {
  const usersByTarget = new Map<string, Draft[]>()
  for (const draft of drafts) {
    for (const target of draft.node.references) {
      const users = usersByTarget.get(target)
      if (users) users.push(draft)
      else usersByTarget.set(target, [draft])
    }
  }
  // Set 迭代会继续访问循环中新加入的节点。
  for (const { node } of blocked) {
    if (node.id === null) continue
    for (const user of usersByTarget.get(node.id) ?? []) {
      if (blocked.has(user)) continue
      blockSelf(user, `引用目标 ${node.id} 待核对`)
      blocked.add(user)
    }
  }
}

function flatten(drafts: Draft[]): Draft[] {
  return drafts.flatMap((draft) => [draft, ...flatten(draft.children)])
}

function parseYaml(content: string): YamlResult {
  try {
    const document = parseDocument(content)
    if (document.errors.length > 0) return { ok: false, reason: '格式损坏' }
    const data: unknown = document.toJS({ maxAliasCount: 20 })
    if (!isRecord(data)) return { ok: false, reason: '内容不是字段集合' }
    // 旧资料可能没有版本字段，按版本 1 读取。
    if (data.schemaVersion !== undefined && data.schemaVersion !== 1) {
      return { ok: false, reason: '使用了不支持的格式版本' }
    }
    return { ok: true, data }
  } catch {
    return { ok: false, reason: '格式损坏' }
  }
}

function isRecord(value: unknown): value is YamlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 有效标识按原字符串保留，不裁剪、不转换数字。 */
function readId(value: unknown): IdField {
  if (value === undefined || value === null) return { state: 'missing' }
  if (
    typeof value !== 'string' ||
    value === '' ||
    value !== value.trim() ||
    value.length > MAX_ID_LENGTH ||
    /[\p{Cc}\uFFFD]/u.test(value)
  ) {
    return { state: 'invalid' }
  }
  return { state: 'valid', value }
}

/** 无效项按约定忽略，仅在整个字段不是列表时返回 null。 */
function readOrder(value: unknown): string[] | null {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return null
  return value.filter((item): item is string => typeof item === 'string')
}

function readReferences(value: unknown): { ids: string[]; valid: boolean } {
  if (value === undefined || value === null) return { ids: [], valid: true }
  if (!Array.isArray(value)) return { ids: [], valid: false }
  const ids = new Set<string>()
  let valid = true
  for (const item of value as unknown[]) {
    const target = readId(isRecord(item) ? item.target : item)
    if (target.state === 'valid') ids.add(target.value)
    else valid = false
  }
  return { ids: [...ids], valid }
}

function readDescription(data: YamlRecord): string {
  const value = [data.description, data.summary].find(
    (item): item is string => typeof item === 'string' && item.trim() !== '',
  )
  if (!value) return ''
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const characters = Array.from(text)
  return characters.length > MAX_DESCRIPTION_LENGTH
    ? `${characters.slice(0, MAX_DESCRIPTION_LENGTH).join('')}…`
    : text
}

/** 仅当全部记录构成一条单链时返回末项，不按时间猜测。 */
function resolveCurrentRound(rounds: Round[]): { id: string | null; issue: string | null } {
  if (rounds.length === 0) return { id: null, issue: null }
  const ids = new Set(rounds.map((round) => round.id))
  if (ids.size !== rounds.length) return { id: null, issue: '轮次标识重复' }

  const nextByPrevious = new Map<string | null, string>()
  for (const { id, previousId } of rounds) {
    if (previousId !== null && !ids.has(previousId)) return { id: null, issue: '前序轮次缺失' }
    if (nextByPrevious.has(previousId)) return { id: null, issue: '轮次出现分叉' }
    nextByPrevious.set(previousId, id)
  }

  // 每项最多一个后继且标识唯一，从首轮出发不会重复访问。
  let current: string | null = null
  let visited = 0
  for (let next = nextByPrevious.get(null); next !== undefined; next = nextByPrevious.get(next)) {
    current = next
    visited += 1
  }
  return visited === rounds.length
    ? { id: current, issue: null }
    : { id: null, issue: '轮次出现循环' }
}

function sortSiblings(siblings: Draft[], order: string[]): Draft[] {
  const positions = new Map<string, number>()
  order.forEach((id, index) => {
    if (!positions.has(id)) positions.set(id, index)
  })
  const position = ({ node }: Draft): number =>
    (node.id === null ? undefined : positions.get(node.id)) ?? order.length
  return [...siblings].sort(
    (a, b) =>
      position(a) - position(b) ||
      collator.compare(a.node.name, b.node.name) ||
      compareText(a.node.path, b.node.path),
  )
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
