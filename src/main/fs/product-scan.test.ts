import { describe, expect, it } from 'vitest'
import type { ProductNode, ProductSnapshot } from '../../shared/app-development'
import { productSnapshotSchema } from '../../shared/app-development'
import { scanProduct } from './product-scan'

type ProductFiles = Parameters<typeof scanProduct>[0]
type Entry = Awaited<ReturnType<ProductFiles['readDir']>>[number]
interface Options {
  links?: string[]
  denied?: string[]
  onRead?: (path: string) => void
}

const WORKSPACE = '/private-user/workspace'
const FEATURE = 'product/收藏'
const SCREEN = `${FEATURE}/screens/阅读页.yaml`

/** 内存文件服务。以 / 结尾的键表示空目录。 */
function memoryFiles(tree: Record<string, string>, options: Options = {}): ProductFiles {
  const relative = (path: string): string => {
    const normalized = path.replaceAll('\\', '/')
    if (normalized !== WORKSPACE && !normalized.startsWith(`${WORKSPACE}/`)) {
      throw new Error('路径越界')
    }
    return normalized.slice(WORKSPACE.length + 1)
  }
  const access = (path: string): string => {
    const target = relative(path)
    options.onRead?.(target)
    if (options.links?.some((link) => target === link || target.startsWith(`${link}/`))) {
      throw new Error('不应跟随符号链接')
    }
    if (options.denied?.includes(target)) throw new Error(`EACCES: ${path}`)
    return target
  }
  const readText = (path: string): string => {
    const content = tree[path]
    if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return content
  }

  return {
    readDir: async (path: string) => {
      const target = access(path)
      const prefix = target ? `${target}/` : ''
      const entries = new Map<string, Entry>()
      for (const key of Object.keys(tree)) {
        if (!key.startsWith(prefix) || key === prefix) continue
        const [name, ...rest] = key.slice(prefix.length).split('/')
        if (!name) continue
        entries.set(name, {
          name,
          path: `${path}/${name}`,
          type: rest.length > 0 ? 'directory' : 'file',
          ...(options.links?.includes(prefix + name)
            ? { symbolicLink: { target: '/secret/target' } }
            : {}),
        })
      }
      return [...entries.values()].reverse()
    },
    readFile: async (path: string) => ({ content: readText(access(path)), encoding: 'utf-8' }),
    stat: async (path: string) => {
      const target = access(path)
      return {
        name: target.split('/').at(-1) ?? '',
        path,
        type: 'file' as const,
        size: Buffer.byteLength(readText(target)),
        modifiedAt: 0,
        createdAt: 0,
      }
    },
  }
}

function identity(id: string, kind: ProductNode['kind'], extra = ''): string {
  return `schemaVersion: 1\nid: ${id}\nkind: ${kind}\n${extra}`
}

function round(id: string, previous?: string, featureId = 'f1'): string {
  return `id: ${id}\nfeatureId: ${featureId}\n${previous ? `previousRoundId: ${previous}\n` : ''}`
}

function baseTree(): Record<string, string> {
  return {
    'product/product.yaml': 'schemaVersion: 1\nid: p1\n',
    [`${FEATURE}/node.yaml`]: identity('f1', 'feature'),
    [SCREEN]: identity('s1', 'screen'),
  }
}

function scan(tree: Record<string, string>, options?: Options): Promise<ProductSnapshot> {
  return scanProduct(memoryFiles(tree, options), WORKSPACE)
}

function nodeAt(snapshot: ProductSnapshot, path: string): ProductNode {
  const node = snapshot.nodes.find((item) => item.path === path)
  if (!node) throw new Error(`缺少节点 ${path}`)
  return node
}

describe('scanProduct', () => {
  it('只标记关联到未决问题的画面，选定答案后解除', async () => {
    const files = {
      ...baseTree(),
      [FEATURE + '/node.yaml']: identity('f1', 'feature', 'asks: [是否收藏]\naskLinks: {s1: [0]}'),
      [FEATURE + '/screens/列表.yaml']: identity('list', 'screen'),
    }
    const before = productSnapshotSchema.parse(await scan(files))
    expect(nodeAt(before, SCREEN).screenWorkflow?.pendingAsk).toBe(true)
    expect(nodeAt(before, FEATURE + '/screens/列表.yaml').screenWorkflow?.pendingAsk).toBeFalsy()
    const after = await scan({
      ...files,
      [FEATURE + '/runs/1-define/review.json']: JSON.stringify({ asks: { 0: '是' } }),
    })
    expect(nodeAt(after, SCREEN).screenWorkflow?.pendingAsk).toBeFalsy()
  })

  it.each(['studio', 'book'])(
    '%s 平铺子页面无 runs 即可定稿，扫描只读且保持功能归属',
    async (format) => {
      const tree: Record<string, string> = {
        ...(format === 'studio'
          ? { 'product/product.yaml': 'id: p1' }
          : { 'product/_shared/index.md': '# 产品' }),
        [`${FEATURE}/node.yaml`]: 'id: f1\nkind: feature\nscreens: [child, top]',
        [`${FEATURE}/screens/child.yaml`]: 'name: 抽屉\nparent: top',
        [`${FEATURE}/screens/top.yaml`]: 'name: 首页',
        [`${FEATURE}/mockups/child.html`]: '<main>child</main>',
      }
      const before = { ...tree }
      const accesses: PropertyKey[] = []
      const files = new Proxy(memoryFiles(tree), {
        get(target, key) {
          accesses.push(key)
          return Reflect.get(target, key)
        },
      })
      const snapshot = productSnapshotSchema.parse(await scanProduct(files, WORKSPACE))
      expect(snapshot.nodes.map((n) => n.id)).toEqual(['f1', 'top', 'child'])
      expect(snapshot.nodes[2]).toMatchObject({
        parentKey: snapshot.nodes[1].key,
        parentScreenId: 'top',
        featureId: 'f1',
        bindable: true,
        mockupPath: `${FEATURE}/mockups/child.html`,
        screenWorkflow: { digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
      })
      expect(snapshot.nodes[2].screenWorkflow?.confirmReason).toBeUndefined()
      expect(snapshot.nodes[0].featureWorkflow?.total).toBe(2)
      expect(new Set(accesses)).toEqual(new Set(['stat', 'readFile', 'readDir']))
      expect(tree).toEqual(before)
    },
  )

  it('循环、缺失、跨功能和非法 parent 仅诊断受影响画面', async () => {
    const tree = baseTree()
    tree['product/other/node.yaml'] = identity('other', 'feature')
    tree['product/other/screens/out.yaml'] = identity('out', 'screen')
    for (const [id, parent] of Object.entries({
      a: 'b',
      b: 'a',
      self: 'self',
      lost: 'missing',
      cross: 'out',
      bad: 'other/out',
      ok: 's1',
    })) {
      tree[`${FEATURE}/screens/${id}.yaml`] = identity(id, 'screen', `parent: ${parent}`)
    }
    const snapshot = await scan(tree)
    expect(snapshot.status).toBe('ready')
    for (const [id, reason] of Object.entries({
      a: '循环',
      b: '循环',
      self: '循环',
      lost: '缺失',
      cross: '跨功能',
      bad: '无效',
    })) {
      const n = nodeAt(snapshot, `${FEATURE}/screens/${id}.yaml`)
      expect(n.parentKey).toBe(FEATURE)
      expect(n.issues.join()).toContain(reason)
    }
    expect(nodeAt(snapshot, `${FEATURE}/screens/ok.yaml`).parentKey).toBe(SCREEN)
  })

  it('画面深度独立计数，保留第八层，超限节点各自回退', async () => {
    const tree = baseTree()
    for (let i = 2; i <= 10; i++)
      tree[`${FEATURE}/screens/s${i}.yaml`] = identity(`s${i}`, 'screen', `parent: s${i - 1}`)
    const snapshot = await scan(tree)
    expect(nodeAt(snapshot, `${FEATURE}/screens/s8.yaml`).parentScreenId).toBe('s7')
    for (const i of [9, 10])
      expect(nodeAt(snapshot, `${FEATURE}/screens/s${i}.yaml`)).toMatchObject({
        parentKey: FEATURE,
        issues: [expect.stringContaining('超过 8 层')],
      })
  })

  it('无界面场景按 YAML 规范内容计入进度，复用确认记录，变更后失效', async () => {
    const path = `${FEATURE}/scenes/sync.yaml`
    const tree: Record<string, string> = {
      'product/product.yaml': 'id: p1',
      [`${FEATURE}/node.yaml`]: identity('f1', 'feature'),
      [path]: 'id: sync\ntrigger: 联网\nresponse: 同步\nresult: 已更新',
    }
    const first = await scan(tree)
    const scene = nodeAt(first, path)
    expect(scene.sceneSpec).toEqual({ trigger: '联网', response: '同步', result: '已更新' })
    expect(scene.screenWorkflow?.digest).toBeTruthy()
    expect(nodeAt(first, FEATURE).featureWorkflow).toMatchObject({ total: 1, designDone: false })
    tree[`${FEATURE}/runs/1-define/review.json`] = JSON.stringify({
      screens: { sync: { digestVersion: 2, digest: scene.screenWorkflow?.digest } },
    })
    tree[path] = 'result: 已更新\nresponse: 同步\nid: sync\ntrigger: 联网 # 注释'
    expect(nodeAt(await scan(tree), FEATURE).featureWorkflow).toMatchObject({
      total: 1,
      designDone: true,
    })
    tree[path] += '\nretry: true'
    expect(nodeAt(await scan(tree), FEATURE).featureWorkflow?.designDone).toBe(false)
    expect(
      nodeAt(
        await scan({
          ...tree,
          ...baseTree(),
          [`${FEATURE}/node.yaml`]: identity('f1', 'feature', 'screens: [s1]'),
        }),
        FEATURE,
      ).featureWorkflow?.total,
    ).toBe(2)
  })

  it('does not bind a partially rewritten subtree without its original machine', async () => {
    const snapshot = await scan({
      'product/product.yaml': 'id: reader',
      'product/收藏/node.yaml': identity('fav', 'feature'),
      'product/收藏/pending-change.yaml': 'operationId: copying',
      [SCREEN]: 'id: page',
      'product/阅读设置/node.yaml': identity('settings', 'feature'),
    })
    expect(nodeAt(snapshot, SCREEN).bindable).toBe(false)
    expect(nodeAt(snapshot, 'product/阅读设置').bindable).toBe(true)
  })
  it('恢复分组、功能、画面和场景', async () => {
    const snapshot = await scan({
      'product/product.yaml': 'schemaVersion: 1\nid: p1\n',
      'product/体验/node.yaml': identity('g1', 'group'),
      'product/体验/build/node.yaml': identity('f1', 'feature'),
      'product/体验/build/screens/阅读页.yaml': identity(
        's1',
        'screen',
        'description: |\n  第一行\n  第二行\n',
      ),
      'product/体验/build/scenes/同步.yaml': identity('c1', 'scene'),
    })

    expect(snapshot).toMatchObject({ productId: 'p1', status: 'ready', complete: true, issues: [] })
    expect(snapshot.nodes).toHaveLength(4)
    expect(snapshot.nodes.every((node) => node.bindable)).toBe(true)
    expect(nodeAt(snapshot, 'product/体验').featureId).toBeNull()
    expect(nodeAt(snapshot, 'product/体验/build').featureId).toBe('f1')
    expect(nodeAt(snapshot, 'product/体验/build/screens/阅读页.yaml')).toEqual({
      key: 'product/体验/build/screens/阅读页.yaml',
      id: 's1',
      kind: 'screen',
      name: '阅读页',
      path: 'product/体验/build/screens/阅读页.yaml',
      parentKey: 'product/体验/build',
      featureId: 'f1',
      roundId: null,
      issues: [],
      bindable: true,
      description: '第一行 第二行',
      screenWorkflow: expect.objectContaining({ design: '未定', confirmed: false }),
      references: [],
    })
  })

  it('区分产品目录缺失和工作空间不可读', async () => {
    expect(await scan({ 'readme.md': '' })).toMatchObject({ status: 'empty', complete: true })
    expect(await scan({ 'product/': '' })).toMatchObject({ status: 'empty', complete: true })
    expect(await scan(baseTree(), { denied: [''] })).toMatchObject({
      status: 'error',
      complete: false,
    })
  })

  it('缺少产品标识时可看但不可绑定', async () => {
    const tree = baseTree()
    delete tree['product/product.yaml']
    const snapshot = await scan(tree)

    expect(snapshot).toMatchObject({ productId: null, status: 'partial', complete: true })
    expect(snapshot.nodes).toHaveLength(2)
    expect(snapshot.nodes.some((node) => node.bindable)).toBe(false)
  })

  it('兼容 productId，但不猜测互相矛盾的标识', async () => {
    const tree = baseTree()
    tree['product/product.yaml'] = 'productId: old\n'
    expect((await scan(tree)).productId).toBe('old')
    tree['product/product.yaml'] = 'id: new\nproductId: old\n'
    expect((await scan(tree)).productId).toBeNull()
  })

  it('标出所有重复位置并限制其后代，不影响其他功能', async () => {
    const snapshot = await scan({
      ...baseTree(),
      'product/副本/node.yaml': identity('f1', 'feature'),
      'product/其他/node.yaml': identity('f2', 'feature'),
    })

    expect(snapshot).toMatchObject({ status: 'partial', complete: true })
    for (const path of [FEATURE, 'product/副本']) {
      const node = nodeAt(snapshot, path)
      expect(node.bindable).toBe(false)
      expect(node.issues.join()).toContain(FEATURE)
      expect(node.issues.join()).toContain('product/副本')
    }
    expect(nodeAt(snapshot, SCREEN).bindable).toBe(false)
    expect(nodeAt(snapshot, 'product/其他').bindable).toBe(true)
  })

  it('先按 order 排序，其余按名称追加并忽略无效项', async () => {
    const snapshot = await scan({
      'product/product.yaml': 'id: p1\norder: [f3, 7, missing, f3]\n',
      'product/A10/node.yaml': identity('f10', 'feature'),
      'product/A2/node.yaml': identity('f2', 'feature'),
      'product/Z/node.yaml': identity('f3', 'feature', 'order: [s2]\n'),
      'product/Z/screens/A.yaml': identity('s1', 'screen'),
      'product/Z/screens/B.yaml': identity('s2', 'screen'),
    })
    expect(snapshot.nodes.map((node) => node.id)).toEqual(['f3', 's2', 's1', 'f2', 'f10'])
  })

  it('解析引用，断引用只限制使用方自身', async () => {
    const tree = baseTree()
    tree['product/使用方/node.yaml'] = identity('f2', 'feature', 'references:\n  - target: s1\n')
    const valid = await scan(tree)
    expect(nodeAt(valid, 'product/使用方')).toMatchObject({ references: ['s1'], bindable: true })

    tree[`${FEATURE}/node.yaml`] = identity('f1', 'feature', 'references:\n  - target: lost\n')
    const broken = await scan(tree)
    expect(nodeAt(broken, FEATURE)).toMatchObject({ references: ['lost'], bindable: false })
    expect(nodeAt(broken, FEATURE).issues.join()).toContain('lost')
    expect(nodeAt(broken, SCREEN).bindable).toBe(true)
  })

  it('只为含有效下层节点的旧目录推断分组', async () => {
    const snapshot = await scan({
      ...baseTree(),
      'product/旧分组/功能/node.yaml': identity('f2', 'feature'),
      'product/素材/说明.txt': '',
    })
    expect(nodeAt(snapshot, 'product/旧分组')).toMatchObject({
      id: null,
      kind: 'group',
      bindable: false,
    })
    expect(nodeAt(snapshot, 'product/旧分组/功能').bindable).toBe(true)
    expect(snapshot).toMatchObject({ status: 'partial', complete: true })
    expect(snapshot.nodes.some((node) => node.name === '素材')).toBe(false)
  })

  it('恢复唯一末轮，并忽略复制来的其他功能记录', async () => {
    const snapshot = await scan({
      ...baseTree(),
      [`${FEATURE}/rounds/r1.yaml`]: round('r1'),
      [`${FEATURE}/rounds/r2.yaml`]: round('r2', 'r1'),
      [`${FEATURE}/rounds/old.yaml`]: round('old', undefined, 'other'),
    })
    expect(nodeAt(snapshot, FEATURE)).toMatchObject({ roundId: 'r2', bindable: true })
    expect(nodeAt(snapshot, SCREEN)).toMatchObject({ roundId: 'r2', bindable: true })
  })

  it.each([
    ['断链', [round('r2', 'missing')]],
    ['分叉', [round('r1'), round('r2', 'r1'), round('r3', 'r1')]],
    ['多个首轮', [round('r1'), round('r2')]],
    ['循环', [round('r1', 'r2'), round('r2', 'r1')]],
    ['重复', [round('r1'), round('r1')]],
    ['损坏', [round('r1'), 'id: [']],
    ['缺少所属功能', ['id: r1\n']],
  ])('轮次%s时显示待核对', async (_name, records) => {
    const tree = baseTree()
    records.forEach((content, index) => {
      tree[`${FEATURE}/rounds/${index}.yaml`] = content
    })
    const snapshot = await scan(tree)
    expect(nodeAt(snapshot, FEATURE)).toMatchObject({ roundId: null, bindable: false })
    expect(nodeAt(snapshot, FEATURE).issues.join()).toContain('轮次待核对')
    expect(nodeAt(snapshot, SCREEN).bindable).toBe(false)
  })

  it.each([
    ['损坏 YAML', 'id: ['],
    ['未知版本', 'schemaVersion: 9\nid: s2\n'],
    ['非字符串标识', 'id: 42\n'],
    ['超大文件', `id: s2\n# ${'x'.repeat(256 * 1024)}`],
  ])('%s使唯一性不可证明，但保留其他内容', async (_name, content) => {
    const snapshot = await scan({ ...baseTree(), [`${FEATURE}/screens/问题.yaml`]: content })
    expect(snapshot).toMatchObject({ status: 'partial', complete: false })
    expect(snapshot.nodes).toHaveLength(3)
    expect(snapshot.nodes.some((node) => node.bindable)).toBe(false)
  })

  it('不跟随根目录、普通目录或 YAML 符号链接', async () => {
    expect(await scan(baseTree(), { links: ['product'] })).toMatchObject({
      status: 'error',
      complete: false,
      nodes: [],
    })

    const directory = await scan(
      { ...baseTree(), 'product/外部/node.yaml': identity('f2', 'feature') },
      { links: ['product/外部'] },
    )
    expect(directory.complete).toBe(true)
    expect(directory.issues.join()).toContain('product/外部')
    expect(directory.nodes).toHaveLength(2)

    const yaml = await scan(baseTree(), { links: [SCREEN] })
    expect(yaml.complete).toBe(false)
    expect(nodeAt(yaml, SCREEN)).toMatchObject({ id: null, bindable: false })
    expect(JSON.stringify([directory, yaml])).not.toContain('/secret')
  })

  it('不可读目录使扫描不完整，诊断不带绝对路径', async () => {
    const snapshot = await scan(
      { ...baseTree(), 'product/私密/node.yaml': identity('f2', 'feature') },
      { denied: ['product/私密'] },
    )
    expect(snapshot).toMatchObject({ status: 'partial', complete: false })
    expect(snapshot.issues.join()).toContain('product/私密')
    expect(JSON.stringify(snapshot)).not.toContain(WORKSPACE)
  })

  it('保留目录含节点定义时标出冲突', async () => {
    const snapshot = await scan({
      ...baseTree(),
      [`${FEATURE}/cases/node.yaml`]: identity('f2', 'feature'),
    })
    expect(snapshot.complete).toBe(false)
    expect(nodeAt(snapshot, FEATURE).issues.join()).toContain('保留名称')
  })

  it('条目数量或目录层数超限时停止并标为不完整', async () => {
    const crowded = baseTree()
    for (let index = 0; index <= 10_000; index += 1) crowded[`product/素材/${index}.txt`] = ''
    expect(await scan(crowded)).toMatchObject({ status: 'partial', complete: false })

    const deep = baseTree()
    deep[`product/${'d/'.repeat(20)}node.yaml`] = identity('f2', 'feature')
    expect(await scan(deep)).toMatchObject({ status: 'partial', complete: false })
  })

  it('受限目标沿引用逐级限制使用方，循环引用可终止', async () => {
    const reference = (target: string): string => `references:\n  - target: ${target}\n`
    const tree = {
      ...baseTree(),
      'product/甲/node.yaml': identity('a', 'feature', reference('s1')),
      'product/乙/node.yaml': identity('b', 'feature', `${reference('a')}  - target: c\n`),
      'product/丙/node.yaml': identity('c', 'feature', reference('b')),
      'product/无关/node.yaml': identity('d', 'feature'),
    }
    expect((await scan(tree)).status).toBe('ready')

    // s1 自身唯一，但所属功能重复。
    const snapshot = await scan({ ...tree, 'product/副本/node.yaml': identity('f1', 'feature') })
    for (const name of ['甲', '乙', '丙']) {
      const node = nodeAt(snapshot, `product/${name}`)
      expect(node.bindable).toBe(false)
      expect(node.issues.join()).toContain('引用目标')
    }
    expect(nodeAt(snapshot, 'product/无关').bindable).toBe(true)
  })

  it('父功能轮次异常不影响子功能', async () => {
    const child = `${FEATURE}/子功能`
    const snapshot = await scan({
      ...baseTree(),
      [`${FEATURE}/rounds/r2.yaml`]: round('r2', 'missing'),
      [`${child}/node.yaml`]: identity('f2', 'feature'),
      [`${child}/rounds/r1.yaml`]: round('r1', undefined, 'f2'),
    })
    expect(nodeAt(snapshot, FEATURE).bindable).toBe(false)
    expect(nodeAt(snapshot, SCREEN).bindable).toBe(false)
    expect(nodeAt(snapshot, child)).toMatchObject({ roundId: 'r1', bindable: true })
  })

  it('有未读取的 .yml 轮次时不猜测末轮', async () => {
    const snapshot = await scan({
      ...baseTree(),
      [`${FEATURE}/rounds/r1.yaml`]: round('r1'),
      [`${FEATURE}/rounds/r2.yml`]: round('r2', 'r1'),
    })
    expect(nodeAt(snapshot, FEATURE)).toMatchObject({ roundId: null, bindable: false })
    expect(nodeAt(snapshot, FEATURE).issues.join()).toContain('轮次待核对')
  })

  it('功能内未登记目录的画面不冒充该功能的画面', async () => {
    const path = `${FEATURE}/素材/screens/草图.yaml`
    const snapshot = await scan({ ...baseTree(), [path]: identity('s2', 'screen') })
    expect(nodeAt(snapshot, path).bindable).toBe(false)
    expect(nodeAt(snapshot, SCREEN).bindable).toBe(true)
  })

  it.each([
    ['损坏', 'id: ['],
    ['版本过高', 'schemaVersion: 2\nid: p1\n'],
    ['标识无效', 'id: 42\n'],
    ['标识矛盾', 'id: p1\nproductId: p2\n'],
  ])('产品文件%s时不显示为空项目', async (_name, content) => {
    expect(await scan({ 'product/product.yaml': content })).toMatchObject({
      productId: null,
      status: 'partial',
      complete: false,
    })
  })

  it('普通提示再多也保留失败路径', async () => {
    const tree = baseTree()
    tree['product/私密/node.yaml'] = identity('f2', 'feature')
    for (let index = 0; index < 150; index += 1) tree[`product/.隐藏${index}/说明.txt`] = ''
    const snapshot = await scan(tree, { denied: ['product/私密'] })
    expect(snapshot.issues).toContain('product/私密 无法读取')
    expect(snapshot.issues).toContain('其余提示已省略')
  })

  it.each([
    [16, true],
    [17, false],
  ])('功能位于第 %i 层时完整性为 %s', async (depth, complete) => {
    const path = `product/${Array.from({ length: depth }, () => 'd').join('/')}`
    const snapshot = await scan({ ...baseTree(), [`${path}/node.yaml`]: identity('f2', 'feature') })
    expect(snapshot.complete).toBe(complete)
    expect(snapshot.nodes.some((node) => node.id === 'f2')).toBe(complete)
    expect(nodeAt(snapshot, FEATURE).bindable).toBe(complete)
  })

  it('只调用读取接口', async () => {
    const used = new Set<PropertyKey>()
    const files = new Proxy(memoryFiles(baseTree()), {
      get: (target, key, receiver): unknown => {
        used.add(key)
        return Reflect.get(target, key, receiver)
      },
    })
    await scanProduct(files, WORKSPACE)
    expect([...used].sort()).toEqual(['readDir', 'readFile', 'stat'])
  })

  it('取消时拒绝，不返回部分快照', async () => {
    const controller = new AbortController()
    const files = memoryFiles(baseTree(), {
      onRead: (path) => {
        if (path === SCREEN) controller.abort(new Error('已取消'))
      },
    })
    await expect(scanProduct(files, WORKSPACE, controller.signal)).rejects.toThrow('已取消')
  })
})

it('局部正文类型损坏时只限制该对象和直接或间接使用方', async () => {
  const tree = {
    ...baseTree(),
    [SCREEN]: 'id: s1\ndescription: [broken]',
    'product/引用方/node.yaml': identity('f2', 'feature', 'references: [s1]\n'),
  }
  const snapshot = await scan(tree)
  expect(snapshot.complete).toBe(true)
  expect(nodeAt(snapshot, SCREEN).bindable).toBe(false)
  expect(nodeAt(snapshot, 'product/引用方').bindable).toBe(false)
  expect(nodeAt(snapshot, FEATURE).bindable).toBe(true)
})

it('only scopes legacy screen IDs by feature, never guesses ambiguous references or v1 duplicates', async () => {
  const tree = {
    ...baseTree(),
    'product/另一个/node.yaml': identity('f2', 'feature'),
    'product/另一个/screens/首页.yaml': identity('s1', 'screen'),
    'product/使用方/node.yaml': identity('consumer', 'feature', 'references: [s1]\n'),
  }
  const modern = await scan(tree)
  expect(nodeAt(modern, SCREEN).bindable).toBe(false)
  const old = await scan({ ...tree, 'product/product.yaml': 'productId: old' })
  expect(nodeAt(old, SCREEN)).toMatchObject({ featureId: 'f1', bindable: true })
  expect(nodeAt(old, 'product/另一个/screens/首页.yaml')).toMatchObject({
    featureId: 'f2',
    bindable: true,
  })
  expect(nodeAt(old, 'product/使用方').bindable).toBe(false)
})

describe('scanProduct 产品书目录原生兼容', () => {
  it('无 product.yaml 时识别中文 title、数字排序、编号、多状态规格、B 方案与 scoped refs', async () => {
    const htmlA =
      '<!doctype html><html><body><section data-state="首次进入"><p>标题一</p></section><section data-state="本轮问答"><p>内容</p></section></body></html>'
    const htmlACopyEdit =
      '<!doctype html><html><body><section data-state="首次进入"><p>换一句中文文案</p></section><section data-state="本轮问答"><p>新内容</p></section></body></html>'
    const { fingerprint, mockupDigest } = await import('./product-digest')
    const digestA = mockupDigest(htmlA)
    expect(mockupDigest(htmlACopyEdit)).toBe(digestA)
    const homeVerifiedRevision = fingerprint({ home: [digestA, 'j1', 'c1'] })

    const snapshot = await scan({
      'product/_shared/index.md': '# 示例移动产品\n定位说明',
      'product/1-基础界面/node.yaml': 'id: frame\nkind: group\ntitle: 基础界面\norder: 1\n',
      'product/1-基础界面/home/node.yaml':
        'id: home\nkind: feature\ntitle: 首页\norder: 2\nscreens: [home]\n',
      'product/1-基础界面/home/screens/home.yaml':
        'name: 竖屏首页\nhappen:\n  - {id: h1, text: 打开即对话, new: true}\nstates:\n  - {name: 默认, desc: 默认状态说明}\n',
      'product/1-基础界面/home/mockups/home.html': htmlA,
      'product/1-基础界面/home/runs/1-define/review.json': JSON.stringify({
        screens: { home: { digest: digestA, confirmation: 'c1' } },
      }),
      'product/1-基础界面/home/runs/2-develop/screens.json': JSON.stringify({
        jobs: {
          j1: {
            order: 1,
            status: '已完成',
            screens: { home: digestA },
            confirmations: { home: 'c1' },
            outcomes: { home: '已完成' },
          },
        },
        verifiedRevision: homeVerifiedRevision,
      }),
      'product/1-基础界面/workbench/node.yaml':
        'id: workbench\nkind: feature\ntitle: 横屏工作台\norder: 1\nscreens: [workbench, mode-default]\nrefs: [home/home]\n',
      'product/1-基础界面/workbench/screens/workbench.yaml':
        'name: 横屏工作台\nby: gemini\nhappen:\n  - {id: h1, text: 横屏进入}\nlook:\n  - {id: l1, text: 暗底护眼}\nstates:\n  - {name: 首次进入, desc: 首次进入说明}\n  - {name: 本轮问答, desc: 问答态说明}\n',
      'product/1-基础界面/workbench/screens/workbench.b.yaml':
        'name: 横屏工作台B\nhappen:\n  - {id: h1, text: 方案B}\nstates:\n  - {name: 首次进入}\n',
      'product/1-基础界面/workbench/mockups/workbench.html': htmlA,
      'product/1-基础界面/workbench/mockups/b/workbench.html': htmlA,
      'product/1-基础界面/workbench/screens/mode-default.yaml':
        'name: 默认模式工作台\nstates:\n  - {name: 默认}\n',
      'product/1-基础界面/workbench/cases/WB-01/case.yaml':
        'id: WB-01\nscreen: workbench\ntype: 正常进入\n',
    })

    expect(snapshot).toMatchObject({
      format: 'book',
      productName: '示例移动产品',
      status: 'ready',
      complete: true,
      issues: [],
    })
    expect(snapshot.productId).toBe('book:workspace')

    // 数字排序：workbench(order:1) 在 home(order:2) 之前
    const group = nodeAt(snapshot, 'product/1-基础界面')
    const wb = nodeAt(snapshot, 'product/1-基础界面/workbench')
    const home = nodeAt(snapshot, 'product/1-基础界面/home')
    expect(group).toMatchObject({ name: '基础界面', number: '1', bindable: true })
    expect(wb).toMatchObject({
      name: '横屏工作台',
      number: '1.1',
      bindable: true,
      references: ['home/home'],
    })
    expect(home).toMatchObject({ name: '首页', number: '1.2', bindable: true })

    // 确认 B 方案未独立建节点，且挂到了 workbench 画面
    expect(snapshot.nodes.some((n) => n.path.endsWith('.b.yaml'))).toBe(false)
    const wbScreen = nodeAt(snapshot, 'product/1-基础界面/workbench/screens/workbench.yaml')
    expect(wbScreen).toMatchObject({
      id: 'workbench',
      name: '横屏工作台',
      screenIndex: 1,
      bindable: true,
      mockupPath: 'product/1-基础界面/workbench/mockups/workbench.html',
      alternativeMockupPath: 'product/1-基础界面/workbench/mockups/b/workbench.html',
    })
    expect(wbScreen.screenSpec?.states.map((s) => s.name)).toEqual(['首次进入', '本轮问答'])
    expect(wbScreen.screenWorkflow).toMatchObject({
      design: '挑 A/B',
      confirmed: false,
      hasAlternativeB: true,
    })

    // 首页已定稿且已开发完成：左树计数 1/1 且 tone 为 done
    expect(home.featureWorkflow).toMatchObject({
      total: 1,
      confirmed: 1,
      completed: 1,
      designDone: true,
      developmentDone: true,
      badgeText: '1/1',
      badgeTone: 'done',
    })
    // 过期 verifiedRevision 不得误判为 developmentDone
    const staleRevSnapshot = await scan({
      'product/_shared/index.md': '# 示例',
      'product/home/node.yaml': 'id: home\nkind: feature\ntitle: 首页\nscreens: [home]\n',
      'product/home/screens/home.yaml': 'name: 竖屏首页\nstates:\n  - {name: 默认}\n',
      'product/home/mockups/home.html': htmlA,
      'product/home/runs/1-define/review.json': JSON.stringify({
        screens: { home: { digest: digestA, confirmation: 'c1' } },
      }),
      'product/home/runs/2-develop/screens.json': JSON.stringify({
        jobs: {
          j1: {
            order: 1,
            status: '已完成',
            screens: { home: digestA },
            confirmations: { home: 'c1' },
            outcomes: { home: '已完成' },
          },
        },
        verifiedRevision: 'stale-revision',
      }),
    })
    expect(nodeAt(staleRevSnapshot, 'product/home').featureWorkflow).toMatchObject({
      designDone: true,
      developmentDone: false,
      badgeText: '1/1',
      badgeTone: 'muted',
    })
    // 横屏工作台 0/2 且识别到 1 条用例
    expect(wb.featureWorkflow).toMatchObject({
      total: 2,
      confirmed: 0,
      completed: 0,
      casesCount: 1,
      badgeText: '0/2',
    })
  })
})

it('兼容旧用例和跨画面块，无需确认或补齐六列，遇到待决问题和空清单拦截', async () => {
  const { fingerprint, mockupDigest } = await import('./product-digest')
  const { PRODUCT_CASE_SITUATIONS } = await import('../../shared/app-development')
  const html = '<p>阅读页</p>'
  const design = mockupDigest(html)
  const cases = [
    { id: 'c1', screen: 'page', type: '正常进入' },
    { id: 'c2', screen: null, type: '正常进入' },
  ]
  const gaps = Object.fromEntries(
    PRODUCT_CASE_SITUATIONS.slice(1).map((type) => [type, '无此情形']),
  )
  const confirmed = {
    page: { digest: fingerprint([design, [fingerprint(cases[0])], gaps]) },
    unassigned: { digest: fingerprint(['', [fingerprint(cases[1])], gaps]) },
  }
  const marks = FEATURE + '/runs/4-iterate/screens.json'
  const tree: Record<string, string> = {
    [FEATURE + '/node.yaml']: 'id: f\nkind: feature\nscreens: [page]',
    [FEATURE + '/screens/page.yaml']: 'name: 阅读页',
    [FEATURE + '/mockups/page.html']: html,
    [FEATURE + '/runs/1-define/review.json']: JSON.stringify({
      screens: { page: { digestVersion: 1, digest: design } },
    }),
    [FEATURE + '/runs/2-develop/screens.json']: JSON.stringify({
      jobs: { j: { digestVersion: 1, status: '已完成', screens: { page: design } } },
      verifiedRevision: fingerprint({ page: [design, 'j', null] }),
    }),
    [FEATURE + '/cases/c1/case.yaml']: JSON.stringify(cases[0]),
    [FEATURE + '/cases/c2/case.yaml']: JSON.stringify(cases[1]),
    [FEATURE + '/cases/index.yaml']: JSON.stringify({
      gaps: ['page', null].flatMap((screen) =>
        Object.entries(gaps).map(([type, reason]) => ({ screen, type, reason })),
      ),
    }),
    [marks]: JSON.stringify({ confirmed: { page: confirmed.page } }),
  }
  const passed = async () => nodeAt(await scan(tree), FEATURE).featureWorkflow?.casesConfirmed
  expect(await passed()).toBe(true)
  tree[marks] = JSON.stringify({ confirmed: { ...confirmed, unassigned: { digest: 'stale' } } })
  expect(await passed()).toBe(true)
  tree[marks] = JSON.stringify({ confirmed })
  expect(await passed()).toBe(true)
  tree[FEATURE + '/runs/3-cases/authoring.json'] = JSON.stringify({
    questions: [{ id: 'q', screen: 'page' }],
  })
  expect(await passed()).toBe(false)
  delete tree[FEATURE + '/runs/3-cases/authoring.json']
  tree[FEATURE + '/cases/c2/case.yaml'] = JSON.stringify({ ...cases[1], then: '更新断言' })
  expect(await passed()).toBe(true)
  delete tree[marks]
  delete tree[FEATURE + '/cases/index.yaml']
  delete tree[FEATURE + '/runs/2-develop/screens.json']
  expect(await passed()).toBe(true)
  delete tree[FEATURE + '/cases/c1/case.yaml']
  delete tree[FEATURE + '/cases/c2/case.yaml']
  expect(await passed()).toBe(false)
})
