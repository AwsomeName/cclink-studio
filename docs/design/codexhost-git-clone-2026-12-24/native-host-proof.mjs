// Isolated compatibility test for the original Web client API. Never use a real credential.
// Fixed loopback source, fixed temporary directory, no caller-provided command or URL.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'

import { mkdir, mkdtemp, writeFile, readFile, realpath, lstat, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { openPicker, verifyChild } from './studio-clone-check.mjs'
import native from '../../../scripts/smoke-codexhost-clone-fixture.cjs'
import { fixture, git } from './clone-proof.mjs'
import { startSmokeHost, endSmokeProcesses } from '../../../scripts/codexhost-smoke-processes.mjs'

assert.equal(process.platform, 'darwin')
assert(process.argv.includes('--local-host-test'))
const root = await realpath(await mkdtemp('/private/tmp/host-native-'))
console.log('Test directory', root)
const cwd = join(root, 'parent')
let f
try {
  await mkdir(cwd)
  f = await fixture(root)
  const { origin, token } = await startSmokeHost(root, {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      USER: process.env.USER,
      HOME: process.env.HOME,
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      ZDOTDIR: root,
      HISTFILE: '/dev/null',
    },
  })
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  const web = native.client(origin, token)
  const { sessionId } = await web('session/create', {
    request: { cwd, initialModel: { harnessId: 'codex' } },
  })
  assert(sessionId.startsWith('draft-'))
  if (process.argv.includes('--live-codex')) {
    const { checkAttachments } = await import('./native-attachment-check.mjs')
    await checkAttachments(root, cwd, origin, token, sessionId)
  }
  const contains = []
  async function test(mode) {
    const marker = randomBytes(32).toString('hex')
    const basic = Buffer.from('fixture:' + marker).toString('base64')
    contains.push(marker, basic)
    const src = 'https://127.0.0.1:' + f.port + '/fixture.git'
    const dest = join(cwd, mode)
    Object.assign(f.stats, {
      expected: mode === 'invalid' ? 'never' : 'Basic ' + basic,
      accepted: 0,
      denied: 0,
      bytes: 0,
      mode,
    })
    if (mode === 'occupied') await mkdir(dest)
    const { code, sent, screen } = await native.run({
      root,
      origin,
      token,
      sessionId,
      src,
      mode,
      marker,
      challenged: () => f.stats.denied === 1,
    })
    console.log(
      mode,
      'exit',
      code,
      'prompt answered',
      sent,
      '401',
      f.stats.denied,
      'accepted',
      f.stats.accepted,
      'bytes',
      f.stats.bytes,
      'echo',
      contains.some((s) => screen.includes(s)),
    )
    assert(!contains.some((s) => screen.includes(s)))
    if (mode === 'occupied') {
      assert(code === 73 && !sent && !f.stats.denied && !f.stats.accepted)
      assert.deepEqual(await readdir(dest), [])
    } else if (mode === 'invalid') {
      assert(code === 128 && sent && f.stats.denied >= 2 && !f.stats.accepted)
      console.log('Directory left after failed Git operation', await readdir(dest))
    } else {
      assert(code === 0 && sent && f.stats.accepted > 0 && f.stats.bytes >= f.payload.length)
      assert.equal(git(dest, 'rev-parse', 'HEAD'), f.sha)
      assert.equal(git(dest, 'remote', 'get-url', 'origin'), src)
      assert.equal(git(dest, 'branch', '--show-current'), 'pilot')
      assert.equal(git(dest, 'status', '--porcelain'), '')
      git(dest, 'fsck', '--full', '--no-progress')
      assert((await readFile(join(dest, 'sample.bin'))).equals(f.payload))
      console.log('Verified HEAD, origin, branch, fsck, payload', f.sha)
    }
  }
  for (const mode of ['ok', 'invalid', 'occupied']) await test(mode)
  assert.equal((await web('terminal/list', { sessionId })).length, 0)
  if (process.argv.includes('--live-view')) {
    assert(process.argv.includes('--offline'))
    const { createDevelopmentSmoke } = await import('../../../scripts/smoke-view-driver.mjs')
    const picker = process.argv.includes('--picker')
    const studio = createDevelopmentSmoke(
      new URL('../../../scripts/codexhost-git-smoke.mjs', import.meta.url).href,
      { directory: root, ...(picker ? { scenario: 'codexhost-clone' } : {}) },
    )
    try {
      const machineId = randomUUID()
      const marker = randomBytes(32).toString('hex')
      if (picker) {
        const basic = Buffer.from('fixture:' + marker).toString('base64')
        contains.push(marker, basic)
        Object.assign(f.stats, {
          expected: 'Basic ' + basic,
          accepted: 0,
          denied: 0,
          bytes: 0,
          mode: 'picker',
        })
        f.stats.challenge = () => writeFile(join(root, 'challenge'), 'received')
        await writeFile(
          join(root, 'clone-test.json'),
          JSON.stringify({
            machineId,
            origin,
            head: f.sha,
            hash: createHash('sha256').update(marker).digest('hex'),
            src: 'https://127.0.0.1:' + f.port + '/fixture.git',
          }),
        )
      }
      const page = await openPicker(studio, join(root, 'user-data'), machineId, origin, token)
      if (picker) {
        await page.getByLabel('搜索项目名或粘贴路径').fill(cwd)
        await page.getByRole('button', { name: '从 Git 克隆', exact: true }).click()
        await page
          .getByLabel('仓库地址', { exact: true })
          .fill('https://github.com/fixture/picker.git')
        const submit = page.getByRole('button', { name: '克隆并打开', exact: true })
        await submit.click()
        const password = page.getByLabel('GitHub Token', { exact: true })
        await password.fill('temporary-demonstration')
        await password.press('Escape')
        await password.waitFor({ state: 'hidden' })
        await submit.click()
        assert.equal(await password.inputValue(), '')
        await password.fill(marker)
        await page.getByRole('button', { name: '继续', exact: true }).click()
      }
      await verifyChild(page, machineId, cwd, join(cwd, picker ? 'picker' : 'ok'), f.sha, picker)
      if (picker) {
        assert(f.stats.denied === 1 && f.stats.accepted > 0)
        assert((await readFile(join(cwd, 'picker', 'sample.bin'))).equals(f.payload))
        console.log('PASS picker, Esc, fresh token, native terminal and verified payload')
      }
      console.log('Studio opened only child and verified HEAD and branch')
    } finally {
      await studio.stop()
    }
  }
  let scanned = 0
  for (const base of [cwd, join(root, 'host')]) {
    for (const name of await readdir(base, { recursive: true })) {
      if (base !== cwd && !/\.(log|jsonl)$/.test(name)) continue
      const file = join(base, name)
      if (!(await lstat(file)).isFile()) continue
      const data = await readFile(file)
      assert(!contains.some((s) => data.includes(s)))
      scanned++
    }
  }
  console.log('Checked project files and isolated logs', scanned)
} finally {
  f?.close()
  await endSmokeProcesses(root)
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
  await assert.rejects(lstat(root), { code: 'ENOENT' })
  console.log('Test directory removed')
}
