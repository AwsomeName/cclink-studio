// Run against an electron-vite build using DIARY_BUILD. All HTTPS traffic stays on loopback.
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const exec = promisify(execFile)
const shots = resolve(process.env.GIT_SYNC_SHOTS || 'docs/testing/git-one-click-sync')
const root = await makeRoot('.cclink-one-click-')
const bare = join(root, 'notes.git')
const repo = join(root, 'desktop', 'handbook')
const peer = join(root, 'other')
const git = async (cwd, ...args) => (await exec('git', args, { cwd })).stdout.trim()
const head = (dir, ref = 'HEAD') => git(dir, 'rev-parse', ref)
const commit = async (dir, file, body) => {
  await writeFile(join(dir, file), body)
  await git(dir, 'add', '--', file)
  await git(dir, 'commit', '-m', file)
}
let session,
  server,
  requests = 0,
  rejectPush = false
try {
  session = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp' })
  await mkdir(shots, { recursive: true })
  await git(root, 'init', '--bare', '-b', 'main', bare)
  await git(bare, 'config', 'http.receivepack', 'true')
  await git(root, 'clone', bare, repo)
  for (const [k, v] of [
    ['user.name', 'Smoke'],
    ['user.email', 'test@example.invalid'],
  ])
    await git(repo, 'config', k, v)
  await commit(repo, '.gitignore', '.cclink-studio/*\n!.cclink-studio/workspace-settings.json\n')
  await mkdir(join(repo, '.cclink-studio'), { recursive: true })
  await commit(
    repo,
    '.cclink-studio/workspace-settings.json',
    JSON.stringify({ version: 1, name: 'handbook', type: 'general' }),
  )
  await commit(repo, '章节.md', '原稿\n'.repeat(600))
  await commit(repo, '说明.md', '原文\n')
  await git(repo, 'push', '-u', 'origin', 'main')
  await git(root, 'clone', bare, peer)
  await git(peer, 'config', 'user.name', 'Other')
  await git(peer, 'config', 'user.email', 'other@example.invalid')

  const key = join(root, 'tls.key'),
    cert = join(root, 'tls.crt'),
    config = join(root, 'openssl.cnf')
  await writeFile(
    config,
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n',
  )
  await exec('openssl', [
    'req',
    '-new',
    '-x509',
    '-nodes',
    '-newkey',
    'rsa:2048',
    '-days',
    '1',
    '-config',
    config,
    '-keyout',
    key,
    '-out',
    cert,
  ])
  server = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    async (req, res) => {
      try {
        requests++
        const url = new URL(req.url, 'https://127.0.0.1')
        if (!url.pathname.startsWith('/notes.git/')) {
          res.writeHead(404).end()
          return
        }
        if (rejectPush && req.url.includes('git-receive-pack')) {
          res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' }).end()
          return
        }
        await delay(180)
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const body = Buffer.concat(chunks)
        const child = execFile(
          'git',
          ['http-backend'],
          {
            encoding: 'buffer',
            env: {
              ...process.env,
              GIT_PROJECT_ROOT: root,
              GIT_HTTP_EXPORT_ALL: '1',
              PATH_INFO: url.pathname,
              QUERY_STRING: url.search.slice(1),
              REQUEST_METHOD: req.method,
              CONTENT_TYPE: req.headers['content-type'] || '',
              CONTENT_LENGTH: String(body.length),
            },
          },
          (err, data) => {
            if (err) {
              res.writeHead(500).end()
              return
            }
            const split = data.indexOf('\r\n\r\n')
            const headers = Object.fromEntries(
              data
                .subarray(0, split)
                .toString()
                .split('\r\n')
                .map((line) => {
                  const i = line.indexOf(':')
                  return [line.slice(0, i), line.slice(i + 1).trim()]
                }),
            )
            const status = Number.parseInt(headers.Status || '200', 10)
            delete headers.Status
            res.writeHead(status, headers).end(data.subarray(split + 4))
          },
        )
        child.stdin.end(body)
      } catch {
        res.writeHead(500).end()
      }
    },
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'https://127.0.0.1:' + server.address().port + '/notes.git'
  await git(repo, 'config', 'http.sslCAInfo', cert)
  await git(repo, 'remote', 'set-url', 'origin', url)

  const page = await session.launch()
  const welcome = page.getByRole('button', { name: '关闭首次使用' })
  if (await welcome.isVisible()) await welcome.click()
  await session.pickDirectory(repo)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page
    .locator('.wo-panel')
    .getByRole('button', { name: /打开文件夹/ })
    .first()
    .click()
  const pop = page.getByRole('dialog', { name: 'Git 状态' })
  const button = (name) => pop.getByRole('button', { name })
  const open = async () => {
    if (!(await pop.isVisible())) await page.locator('.git-status-trigger').click()
    await button('刷新本机').click()
    await page.waitForFunction(() => !document.querySelector('.git-status-refresh')?.disabled)
  }
  const snapshot = () => page.evaluate((p) => window.cclinkStudio.git.getSnapshot(p), repo)
  const waitSync = async (success = true) => {
    await page.waitForFunction(() => !document.querySelector('.git-sync-stages'), null, {
      timeout: 45000,
    })
    if (success) {
      assert.match(await pop.innerText(), /同步完成/)
      const s = await snapshot()
      assert.deepEqual([s.ahead, s.behind, s.changeCount], [0, 0, 0])
      assert.equal(await head(repo), await head(bare, 'main'))
    }
  }
  const shot = (name) => page.screenshot({ path: join(shots, name + '.png') })
  const tools = page.getByRole('group', { name: '项目首页工具栏' })
  const panel = page.getByRole('dialog', { name: 'Git 同步' })
  const refresh = tools.getByRole('button', { name: '刷新项目' })
  const sync = tools.getByRole('button', { name: 'Git 同步' })
  await refresh.click()
  await tools.getByText('未检查远端').waitFor()
  assert.equal(requests, 0)
  const beforePull = await head(repo)
  await commit(peer, 'STUDIO_HOME.md', '# 来自另一台电脑\n\n已更新项目首页。')
  await git(peer, 'push')
  await sync.click()
  await panel
    .getByText(/STUDIO_HOME.md/)
    .first()
    .waitFor()
  assert.equal(await head(repo), beforePull)
  await shot('home-review')
  await panel.getByRole('button', { name: '拉取 1 个更新' }).click()
  await page.locator('.studio-home').getByText('来自另一台电脑').waitFor()
  assert.equal(await head(repo), await head(peer))
  await writeFile(join(repo, '新草稿.md'), '仅本地')
  const afterPull = requests
  await refresh.click()
  await tools.getByText(/1 个改动/).waitFor()
  assert.equal(requests, afterPull)
  await sync.click()
  await panel.getByRole('button', { name: /提交并同步/ }).click()
  await page.locator('.git-commit-message-input').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await head(repo), await head(peer))
  await rm(join(repo, '新草稿.md'))
  console.log('PASS home toolbar: offline refresh, review, pull, reread and cancel commit')
  const beforeLocal = requests
  await open()
  assert.equal(requests, beforeLocal)
  await commit(peer, '远端.md', '快进\n')
  await git(peer, 'push')
  const original = await head(repo)
  await button('检查远端').click()
  await page.locator('.git-sync-split').filter({ hasText: '↓1' }).waitFor()
  assert.equal(await head(repo), original)
  assert.match(await pop.innerText(), /上次检查/)
  const n = requests
  await open()
  assert.equal(requests, n)
  await button(/一键同步/).click()
  await pop.getByLabel('同步进度').waitFor()
  await shot('progress')
  await waitSync()
  assert.equal(await head(repo), await head(peer))
  console.log('PASS local refresh, fetch-only with timestamp, fast-forward and progress')

  await commit(repo, '本地.md', 'local')
  await commit(peer, '远端.md', '另一条提交\n')
  await git(peer, 'push')
  const localParent = await head(repo),
    remoteParent = await head(peer)
  await button('检查远端').click()
  const split = page.locator('.git-sync-split')
  await split.filter({ hasText: '↑1 ↓1' }).waitFor()
  await shot('diverged')
  await split.click()
  await waitSync()
  assert.equal(await head(repo, 'HEAD^1'), localParent)
  assert.equal(await head(repo, 'HEAD^2'), remoteParent)
  console.log('PASS split button, real two-parent merge and non-force push')

  await git(peer, 'pull', '--ff-only')
  await commit(peer, '新增附录.md', '等待拉取的附录')
  await git(peer, 'push')
  const beforeDraft = await head(repo)
  await rm(join(repo, '章节.md'))
  await open()
  await button(/变更/).click()
  await page.getByRole('button', { name: /章节.md/ }).click()
  await page.locator('.git-diff-content').waitFor()
  const oldDiff = await page.locator('.git-diff-content').innerText()
  await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur())
  await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus())
  await page.waitForFunction(() => document.hasFocus())
  await page.getByRole('button', { name: '刷新 Git 状态' }).click()
  await page.waitForFunction(
    () => !document.querySelector('[aria-label="刷新 Git 状态"]')?.disabled,
  )
  assert.equal(await page.locator('.git-diff-content').innerText(), oldDiff)
  await page.getByRole('button', { name: '关闭 Git 窗口' }).click()
  await open()
  await button('提交并同步…').click()
  const confirm = page.getByRole('button', { name: '确认提交并同步' })
  assert(await confirm.isDisabled())
  assert.equal(await head(repo), beforeDraft)
  await page.getByLabel('我已核对这次大改动').check()
  await page.getByLabel('提交信息').fill('删除已归档章节')
  await shot('confirm')
  await confirm.click()
  await pop.getByLabel('同步进度').waitFor()
  await waitSync()
  assert.equal(await git(repo, 'log', '-1', '--format=%s', 'HEAD^1'), '删除已归档章节')
  assert.equal(await head(repo, 'HEAD^2'), await head(peer))
  console.log('PASS focus keeps Diff; large deletion gates confirmed commit and sync')

  await git(peer, 'pull', '--ff-only')
  await commit(peer, '推送前拉取.md', 'remote before denied push')
  await git(peer, 'push')
  await commit(repo, '离线稿.md', 'local before denied push')
  rejectPush = true
  await open()
  await button(/一键同步/).click()
  await pop.getByText(/本地提交与拉取已保留、推送失败/).waitFor()
  assert.equal(await head(repo, 'HEAD^2'), await head(peer))
  assert.notEqual(await head(repo), await head(bare, 'main'))
  const preserved = await head(repo)
  await shot('push-failed')
  rejectPush = false
  await button(/重试一键同步/).click()
  await waitSync()
  assert.equal(await head(repo), preserved)
  console.log('PASS HTTPS 401 at push retains the merge; retry sends the same HEAD')

  await git(peer, 'pull', '--ff-only')
  await commit(peer, '说明.md', 'remote conflict\n')
  await git(peer, 'push')
  await commit(repo, '说明.md', 'local conflict\n')
  const beforeConflict = await head(repo)
  await open()
  await button(/一键同步/).click()
  await pop
    .getByText(/合并冲突，已自动中止/)
    .waitFor()
    .catch(async (error) => {
      console.error(
        'Conflict fixture',
        await git(repo, 'status', '--porcelain'),
        await git(repo, 'rev-parse', '--verify', 'MERGE_HEAD').catch(() => 'no merge head'),
      )
      throw error
    })
  await pop.getByRole('listitem').filter({ hasText: '说明.md' }).waitFor()
  assert.equal(await git(repo, 'status', '--porcelain'), '')
  assert.equal(await head(repo), beforeConflict)
  assert.equal(await readFile(join(repo, '说明.md'), 'utf8'), 'local conflict\n')
  await assert.rejects(git(repo, 'rev-parse', '--verify', 'MERGE_HEAD'))
  await shot('conflict')
  console.log('PASS conflict paths, clean index and worktree, original HEAD')

  await git(repo, 'remote', 'set-url', 'origin', 'git@github.com:example/notes.git')
  await open()
  await pop.getByText('SSH 上游请在 Terminal 同步').waitFor()
  assert(await button('检查远端').isDisabled())
  assert(await button(/一键同步/).isDisabled())
  const beforeSSH = requests
  await page.locator('.git-sync-split').click()
  assert.equal(requests, beforeSSH)
  await shot('ssh')
  await button('同步设置与记录…').click()
  await page.getByRole('region', { name: 'Git 同步设置' }).waitFor()
  await page
    .getByLabel('最近同步记录')
    .getByText(/一键同步.*失败/)
    .first()
    .waitFor()
  await shot('history')
  console.log('PASS SSH guidance, project Git settings and persisted operation history')

  // A second launch opens a project with an existing project-sync record. Only seed the isolated fixture while Studio is closed.
  await git(repo, 'remote', 'set-url', 'origin', url)
  await page.evaluate(async (path) => {
    const api = window.cclinkStudio.git
    await api.setSyncPrefs(path, { ...(await api.getSyncPrefs(path)), syncSchedule: 'manual' })
  }, repo)
  const originalSnapshot = await snapshot()
  await session.close()
  const stateFile = join(repo, '.cclink-studio', 'state', 'unowned.json')
  const stored = JSON.parse(await readFile(stateFile, 'utf8'))
  stored.snapshot.sections['project-sync'] = {
    workspacePath: repo,
    remoteUrl: url,
    branch: 'main',
    head: originalSnapshot.headOid,
    target: originalSnapshot.headOid,
    checkedAt: originalSnapshot.refreshedAt,
    changes: '',
    localChanges: '',
    diverged: false,
  }
  stored.snapshot.updatedAt = Date.now()
  await writeFile(stateFile, JSON.stringify(stored))
  const reopened = await session.launch()
  await reopened.locator('.project-sync-status').waitFor()
  assert.equal(await reopened.locator('.git-sync-split').count(), 0)
  // The previous session ended on settings. Navigate to the project's home first.
  await selectCapability(reopened, '默认能力')
  await reopened.locator('.home-sync-button').click()
  await reopened
    .getByRole('dialog', { name: 'Git 同步' })
    .getByRole('button', { name: '立即同步' })
    .waitFor()
  const blocked = await reopened.evaluate(async (path) => {
    const api = window.cclinkStudio.git
    return api.sync({
      workspacePath: path,
      expectedRevision: (await api.getSnapshot(path)).revision,
    })
  }, repo)
  assert.equal(blocked.success, false)
  assert.match(blocked.message, /已开启的项目同步/)
  console.log('PASS configured project-sync retains its status bar and refuses manual sync')
} catch (error) {
  if (session?.page)
    console.error(
      (
        await session.page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-2500),
    )
  throw error
} finally {
  await session?.close()
  if (server?.listening) await new Promise((done) => server.close(done))
  await rm(root, { recursive: true, force: true })
}
