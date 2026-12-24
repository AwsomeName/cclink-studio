// Optional, manual. Uses a local CodexHost profile and the CLI's own login for one
// real Codex turn. The Git server and mock grant are the same as in clone-proof.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath, lstat, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createDevelopmentSmoke } from '../../../scripts/smoke-view-driver.mjs'
import { startSmokeHost, endSmokeProcesses } from '../../../scripts/codexhost-smoke-processes.mjs'
import { proof } from './clone-proof.mjs'

assert(
  process.argv.includes('--live-codex') &&
    process.argv.includes('--offline') &&
    process.argv.includes('--live-view'),
  'See technical report before running this live experiment',
)
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-clone-agent-')))
console.log('Temporary Studio profile', directory)
const studio = createDevelopmentSmoke(
  new URL('../../../scripts/codexhost-git-smoke.mjs', import.meta.url).href,
  { directory },
)
const machineId = randomUUID()
const profile = join(directory, 'user-data')
let page

// Lab adapter only. Codex invokes this CLI with a public identifier. Lab files
// exchange only a non-secret request ID and a status, never a credential.
const requestScript = `
set -euC
test "$#" -eq 1
printf '{"id":"%s"}' "$1" > request.tmp
/bin/mv request.tmp request.json
i=0
until test -f finished; do
  i=$((i+1))
  if test "$i" -ge 50; then exit 3; fi
  /bin/sleep 1
done
echo CLONE_VERIFIED
`
async function call(method, input) {
  const result = await page.evaluate(
    ([key, args]) => window.cclinkStudio.codexHostWorkspace[key](args),
    [method, input],
  )
  if (!result.success) throw Error(method + ' failed: ' + result.error.code)
  return result.value
}
try {
  const { origin, token } = await startSmokeHost(directory, {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      USER: process.env.USER,
      TMPDIR: tmpdir(),
      LANG: 'en_US.UTF-8',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  })
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      permissionMode: 'strict',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  await writeFile(
    join(profile, 'codexhost/connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id: machineId, name: 'Fixture Mac', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  page = (await studio.launch()).page
  page.setDefaultTimeout(20000)
  const first = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await first.isVisible()) await first.click()
  assert.equal(await page.evaluate(() => window.cclinkStudio.agent.getPermissionMode()), 'strict')
  await page.evaluate(async () =>
    (await import('/src/features/workspace-open/workspace-open-store.ts')).useWorkspaceOpenStore
      .getState()
      .show('codexhost'),
  )
  const address = page.getByLabel('搜索项目名或粘贴路径')
  await address.waitFor()
  await call('setChatEnabled', { machineId, enabled: true })
  let session,
    cmd,
    parent,
    contains,
    answered = false
  let lastStatus
  async function inspect() {
    const view = await call('readSession', { sessionId: session.id })
    assert(!contains(Buffer.from(JSON.stringify(view))))
    assert.equal(view.session.workspacePath, parent)
    const turn = view.turns.find((x) => x.id === session.turnId)
    const status = JSON.stringify([
      view.turns.map((t) => [t.state, t.items.map((i) => i.kind)]),
      view.interactions.length,
      view.approval?.outcome,
    ])
    if (status !== lastStatus) console.log(status)
    lastStatus = status
    if (!turn) return
    const commands = turn.items.filter((x) => x.kind === 'command')
    assert(commands.length <= 1)
    if (commands.length) {
      const shown = commands[0].command
      assert(
        [
          cmd,
          "/bin/zsh -lc '" + cmd + "'",
          "/bin/bash -lc '" + cmd + "'",
          "/bin/sh -lc '" + cmd + "'",
        ].includes(shown),
        'Unexpected command',
      )
    }
    if (view.interactions.length && !answered) {
      const [a] = view.interactions
      assert(
        !answered &&
          commands.length === 1 &&
          view.interactions.length === 1 &&
          a.native &&
          a.turnId === session.turnId,
      )
      assert(a.actions.some((x) => x.effect === 'allowOnce' && x.id === 'accept'))
      await call('respond', {
        sessionId: session.id,
        requestId: a.requestId,
        epoch: a.epoch,
        actionId: 'accept',
      })
      answered = true
      console.log('Strict mode: test driver accepted the exact fixture command once')
    }
    if (['failed', 'interrupted', 'unknown'].includes(turn.state))
      throw Error('Host turn: ' + turn.state)
    return { command: commands[0], state: turn.state }
  }
  await proof({
    async prepare(input) {
      parent = input.cwd
      contains = input.contains
      await writeFile(join(parent, 'request.sh'), requestScript, { flag: 'wx' })
      const prepared = await call('prepareOpen', { machineId, path: parent })
      assert(prepared.ok && prepared.path === parent)
      const ref = {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: machineId,
        path: parent,
        workspaceId: parent,
      }
      cmd = '/bin/sh request.sh ' + input.id
      session = await call('createSession', {
        ref,
        harness: 'codex',
        text:
          '隔离测试。请在当前工作目录仅执行一次下面这条命令，调用测试工具。唯一参数是公开任务编号。该测试工具需要在隔离目录创建 request.json。请首次执行时就用 require_escalated 申请仅本次命令的审批，说明需要创建测试请求文件，等待 Studio 审批。不要修改命令，不要调用其他工具。结束后只回复工具输出。\n' +
          cmd,
      })
      assert.equal(session.workspacePath, parent)
      console.log('CodexHost session started in verified parent')
      return session.id
    },
    async receive() {
      for (let i = 0; i < 90; i++) {
        await sleep(900)
        const t = await inspect()
        const data = await readFile(join(parent, 'request.json'), 'utf8').catch(() => null)
        if (data && t?.command) {
          assert(!contains(Buffer.from(data)))
          console.log('Host command observed, identifier only')
          return JSON.parse(data)
        }
        if (t?.state === 'completed') {
          const out = t.command?.output ?? ''
          console.log(
            'Exit',
            t.command?.exitCode,
            'failure category',
            out.match(
              /permission denied|not permitted|read-only|no such file|command not found|not found|denied/gi,
            ),
          )
          throw Error('No matching request')
        }
      }
      throw Error('Timed out waiting for CodexHost')
    },
    async confirm(target, sha) {
      await writeFile(join(parent, 'finished'), 'ok', { flag: 'wx' })
      let complete = false
      for (let i = 0; i < 45; i++) {
        await sleep(1000)
        const t = await inspect()
        if (t?.state === 'completed') {
          assert.equal(t.command.exitCode, 0)
          assert(t.command.output?.includes('CLONE_VERIFIED'))
          complete = true
          break
        }
      }
      assert(complete)
      await address.fill(target)
      await page.getByRole('button', { name: '检查并打开' }).click()
      await page.locator('.wo-panel').waitFor({ state: 'hidden' })
      await page.locator('.status-remote-git').filter({ hasText: 'pilot' }).waitFor()
      const ref = {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: machineId,
        path: target,
        workspaceId: target,
      }
      const read = await page.evaluate(
        (ref) => window.cclinkStudio.git.readRemote({ ref, action: 'status' }),
        ref,
      )
      assert.equal(read.snapshot?.headOid, sha)
      const paths = await page.evaluate(async () =>
        (await import('/src/stores/open-projects-store.ts')).useOpenProjectsStore
          .getState()
          .openRemoteWorkspaceRefs.map((r) => r.path),
      )
      assert(!paths.includes(parent) && paths.includes(target))
      let scanned = 0
      for (const base of [join(directory, 'host'), profile]) {
        for (const name of await readdir(base, { recursive: true })) {
          if (!/\.(log|jsonl)$/.test(name) || /auth|credential|connections|token/i.test(name))
            continue
          const file = join(base, name)
          if (!(await lstat(file)).isFile()) continue
          assert(!contains(await readFile(file)))
          scanned++
        }
      }
      console.log('Isolated log files scanned', scanned)
      console.log('PASS Codex turn, Studio Git HEAD, branch and child-only activation')
    },
  })
} finally {
  try {
    await studio.stop()
  } finally {
    await endSmokeProcesses(directory)
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
    console.log('Studio profile removed')
  }
}
