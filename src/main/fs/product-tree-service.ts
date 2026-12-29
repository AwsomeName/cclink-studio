import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isSeq, stringify, type Document } from 'yaml'
import {
  productTreeActionSchema,
  type ProductNode,
  type ProductTreeAction,
  type ProductTreeResult,
} from '../../shared/app-development'
import type { FileService } from './file-service'
import {
  assertSafeScreenId,
  fileExistsSafe,
  isRecord,
  readJsonFileStrict,
  resolveSafeSubdir,
  withFeatureLock,
  withProductRootLock,
} from './product-fs-guard'
import { MAX_DEPTH, MAX_SCREEN_DEPTH, scanProduct } from './product-scan'
import { ProductTreeChange, rollbackProductChange } from './product-tree-change'
import { adjustList, editYaml, rewriteIdentity } from './product-tree-yaml'

type Target = { path: string; id: string }
type Identified = ProductNode & Target
type Options = { fs: FileService; assertCurrent: () => void }
const directory = (node: ProductNode) => node.kind === 'feature' || node.kind === 'group'
const yamlPath = (node: ProductNode) => (directory(node) ? node.path + '/node.yaml' : node.path)
const ownerPath = (node: ProductNode) => dirname(dirname(node.path))
const depth = (path: string) => path.split('/').length - 1

// 只按常见页面/模块目录和文件名提出建议，不打开源码、不跟随链接。
async function previewSource({ fs, assertCurrent }: Options, root: string) {
  const suggestions: NonNullable<ProductTreeResult['suggestions']> = []
  const queue = ['']
  let remaining = 12000
  while (queue.length && remaining > 0 && suggestions.length < 100) {
    const dir = queue.shift()!
    assertCurrent()
    const entries = await fs.readDir(join(root, dir))
    for (const entry of entries) {
      if (--remaining < 0 || suggestions.length >= 100) break
      const { name } = entry
      if (
        entry.symbolicLink ||
        name.startsWith('.') ||
        /^(product|node_modules|dist|build|out|coverage|vendor|target|Pods)$/i.test(name)
      )
        continue
      const source = dir ? dir + '/' + name : name
      if (source.length > 4096) continue
      const container = /^(pages?|views?|screens?|modules?|features?|routes?|app)$/i.test(
        basename(dir),
      )
      const folder = entry.type === 'directory'
      if (folder && depth(source) < 7) queue.push(source)
      if (!folder && !/\.(?:[jt]sx?|vue|svelte|dart|swift|kt|wxml)$/i.test(name)) continue
      const stem = folder ? name : name.replace(/\.[^.]+$/, '')
      if (!(container || (!folder && /(?:Screen|Page|Activity|View|Fragment)$/.test(stem))))
        continue
      if (/^(layout|route|main|_app)$|\.(test|spec|d)$/i.test(stem)) continue
      if (stem.trim() && !/[\p{Cc}]/u.test(stem))
        suggestions.push({ source, name: stem.trim().slice(0, 120) })
    }
  }
  return suggestions
}

async function assertIdle(ws: string, features: Set<string>) {
  for (const path of features) {
    const feature = await resolveSafeSubdir(ws, path.split('/'), false)
    if (!feature) throw Error('功能目录已变化')
    for (const [station, file] of [
      ['2-develop', 'screens.json'],
      ['3-cases', 'authoring.json'],
      ['4-iterate', 'screens.json'],
      ['4-iterate', 'station.json'],
    ]) {
      const state = await readJsonFileStrict(feature, ['runs', station], file)
      if (state.jobs !== undefined && !isRecord(state.jobs))
        throw Error('任务状态格式异常，请先核对 ' + path)
      const jobs = isRecord(state.jobs) ? Object.values(state.jobs) : []
      for (const job of [state, ...jobs]) {
        if (!isRecord(job)) throw Error('任务记录损坏，请先核对 ' + path)
        if (['排队中', '开发中', '待审查', '写作中', '检查中'].includes(String(job.status)))
          throw Error(path + ' 有任务' + job.status + '，请先停止任务再操作')
      }
    }
  }
}

async function writeScreen(
  change: ProductTreeChange,
  path: string,
  id: string,
  name: string,
  parent?: string,
) {
  const escaped = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  await change.write(
    path + '/screens/' + id + '.yaml',
    stringify({ id, kind: 'screen', name, parent, states: [{ name: '默认' }] }),
  )
  await change.write(
    path + '/mockups/' + id + '.html',
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;background:#f4f6fa;font:16px system-ui;color:#243042}header{background:white;padding:20px;font-weight:600}main{margin:18px;padding:60px 16px;border:1px dashed #b7c2d1;border-radius:12px;text-align:center;color:#67758b}</style><header>' +
      escaped +
      '</header><main data-state="默认">初始样稿 · 待补充内容</main></html>',
  )
}

async function newDirectory(
  change: ProductTreeChange,
  base: string,
  kind: 'feature' | 'group',
  name: string,
  source?: string,
) {
  const id = randomUUID()
  const path = base + '/' + id
  await change.directory(path, true)
  const screen = source ? randomUUID() : undefined
  await change.write(
    path + '/node.yaml',
    stringify({
      id,
      kind,
      title: name,
      source,
      ...(kind === 'feature' && { screens: screen ? [screen] : [] }),
    }),
  )
  if (screen) await writeScreen(change, path, screen, name)
  return { id, path }
}

function screenDepth(nodes: ProductNode[], parent?: ProductNode): number {
  let count = 0
  while (parent?.kind === 'screen') {
    if (++count > MAX_SCREEN_DEPTH || parent.issues.some((issue) => issue.startsWith('parent ')))
      throw Error('请先修复父画面关系')
    const key = parent.parentKey
    parent = nodes.find((n) => n.key === key)
  }
  return count
}

function subtree(nodes: ProductNode[], node: Identified): Identified[] {
  const keys = new Set([node.path])
  return nodes.filter((item): item is Identified => {
    if (item.path !== node.path && !(item.parentKey && keys.has(item.parentKey))) return false
    if (!item.id) throw Error('子树存在缺少标识的节点，请先核对 ' + item.path)
    keys.add(item.path)
    return true
  })
}

async function moveAssets(
  change: ProductTreeChange,
  item: Identified,
  dest?: string,
  nextId = item.id,
) {
  if (item.kind !== 'screen') return
  assertSafeScreenId(item.id)
  for (const folder of ['mockups', 'mockups/b']) {
    const path = ownerPath(item) + '/' + folder + '/' + item.id + '.html'
    if (dest) {
      if (await change.exists(path))
        await change.move(path, dest + '/' + folder + '/' + nextId + '.html')
    } else await change.archive(path)
  }
}

async function resolveCopy(
  ws: string,
  change: ProductTreeChange,
  nodes: ProductNode[],
  branch: Identified[],
  input: Extract<ProductTreeAction, { action: 'resolveCopy' }>,
) {
  const map = new Map(input.mapping.map((m) => [m.path, m]))
  const used = new Set(nodes.map((n) => n.id))
  if (map.size !== branch.length || input.mapping.length !== branch.length)
    throw Error('副本内容已变化，请重新预览')
  const local = new Map<string, string>()
  const simple = new Map<string, string | null>()
  const scoped = new Map<string, string>()
  for (const item of branch) {
    const row = map.get(item.path)
    if (!row || row.id !== item.id || used.has(row.newId))
      throw Error('标识已变化或重复，请重新预览')
    used.add(row.newId)
    simple.set(item.id, simple.has(item.id) ? null : row.newId)
    if (!directory(item)) {
      assertSafeScreenId(item.id)
      const owner = map.get(ownerPath(item))
      if (!owner || local.has(owner.path + '/' + item.id)) throw Error('副本内的画面标识不唯一')
      local.set(owner.path + '/' + item.id, row.newId)
      scoped.set(owner.id + '/' + item.id, owner.newId + '/' + row.newId)
    }
  }
  for (const item of branch) {
    const newId = map.get(item.path)!.newId
    const base = directory(item) ? item.path : ownerPath(item)
    const lookup = (value: string, field: string) => {
      if (scoped.has(value)) return scoped.get(value)!
      if (['featureId', 'feature'].includes(field) && map.get(base)?.id === value)
        return map.get(base)!.newId
      if (['screens', 'parent', 'screenId', 'screen', 'scene', 'sceneId'].includes(field))
        return local.get(base + '/' + value) ?? value
      const own = local.get(base + '/' + value)
      if (own) return own
      if (simple.get(value) === null) throw Error('副本内引用不明确，请核对 ' + value)
      return simple.get(value) ?? value
    }
    const update = (doc: Document) => rewriteIdentity(doc, newId, lookup)
    const target = directory(item) ? yamlPath(item) : dirname(item.path) + '/' + newId + '.yaml'
    await editYaml(ws, change, yamlPath(item), update, target)
    if (directory(item)) {
      for (const dir of [
        'runs',
        'rounds',
        'cases',
        'signoffs',
        'approvals',
        'dispatches',
        'batches',
        'stations',
      ])
        await change.archive(item.path + '/' + dir)
    } else if (item.kind === 'screen') {
      const alt = base + '/screens/' + item.id + '.b.yaml'
      if (await change.exists(alt))
        await editYaml(ws, change, alt, update, base + '/screens/' + newId + '.b.yaml')
      await moveAssets(change, item, base, newId)
    }
  }
}

export async function executeProductTreeAction(
  raw: ProductTreeAction,
  options: Options,
): Promise<ProductTreeResult> {
  const input = productTreeActionSchema.parse(raw)
  const { assertCurrent, fs } = options
  assertCurrent()
  if (fs.getCurrentAccessRoot() !== input.workspacePath) throw Error('请在当前本地工作空间操作')
  // 同一工作区按请求顺序解析路径，避免并发 realpath 乱序进入产品根锁。
  // 解析结束即释放，实际写入仍按真实路径与其他产品操作共用根锁。
  const ws = await withFeatureLock('product-tree-resolve:' + input.workspacePath, () =>
    realpath(input.workspacePath),
  )
  if (input.action === 'previewSource') {
    const suggestions = await previewSource(options, input.workspacePath)
    return { message: '按页面与模块名称建议建档，最多展示 100 项，仅写入 product/。', suggestions }
  }
  return withProductRootLock(join(ws, 'product'), async () => {
    assertCurrent()
    if (input.action === 'recover') {
      await rollbackProductChange(ws, assertCurrent)
      return { message: '已回退未完成的目录变更' }
    }
    const snapshot = await scanProduct(fs, input.workspacePath)
    if (!snapshot.complete) throw Error('目录扫描不完整，请先核对诊断或恢复未完成的变更')
    const { nodes } = snapshot
    const find = (target: Target, conflict = false): Identified => {
      const found = nodes.find((n) => n.path === target.path && n.id === target.id)
      if (!found || (!conflict && !found.bindable))
        throw Error('节点已变化或标识冲突，请刷新并核对')
      return found as Identified
    }
    const parent = 'parent' in input && input.parent ? find(input.parent) : undefined
    const node =
      'path' in input
        ? find(input, input.action === 'previewCopy' || input.action === 'resolveCopy')
        : undefined
    if (input.action === 'create' && !parent && (input.kind === 'screen' || input.kind === 'scene'))
      throw Error('请选择所属功能')
    const branch = node && input.action !== 'rename' ? subtree(nodes, node) : []
    if (input.action === 'previewCopy' || input.action === 'resolveCopy') {
      if (
        !node ||
        !directory(node) ||
        !node.issues.some((issue) => issue.startsWith('标识 ') && issue.includes(' 重复：')) ||
        !nodes.some((n) => directory(n) && n.id === node.id && !branch.includes(n as Identified))
      )
        throw Error('请选中有标识冲突的副本目录')
      if (input.action === 'previewCopy')
        return {
          message: '仅重置所选副本，确认、开发、用例及签收记录将移出副本。',
          mapping: branch.map(({ path, id }) => ({ path, id, newId: randomUUID() })),
        }
    }
    let sources: NonNullable<ProductTreeResult['suggestions']> = []
    if (input.action === 'importSource') {
      sources = (await previewSource(options, input.workspacePath)).filter((s) =>
        input.sources.includes(s.source),
      )
      if (sources.length !== input.sources.length) throw Error('源码目录已变化，请重新预览')
    }
    if (input.action === 'move' || input.action === 'delete' || input.action === 'resolveCopy') {
      const affected = new Set<string>()
      for (const item of [...branch, ...(parent ? [parent] : [])]) {
        if (item.kind === 'feature') affected.add(item.path)
        else if (!directory(item)) affected.add(ownerPath(item))
      }
      await assertIdle(ws, affected)
    }
    assertCurrent()
    await resolveSafeSubdir(ws, ['product'], true)
    const change = new ProductTreeChange(ws, assertCurrent)
    const base = parent?.path ?? 'product'
    const order = async (dir: string, ids: string[], add: boolean) => {
      const file = dir === 'product' ? 'product/product.yaml' : dir + '/node.yaml'
      if (await change.exists(file))
        await editYaml(ws, change, file, (doc) => {
          for (const id of ids) adjustList(doc, 'order', id, add)
        })
    }
    const manifest = (path: string, ids: string[], add: boolean) =>
      editYaml(ws, change, path + '/node.yaml', (doc) => {
        // 扫描器把显式空列表视为未指定，补齐已有画面再追加，避免旧画面从工作流消失。
        const declared = doc.get('screens', true)
        if (add && isSeq(declared) && !declared.items.length) {
          for (const screen of nodes)
            if (screen.kind === 'screen' && screen.id && ownerPath(screen) === path)
              adjustList(doc, 'screens', screen.id, true)
        }
        for (const id of ids) {
          adjustList(doc, 'screens', id, add)
          adjustList(doc, 'order', id, add)
        }
      })
    let path = node?.path
    await change.run(async () => {
      if (
        !snapshot.productId &&
        nodes.length === 0 &&
        !(await fileExistsSafe(ws, ['product'], 'product.yaml'))
      ) {
        await change.write(
          'product/product.yaml',
          stringify({ schemaVersion: 1, id: randomUUID(), title: basename(ws) }),
        )
      } else if (!snapshot.productId) throw Error('请先核对产品标识')
      if (input.action === 'importSource') {
        const ids: string[] = []
        for (const s of sources) {
          const created = await newDirectory(change, 'product', 'feature', s.name, s.source)
          path ??= created.path
          ids.push(created.id)
        }
        await order('product', ids, true)
        return
      }
      if (input.action === 'create') {
        if (input.kind === 'group' || input.kind === 'feature') {
          if (parent && !directory(parent)) throw Error('请选择分组或功能')
          if (depth(base) >= MAX_DEPTH) throw Error('目录深度不能超过 16 层')
          const created = await newDirectory(change, base, input.kind, input.name)
          await order(base, [created.id], true)
          path = created.path
        } else {
          if (
            !parent ||
            !(parent.kind === 'feature' || (parent.kind === 'screen' && input.kind === 'screen'))
          )
            throw Error('请选择所属功能或父画面')
          const feature = parent.kind === 'feature' ? base : ownerPath(parent)
          const id = randomUUID()
          path = feature + '/' + input.kind + 's/' + id + '.yaml'
          if (input.kind === 'screen') {
            if (screenDepth(nodes, parent) >= MAX_SCREEN_DEPTH) throw Error('画面深度不能超过 8 层')
            await writeScreen(
              change,
              feature,
              id,
              input.name,
              parent.kind === 'screen' ? parent.id : undefined,
            )
            await manifest(feature, [id], true)
          } else
            await change.write(
              path,
              stringify({
                id,
                kind: 'scene',
                name: input.name,
                trigger: '',
                response: '',
                result: '',
              }),
            )
        }
        return
      }
      if (!node) throw Error('请选中节点')
      if (input.action === 'rename') {
        await editYaml(ws, change, yamlPath(node), (doc) =>
          doc.set(doc.has('title') ? 'title' : 'name', input.name),
        )
      } else if (input.action === 'resolveCopy') {
        await resolveCopy(ws, change, nodes, branch, input)
      } else if (input.action === 'move' || input.action === 'delete') {
        const remove = input.action === 'delete'
        if (parent && branch.includes(parent)) throw Error('不能循环挂载到自身或下级')
        if (branch.some((n) => !n.bindable)) throw Error('子树中存在待核对节点')
        if (remove) path = undefined
        if (directory(node)) {
          if (parent && !directory(parent)) throw Error('请选择分组或功能')
          if (remove) await change.archive(node.path)
          else {
            path = base + '/' + basename(node.path)
            if (
              branch.some(
                (n) =>
                  directory(n) && depth(n.path) - depth(node.path) + depth(base) + 1 > MAX_DEPTH,
              )
            )
              throw Error('目录深度不能超过 16 层')
            await change.move(node.path, path)
            await order(base, [node.id], true)
          }
          await order(dirname(node.path), [node.id], false)
          return
        }
        const from = ownerPath(node)
        if (
          node.kind === 'screen' &&
          nodes.some(
            (n) =>
              n.kind === 'screen' &&
              ownerPath(n) === from &&
              n.issues.some((issue) => issue.startsWith('parent ')),
          )
        )
          throw Error('请先修复功能内的父画面关系')
        const to = parent?.kind === 'screen' ? ownerPath(parent) : base
        if (
          !remove &&
          parent?.kind !== 'feature' &&
          !(parent?.kind === 'screen' && node.kind === 'screen')
        )
          throw Error('请选择所属功能或父画面')
        const shift = screenDepth(nodes, parent) + 1 - screenDepth(nodes, node)
        if (!remove && branch.some((n) => screenDepth(nodes, n) + shift > MAX_SCREEN_DEPTH))
          throw Error('画面深度不能超过 8 层')
        for (const item of branch) {
          assertSafeScreenId(item.id)
          const target = to + '/' + item.kind + 's/' + item.id + '.yaml'
          const alt = from + '/screens/' + item.id + '.b.yaml'
          const hasAlt = item.kind === 'screen' && (await change.exists(alt))
          if (remove) {
            await change.archive(item.path)
            if (hasAlt) await change.archive(alt)
            await moveAssets(change, item)
          } else {
            if (
              from !== to &&
              nodes.some((n) => !directory(n) && ownerPath(n) === to && n.id === item.id)
            )
              throw Error('目标功能已存在同标识节点')
            if (item === node && item.kind === 'screen') {
              const update = (doc: Document) =>
                parent?.kind === 'screen' ? doc.set('parent', parent.id) : doc.delete('parent')
              await editYaml(ws, change, item.path, update, target)
              if (hasAlt)
                await editYaml(ws, change, alt, update, target.replace(/\.yaml$/, '.b.yaml'))
              path = target
            } else if (from !== to) {
              await change.move(item.path, target)
              if (hasAlt) await change.move(alt, target.replace(/\.yaml$/, '.b.yaml'))
              if (item === node) path = target
            }
            if (from !== to) await moveAssets(change, item, to)
          }
        }
        if (node.kind === 'screen' && (remove || from !== to)) {
          const ids = branch.map((n) => n.id)
          await manifest(from, ids, false)
          if (!remove) await manifest(to, ids, true)
        }
      }
    })
    return { message: '产品目录已更新', path }
  })
}
