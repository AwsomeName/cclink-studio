import { mkdtemp, readFile, mkdir, writeFile, symlink, rm, realpath, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import {
  AppChoice,
  addViews,
  checkGit,
  initGit,
  hasApp,
  seed,
  sources,
  saveData,
  readData,
} from './personal-project'
import { SpaceDocuments, validateFolders } from './space-documents'
import { isolatedPages, matchesSpaceBuild, projectRoutes } from './space-source'
import { spaceSchema } from '../../shared/personal-space'
import { personalAppIpcContracts } from '../../shared/ipc/personal-app-contract'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))
let root: string
const views = resolve('src/renderer/src/features/space-views')
const templates = resolve('resources/personal-app/template')
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'personal-app-test-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('requires an actual Git root, ignores parent repositories and needs no remote', async () => {
  expect(await checkGit(root)).toMatchObject({ git: false, canInit: true })
  await initGit(root)
  expect(await checkGit(root)).toMatchObject({ git: true })
  const nested = join(root, 'nested')
  await mkdir(nested)
  expect(await checkGit(nested)).toMatchObject({ git: false, canInit: false })
  await expect(initGit(nested)).rejects.toThrow()
})
it('seeds once, rejects foreign contents, covers every source byte and keeps edits', async () => {
  const dir = join(root, '应用')
  await mkdir(dir)
  await writeFile(join(dir, '旧资料'), '旧')
  await expect(seed(root, templates)).rejects.toThrow('已保留')
  expect(await readFile(join(dir, '旧资料'), 'utf8')).toBe('旧')
  await writeFile(join(dir, 'App.tsx'), 'user')
  const original = await sources(root)
  await seed(root, templates, views)
  expect(await sources(root)).toEqual(original)
  await writeFile(join(dir, 'style.css'), 'body{}')
  expect((await sources(root)).digest).not.toBe(original.digest)
})
it('does not enter linked source or data paths', async () => {
  await symlink(root, join(root, '应用'))
  await symlink(root, join(root, '应用数据'))
  await expect(hasApp(root)).rejects.toThrow('普通目录')
  await expect(readData(root)).rejects.toThrow('普通目录')
})
it('rejects linked files and unrecognized data', async () => {
  await seed(root, templates, views)
  const dir = join(root, '应用数据')
  await mkdir(dir)
  const file = join(dir, '个人应用.json')
  await writeFile(file, '{"private":true}')
  await expect(readData(root)).rejects.toThrow('保留')
  await link(file, join(root, '应用', 'other.ts'))
  await expect(sources(root)).rejects.toThrow('链接')
  await expect(readData(root)).rejects.toThrow('链接')
})
it('rejects stale versions and revoked sessions and keeps source and data after default', async () => {
  const service = new FileService({ getActiveWorkspace: () => root })
  const choice = new AppChoice(join(root, 'local'))
  await seed(root, templates, views)
  const original = await sources(root)
  await choice.set('space', original.digest)
  expect(await choice.read('elsewhere')).toBe('')
  const hash = await saveData(root, null, { students: ['A'] }, service, () => true)
  expect((await readData(root)).hash).toBe(hash)
  await expect(saveData(root, null, {}, service, () => true)).rejects.toThrow('修改')
  await expect(saveData(root, hash, {}, service, () => false)).rejects.toThrow('切换')
  await choice.set('space', '')
  expect((await readData(root)).value).toEqual({ students: ['A'] })
  expect(await sources(root)).toEqual(original)
  expect(await choice.read('space')).toBe('')
})
it('rejects extra permissions, paths and unbound confirmation', () => {
  const parse = personalAppIpcContracts.control.parseArgs
  const req = { instance: randomUUID(), workspacePath: root }
  expect(() => parse([{ ...req, action: 'apply' }])).toThrow()
  expect(() => parse([{ ...req, action: 'preview', force: true }])).toThrow()
  expect(() => parse([{ ...req, action: 'preview', filePath: '/x' }])).toThrow()
})

it('adds editable views to a legacy layout without changing any existing files', async () => {
  const dir = join(root, '应用')
  await mkdir(dir)
  await writeFile(join(dir, 'App.tsx'), '// customized')
  await writeFile(join(dir, 'style.css'), '/* keep */')
  const before = await sources(root)
  await addViews(root, templates, views)
  const stock = await sources(root)
  expect(stock.files).toMatchObject(before.files)
  expect(stock.files['space-views/DiaryLedgerView.tsx']).toContain(
    'export function DiaryLedgerView',
  )
  const layout = spaceSchema.parse({
    version: 1,
    calendar: true,
    home: '今天',
    pages: [{ id: '今天' }, { id: '计划' }, { id: '健康' }, { id: '财务' }, { id: 'Git' }],
  })
  const expected = ['今天', '计划', '健康', '财务', 'Git']
  expect(projectRoutes(stock.files, layout)).toEqual({
    pages: expected,
    records: true,
    needsViews: false,
  })
  expect(projectRoutes(before.files, layout).needsViews).toBe(true)
  await writeFile(join(dir, 'space-views', 'DiaryLedgerView.tsx'), '// local')
  const changed = await sources(root)
  expect(projectRoutes(changed.files, layout).pages).toEqual(expected)
  expect(changed.digest).not.toBe(stock.digest)
  await expect(addViews(root, templates, views)).rejects.toThrow('保留')
  expect(await sources(root)).toEqual(changed)
  await writeFile(join(dir, 'space-views', 'diary.css'), '/* shared */')
  expect(projectRoutes((await sources(root)).files, layout).pages).toEqual([
    '今天',
    '计划',
    '健康',
    '财务',
    'Git',
  ])
})

it('does not follow a linked space-views folder or module', async () => {
  const dir = join(root, '应用')
  await mkdir(dir)
  await writeFile(join(dir, 'App.tsx'), '// kept')
  await symlink(views, join(dir, 'space-views'))
  await expect(sources(root)).rejects.toThrow('普通目录')
})

const cfg = { directory: '日记', planDirectory: '计划', timezone: 'Asia/Shanghai' }
it('limits readings to real record files and refuses links, task files and source directories', async () => {
  const docs = new SpaceDocuments(
    root,
    cfg,
    new FileService({ getActiveWorkspace: () => root }),
    () => true,
  )
  await writeFile(join(root, '秘密.md'), 'private')
  await symlink(join(root, '秘密.md'), join(root, '财务.md'))
  await link(join(root, '秘密.md'), join(root, '心理.md'))
  await mkdir(join(root, '日记'))
  await symlink(root, join(root, '日记', '2026'))
  for (const path of [
    '财务.md',
    '心理.md',
    '秘密.md',
    '日记/2026/01/0101_周四.md',
    '应用/App.tsx',
    '.git/config',
    '计划/长期/a.work.md',
    '计划/长期/../../秘密.md',
    '科技日报/设置.yaml',
  ]) {
    await expect(docs.read(path)).rejects.toThrow()
  }
  expect(() => validateFolders({ ...cfg, directory: '应用' })).toThrow()
  expect(() => validateFolders({ ...cfg, planDirectory: '.cclink-studio' })).toThrow()
  expect((await docs.list('')).map((item) => item.name)).not.toContain('秘密.md')
})

it('keeps the saved record when a stale editor, a second writer or a closed view tries to overwrite it', async () => {
  let active = true
  const docs = new SpaceDocuments(
    root,
    cfg,
    new FileService({ getActiveWorkspace: () => root }),
    () => active,
  )
  for (const path of [
    '财务.md',
    '计划/长期/课题.md',
    '日记/2026/12/1216_周三.md',
    '科技日报/2026/12/1216.md',
  ]) {
    await docs.save(path, 'first', null)
    const initial = await docs.read(path)
    expect(initial.content).toBe('first')
    await docs.save(path, 'second', initial.hash)
    await expect(docs.save(path, 'third', initial.hash)).rejects.toThrow('变化')
    await expect(docs.save(path, 'third', null)).rejects.toThrow('变化')
    expect(await readFile(join(root, path), 'utf8')).toBe('second')
  }
  active = false
  await expect(docs.save('饮食.md', 'new', null)).rejects.toThrow()
})

it('identifies a pristine project from the complete bundle, ignoring workspace manifests', async () => {
  await seed(root, templates, views)
  const { files } = await sources(root)
  expect(matchesSpaceBuild(files)).toBe(true)
  expect(matchesSpaceBuild(Object.fromEntries(Object.entries(files).reverse()))).toBe(true)
  for (const path of Object.keys(files)) {
    expect(matchesSpaceBuild({ ...files, [path]: files[path] + ' ' })).toBe(false)
    const subset = { ...files }
    delete subset[path]
    expect(matchesSpaceBuild(subset)).toBe(false)
  }
  expect(matchesSpaceBuild({ ...files, 'new.ts': '' })).toBe(false)
  await writeFile(join(root, '应用', 'cclink-space.json'), '{}')
  await writeFile(join(root, '应用', 'README.md'), 'local instructions')
  expect(matchesSpaceBuild((await sources(root)).files)).toBe(true)
  await writeFile(join(root, '应用', 'style.css'), 'body {color: red}')
  expect(matchesSpaceBuild((await sources(root)).files)).toBe(false)
})

it('runs only affected pages, including local dependencies, shared modules and styles', async () => {
  await seed(root, templates, views)
  const { files } = await sources(root)
  const pages = [
    '今天',
    '主页',
    '日记',
    '计划',
    '事务',
    '定时整理',
    '科技日报',
    '财务',
    '健康',
    '饮食',
    '心理',
    'Git',
  ]
  const changes = (paths: string[], prefix = '') => {
    const next = { ...files }
    for (const path of paths) {
      const key = 'space-views/' + path
      next[key] = prefix + next[key] + '\n'
    }
    return isolatedPages(next, pages)
  }
  expect(isolatedPages(files, pages)).toEqual([])
  expect(changes(['DiaryLongTermHome.tsx'])).toEqual(['主页'])
  expect(changes(['diary-long-term-plan.ts', 'diary-plans.css'])).toEqual(['主页', '计划'])
  expect(changes(['DiaryDietView.tsx', 'diary-diet.ts', 'DiarySyncView.tsx'])).toEqual([
    '饮食',
    'Git',
  ])
  expect(changes(['DiaryLedgerView.tsx'])).toEqual(['财务', '健康', '饮食', '心理'])
  expect(changes(['DiaryLedgerView.tsx', 'diary.css'], '/* @space-pages 财务 */\n')).toEqual([
    '财务',
  ])
  expect(changes(['PersonalDiaryHome.tsx'], '/* @space-pages 今天 日记 */\n')).toEqual([
    '今天',
    '日记',
  ])
  expect(changes(['diary.css'])).toEqual(pages)
  expect(() => changes(['diary.css'], '/* @space-pages 个性化 */')).toThrow('未启用')
  expect(isolatedPages({ ...files, 'style.css': 'body{}' }, pages)).toEqual(pages)
  expect(isolatedPages({ ...files, 'App.tsx': 'edited' }, pages, [])).toEqual([])
  expect(
    isolatedPages(
      { ...files, 'App.tsx': '/* @space-pages 主页 */\nexport const actions = {}' },
      pages,
      [],
    ),
  ).toEqual([])
  expect(
    isolatedPages({ ...files, 'App.tsx': 'edited' }, [...pages, 'custom:test'], ['主页']),
  ).toEqual(['主页', 'custom:test'])
  expect(isolatedPages({ ...files, 'App.tsx': 'edited' }, pages, null)).toEqual(pages)
})

it('applies scoped layout to original pages, without suppressing other project edits', async () => {
  const { spacePresentation } = await import('./space-presentation')
  await seed(root, templates, views)
  const { files } = await sources(root)
  const pages = ['今天', '主页', '日记', '财务', '计划']
  files['日记-布局.css'] =
    '.tiptap { margin-inline: auto; max-width: 516px } .editor-toolbar > .diary-day-nav { order: -1 }'
  files['style.css'] =
    '/* @space-pages 计划 财务 */\n.card, .panel .item {display:grid; grid-template-columns: 2fr 1fr; gap:12px}'
  const { styles, local } = spacePresentation(files, pages)
  expect(styles.今天).toBeUndefined()
  expect(styles.主页).toBeUndefined()
  expect(styles.日记).toContain('.personal-diary-home .tiptap{margin-inline:auto;max-width:516px}')
  expect(styles.日记).toContain('.editor-toolbar > .diary-day-nav{order:-1}')
  expect(styles.计划).toBe(styles.财务)
  expect(styles.计划.match(/:scope/g)).toHaveLength(2)
  expect(isolatedPages(files, pages, [], local)).toEqual([])
  files['space-views/DiaryLongTermHome.tsx'] += '\n'
  expect(isolatedPages(files, pages, [], local)).toEqual(['主页'])
  files['space-views/DiaryDayView.tsx'] += '\n'
  expect(isolatedPages(files, pages, [], local)).toEqual(['今天', '主页', '日记'])
})

it('rejects invalid layout before apply and keeps unrecognized legacy styles in the guest', async () => {
  const { spacePresentation } = await import('./space-presentation')
  for (const css of [
    '.x,.y + .z {padding:4px}',
    'body{display:grid}',
    '.x:is(.y){display:grid}',
    '.x{display:none}',
    '.x{position:fixed}',
    '.x{padding:var(--value)}',
    '.x{padding:5px!important}',
    '.x{color:red}',
    '.x{width:url(https://example.invalid)}',
    '.x{margin:1px} @import "foo";',
    '.x{margin:0} } .a { gap:10px }',
    '.x{margin:10px',
    '.x{order:0; @scope:0}',
    '.x{width:0}'.repeat(33),
  ]) {
    expect(() => spacePresentation({ '日记-布局.css': css }, ['日记']), css).toThrow(
      '日记-布局.css',
    )
    expect(
      spacePresentation({ 'style.css': '/* @space-pages 日记 */' + css }, ['日记']).local.size,
    ).toBe(0)
  }
  expect(spacePresentation({ '日记-布局.css': 'body { color: red }' }, ['应用']).local.size).toBe(0)
  for (const name of ['个性化', '文件', '应用', '今天']) {
    expect(() =>
      spacePresentation({ [name + '-布局.css']: '.x{gap:0}' }, ['日记', '应用']),
    ).toThrow('页面 id')
  }
})

it('recognizes an in-place change to reviewed diary styles and scopes both preview and live rules', async () => {
  const { spacePresentation } = await import('./space-presentation')
  const { changedStylesheets } = await import('./space-source')
  await seed(root, templates, views)
  const { files } = await sources(root)
  const name = 'space-views/diary.css'
  const pages = ['日记', '今天', '计划']
  const stock = files[name]
  files[name] =
    '/* @space-pages 日记 */\n' + stock.replace('max-width: 760px;', 'max-width: 512px;')
  const originals = await changedStylesheets(files, join(root, '应用'))
  expect(originals.get(name)?.source).toBe(stock)
  const { styles, local } = spacePresentation(files, pages, originals)
  expect(Object.keys(styles)).toEqual(['日记'])
  expect(styles.日记).toContain('.tiptap{max-width:512px}')
  expect(styles.日记).not.toContain('font-size')
  expect(isolatedPages(files, pages, [], local)).toEqual([])
  files[name] = stock + '\n.diary-day-nav { order: -1 }'
  expect(spacePresentation(files, pages, originals).styles.今天).toContain('order:-1')
  for (const changed of [
    stock.replace('max-width: 760px;', ''),
    stock.replace('.tiptap {', '.other {'),
    stock + '.x {position:absolute}',
  ]) {
    files[name] = changed
    expect(spacePresentation(files, pages, originals).local.size).toBe(0)
  }
})
