import { existsSync } from 'node:fs'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import type { ProductTreeActionInput, ProductNode } from '../../shared/app-development'
import { FileService } from './file-service'
import { withProductFeatureLock } from './product-fs-guard'
import { scanProduct } from './product-scan'
import { executeProductTreeAction } from './product-tree-service'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))
let ws: string
let fs: FileService
beforeEach(async () => {
  ws = await realpath(await mkdtemp(join(tmpdir(), 'studio-tree-')))
  fs = new FileService({ getActiveWorkspace: () => ws })
})
afterEach(async () => {
  await rm(ws, { recursive: true, force: true })
})
const run = (input: ProductTreeActionInput, assertCurrent = () => {}) =>
  executeProductTreeAction({ ...input, workspacePath: ws }, { fs, assertCurrent })
const scan = () => scanProduct(fs, ws)
const read = (path: string) => readFile(join(ws, path), 'utf8')
async function put(path: string, text: string) {
  await mkdir(join(ws, dirname(path)), { recursive: true })
  await writeFile(join(ws, path), text)
}
const f = { id: 'home', path: 'product/home' }
const top = { id: 'top', path: f.path + '/screens/top.yaml' }
async function seed() {
  await put(
    f.path + '/node.yaml',
    '# keep\nid: home\nkind: feature\ntitle: 首页 # title\nunknown: { n: 9007199254740993 }\nscreens: [top] # list\n',
  )
  await put(top.path, 'name: 首页\n# 说明\ncustom: 保留\n')
  await put(f.path + '/mockups/top.html', '<p>首页</p>')
}
type Ref = typeof f
async function create(kind: ProductNode['kind'], name: string, parent: Ref | null = null) {
  const { path } = await run({ action: 'create', kind, name, parent })
  const node = (await scan()).nodes.find((n) => n.path === path)!
  expect(node.bindable).toBe(true)
  return { id: node.id!, path: node.path }
}

it('从空项目建多级分组、子功能、画面与无界面场景，稳定身份可移动', async () => {
  const group = await create('group', '设置')
  const nested = await create('group', '账号', group)
  const feature = await create('feature', '登录', nested)
  const sub = await create('feature', '验证', feature)
  await create('scene', '同步', sub)
  const page = await create('screen', '<script>', sub)
  expect(await read(sub.path + '/mockups/' + page.id + '.html')).toContain('&lt;script&gt;')
  await run({ action: 'move', ...sub, parent: group })
  const snapshot = await scan()
  expect(snapshot.nodes.find((n) => n.id === sub.id)).toMatchObject({
    parentKey: group.path,
    featureWorkflow: { total: 2 },
  })
  expect(snapshot.status).toBe('ready')
  expect(existsSync(join(ws, 'product/pending-change.yaml'))).toBe(false)
})
it('源码只读预览，按勾选重新核对后建档，忽略链接与依赖', async () => {
  await put('src/pages/Home.tsx', 'original')
  await put('src/modules/User/index.ts', 'data')
  await put('node_modules/pages/Hidden.tsx', 'hidden')
  await symlink(join(ws, 'src/pages'), join(ws, 'views'))
  const { suggestions } = await run({ action: 'previewSource' })
  expect(suggestions?.map((s) => s.name).sort()).toEqual(['Home', 'User'])
  expect(existsSync(join(ws, 'product'))).toBe(false)
  await expect(run({ action: 'importSource', sources: ['../external'] })).rejects.toThrow()
  await run({ action: 'importSource', sources: ['src/pages/Home.tsx'] })
  expect((await scan()).nodes.map((n) => n.kind)).toEqual(['feature', 'screen'])
  expect(await read('src/pages/Home.tsx')).toBe('original')
  expect(await read('src/modules/User/index.ts')).toBe('data')
})
it('并发新建同步 screens，保留注释、键序、大整数及稳定 id，拒绝循环、超深', async () => {
  await seed()
  const [a, b] = await Promise.all([create('screen', '抽屉', top), create('screen', '二', top)])
  expect(parse(await read(a.path)).parent).toBe(top.id)
  await run({ action: 'rename', ...f, name: '新的名字' })
  const raw = await read(f.path + '/node.yaml')
  expect(raw).toMatch(
    /# keep[\s\S]*title: 新的名字 # title[\s\S]*unknown:.*9007199254740993[\s\S]*screens:.*# list/,
  )
  expect(parse(raw)).toMatchObject({ id: f.id, screens: ['top', a.id, b.id] })
  await expect(run({ action: 'move', ...top, parent: a })).rejects.toThrow('循环')
  await run({ action: 'move', ...a, parent: b })
  expect(parse(await read(a.path)).parent).toBe(b.id)
  let last = a
  for (let i = 4; i <= 8; i++) last = await create('screen', '第' + i + '层', last)
  await expect(create('screen', '九', last)).rejects.toThrow('8 层')
  await run({ action: 'delete', ...a })
  expect(parse(await read(f.path + '/node.yaml')).screens).toEqual(['top', b.id])
  expect(existsSync(join(ws, last.path))).toBe(false)
})
it.each(['排队中', '开发中', '待审查'])('拒绝移动或删除含%s任务的节点', async (status) => {
  await seed()
  await put(
    f.path + '/runs/2-develop/screens.json',
    JSON.stringify({ jobs: { j: { status, screens: { top: 'rev' } } } }),
  )
  await expect(run({ action: 'move', ...top, parent: f })).rejects.toThrow('先停止任务')
  await expect(run({ action: 'delete', ...f })).rejects.toThrow('先停止任务')
})
it('副本预览零写入，换整棵树标识和内部引用，原件及其签收不变', async () => {
  await seed()
  const child = await create('screen', '弹层', top)
  const sub = await create('feature', '下级', f)
  await put(
    sub.path + '/node.yaml',
    (await read(sub.path + '/node.yaml')) + 'refs: [home/top, {target: home/' + child.id + '}]\n',
  )
  await put(f.path + '/runs/4-iterate/screens.json', '{"final":"signed"}')
  await put(f.path + '/runs/1-define/review.json', '{"screens":{"top":{"confirmation":"done"}}}')
  const copy = { id: f.id, path: 'product/copy' }
  await cp(join(ws, f.path), join(ws, copy.path), { recursive: true })
  const before = await read(f.path + '/node.yaml')
  const mapping = (await run({ action: 'previewCopy', ...copy })).mapping!
  expect(await read(copy.path + '/node.yaml')).toBe(before)
  expect(new Set(mapping.map((m) => m.newId)).size).toBe(4)
  await run({ action: 'resolveCopy', ...copy, mapping })
  const id = (old: string) => mapping.find((m) => m.id === old)!.newId
  expect(await read(f.path + '/node.yaml')).toBe(before)
  expect(await read(f.path + '/runs/4-iterate/screens.json')).toContain('signed')
  expect(existsSync(join(ws, copy.path, 'runs'))).toBe(false)
  const snapshot = await scan()
  expect(snapshot.status).toBe('ready')
  expect(snapshot.nodes.find((n) => n.id === id(sub.id))?.references).toEqual([
    id(f.id) + '/' + id('top'),
    id(f.id) + '/' + id(child.id),
  ])
  expect(snapshot.nodes.find((n) => n.id === id(child.id))).toMatchObject({
    parentScreenId: id('top'),
    screenWorkflow: { confirmed: false },
  })
  expect(await read(copy.path + '/mockups/' + id('top') + '.html')).toBe('<p>首页</p>')
  await expect(run({ action: 'resolveCopy', ...copy, mapping })).rejects.toThrow()
})
it('跨功能移动中途切走，重启识别日志、安全回退后可重试', async () => {
  await seed()
  const child = await create('screen', '弹层', top)
  const target = await create('feature', '目标')
  const original = await read(top.path)
  const move = { action: 'move' as const, ...top, parent: target }
  await expect(
    run(move, () => {
      if (!existsSync(join(ws, top.path))) throw Error('工作空间已切换')
    }),
  ).rejects.toThrow('切换')
  expect((await scan()).issues).toContain('产品目录有未完成的变更')
  await run({ action: 'recover' })
  expect(await read(top.path)).toBe(original)
  expect(await readdir(join(ws, 'product'))).not.toContain('pending-change.yaml')
  await run(move)
  expect(parse(await read(target.path + '/node.yaml')).screens).toEqual(['top', child.id])
  expect(parse(await read(f.path + '/node.yaml')).screens).toEqual([])
  expect(await read(target.path + '/mockups/top.html')).toContain('首页')
  expect((await scan()).nodes.find((n) => n.id === child.id)?.featureId).toBe(target.id)
})
it('拒绝越界、符号链接、目标覆盖与无法无损保存的 YAML', async () => {
  await seed()
  await expect(run({ action: 'delete', id: f.id, path: 'product/../home' })).rejects.toThrow()
  const target = await create('feature', '目标')
  await put(target.path + '/mockups/top.html', 'external')
  await expect(run({ action: 'move', ...top, parent: target })).rejects.toThrow('目标已存在')
  expect(await read(target.path + '/mockups/top.html')).toBe('external')
  await symlink(ws, join(ws, f.path, 'scenes'))
  await expect(create('scene', '场景', f)).rejects.toThrow()
  await rm(join(ws, f.path, 'scenes'))
  const bad = (await read(f.path + '/node.yaml')) + 'extra: &a one\nmore: *a\n'
  await put(f.path + '/node.yaml', bad)
  await expect(run({ action: 'rename', ...f, name: 'x' })).rejects.toThrow()
  expect(await read(f.path + '/node.yaml')).toBe(bad)
})

it('兼容 book 的同名功能和页面，保留外部引用，副本换 ID 中断可回退', async () => {
  await put(
    f.path + '/node.yaml',
    'id: home\nkind: feature\nscreens: [home, child]\nrefs: [home/child, ext]\naskLinks: { home: [0] }\n',
  )
  await put(f.path + '/screens/home.yaml', 'name: 主页\n')
  await put(f.path + '/screens/child.yaml', 'name: 子页\nparent: home\n')
  await put('product/ext/node.yaml', 'id: ext\nkind: feature\n')
  await put(f.path + '/runs/2-develop/screens.json', '{"jobs":{"a":{"status":"已完成"}}}')
  const copy = { id: 'home', path: 'product/copy' }
  await cp(join(ws, f.path), join(ws, copy.path), { recursive: true })
  const mapping = (await run({ action: 'previewCopy', ...copy })).mapping!
  const action = { action: 'resolveCopy' as const, ...copy, mapping }
  await expect(
    run(action, () => {
      if (!existsSync(join(ws, copy.path, 'runs'))) throw Error('切走')
    }),
  ).rejects.toThrow('切走')
  await run({ action: 'recover' })
  expect(await read(copy.path + '/node.yaml')).toBe(await read(f.path + '/node.yaml'))
  expect(await read(copy.path + '/runs/2-develop/screens.json')).toContain('已完成')
  await run(action)
  const node = parse(await read(copy.path + '/node.yaml'))
  expect(node.screens[0]).not.toEqual(node.id)
  expect(node.refs).toEqual([node.id + '/' + node.screens[1], 'ext'])
  expect(node.askLinks[node.screens[0]]).toEqual([0])
  expect(parse(await read(copy.path + '/screens/' + node.screens[1] + '.yaml')).parent).toBe(
    node.screens[0],
  )
  expect((await scan()).status).toBe('ready')
})
it('恢复不覆盖中断后在原位置新增的文件', async () => {
  await seed()
  await expect(
    run({ action: 'rename', ...f, name: '修改' }, () => {
      if (!existsSync(join(ws, f.path, 'node.yaml'))) throw Error('切走')
    }),
  ).rejects.toThrow('切走')
  await put(f.path + '/node.yaml', 'external')
  await expect(run({ action: 'recover' })).rejects.toThrow('拒绝覆盖')
  expect(await read(f.path + '/node.yaml')).toBe('external')
  await rm(join(ws, f.path, 'node.yaml'))
  await run({ action: 'recover' })
  expect(await read(f.path + '/node.yaml')).toContain('# keep')
})

it('目录写与功能写按同一根锁排队，在锁内重查活动任务', async () => {
  await seed()
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const job = withProductFeatureLock(join(ws, 'product'), join(ws, f.path), async () => {
    await gate
    await put(f.path + '/runs/2-develop/screens.json', '{"jobs":{"j":{"status":"开发中"}}}')
  })
  const deletion = run({ action: 'delete', ...f })
  release()
  await job
  await expect(deletion).rejects.toThrow('先停止任务')
  expect(await read(top.path)).toContain('首页')
})
it('拒绝产品根链接与越界恢复日志，外部文件保持原样', async () => {
  await put('src/index.ts', 'source')
  await symlink(join(ws, 'src'), join(ws, 'product'))
  await expect(create('feature', '禁止')).rejects.toThrow()
  await rm(join(ws, 'product'))
  await put(
    'product/pending-change.yaml',
    JSON.stringify({
      version: 1,
      operationId: crypto.randomUUID(),
      moves: [{ sourcePath: 'product/x', targetPath: 'product/../src/index.ts', identity: 'test' }],
    }),
  )
  await expect(run({ action: 'recover' })).rejects.toThrow()
  expect(await read('src/index.ts')).toBe('source')
})
