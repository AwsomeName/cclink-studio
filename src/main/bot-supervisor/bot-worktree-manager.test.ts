import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import {
  cpSync,
  symlinkSync,
  readlinkSync,
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, afterEach, beforeEach, vi } from 'vitest'
import { BotWorktreeManager } from './bot-worktree-manager'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.setConfig({ testTimeout: 60000, hookTimeout: 30000 })
let home: string, root: string, manager: BotWorktreeManager
function git(...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bot-test-')))
  root = join(home, 'project')
  mkdirSync(root)
  mkdirSync(join(home, 'data'))
  manager = new BotWorktreeManager(home, join(home, 'data'))
  git('init', '-q')
  writeFileSync(join(root, 'a'), 'base\n')
  writeFileSync(join(root, 'b'), 'second\n')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init')
  writeFileSync(join(root, 'b'), 'dirty\n')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
it('isolates dependencies, captures new and modified files, verifies exactly the reviewed bytes and removes the registration', async () => {
  mkdirSync(join(root, 'node_modules'))
  const dep = join(root, 'node_modules/x')
  writeFileSync(dep, 'module')
  const tree = await manager.create(root)
  expect(git('worktree', 'list', '--porcelain')).toContain('detached')
  expect(readFileSync(join(tree.path, 'b'), 'utf8')).toBe('second\n')
  const copy = statSync(join(tree.path, 'node_modules/x'))
  expect(copy.ino).not.toBe(statSync(dep).ino)
  expect(copy.mode & 0o222).toBe(0)
  writeFileSync(join(tree.path, 'a'), 'new\n')
  writeFileSync(join(tree.path, 'new file'), 'created\n')
  const objects = git('count-objects')
  const diff = await manager.diff(root, tree)
  expect(git('count-objects')).toBe(objects)
  expect(diff.files).toEqual([
    { path: 'a', added: 1, removed: 1 },
    { path: 'new file', added: 1, removed: 0 },
  ])
  expect(diff.patch).toContain('+created')
  await expect(manager.merge(root, tree, 'old', () => {})).rejects.toThrow('差异')
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('base\n')
  await manager.merge(root, tree, diff.revision, () => {})
  expect(readFileSync(join(root, 'new file'), 'utf8')).toBe('created\n')
  expect(readFileSync(join(root, 'b'), 'utf8')).toBe('dirty\n')
  expect(git('diff', '--cached')).toBe('')
  await manager.remove(root, tree)
  expect(existsSync(tree.path)).toBe(false)
  expect(git('worktree', 'list')).not.toContain('detached')
})
it('git apply --check refuses conflicting edits without partially applying other files', async () => {
  const tree = await manager.create(root)
  writeFileSync(join(tree.path, 'a'), 'edit\n')
  writeFileSync(join(tree.path, 'other'), 'new')
  writeFileSync(join(root, 'a'), 'manual\n')
  const diff = await manager.diff(root, tree)
  await expect(manager.merge(root, tree, diff.revision, () => {})).rejects.toThrow('冲突')
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('manual\n')
  expect(existsSync(join(root, 'other'))).toBe(false)
  await manager.remove(root, tree)
})
it('fingerprints in-place writes independently of ignored ledgers and dependency folders', async () => {
  const before = await manager.fingerprint(root)
  for (const name of ['Bot', 'node_modules', '.cclink-studio']) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'data'), 'ignored')
  }
  expect(await manager.fingerprint(root)).toBe(before)
  writeFileSync(join(root, '.git/info/exclude'), '/Bot/\n/node_modules/\n/.cclink-studio/\n')
  expect(await manager.fingerprint(root)).toBe(before)
  writeFileSync(join(root, 'a'), 'fixed')
  expect(await manager.fingerprint(root)).not.toBe(before)
})
it('rejects unsafe cache locations', async () => {
  for (const path of [root, join(home, 'data')])
    await expect(new BotWorktreeManager(path, join(home, 'data')).create(root)).rejects.toThrow(
      '隔离',
    )
})
it.skipIf(process.platform !== 'darwin')(
  'rejects an unrelated host listener with and without the Node adapter',
  async () => {
    let connections = 0
    const outside = createServer((socket) => {
      connections++
      socket.end()
    })
    outside.listen(0, '127.0.0.1')
    await once(outside, 'listening')
    try {
      const address = outside.address()
      if (!address || typeof address === 'string') throw Error('Missing TCP address')
      const results = []
      for (const prefix of ['', 'NODE_OPTIONS= ']) {
        const command =
          prefix +
          `node -e "const s=require('node:net').connect(${address.port},'127.0.0.1');s.setTimeout(3000,()=>process.exit(2));s.on('connect',()=>process.exit(3));s.on('error',e=>process.exit(['EPERM','EACCES'].includes(e.code)?0:4))"`
        results.push(
          ...(await manager.verify(root, undefined, [command], new AbortController().signal)),
        )
      }
      expect(results).toEqual([
        { exitCode: 0, detail: '' },
        { exitCode: 0, detail: '' },
      ])
      // The gate may use the same number for its own virtual listener. Only
      // the socket registered by this command can receive its HTTP request.
      const [inside] = await manager.verify(
        root,
        undefined,
        [
          `node -e "const http=require('node:http'); const server=http.createServer((req,res)=>res.end('inside')); server.listen(${address.port},'127.0.0.1',async()=>{try{const r=await fetch('http://127.0.0.1:${address.port}');if(await r.text()!=='inside')process.exitCode=1}finally{server.close()}})"`,
        ],
        new AbortController().signal,
      )
      expect(inside.exitCode, inside.detail).toBe(0)
      expect(connections).toBe(0)
    } finally {
      outside.close()
    }
  },
)
it.skipIf(process.platform !== 'darwin')(
  'runs offline gates with real exit codes and protects both checkouts',
  async () => {
    const tree = await manager.create(root)
    const results = await manager.verify(
      root,
      tree,
      ['test -f a', 'printf "%40000s" x >&2; echo failed >&2; exit 7'],
      new AbortController().signal,
    )
    expect(results).toEqual([
      { exitCode: 0, detail: '' },
      { exitCode: 7, detail: 'xfailed' },
    ])
    expect(
      (await manager.verify(root, tree, ['echo bad > a'], new AbortController().signal))[0]
        .exitCode,
    ).not.toBe(0)
    expect(readFileSync(join(tree.path, 'a'), 'utf8')).toBe('base\n')
    const [network] = await manager.verify(
      root,
      tree,
      [
        `node -e "require('node:net').connect(443,'192.0.2.1').setTimeout(2000,()=>process.exit(2)).on('connect',()=>process.exit(1)).on('error',e=>process.exit(e.code==='EPERM'||e.code==='EACCES'?0:1))"`,
      ],
      new AbortController().signal,
    )
    expect(network.exitCode, network.detail).toBe(0)
    // Clearing the Node adapter must never expose a wildcard TCP listener.
    const [wildcard] = await manager.verify(
      root,
      tree,
      [
        `NODE_OPTIONS= node -e "require('node:net').createServer().on('error',e=>process.exit(e.code==='EPERM'||e.code==='EACCES'?0:1)).listen(0,'0.0.0.0',()=>process.exit(1))"`,
      ],
      new AbortController().signal,
    )
    expect(wildcard.exitCode, wildcard.detail).toBe(0)
    const [loopback] = await manager.verify(
      root,
      tree,
      [
        `node -e "const http=require('node:http'); const hosts=['127.0.0.1','::1','localhost']; function run(){ const host=hosts.shift(); if(!host)return; const s=http.createServer((req,res)=>res.end('local')).listen(0,host,()=>http.get({host,port:s.address().port,agent:false},res=>{let data='';res.on('data',x=>data+=x).on('end',()=>{if(data!=='local')process.exit(1);s.close(run)})})) } run()"`,
      ],
      new AbortController().signal,
    )
    expect(loopback.exitCode, loopback.detail).toBe(0)
    await manager.remove(root, tree)
  },
)
it.skipIf(process.platform !== 'darwin')(
  'runs a local pnpm script offline with no dependency installation',
  async () => {
    const tree = await manager.create(root)
    writeFileSync(
      join(tree.path, 'package.json'),
      JSON.stringify({
        name: 'local-test',
        version: '1.0.0',
        scripts: { check: 'node -e "process.exit(13)"' },
      }),
    )
    const [result] = await manager.verify(
      root,
      tree,
      ['pnpm run check'],
      new AbortController().signal,
    )
    expect(result.exitCode, result.detail).toBe(13)
    expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
    await manager.remove(root, tree)
  },
  30000,
)

async function firstMerge() {
  const first = await manager.create(root)
  writeFileSync(join(first.path, 'a'), 'fixed\n')
  writeFileSync(join(first.path, 'added'), 'one\n')
  const approved = await manager.merge(
    root,
    first,
    (await manager.diff(root, first)).revision,
    () => {},
  )
  await manager.remove(root, first)
  return approved
}
const commit = (...files: string[]) => {
  git('add', '--', ...files)
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-qm',
    'advance',
    '--',
    ...files,
  )
  return git('rev-parse', 'HEAD')
}
it.each(['unrelated', 'complete', 'partial'])(
  'continues after a %s commit without inheriting unrelated dirty files',
  async (kind) => {
    const prior = await firstMerge()
    writeFileSync(join(root, 'other'), 'parallel\n')
    const head = commit(
      'other',
      ...(kind === 'complete' ? ['a', 'added'] : kind === 'partial' ? ['a'] : []),
    )
    git('add', 'b')
    const index = git('write-tree')
    const tree = await manager.create(root, undefined, prior)
    expect(readFileSync(join(tree.path, 'a'), 'utf8')).toBe('fixed\n')
    expect(readFileSync(join(tree.path, 'added'), 'utf8')).toBe('one\n')
    expect(readFileSync(join(tree.path, 'other'), 'utf8')).toBe('parallel\n')
    expect(readFileSync(join(tree.path, 'b'), 'utf8')).toBe('second\n')
    if (kind === 'complete') expect(tree.base).toBe(head)
    expect((await manager.diff(root, tree)).files).toEqual([])
    writeFileSync(join(tree.path, 'added'), 's4\n')
    const diff = await manager.diff(root, tree)
    expect(diff.files.map((f) => f.path)).toEqual(['added'])
    const latest = await manager.merge(root, tree, diff.revision, () => {})
    expect(latest.head).toBe(head)
    await manager.remove(root, tree)
    expect(git('write-tree')).toBe(index)
    expect(readFileSync(join(root, 'added'), 'utf8')).toBe('s4\n')
  },
)
it('keeps a concurrent commit made while a patch awaits review in the next baseline', async () => {
  const tree = await manager.create(root)
  writeFileSync(join(tree.path, 'a'), 'fixed\n')
  const diff = await manager.diff(root, tree)
  writeFileSync(join(root, 'parallel'), 'parallel\n')
  commit('parallel')
  const approved = await manager.merge(root, tree, diff.revision, () => {})
  await manager.remove(root, tree)
  const next = await manager.create(root, undefined, approved)
  expect(readFileSync(join(next.path, 'parallel'), 'utf8')).toBe('parallel\n')
  expect(readFileSync(join(next.path, 'a'), 'utf8')).toBe('fixed\n')
  expect((await manager.diff(root, next)).files).toEqual([])
  await manager.remove(root, next)
})
it('rejects conflicting commits, cleans the failed tree and permits an explicit fresh HEAD', async () => {
  const prior = await firstMerge()
  writeFileSync(join(root, 'a'), 'conflict\n')
  const head = commit('a')
  await expect(manager.create(root, undefined, prior)).rejects.toThrow('冲突')
  expect(git('worktree', 'list')).not.toContain('detached')
  const next = await manager.create(root)
  expect(next.base).toBe(head)
  expect(readFileSync(join(next.path, 'a'), 'utf8')).toBe('conflict\n')
  expect(existsSync(join(next.path, 'added'))).toBe(false)
  expect(readFileSync(join(root, 'added'), 'utf8')).toBe('one\n')
  await manager.remove(root, next)
})
it('inherits only merged changes across steps and refuses drift before dispatch', async () => {
  const approved = await firstMerge()
  const next = await manager.create(root, undefined, approved)
  expect(readFileSync(join(next.path, 'b'), 'utf8')).toBe('second\n')
  expect(readFileSync(join(next.path, 'added'), 'utf8')).toBe('one\n')
  expect(readFileSync(join(next.path, 'a'), 'utf8')).toBe('fixed\n')
  writeFileSync(join(next.path, 'added'), 'two\n')
  writeFileSync(join(next.path, 'sum.test.js'), 'ok\n')
  const diff = await manager.diff(root, next)
  expect(diff.files.map((f) => f.path)).toEqual(['added', 'sum.test.js'])
  const latest = await manager.merge(root, next, diff.revision, () => {})
  await manager.remove(root, next)
  expect(readFileSync(join(root, 'added'), 'utf8')).toBe('two\n')
  expect(git('diff', '--cached')).toBe('')
  writeFileSync(join(root, 'a'), 'manual\n')
  await expect(manager.create(root, undefined, latest)).rejects.toThrow()
  expect(git('worktree', 'list')).not.toContain('detached')
})

it.skipIf(process.platform !== 'darwin')(
  'runs real pnpm Vitest and incremental tsc offline, without writing outputs into the tree',
  async () => {
    const tree = await manager.create(root)
    try {
      // Copy only the locally installed pnpm closure used by these two commands.
      const dest = join(tree.path, 'node_modules')
      mkdirSync(join(dest, '.bin'), { recursive: true })
      const visited = new Set<string>()
      function copy(name: string) {
        const src = realpathSync(name)
        const dir = src.split('/node_modules/.pnpm/')[1]?.split('/')[0]
        if (!dir || visited.has(dir)) return
        visited.add(dir)
        const pkg = join(process.cwd(), 'node_modules/.pnpm', dir)
        cpSync(pkg, join(dest, '.pnpm', dir), { recursive: true, verbatimSymlinks: true })
        for (const dep of readdirSync(join(pkg, 'node_modules'), {
          recursive: true,
          withFileTypes: true,
        })) {
          if (dep.isSymbolicLink() && existsSync(join(dep.parentPath, dep.name)))
            copy(join(dep.parentPath, dep.name))
        }
      }
      for (const bin of ['vitest', 'tsc']) {
        const name = bin === 'tsc' ? 'typescript' : bin
        copy('node_modules/' + name)
        symlinkSync(readlinkSync('node_modules/' + name), join(dest, name))
        cpSync('node_modules/.bin/' + bin, join(dest, '.bin', bin))
      }
      writeFileSync(
        join(tree.path, 'package.json'),
        JSON.stringify({
          name: 'offline',
          scripts: {
            'typecheck:node':
              'tsc --incremental --noEmit --tsBuildInfoFile out/test.tsbuildinfo && test -s out/test.tsbuildinfo',
          },
        }),
      )
      writeFileSync(
        join(tree.path, 'tsconfig.json'),
        '{"files":["sample.ts"],"compilerOptions":{"types":[]}}',
      )
      writeFileSync(join(tree.path, 'sample.ts'), 'const n:number=1')
      writeFileSync(
        join(tree.path, 'sample.test.js'),
        `import {it,expect} from 'vitest'
        import {createServer} from 'node:http'
        import {once} from 'node:events'
        it('serves an actual loopback request',async()=>{
          const server=createServer((_req,res)=>res.end('hello'))
          server.listen(0,'127.0.0.1')
          await once(server,'listening')
          try{
            const response=await fetch('http://127.0.0.1:'+server.address().port)
            expect(await response.text()).toBe('hello')
          }finally{server.close()}
        })`,
      )
      const results = await manager.verify(
        root,
        tree,
        [
          'pnpm exec vitest run',
          'pnpm typecheck:node',
          'pnpm exec tsc -p . --incremental --outDir dist --tsBuildInfoFile tsconfig.tsbuildinfo && test -s dist/sample.js && test -s tsconfig.tsbuildinfo && mkdir -p coverage node_modules/.tmp && echo ok > coverage/result && echo ok > node_modules/.tmp/data',
          'test ! -e dist && test ! -e tsconfig.tsbuildinfo && test ! -e coverage && test ! -e node_modules/.tmp/data',
        ],
        new AbortController().signal,
      )
      expect(results).toEqual(Array(4).fill({ exitCode: 0, detail: '' }))
      expect(existsSync(join(tree.path, 'out'))).toBe(false)
    } finally {
      await manager.remove(root, tree)
    }
  },
  120000,
)
