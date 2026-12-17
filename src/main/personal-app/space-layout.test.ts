import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { spaceSchema } from '../../shared/personal-space'

const localRequire = createRequire(resolve('package.json'))
const compiler = readFileSync('resources/personal-app/compiler.cjs', 'utf8')
// Run the real bundled compiler entry with a test message port, no Electron or disk writes.
function compile(input: string) {
  let response: {
    layout?: unknown
    overrides?: string[] | null
    actions?: string[]
    error?: string
    output?: Record<string, string>
  } = {}
  const postMessage = (message: typeof response) => {
    response = message
  }
  runInNewContext(compiler, {
    __dirname: resolve('resources/personal-app'),
    require: (id: string) => {
      if (id === 'node:fs' || id === 'node:path') return localRequire(id)
      if (id === 'node:worker_threads')
        return {
          parentPort: { postMessage },
          workerData: { files: { 'App.tsx': input }, edited: [] },
        }
      if (id === './typescript.cjs') return localRequire('typescript')
      throw Error(id)
    },
  })
  return response
}

it('pins the source of both the offline user app and the built-in views', () => {
  expect(
    execFileSync(process.execPath, ['scripts/vendor-space.mjs', '--check'], { encoding: 'utf8' }),
  ).toContain('Verified cclink-space')
})
it('uses the exact same stock layout in the user project', () => {
  const code = readFileSync('resources/personal-app/template/App.tsx', 'utf8')
  const layout = spaceSchema.parse(compile(code).layout)
  expect(layout.home).toBe('今天')
  expect(layout.calendar).toBe(true)
  expect(layout.pages.map((p) => p.id)).toEqual([
    '今天',
    '主页',
    '日记',
    '计划',
    '事务',
    '文件',
    '科技日报',
    '定时整理',
    '财务',
    '健康',
    '饮食',
    '心理',
    'Git',
  ])
})

it('distinguishes navigation edits and explicit replacement pages from a global wrapper', () => {
  const code = readFileSync('resources/personal-app/template/App.tsx', 'utf8')
  expect(compile(code.replace("home: '今天'", "home: '主页'")).overrides).toEqual([])
  expect(
    compile(code + "\nexport const pages = { '主页': Home, 'custom:test': Test } as const")
      .overrides,
  ).toEqual(['主页', 'custom:test'])
  expect(compile(code + '\nexport const pages = { ...dynamic }').overrides).toBeNull()
  expect(compile(code.replace('{body}</div>', '<aside />{body}</div>')).overrides).toBeNull()
  const added = compile(code + "\nexport const actions = { '主页': Counter, '计划': Timer }")
  expect(added.actions).toEqual(['主页', '计划'])
  expect(added.overrides).toEqual([])
  expect(compile(code + '\nexport const actions = getActions()').error).toContain('静态对象')
})
it('accepts legacy React only projects and isolates executable expressions from layout parsing', () => {
  expect(compile('export default function App(){return <main>hello</main>}').layout).toBeUndefined()
  expect(compile('export const space = (()=> { throw Error("ran") })()').error).toContain(
    '静态对象',
  )
  expect(compile("export const space = { home:'今天',home:'主页'}").error).toContain('不重复')
})
it('rejects arbitrary actions and attempts to overwrite host navigation', () => {
  const space = { version: 1, home: '今天', calendar: true, pages: [{ id: '今天' }] }
  for (const page of [
    { id: '今天' },
    { id: '个性化' },
    { id: '日记', label: '个性化' },
    { id: '应用', command: 'terminal' },
    { id: 'Git', label: '日记' },
  ])
    expect(spaceSchema.safeParse({ ...space, pages: [...space.pages, page] }).success).toBe(false)
  expect(spaceSchema.safeParse({ ...space, home: '主页' }).success).toBe(false)
})

it('allows independent named pages with a custom home and no record access', async () => {
  const { projectRoutes } = await import('./space-source')
  const layout = spaceSchema.parse({
    version: 1,
    home: 'custom:students',
    calendar: false,
    pages: [
      { id: 'custom:students', label: '学生' },
      { id: 'custom:courses', label: '课程' },
      { id: '文件' },
    ],
  })
  expect(projectRoutes({}, layout)).toEqual({
    pages: ['custom:students', 'custom:courses'],
    records: false,
    needsViews: false,
  })
  for (const entry of [
    { id: 'custom:students', label: '另一个' },
    { id: 'custom:../path', label: '路径' },
    { id: 'custom:test', label: '同步' },
    { id: 'custom:test', short: '个性化', label: '模拟' },
    { id: 'custom:unlabelled' },
    { id: 'custom:fake', label: '文件' },
  ])
    expect(spaceSchema.safeParse({ ...layout, pages: [...layout.pages, entry] }).success).toBe(
      false,
    )
})

describe('direct TSX edits', () => {
  const compare = localRequire(resolve('resources/personal-app/component-edits.cjs'))
  const day = 'space-views/DiaryDayView.tsx'
  const original = readFileSync(resolve('src/renderer/src/features', day), 'utf8')
  const analyze = (source: string) => compare(localRequire('typescript'), day, original, source)

  it('keeps live React children by source position when moving or wrapping them', () => {
    const changed = original
      .replace('<article', '<section><h3>{selected}</h3><article')
      .replace('</article>', '</article></section>')
    const { edits, part } = analyze(changed)
    expect(part).toBe('')
    expect(edits).toMatchObject([
      {
        component: 'DiaryDayView',
        tag: 'div',
        at: original.indexOf('<div className="diary-today">'),
        count: 1,
        children: [
          { tag: 'section', children: [{ tag: 'h3', children: [{ field: 'selected' }] }, 0] },
        ],
      },
    ])
    const modified = analyze(
      original.replace('‹ {previous', '上篇 {previous').replace('上一篇', '前一天'),
    )
    expect(modified.edits).toMatchObject([
      { tag: 'button', labels: { 'aria-label': '前一天' }, children: ['上篇 ', 1] },
    ])
  })

  it('keeps arbitrary hooks and handlers inside one isolated block, never in host data', () => {
    const code =
      original.replace('<article', '<Counter /><article') +
      '\nfunction Counter(){ const [n,add]=useState(0);return <button onClick={()=>add(n+1)}>计数 {n}</button> }'
    const delta = analyze(code)
    expect(delta.part).toContain('return (<Counter />)')
    expect(delta.edits[0].children).toEqual([{ slot: true }, 0])
    expect(JSON.stringify(delta.edits)).not.toMatch(/Counter|onClick|useState/)
    const inline = analyze(
      original
        .replace('  const [index', '  const [n,setN]=useState(0)\n  const [index')
        .replace('<article', '<button onClick={()=>setN(n+1)}>计数 {n}</button><article'),
    )
    expect(inline.part).toContain('const [n,setN]=useState(0)')
    expect(inline.part).not.toContain('useDiaryCalendar')
  })

  it('does not discard changes to other logic, replace an editor, or expose a captured path', () => {
    const changed = original.replace('上一篇', '前一天')
    for (const next of [
      changed.replace('select(previous)', 'select(today)'),
      changed.replace('filePath={entry.path}', 'filePath="x"'),
      changed.replace('<article', '<Counter data={entry.path}/><article'),
      changed.replace('<article', '<Counter /><Timer /><article'),
      changed.replace('<article', '<article onClick={()=>alert(1)}'),
      changed.replace('useState(0)', 'useState(1)'),
    ])
      expect(analyze(next)).toBeUndefined()
  })

  it('limits direct JSX to the affected page, honors shared scope and rejects unsafe styles', async () => {
    const { componentPages, isolatedPages } = await import('./space-source')
    const pages = ['日记', '今天', '主页']
    const source = original.replace('<article', '<button>阅读</button><article')
    const changed = analyze(source)
    const local = new Set<string>()
    const patches = componentPages(
      { [day]: source },
      pages,
      { [day]: { edits: changed.edits, interactive: true } },
      local,
    )
    expect(Object.keys(patches)).toEqual(['日记'])
    expect(patches.日记.part).toBe(day)
    expect(local.has(day)).toBe(true)
    expect(() =>
      componentPages(
        { [day]: '/* @space-pages 主页 */' + source },
        pages,
        { [day]: changed },
        new Set(),
      ),
    ).toThrow('适用页面')
    const styled = analyze(original.replace('<article', '<article style={{position:"fixed"}}'))
    expect(componentPages({ [day]: source }, pages, { [day]: styled }, new Set())).toEqual({})
    const { files } = localRequire(resolve('resources/cclink-space.json'))
    const all = Object.fromEntries(
      Object.keys(files)
        .filter((n) => /\.(tsx?|css)$/.test(n))
        .map((n) => [
          n.replace(/^app\//, ''),
          readFileSync(
            resolve(
              n.startsWith('app/')
                ? 'resources/personal-app/template'
                : 'src/renderer/src/features',
              n.replace(/^app\//, ''),
            ),
            'utf8',
          ),
        ]),
    )
    expect(isolatedPages({ ...all, [day]: source }, pages, [], local)).toEqual([])
    expect(
      isolatedPages(
        { ...all, [day]: source, 'space-views/DiaryLongTermHome.tsx': 'changed' },
        pages,
        [],
        local,
      ),
    ).toEqual(['主页'])
  })
})
