// Exercise the real previous release's state reader/writer against disposable
// data. No installed app, account, workspace or working tree is switched.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { basename, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))
const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite'))('esbuild')
// Diagnostics finish asynchronously after flush. Let the isolated reader
// exit before deleting its data, even when an assertion fails.
if (isMainThread) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-recovery-')))
  try {
    const reader = new Worker(new URL(import.meta.url), { workerData: root })
    const [code] = await once(reader, 'exit')
    assert.equal(code, 0)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    await assert.rejects(readdir(root), { code: 'ENOENT' })
  }
} else {
  const root = workerData
  const home = join(root, 'home'),
    profile = join(root, 'profile'),
    project = join(home, 'example')
  const metadata = join(project, '.cclink-studio'),
    state = join(metadata, 'state')
  const owner = 'local:isolated'
  const tag = 'v0.3.27'
  const section = 'agentConversations'
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  async function service(release) {
    const outfile = join(root, release || 'current') + '.cjs'
    await build({
      absWorkingDir: repo,
      entryPoints: ['src/main/workspace/workspace-state-service.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'error',
      plugins: [
        {
          name: 'isolated-state',
          setup(api) {
            api.onResolve({ filter: /^electron$/ }, () => ({
              path: 'electron',
              namespace: 'fixture',
            }))
            api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents:
                'exports.app={getPath:(k)=>k==="userData"?' +
                JSON.stringify(profile) +
                ':' +
                JSON.stringify(home) +
                '}',
            }))
            if (release)
              api.onLoad({ filter: /\.ts$/ }, ({ path }) => {
                if (!path.startsWith(join(repo, 'src') + '/')) return
                return {
                  loader: 'ts',
                  contents: git('show', release + ':' + path.slice(repo.length + 1)),
                }
              })
          },
        },
      ],
    })
    return require(outfile).WorkspaceStateService
  }
  const body = (id) => ({
    conversations: { [id]: { id, createdAt: 1, messages: [{ id: 'm', rawText: id + ' body' }] } },
    conversationOrder: [id],
    activeConversationId: id,
  })
  const load = async (Service) => {
    const s = new Service()
    await s.loadState()
    return s
  }
  // Only the fixture moves the entire profile. Wait for the optional document
  // copy here, without ever delaying application startup or workspace switches.
  async function flushFixture(s) {
    await s.flush()
    const deadline = Date.now() + 10000
    while (s.recoveryDiagnostics?.documentWriting) {
      assert.ok(Date.now() < deadline, 'diagnostic copy did not settle')
      await delay(10)
    }
  }
  async function verify(s, id) {
    const snapshot = await s.getSnapshot(project, owner)
    assert.equal(snapshot.sections[section].conversations[id].messages[0].rawText, id + ' body')
    await flushFixture(s)
  }
  await mkdir(project, { recursive: true })
  await mkdir(profile)
  const Previous = await service(tag),
    Current = await service()
  const old = await load(Previous)
  await old.setSection(project, section, body('project'), owner)
  await flushFixture(old)
  const dir = join(
    state,
    (await readdir(state)).find((x) => x.endsWith('.conversations')),
  )
  await chmod(dir, 0o555)
  await chmod(state, 0o555)
  try {
    await old.setSection(
      project,
      section,
      { ...body('legacy'), conversationOrder: ['project', 'legacy'] },
      owner,
    )
    await flushFixture(old)
  } finally {
    await chmod(state, 0o755)
    await chmod(dir, 0o755)
  }
  const file = join(profile, 'workspace-state.json')
  const before = JSON.parse(await readFile(file, 'utf8'))
  const [id] = Object.keys(before.workspaces)
  assert.ok(id && before.localWorkspaces[id].projectId)
  const live = await load(Current)
  await verify(live, 'legacy')
  await verify(live, 'project')
  const copies = join(profile, 'workspace-recovery')
  const backup = join(
    copies,
    (await readdir(copies)).find((name) => name.startsWith(id + '-')),
  )
  const { snapshot, entry } = JSON.parse(await readFile(join(backup, 'snapshot.json'), 'utf8'))
  assert.deepEqual(snapshot, before.workspaces[id])
  await live.setSection(
    project,
    section,
    { ...body('new'), conversationOrder: ['project', 'legacy', 'new'] },
    owner,
  )
  await live.setSection(project, 'layout', { token: 'durable' }, owner)
  await flushFixture(live)
  await verify(await load(Current), 'new')
  // Replay the backup with the old reader. Park all upgraded files intact.
  await rename(profile, join(root, 'new-profile'))
  await rename(state, join(root, 'new-state'))
  try {
    await mkdir(profile)
    await writeFile(
      file,
      JSON.stringify({
        ...before,
        workspaces: { [id]: snapshot },
        localWorkspaces: { [id]: entry },
      }),
    )
    await cp(
      join(root, 'new-profile', 'workspace-recovery', basename(backup), 'conversations'),
      join(profile, 'workspace-conversations', id),
      { recursive: true },
    )
    await verify(await load(Previous), 'legacy')
  } finally {
    await rename(profile, join(root, 'rollback-profile'))
    await rename(state, join(root, 'rollback-state')).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rename(join(root, 'new-state'), state)
    await rename(join(root, 'new-profile'), profile)
  }
  await verify(await load(Current), 'new')
  console.log(
    'PASS',
    tag,
    git('rev-parse', '--short', tag + '^{commit}').trim(),
    'legacy and current conversation bodies independently readable',
  )
  // Kill only the isolated child between the actual temporary file write
  // and its atomic rename. A normal exception would run cleanup handlers.
  const worker = join(root, 'crash.cjs')
  await writeFile(
    worker,
    `
    const fs=require('node:fs/promises')
    const move=fs.rename
    fs.rename=async (from,to)=>{
      if(to.startsWith(process.argv[2]+'/') && to.endsWith('.json') && from.endsWith('.tmp')){
        require('node:fs').writeFileSync('interrupted',from)
        process.kill(process.pid,'SIGKILL')
      }
      return move(from,to)
    }
    const s=new (require('./current.cjs').WorkspaceStateService)()
    s.loadState().then(()=>s.setSection(process.argv[3],'layout',{token:'incomplete'},process.argv[4])).then(()=>s.flush())
  `,
  )
  const child = spawnSync(process.execPath, [worker, state, project, owner], {
    cwd: root,
    timeout: 30000,
    encoding: 'utf8',
  })
  assert.equal(child.signal, 'SIGKILL', child.stderr)
  const pending = await readFile(join(root, 'interrupted'), 'utf8')
  assert.ok((await readFile(pending, 'utf8')).includes('incomplete'))
  const restored = await load(Current)
  assert.equal((await restored.getSnapshot(project, owner)).sections.layout.token, 'durable')
  await verify(restored, 'new')
  console.log('PASS abrupt exit before project rename keeps acknowledged state and message bodies')
}
