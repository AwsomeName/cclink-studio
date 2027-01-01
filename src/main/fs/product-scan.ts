import { runFields, unreported, unknownRun, type ProductRuns } from './product-runs'
import { basename, join } from 'node:path'
import { parseDocument } from 'yaml'
import type {
  ProductCasesSnapshot,
  ProductIterateSnapshot,
  ProductDevelopJob,
  ProductFeatureWorkflow,
  ProductNode,
  ProductScreenSpec,
  ProductScreenWorkflow,
  ProductSnapshot,
} from '../../shared/app-development'
import type { FileService } from './file-service'
import {
  deliverableIds,
  RESERVED,
  MAX_DEPTH,
  evaluatePage,
  getLatestJobByScreen,
  sortedDevelopJobs,
  normalizeJobStatus,
  DEV_DONE,
  validScene,
  type PageState,
} from './product-deliverables'
import { projectCases } from './product-cases-service'
import { projectIterate, type EvidenceReader } from './product-iterate-service'

import { isEnoent } from './product-fs-guard'
import { readSignoffs } from './product-signoffs'
import { ProjectFileError } from '../../shared/project-file-error'
export type ProductDetails = Map<
  string,
  { cases: ProductCasesSnapshot; iteration: ProductIterateSnapshot }
>
type ProductFiles = Pick<FileService, 'readDir' | 'readFile'> & {
  stat(path: string): Promise<{ type: string; size: number }>
}
type Entry = Awaited<ReturnType<ProductFiles['readDir']>>[number]
type YamlRecord = Record<string, unknown>
type YamlResult = { ok: true; data: YamlRecord; raw: string } | { ok: false; reason: string }
type IdField = { state: 'valid'; value: string } | { state: 'missing' } | { state: 'invalid' }
type Round = { id: string; previousId: string | null }

/** 扫描期间的节点。bindable、featureId、roundId 在全部身份收集完后才确定。 */
interface Draft {
  node: ProductNode
  children: Draft[]
  order: string[]
  /** 节点自声明数字排序（产品书格式常见），优先于名称排序。 */
  numericOrder?: number
  /** node.yaml 中声明的自有画面顺序列表。 */
  declaredScreens?: string[]
  /** node.yaml 中的 asks 关联映射（画面 ID -> ask 下标列表）。 */
  askLinks?: Record<string, number[]>
  /** node.yaml 中的结构化 asks 列表（保留原始下标，用于功能总览直接作答）。 */
  askEntries?: Array<{ index: number; text: string; suggest?: string; options: string[] }>
  /** node.yaml 中原始 asks 数组长度，确保 pendingAsks 与 askLinks 索引一致。 */
  rawAskCount?: number
  /** 屏幕 YAML 原始内容（用于 specDigest）。 */
  rawYaml?: string
  parentScreenId?: string
  data?: YamlRecord
  hasAltSpec?: boolean
  /** 屏幕文件名（不含扩展名），产品书模式下可用于回退为 id。 */
  fileStem?: string
  /** 是否在扫描阶段因缺少 id 被暂记阻塞（若确认为产品书模式可由文件名补齐）。 */
  missingIdInScreen?: boolean
  /** 最近的所属功能，功能节点指向自身。 */
  feature: Draft | null
  /** 身份不可靠，影响自身和全部后代。 */
  identityBlocked: boolean
  legacyRoundId?: string | null
  /** 轮次不可靠，影响本功能及其画面、场景，不影响有独立轮次的子功能。 */
  roundBlocked: boolean
  /** 影响自身和引用方，例如断引用，不影响后代。 */
  selfBlocked: boolean
  /** 该功能目录下的直接目录条目缓存，用于解析 mockups/runs/cases。 */
  dirEntries?: Entry[]
}

const ROOT = 'product'
const NODE_FILE = 'node.yaml'
const PRODUCT_FILE = 'product.yaml'
const YAML_EXT = '.yaml'
const ALT_B_YAML_EXT = '.b.yaml'
const SHARED_DIR = '_shared'

export { MAX_DEPTH } from './product-deliverables'
export const MAX_SCREEN_DEPTH = 8
export const MAX_ENTRIES = 10_000
export const MAX_YAML_FILES = 3_000
export const MAX_YAML_BYTES = 256 * 1024
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const MAX_AUX_FILE_BYTES = 2 * 1024 * 1024
export const MAX_AUX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_GLOBAL_ISSUES = 100
const MAX_ID_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 300
const MAX_LISTED_PATHS = 10

const EXISTING_DONE = '已完成（原有实现）'
const DEV_PAUSED = new Set(['执行失败', '需你定'])

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true })

/** 只读扫描工作空间的 product/，取消时抛出 signal 的原因。诊断只含相对路径，不含底层错误原文。 */
export async function scanProduct(
  files: ProductFiles,
  workspacePath: string,
  signal?: AbortSignal,
  runs?: ProductRuns,
  details?: ProductDetails,
  requireValidRecords = false,
): Promise<ProductSnapshot> {
  return new ProductScanner(files, workspacePath, signal, runs, details, requireValidRecords).scan()
}

class ProductScanner {
  /** 使扫描不完整的原因，逐条保留，不受普通提示的数量上限影响。 */
  private readonly failures: string[] = []
  private readonly notices: string[] = []
  private readonly roots: Draft[] = []
  private rootOrder: string[] = []
  private productId: string | null = null
  private productName: string | undefined
  private hasProductYaml = false
  private hasSharedDir = false
  private sawBookSignals = false
  private sawSchemaVersion = false
  private legacyLocalIds = false
  private complete = true
  private stopped = false
  private entryCount = 0
  private yamlCount = 0
  private byteCount = 0
  private auxByteCount = 0

  constructor(
    private readonly files: ProductFiles,
    private readonly workspacePath: string,
    private readonly signal?: AbortSignal,
    private readonly runs?: ProductRuns,
    private readonly details?: ProductDetails,
    private readonly requireValidRecords = false,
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

    const productEntry = entries.find((entry) => entry.name === PRODUCT_FILE)
    this.hasProductYaml = Boolean(productEntry)
    const sharedEntry = entries.find(
      (entry) => entry.name === SHARED_DIR && entry.type === 'directory' && !entry.symbolicLink,
    )
    this.hasSharedDir = Boolean(sharedEntry)
    if (this.hasSharedDir) {
      await this.readSharedIndex()
    }

    if (productEntry) {
      await this.readProduct(productEntry)
    }
    if (entries.some((entry) => entry.name === NODE_FILE)) {
      this.incomplete('product/node.yaml 位置无效，产品标识应写在 product.yaml')
    }
    await this.scanContents(ROOT, entries, null, 1)
    return this.finish()
  }

  private async readSharedIndex(): Promise<void> {
    const text = await this.readAuxText(`${ROOT}/${SHARED_DIR}/index.md`)
    if (!text) return
    const heading = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('# '))
    if (heading) {
      const title = heading.slice(2).trim()
      if (title) this.productName = title
    }
  }

  private async readProduct(entry: Entry): Promise<void> {
    const result = await this.readYaml(`${ROOT}/${PRODUCT_FILE}`, entry)
    if (!result.ok) {
      this.incomplete(`product/product.yaml ${result.reason}`)
      return
    }
    if (result.data.schemaVersion !== undefined) this.sawSchemaVersion = true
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
    if (typeof result.data.title === 'string' && result.data.title.trim()) {
      this.productName = result.data.title.trim()
    } else if (typeof result.data.name === 'string' && result.data.name.trim()) {
      this.productName = result.data.name.trim()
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
        if (entry.name === NODE_FILE || (!owner && entry.name === PRODUCT_FILE)) continue
        const message = `${childPath} 是符号链接，未扫描`
        if (reserved) this.blockOwner(owner, message)
        else this.report(message)
        continue
      }
      if (entry.type !== 'directory') continue
      if (entry.name.startsWith('.')) {
        this.report(`已排除隐藏目录 ${childPath}`)
      } else if (!owner && entry.name === SHARED_DIR) {
        // 共享目录（如 _shared/mockup-kit、_shared/index.md）不属于功能分组节点。
        continue
      } else if (reserved) {
        await this.scanReserved(childPath, entry.name, owner)
      } else {
        await this.scanDirectory(childPath, entry.name, owner, depth)
      }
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
    draft.dirEntries = entries
    const nodeEntry = entries.find((entry) => entry.name === NODE_FILE)
    if (nodeEntry) {
      const looksLikeFeature = entries.some((entry) =>
        ['screens', 'scenes', 'rounds'].includes(entry.name),
      )
      if (looksLikeFeature) draft.node.kind = 'feature'
      const data = await this.readIdentity(`${path}/${NODE_FILE}`, nodeEntry, draft, false)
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
    const altBRecords = new Map<string, Entry>()
    let skippedYaml = false
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === NODE_FILE) continue
      const yamlLike = /\.ya?ml$/i.test(entry.name)
      if (name === 'screens' && entry.name.endsWith(ALT_B_YAML_EXT)) {
        const stem = entry.name.slice(0, -ALT_B_YAML_EXT.length)
        if (stem) altBRecords.set(stem, entry)
        continue
      }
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
      const kind = name === 'screens' ? 'screen' : 'scene'
      const stem = entry.name.slice(0, -YAML_EXT.length)
      const altBEntry = kind === 'screen' ? altBRecords.get(stem) : undefined
      await this.scanObject(path, entry, kind, owner, altBEntry)
    }
  }

  private async scanObject(
    directory: string,
    entry: Entry,
    kind: 'screen' | 'scene',
    owner: Draft | null,
    altBEntry?: Entry,
  ): Promise<void> {
    const path = `${directory}/${entry.name}`
    const stem = entry.name.slice(0, -YAML_EXT.length)
    const draft = createDraft(kind, stem, path, owner)
    draft.fileStem = stem
    const data = await this.readIdentity(path, entry, draft, kind === 'screen')
    if (data && data.kind !== undefined && data.kind !== kind) {
      blockIdentity(draft, '节点类型与所在目录不一致')
    }
    if (owner?.node.kind !== 'feature') blockIdentity(draft, '不直接属于任何功能')

    if (kind === 'scene' && data) {
      const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
      draft.node.sceneSpec = {
        trigger: text(data.trigger),
        response: text(data.response) || text(data.action),
        result: text(data.result) || text(data.outcome) || text(data.expect),
      }
    }
    if (kind === 'screen' && data) {
      if (data.parent !== undefined) {
        const parent = readId(data.parent)
        if (parent.state === 'valid' && !/[\\/]/.test(parent.value))
          draft.parentScreenId = parent.value
        else draft.node.issues.push('parent 无效，仅允许同功能的父画面标识，已挂回所属功能')
      }
      const spec = readScreenSpec(data)
      if (spec) draft.node.screenSpec = spec
      if (altBEntry) {
        draft.hasAltSpec = true
        const altRes = await this.readYaml(`${directory}/${altBEntry.name}`, altBEntry)
        if (!altRes.ok && this.requireValidRecords)
          this.incomplete(`${directory}/${altBEntry.name} ${altRes.reason}`)
        if (altRes.ok) {
          const altSpec = readScreenSpec(altRes.data)
          if (altSpec) draft.node.alternativeSpec = altSpec
        }
      }
    }
    this.attach(draft, owner)
  }

  /** 读取节点公共字段。身份无法判定时，整个产品根的唯一性也无法证明。 */
  private async readIdentity(
    path: string,
    entry: Entry,
    draft: Draft,
    isScreen: boolean,
  ): Promise<YamlRecord | null> {
    const result = await this.readYaml(path, entry)
    if (!result.ok) {
      this.complete = false
      blockIdentity(draft, `${entry.name} ${result.reason}`)
      return null
    }
    draft.rawYaml = result.raw
    const { data } = result
    draft.data = data
    if (data.schemaVersion !== undefined) this.sawSchemaVersion = true

    const hasBookMeta =
      data.schemaVersion === undefined &&
      (typeof data.title === 'string' ||
        typeof data.oneline === 'string' ||
        typeof data.role === 'string' ||
        Array.isArray(data.screens) ||
        Array.isArray(data.refs) ||
        typeof data.order === 'number' ||
        Array.isArray(data.happen) ||
        Array.isArray(data.states))
    if (hasBookMeta) this.sawBookSignals = true

    // 中文显示名优先取 title（node.yaml）或 name（screen.yaml）
    if (typeof data.title === 'string' && data.title.trim()) {
      draft.node.name = data.title.trim()
    } else if (typeof data.name === 'string' && data.name.trim()) {
      draft.node.name = data.name.trim()
    }

    const id = readId(data.id)
    if (id.state === 'valid') {
      draft.node.id = id.value
    } else if (id.state === 'missing' && isScreen) {
      // 产品书格式的画面文件不含 id 字段，先暂记，待 finish() 判断是否由文件名推导。
      draft.missingIdInScreen = true
    } else {
      if (id.state === 'invalid') this.complete = false
      blockIdentity(draft, id.state === 'missing' ? '缺少标识' : '标识无效')
    }

    if ([data.description, data.summary].some((v) => v != null && typeof v !== 'string')) {
      blockSelf(draft, '说明正文格式无效')
    }
    draft.node.description = readDescription(data)

    // 兼容两种 order：字符串数组（父排子）或有限数字（子自排）
    if (typeof data.order === 'number' && Number.isFinite(data.order)) {
      draft.numericOrder = data.order
    } else {
      const order = readOrder(data.order)
      if (order) draft.order = order
      else draft.node.issues.push('order 格式无效，已按名称排序')
    }

    // 兼容 references（Studio 规范）与 refs（产品书格式）
    const refSource = data.references !== undefined ? data.references : data.refs
    const references = readReferences(refSource)
    draft.node.references = references.ids
    if (!references.valid) blockSelf(draft, '引用格式无效')

    // 产品书扩展元数据（有值时才挂载，避免破坏既有严格单测的 toEqual 契约）
    if (typeof data.oneline === 'string' && data.oneline.trim()) {
      draft.node.oneline = data.oneline.trim()
    }
    if (typeof data.role === 'string' && data.role.trim()) {
      draft.node.role = data.role.trim()
    }
    if (typeof data.form === 'string' && data.form.trim()) {
      draft.node.form = data.form.trim()
    }
    if (Array.isArray(data.tags)) {
      const tags = data.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      if (tags.length > 0) draft.node.tags = tags
    }
    if (Array.isArray(data.principles)) {
      const principles = data.principles
        .filter((p): p is YamlRecord => isRecord(p))
        .map((p) => ({
          name: typeof p.name === 'string' ? p.name.trim() : '',
          says: typeof p.says === 'string' ? p.says.trim() : '',
        }))
        .filter((p) => p.name || p.says)
      if (principles.length > 0) draft.node.principles = principles
    }
    if (Array.isArray(data.asks)) {
      const asks: string[] = []
      const rawAskEntries: Array<{
        index: number
        text: string
        suggest?: string
        options: string[]
      }> = []
      data.asks.forEach((item, index) => {
        if (typeof item === 'string') {
          const text = item.trim()
          if (text) {
            asks.push(text)
            rawAskEntries.push({ index, text, options: [] })
          }
          return
        }
        if (isRecord(item)) {
          const text =
            typeof item.text === 'string'
              ? item.text.trim()
              : typeof item.q === 'string'
                ? item.q.trim()
                : ''
          if (!text) return
          asks.push(text)
          const suggest =
            typeof item.suggest === 'string' && item.suggest.trim()
              ? item.suggest.trim()
              : undefined
          const options: string[] = []
          if (suggest) options.push('按推荐')
          if (Array.isArray(item.other)) {
            for (const opt of item.other) {
              if (typeof opt === 'string' && opt.trim()) options.push(opt.trim())
            }
          } else if (typeof item.other === 'string' && item.other.trim()) {
            options.push(item.other.trim())
          }
          rawAskEntries.push({ index, text, ...(suggest ? { suggest } : {}), options })
        }
      })
      if (asks.length > 0) draft.node.asks = asks
      if (rawAskEntries.length > 0) draft.askEntries = rawAskEntries
      draft.rawAskCount = data.asks.length
    }
    if (Array.isArray(data.issues)) {
      const nodeIssues = data.issues
        .map((item) => {
          if (typeof item === 'string' && item.trim()) return { text: item.trim() }
          if (isRecord(item) && typeof item.text === 'string' && item.text.trim()) {
            const at = typeof item.at === 'string' && item.at.trim() ? item.at.trim() : undefined
            return at ? { text: item.text.trim(), at } : { text: item.text.trim() }
          }
          return null
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
      if (nodeIssues.length > 0) draft.node.nodeIssues = nodeIssues
    }
    if (Array.isArray(data.screens)) {
      const declared = data.screens.filter(
        (s): s is string => typeof s === 'string' && s.trim() !== '',
      )
      if (declared.length > 0) draft.declaredScreens = declared.map((id) => id.trim())
    }
    if (isRecord(data.askLinks)) {
      const askLinks: Record<string, number[]> = {}
      for (const [k, v] of Object.entries(data.askLinks)) {
        if (Array.isArray(v)) {
          askLinks[k] = v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
        }
      }
      draft.askLinks = askLinks
    }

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
        // Explicitly foreign records are not part of this feature's chain.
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
      if (this.requireValidRecords) this.incomplete(`${path} 轮次待核对：${current.issue}`)
      owner.roundBlocked = true
      owner.node.issues.push(`轮次待核对：${current.issue}`)
    } else {
      owner.legacyRoundId = current.id
    }
  }

  private async finish(): Promise<ProductSnapshot> {
    const drafts = flatten(this.roots)
    const isBookMode =
      !this.hasProductYaml && (this.hasSharedDir || (this.sawBookSignals && !this.sawSchemaVersion))

    if (isBookMode) {
      this.productId = `book:${basename(this.workspacePath) || 'product'}`
      this.legacyLocalIds = true
    } else if (!this.hasProductYaml) {
      this.report('缺少 product/product.yaml，仅供临时查看')
    }

    // 处理未写 id 字段的画面文件：在 book 模式或所属功能已于 node.screens 显式登记时，以文件名作为 id。
    for (const draft of drafts) {
      if (!draft.missingIdInScreen) continue
      const stem = draft.fileStem
      const declared = draft.feature?.declaredScreens
      if (stem && (isBookMode || (declared && declared.includes(stem)))) {
        draft.node.id = stem
      } else {
        blockIdentity(draft, '缺少标识')
      }
    }

    // 若功能在 node.yaml 中声明了 screens 顺序，同步到排序列表
    for (const draft of drafts) {
      if (draft.node.kind === 'feature' && draft.declaredScreens && draft.order.length === 0) {
        draft.order = [...draft.declaredScreens]
      }
    }

    const byId = new Map<string, Draft[]>()
    const byScopedId = new Map<string, Draft[]>()
    for (const draft of drafts) {
      const { id } = draft.node
      if (id === null) continue
      const matches = byId.get(id)
      if (matches) matches.push(draft)
      else byId.set(id, [draft])

      const fid = draft.feature?.node.id
      if (fid && (draft.node.kind === 'screen' || draft.node.kind === 'scene')) {
        const scoped = `${fid}/${id}`
        const scopedMatches = byScopedId.get(scoped)
        if (scopedMatches) scopedMatches.push(draft)
        else byScopedId.set(scoped, [draft])
      }
    }

    for (const [id, matches] of byId) {
      if (matches.length < 2) continue
      // 产品书模式或旧版 productId 模式下，画面/场景 ID 在所属功能内唯一即可。
      const allLocalObjects = matches.every(
        (m) =>
          (m.node.kind === 'screen' || m.node.kind === 'scene') &&
          m.feature?.node.id &&
          byId.get(m.feature.node.id)?.length === 1,
      )
      if (
        this.legacyLocalIds &&
        allLocalObjects &&
        new Set(matches.map((m) => m.feature?.node.id)).size === matches.length
      ) {
        continue
      }
      // 产品书模式下允许某个画面 ID 与其所属功能 ID 同名（例如 home/screens/home.yaml、workbench/screens/workbench.yaml）。
      if (
        isBookMode &&
        matches.length === 2 &&
        matches.some((m) => m.node.kind === 'feature') &&
        matches.some(
          (m) => (m.node.kind === 'screen' || m.node.kind === 'scene') && m.feature?.node.id === id,
        )
      ) {
        continue
      }
      // 产品书模式下允许一个功能与不同功能的画面同名（按 featureId/screenId 区分）。
      if (
        isBookMode &&
        matches.filter((m) => m.node.kind === 'feature' || m.node.kind === 'group').length <= 1 &&
        new Set(
          matches
            .filter((m) => m.node.kind === 'screen' || m.node.kind === 'scene')
            .map((m) => m.feature?.node.id),
        ).size === matches.filter((m) => m.node.kind === 'screen' || m.node.kind === 'scene').length
      ) {
        continue
      }
      const paths = matches.slice(0, MAX_LISTED_PATHS).map((draft) => draft.node.path)
      const suffix = matches.length > paths.length ? `等 ${matches.length} 处` : ''
      const message = `标识 ${id} 重复：${paths.join('、')}${suffix}`
      for (const draft of matches) blockIdentity(draft, message)
    }

    const resolveReference = (target: string): Draft[] => {
      if (target.includes('/')) {
        return byScopedId.get(target) ?? []
      }
      return byId.get(target) ?? []
    }

    for (const draft of drafts) {
      for (const target of draft.node.references) {
        const matches = resolveReference(target)
        const count = matches.length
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
    blockDependents(drafts, blocked, resolveReference)

    await this.enrichFeatures(drafts)
    const nodes: ProductNode[] = []
    this.emit(this.roots, this.rootOrder, blocked, nodes, '', isBookMode)
    projectScreenTree(nodes, drafts, byId)
    if (nodes.length === 0 && this.complete) return this.snapshot('empty', nodes, isBookMode)
    const ready = this.complete && this.productId !== null && blocked.size === 0
    return this.snapshot(ready ? 'ready' : 'partial', nodes, isBookMode)
  }

  /** 首次打开时尚无 runs 或 cases，也要计算四站进度。 */
  private async enrichFeatures(drafts: Draft[]): Promise<void> {
    for (const draft of drafts) {
      if (this.stopped) return
      if (draft.node.kind !== 'feature') continue
      const dirEntries = draft.dirEntries ?? []
      const hasMockups = dirEntries.some(
        (e) => e.name === 'mockups' && e.type === 'directory' && !e.symbolicLink,
      )
      const hasRuns = dirEntries.some((e) => e.name === 'runs' && e.type === 'directory')
      const hasCases = dirEntries.some((e) => e.name === 'cases' && e.type === 'directory')

      const screens = draft.children.filter((c) => c.node.kind === 'screen')
      const mockupHtmlById = new Map<string, string>()
      const altBMockupIds = new Set<string>()

      if (hasMockups) {
        const mockupEntries = await this.list(`${draft.node.path}/mockups`, false)
        if (mockupEntries) {
          const bDir = mockupEntries.find(
            (e) => e.name === 'b' && e.type === 'directory' && !e.symbolicLink,
          )
          const bEntries = bDir ? await this.list(`${draft.node.path}/mockups/b`, false) : null
          const bHtmlNames = new Set(
            (bEntries ?? [])
              .filter((e) => e.type === 'file' && !e.symbolicLink && e.name.endsWith('.html'))
              .map((e) => e.name.slice(0, -5)),
          )
          const aHtmlNames = new Set(
            mockupEntries
              .filter((e) => e.type === 'file' && !e.symbolicLink && e.name.endsWith('.html'))
              .map((e) => e.name.slice(0, -5)),
          )

          for (const screen of screens) {
            const sid = screen.node.id
            if (!sid) continue
            if (aHtmlNames.has(sid)) {
              const rel = `${draft.node.path}/mockups/${sid}.html`
              screen.node.mockupPath = rel
              const html = await this.readAuxText(rel)
              if (html !== null) mockupHtmlById.set(sid, html)
            }
            if (bHtmlNames.has(sid)) {
              screen.node.alternativeMockupPath = `${draft.node.path}/mockups/b/${sid}.html`
              altBMockupIds.add(sid)
            }
          }
        }
      }

      const reviewJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/1-define/review.json`)
        : null
      const redrawJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/1-define/redraw.json`)
        : null
      const devJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/2-develop/screens.json`)
        : null
      this.runs?.reconcile(this.workspacePath, devJson?.jobs, 'develop')
      this.runs?.reconcile(this.workspacePath, redrawJson, 'redraw')
      const authoringJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/3-cases/authoring.json`)
        : null
      this.runs?.reconcile(this.workspacePath, { authoring: authoringJson }, 'cases')
      const iterateScreensJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/4-iterate/screens.json`)
        : null
      this.runs?.reconcile(this.workspacePath, iterateScreensJson?.jobs, 'iterate')
      const iterateStationJson = hasRuns
        ? await this.readAuxJson(`${draft.node.path}/runs/4-iterate/station.json`)
        : null

      const caseTexts = new Map<string, string>()
      let indexText: string | null = null
      if (hasCases) {
        for (const ce of (await this.list(draft.node.path + '/cases')) ?? []) {
          if (ce.symbolicLink || ce.name.startsWith('.') || ce.name === 'materials') continue
          if (ce.type === 'file' && ce.name === 'index.yaml')
            indexText = await this.readAuxText(draft.node.path + '/cases/index.yaml')
          if (ce.type !== 'directory') continue
          const text = await this.readAuxText(draft.node.path + '/cases/' + ce.name + '/case.yaml')
          if (text !== null) caseTexts.set(ce.name, text)
        }
      }

      const evidence: EvidenceReader = {
        requireValidRecords: this.requireValidRecords,
        read: (segments, name) => this.readAuxText([draft.node.path, ...segments, name].join('/')),
        list: async (segments, type) =>
          ((await this.list([draft.node.path, ...segments].join('/'))) ?? [])
            .filter((e) => !e.symbolicLink && e.type === type)
            .map((e) => e.name),
      }
      try {
        const featureWorkflow = await computeWorkflow({
          draft,
          screens,
          mockupHtmlById,
          altBMockupIds,
          reviewJson,
          redrawJson,
          devJson,
          authoringJson,
          iterateScreensJson,
          iterateStationJson,
          caseTexts,
          indexText,
          evidence,
          details: this.details,
        })
        draft.node.featureWorkflow = featureWorkflow
      } catch (error) {
        if (this.details || error instanceof ProjectFileError) throw error
        this.signal?.throwIfAborted()
        draft.node.issues.push('工作流资料无法核验，请检查规格与用例')
      }
    }
  }

  /** 按前序输出，父节点先于子节点。 */
  private emit(
    siblings: Draft[],
    order: string[],
    blocked: Set<Draft>,
    output: ProductNode[],
    prefixNumber: string,
    isBookMode: boolean,
  ): void {
    const sorted = sortSiblings(siblings, order)
    let groupOrFeatureSeq = 0
    let screenSeq = 0
    for (const draft of sorted) {
      const { node, feature } = draft
      node.featureId = feature?.node.id ?? null
      // 旧 rounds/*.yaml 绑定在首次产品重开前保持原样。单页不能继承兄弟页推进的汇总轮次。
      const productRound = node.screenWorkflow?.productRound ?? node.featureWorkflow?.productRound
      node.roundId =
        productRound && productRound !== 'R1' ? productRound : (feature?.legacyRoundId ?? null)
      node.bindable =
        this.complete && this.productId !== null && node.id !== null && !blocked.has(draft)

      let nextPrefix = prefixNumber
      if (isBookMode) {
        if (node.kind === 'group' || node.kind === 'feature') {
          groupOrFeatureSeq += 1
          const num = prefixNumber ? `${prefixNumber}.${groupOrFeatureSeq}` : `${groupOrFeatureSeq}`
          node.number = num
          nextPrefix = num
        } else if (node.kind === 'screen') {
          screenSeq += 1
          node.screenIndex = screenSeq
        }
      }

      output.push(node)
      this.emit(draft.children, draft.order, blocked, output, nextPrefix, isBookMode)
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
    const bytes = Buffer.byteLength(file.content, 'utf8')
    this.byteCount += bytes
    if (this.byteCount > MAX_TOTAL_BYTES) {
      this.stop(path + ' 读取时超过资料总体积上限')
      return { ok: false, reason: '超过资料总体积上限' }
    }
    if (bytes > MAX_YAML_BYTES) return { ok: false, reason: '超过文件体积上限' }
    return parseYaml(file.content)
  }

  /** 只读读取效果图 HTML 或站内状态 JSON/Markdown，受独立限额保护，缺失返回 null。 */
  private async readAuxText(path: string): Promise<string | null> {
    this.signal?.throwIfAborted()
    const absolute = this.absolute(path)
    let info
    try {
      info = await this.files.stat(absolute)
    } catch (error) {
      this.signal?.throwIfAborted()
      if (isEnoent(error)) return null
      throw new ProjectFileError('unavailable', path + ' 读取失败')
    }
    this.signal?.throwIfAborted()
    const validate = (size: number) => {
      if (size > MAX_AUX_FILE_BYTES || this.auxByteCount + size > MAX_AUX_TOTAL_BYTES)
        throw new ProjectFileError('too-large', path + ' 超过资料读取上限')
    }
    if (info.type !== 'file') throw new ProjectFileError('invalid', path + ' 不是普通文件')
    validate(info.size)
    const file = await this.files.readFile(absolute).catch(() => {
      throw new ProjectFileError('unavailable', path + ' 读取失败')
    })
    this.signal?.throwIfAborted()
    const bytes = Buffer.byteLength(file.content, 'utf8')
    if (file.encoding !== 'utf-8' || bytes !== info.size)
      throw new ProjectFileError('conflict', path + ' 未完整读取')
    validate(bytes)
    this.auxByteCount += bytes
    return file.content
  }

  private async readAuxJson(path: string): Promise<YamlRecord | null> {
    const text = await this.readAuxText(path)
    if (text === null) return null
    try {
      const data: unknown = JSON.parse(text)
      if (isRecord(data)) return data
    } catch {
      /* incomplete JSON must not clear confirmations */
    }
    throw new ProjectFileError('invalid', path + ' 格式损坏')
  }

  /** 普通读取失败返回 null，取消始终向外抛出。 */
  private async attempt<T>(operation: () => Promise<T>): Promise<T | null> {
    this.signal?.throwIfAborted()
    let result: T | null
    try {
      result = await operation()
    } catch (error) {
      if (this.details) throw error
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
    if (this.details) throw new ProjectFileError('too-large', message)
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
    return this.snapshot('error', [], false)
  }

  private snapshot(
    status: ProductSnapshot['status'],
    nodes: ProductNode[],
    isBookMode = false,
  ): ProductSnapshot {
    const result: ProductSnapshot = {
      productId: this.productId,
      status,
      complete: this.complete,
      nodes,
      issues: [...this.failures, ...this.notices],
    }
    if (isBookMode) result.format = 'book'
    if (this.productName) result.productName = this.productName
    return result
  }
}

interface ComputeWorkflowInput {
  draft: Draft
  screens: Draft[]
  mockupHtmlById: Map<string, string>
  altBMockupIds: Set<string>
  reviewJson: YamlRecord | null
  redrawJson: YamlRecord | null
  devJson: YamlRecord | null
  authoringJson: YamlRecord | null
  iterateScreensJson: YamlRecord | null
  iterateStationJson: YamlRecord | null
  caseTexts: Map<string, string>
  indexText: string | null
  evidence: EvidenceReader
  details?: ProductDetails
}

async function computeWorkflow(input: ComputeWorkflowInput): Promise<ProductFeatureWorkflow> {
  const {
    draft,
    screens,
    mockupHtmlById,
    altBMockupIds,
    reviewJson,
    redrawJson,
    devJson,
    authoringJson,
    iterateScreensJson,
    iterateStationJson,
    caseTexts,
    indexText,
    evidence,
  } = input

  const screenById = new Map<string, Draft>()
  for (const s of screens) {
    if (s.node.id) screenById.set(s.node.id, s)
  }

  // 显式 screens 只限定画面；无界面场景使用同一进度和确认记录，不依赖 HTML。
  const nodeData = draft.data ?? {}
  const scenes: string[] = []
  for (const scene of draft.children) {
    const { kind, id } = scene.node
    if (
      kind !== 'scene' ||
      !id ||
      scene.identityBlocked ||
      scene.selfBlocked ||
      !scene.data ||
      !validScene(scene.data, scene.fileStem ?? '')
    )
      continue
    screenById.set(id, scene)
    scenes.push(id)
  }
  const screenIds = deliverableIds(
    nodeData,
    screens.flatMap((s) => (s.node.id ? [s.node.id] : [])),
    scenes,
  )
  const pages = new Map<string, PageState>()

  const rawAskCount = draft.rawAskCount ?? draft.node.asks?.length ?? 0
  const reviewAsks = isRecord(reviewJson?.asks) ? reviewJson.asks : {}
  const pendingAskIndices = new Set<number>()
  for (let i = 0; i < rawAskCount; i += 1) {
    if (!reviewAsks[String(i)]) pendingAskIndices.add(i)
  }
  if (draft.askEntries && draft.askEntries.length > 0) {
    draft.node.askItems = draft.askEntries.map((entry) => {
      const rawChoice = reviewAsks[String(entry.index)]
      const chosen =
        typeof rawChoice === 'string' && rawChoice.trim() ? rawChoice.trim() : undefined
      return {
        ...entry,
        ...(chosen ? { chosen } : {}),
      }
    })
  }

  const jobsRecord = isRecord(devJson?.jobs) ? devJson.jobs : {}
  const sortedJobs = sortedDevelopJobs(jobsRecord)
  const latestJobByScreen = getLatestJobByScreen(jobsRecord, sortedJobs)
  let confirmedCount = 0
  let completedCount = 0
  let hasPausedDev = false
  for (const sid of screenIds) {
    const screenDraft = screenById.get(sid)
    const page = evaluatePage(
      sid,
      {
        title: screenDraft?.node.name ?? sid,
        scene: screenDraft?.node.kind === 'scene',
        html: mockupHtmlById.get(sid) ?? null,
        raw: screenDraft?.rawYaml ?? null,
        spec: screenDraft?.data ?? null,
        hasB: !!screenDraft?.hasAltSpec || altBMockupIds.has(sid),
      },
      nodeData,
      reviewJson ?? {},
      latestJobByScreen.get(sid),
    )
    pages.set(sid, page)
    const {
      digest,
      confirmed,
      status: devStatus,
      topStatus: latestJobTopStatus,
      hasB: hasAlternativeB,
    } = page
    const latest = latestJobByScreen.get(sid)
    const jobId = latest?.jobId ?? ''
    const stale = page.marked && !confirmed
    const design: ProductScreenWorkflow['design'] = hasAlternativeB
      ? '挑 A/B'
      : confirmed
        ? '已定'
        : stale || devStatus === '需重开发'
          ? '需重定'
          : '未定'

    const badgeMap: Record<string, string> = {
      排队中: '排队',
      开发中: '开发中',
      待审查: '待审',
      需你定: '需你定',
      执行失败: '执行失败',
      已取消: '已取消',
      [unreported]: unreported,
      [unknownRun]: unknownRun,
      已完成: '✓ 已开发',
      [EXISTING_DONE]: '✓ 原有实现',
    }
    let badge = badgeMap[devStatus] ?? design
    if (confirmed && devStatus === '需重开发') badge = '需重开发'

    if (confirmed) confirmedCount += 1
    if (DEV_DONE.has(devStatus)) completedCount += 1
    if (DEV_PAUSED.has(devStatus)) hasPausedDev = true

    const rawRedraw = isRecord(redrawJson?.[sid]) ? redrawJson[sid] : null
    const redrawing = rawRedraw?.state === 'running'
    const busy = redrawing || devStatus === '开发中' || devStatus === '待审查'
    const confirmReason = redrawing
      ? '先停下本画面的重画任务'
      : busy
        ? '先停下本画面的开发任务'
        : hasAlternativeB
          ? '先挑 A/B'
          : !digest
            ? '缺画面说明或效果图'
            : ''
    const relatedAskIndices = draft.askLinks?.[sid] ?? []
    const relatedPending = relatedAskIndices.some((idx) => pendingAskIndices.has(idx))
    const startReason = redrawing
      ? '重画中'
      : hasAlternativeB
        ? '先挑 A/B'
        : !confirmed
          ? '需先确认本画面设计'
          : relatedPending
            ? '先在总览选完和本画面有关的待你定'
            : !DEV_DONE.has(latestJobTopStatus) && DEV_PAUSED.has(devStatus)
              ? devStatus
              : devStatus === '排队中' ||
                  devStatus === '开发中' ||
                  devStatus === '待审查' ||
                  DEV_DONE.has(devStatus)
                ? `本画面${devStatus}`
                : ''
    const rawDetail =
      latest && typeof latest.job.detail === 'string' ? latest.job.detail.trim() : ''
    const detailFirstLine = rawDetail ? rawDetail.split(/\r?\n/)[0].trim().slice(0, 120) : ''
    const lastRedraw =
      rawRedraw && typeof rawRedraw.turnId === 'string' && typeof rawRedraw.state === 'string'
        ? {
            ...runFields(rawRedraw),
            ...(typeof rawRedraw.detail === 'string'
              ? { detail: rawRedraw.detail.slice(0, 500) }
              : {}),
            turnId: rawRedraw.turnId,
            state: rawRedraw.state,
            ...(typeof rawRedraw.engine === 'string' ? { engine: rawRedraw.engine } : {}),
            ...(typeof rawRedraw.note === 'string' && rawRedraw.note
              ? { note: rawRedraw.note }
              : {}),
            ...(typeof rawRedraw.startedAt === 'string' ? { startedAt: rawRedraw.startedAt } : {}),
          }
        : undefined

    if (screenDraft) {
      screenDraft.node.screenWorkflow = {
        design,
        digestVersion: page.version,
        devRevision: page.devRevision,
        development: devStatus,
        badge,
        confirmed,
        hasAlternativeB,
        ...(relatedPending ? { pendingAsk: true } : {}),
        ...(digest ? { digest } : {}),
        ...(busy ? { busy: true } : {}),
        ...(confirmReason ? { confirmReason } : {}),
        ...(startReason ? { startReason } : {}),
        ...(jobId ? { jobId } : {}),
        ...(detailFirstLine ? { detail: detailFirstLine } : {}),
        ...(lastRedraw ? { lastRedraw } : {}),
      }
    }
  }

  const devJobs: ProductDevelopJob[] = [...sortedJobs].reverse().map(([jid, job]) => {
    const detail = typeof job.detail === 'string' ? job.detail.trim() : ''
    const normalizedStatus = normalizeJobStatus(job)
    const jobScreenIds = isRecord(job.screens) ? Object.keys(job.screens) : []
    const rawOutcomes = isRecord(job.outcomes) ? job.outcomes : {}
    const outcomes: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawOutcomes)) {
      if (typeof v === 'string') outcomes[k] = v
    }
    const label =
      typeof job.label === 'string' && job.label.trim()
        ? job.label.trim()
        : jobScreenIds.join('、') || jid.slice(0, 8)
    const retryableScreens = jobScreenIds.filter((sid) => {
      const page = screenById.get(sid)?.node.screenWorkflow
      return (
        latestJobByScreen.get(sid)?.jobId === jid &&
        page?.confirmed &&
        !page.busy &&
        !page.devRevision &&
        !(draft.askLinks?.[sid] ?? []).some((idx) => pendingAskIndices.has(idx))
      )
    })
    const canCancel =
      normalizedStatus === '排队中' ||
      normalizedStatus === '开发中' ||
      normalizedStatus === '待审查' ||
      (!job.background && DEV_PAUSED.has(normalizedStatus))
    const canRetry =
      (DEV_PAUSED.has(normalizedStatus) ||
        [unreported, unknownRun, '已取消'].includes(normalizedStatus)) &&
      (job.background
        ? retryableScreens.length > 0
        : jobScreenIds.length > 0 && retryableScreens.length === jobScreenIds.length)
    return {
      ...runFields(job),
      ...(typeof job.evidence === 'string' ? { evidence: job.evidence.slice(0, 4000) } : {}),
      ...(typeof job.inventories === 'string'
        ? { inventories: job.inventories.slice(0, 4000) }
        : {}),
      jobId: jid,
      status: normalizedStatus,
      label,
      screens: jobScreenIds,
      outcomes,
      ...(detail ? { detail: detail.slice(0, 240) } : {}),
      ...(typeof job.startedAt === 'string' ? { startedAt: job.startedAt } : {}),
      ...(typeof job.attempt === 'number' && job.attempt >= 1 ? { attempt: job.attempt } : {}),
      ...(typeof job.requestId === 'string' ? { requestId: job.requestId } : {}),
      canCancel,
      ...(job.background && canRetry ? { retryableScreens } : {}),
      canRetry,
    }
  })

  const total = screenIds.length
  const pendingAsks = pendingAskIndices.size
  const iterateState = iterateScreensJson ?? {}
  const { snapshot: cases, gaps } = projectCases({
    featurePath: draft.node.path,
    featureId: draft.node.id ?? '',
    featureName: draft.node.name,
    nodeData,
    reviewJson: reviewJson ?? {},
    devJson: devJson ?? {},
    authoring: authoringJson ?? {},
    iterateState,
    ownScreens: screenIds,
    pages,
    caseTexts,
    indexText,
    strictRead: !!evidence.requireValidRecords,
    issues: [],
  })
  const { designDone, developmentDone, stationPassed: casesConfirmed } = cases
  const casesStatus = cases.authoringStatus
  const iterateStatus =
    typeof iterateStationJson?.status === 'string' ? iterateStationJson.status : undefined
  // 详情和已有签收共用第四站证据。仅计算摘要且未签收时可跳过。
  const checkEvidence = !!(iterateState.final || iterateState.screenSignoffs)
  const iteration = await projectIterate(
    cases,
    iterateState,
    checkEvidence || input.details ? evidence : null,
    !!evidence.requireValidRecords,
  )
  if (input.details) {
    iteration.signoffs = await readSignoffs(
      evidence,
      iteration.featureId,
      iterateState,
      iteration.issues,
    )
    input.details.set(draft.node.path, { cases, iteration })
  }
  const finalSigned = iteration.accepted
  let signedScreens = 0
  for (const block of iteration.blocks) {
    const workflow = screenById.get(block.screenId)?.node.screenWorkflow
    if (!workflow) continue
    workflow.productRound = block.productRound
    workflow.casesConfirmed = block.casesConfirmed
    workflow.finalSigned = block.accepted
    if (block.accepted) signedScreens++
  }

  let badgeText: string
  let badgeTone: ProductFeatureWorkflow['badgeTone']
  if (pendingAsks > 0) {
    badgeText = `待你定 ${pendingAsks}`
    badgeTone = 'warn'
  } else if (total === 0) {
    badgeText = '缺画面'
    badgeTone = 'muted'
  } else {
    const numerator = designDone ? completedCount : confirmedCount
    badgeText = `${numerator}/${total}`
    badgeTone = hasPausedDev ? 'warn' : developmentDone ? 'done' : 'muted'
  }

  return {
    total,
    confirmed: confirmedCount,
    completed: completedCount,
    pendingAsks,
    designDone,
    developmentDone,
    casesCount: cases.totalCases,
    gapsCount: gaps.length,
    productRound: iteration.productRound,
    signedScreens,
    iterateJobs: iteration.jobs,
    casesConfirmed,
    caseRun: cases.caseRun,
    ...(casesStatus ? { casesStatus } : {}),
    ...(iterateStatus
      ? { iterateStatus: iterateStatus === '已验收' && !finalSigned ? '待验收' : iterateStatus }
      : {}),
    finalSigned,
    badgeText,
    badgeTone,
    ...(devJobs.length > 0 ? { devJobs } : {}),
  }
}

/** 只投影展示关系。目录、轮次、引用和工作流始终按原始功能归属解析。 */
function projectScreenTree(
  nodes: ProductNode[],
  drafts: Draft[],
  byId: Map<string, Draft[]>,
): void {
  const parents = new Map<Draft, Draft>()
  for (const screen of drafts) {
    const id = screen.parentScreenId
    if (!id || !screen.feature || screen.identityBlocked) continue
    const candidates = byId.get(id)?.filter((d) => d.node.kind === 'screen') ?? []
    const local = candidates.filter((d) => d.feature === screen.feature)
    if (local.length === 1 && !local[0].identityBlocked) {
      parents.set(screen, local[0])
    } else {
      const reason = local.length
        ? '父画面标识冲突'
        : candidates.length
          ? '跨功能引用父画面'
          : '父画面缺失'
      screen.node.issues.push(`parent ${id} ${reason}，已挂回所属功能`)
    }
  }
  if (!parents.size) return

  // 沿父链迭代，按声明深度校验，避免深链溢栈或因扫描顺序截断后误放行第十层。
  const depths = new Map<Draft, number>()
  for (const screen of parents.keys()) {
    const path = new Set<Draft>()
    let cursor: Draft | undefined = screen
    while (cursor && !depths.has(cursor) && !path.has(cursor)) {
      path.add(cursor)
      cursor = parents.get(cursor)
    }
    let depth = cursor ? depths.get(cursor) : 0
    for (const item of [...path].reverse()) {
      if (depth === undefined) {
        item.node.issues.push('parent 循环引用，已挂回所属功能')
        depths.set(item, 1)
        if (item === cursor) depth = 1
        continue
      }
      depths.set(item, ++depth)
      const parent = parents.get(item)
      if (!parent) continue
      if (depth > MAX_SCREEN_DEPTH) {
        item.node.issues.push(`parent 画面深度超过 ${MAX_SCREEN_DEPTH} 层，已挂回所属功能`)
        continue
      }
      item.node.parentKey = parent.node.key
      item.node.parentScreenId = parent.node.id!
    }
  }

  // 保留同级排序及原有编号，快照仍保证父节点先于子节点。
  const children = new Map<string | null, ProductNode[]>()
  for (const node of nodes) {
    const siblings = children.get(node.parentKey) ?? []
    siblings.push(node)
    children.set(node.parentKey, siblings)
  }
  nodes.length = 0
  function append(key: string | null): void {
    for (const node of children.get(key) ?? []) {
      nodes.push(node)
      append(node.key)
    }
  }
  append(null)
}

function readScreenSpec(data: YamlRecord): ProductScreenSpec | undefined {
  const by = typeof data.by === 'string' && data.by.trim() ? data.by.trim() : undefined
  const happen = readScreenItems(data.happen)
  const look = readScreenItems(data.look)
  const states = readScreenStates(data.states)
  const steps = readScreenRoutes(data.steps)
  if (!by && happen.length === 0 && look.length === 0 && states.length === 0 && !steps) {
    return undefined
  }
  return {
    ...(by ? { by } : {}),
    happen,
    look,
    states,
    ...(steps ? { steps } : {}),
  }
}

function readScreenItems(value: unknown): ProductScreenSpec['happen'] {
  if (!Array.isArray(value)) return []
  const items: ProductScreenSpec['happen'] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      items.push({ text: entry.trim() })
    } else if (isRecord(entry) && typeof entry.text === 'string' && entry.text.trim()) {
      items.push({
        ...(typeof entry.id === 'string' && entry.id.trim() ? { id: entry.id.trim() } : {}),
        text: entry.text.trim(),
        ...(entry.new === true ? { isNew: true } : {}),
      })
    }
  }
  return items
}

function readScreenStates(value: unknown): ProductScreenSpec['states'] {
  if (!Array.isArray(value)) return []
  const states: ProductScreenSpec['states'] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      states.push({ name: entry.trim() })
    } else if (isRecord(entry) && typeof entry.name === 'string' && entry.name.trim()) {
      const desc =
        typeof entry.desc === 'string' && entry.desc.trim() ? entry.desc.trim() : undefined
      states.push(desc ? { name: entry.name.trim(), desc } : { name: entry.name.trim() })
    }
  }
  return states
}

function readScreenRoutes(value: unknown): ProductScreenSpec['steps'] {
  if (!Array.isArray(value)) return undefined
  const routes: NonNullable<ProductScreenSpec['steps']> = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    if (!id && !title) continue
    const rawItems = Array.isArray(entry.items) ? entry.items : []
    const items = rawItems
      .filter((it): it is YamlRecord => isRecord(it))
      .map((it, idx) => ({
        id: typeof it.id === 'string' && it.id.trim() ? it.id.trim() : `step-${idx + 1}`,
        ...(typeof it.state === 'string' && it.state.trim() ? { state: it.state.trim() } : {}),
        ...(typeof it.target === 'string' && it.target.trim() ? { target: it.target.trim() } : {}),
        ...(typeof it.action === 'string' && it.action.trim() ? { action: it.action.trim() } : {}),
        ...(typeof it.caption === 'string' && it.caption.trim()
          ? { caption: it.caption.trim() }
          : {}),
        ...(typeof it.expect === 'string' && it.expect.trim() ? { expect: it.expect.trim() } : {}),
        ...(Array.isArray(it.happen)
          ? { happen: it.happen.filter((h): h is string => typeof h === 'string') }
          : {}),
        ...(Array.isArray(it.look)
          ? { look: it.look.filter((l): l is string => typeof l === 'string') }
          : {}),
        ...(typeof it.goto === 'string' && it.goto.trim() ? { goto: it.goto.trim() } : {}),
      }))
    routes.push({
      id: id || title,
      title: title || id,
      ...(typeof entry.kind === 'string' && entry.kind.trim() ? { kind: entry.kind.trim() } : {}),
      ...(typeof entry.preset === 'string' && entry.preset.trim()
        ? { preset: entry.preset.trim() }
        : {}),
      items,
    })
  }
  return routes.length > 0 ? routes : undefined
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
function blockDependents(
  drafts: Draft[],
  blocked: Set<Draft>,
  resolveReference: (target: string) => Draft[],
): void {
  const usersByTarget = new Map<Draft, Draft[]>()
  for (const draft of drafts) {
    for (const target of draft.node.references) {
      const targets = resolveReference(target)
      if (targets.length !== 1) continue
      const targetDraft = targets[0]
      const users = usersByTarget.get(targetDraft)
      if (users) users.push(draft)
      else usersByTarget.set(targetDraft, [draft])
    }
  }
  for (const source of blocked) {
    if (source.node.id === null) continue
    for (const user of usersByTarget.get(source) ?? []) {
      if (blocked.has(user)) continue
      blockSelf(user, `引用目标 ${source.node.id} 待核对`)
      blocked.add(user)
    }
  }
}

function flatten(drafts: Draft[]): Draft[] {
  return drafts.flatMap((draft) => [draft, ...flatten(draft.children)])
}

// Discovery only. Look up an existing directory entry by name, never resolve
// a path supplied by YAML. Legacy product books can use the filename as id.
export function screenMockupName(content: string, stem: string) {
  const spec = parseYaml(content)
  if (!spec.ok) return
  const id = readId(spec.data.id)
  if (id.state === 'invalid') return
  return (id.state === 'valid' ? id.value : stem) + '.html'
}

function parseYaml(content: string): YamlResult {
  try {
    const document = parseDocument(content)
    if (document.errors.length > 0) return { ok: false, reason: '格式损坏' }
    const data: unknown = document.toJS({ maxAliasCount: 20 })
    if (!isRecord(data)) return { ok: false, reason: '内容不是字段集合' }
    if (data.schemaVersion !== undefined && data.schemaVersion !== 1) {
      return { ok: false, reason: '使用了不支持的格式版本' }
    }
    return { ok: true, data, raw: content }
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
  const value = [data.description, data.summary, data.oneline, data.role].find(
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
  const listPosition = ({ node }: Draft): number =>
    (node.id === null ? undefined : positions.get(node.id)) ?? order.length
  const numPosition = (draft: Draft): number => draft.numericOrder ?? Number.POSITIVE_INFINITY
  return [...siblings].sort(
    (a, b) =>
      listPosition(a) - listPosition(b) ||
      numPosition(a) - numPosition(b) ||
      collator.compare(a.node.name, b.node.name) ||
      compareText(a.node.path, b.node.path),
  )
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
