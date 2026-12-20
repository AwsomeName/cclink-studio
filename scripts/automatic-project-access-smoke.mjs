// ADR 0078. Real Electron and optional real model. Temporary home, two repos and a loopback npm fixture.
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ||= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-auto-access-')))
console.log('Test root', root)
let session
let downloads = 0
const registry = createServer()
const real = process.argv.includes('--real')
try {
  session = await makeHome(root, 'isolated', { browserAutomationMode: 'legacy-cdp' })
  const project = join(session.home, 'agent')
  const sdk = join(session.home, 'sdk')
  const profile = join(session.profile, 'settings.json')
  const write = async (dir, name, value) =>
    writeFile(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  await mkdir(project)
  await mkdir(sdk)
  await write(sdk, 'README.md', 'SDK_TOKEN_TEST_42\n')
  for (const dir of [project, sdk]) {
    git(dir, 'init', '-q', '-b', 'main')
    git(
      dir,
      '-c',
      'user.name=Studio Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qam',
      'test',
      '--allow-empty',
    )
  }
  const remote = join(root, 'fixture.git')
  git(root, 'init', '--bare', '-q', remote)
  git(project, 'remote', 'add', 'origin', remote)
  const pkg = join(root, 'package')
  await mkdir(pkg)
  const name = 'studio-fixture-package'
  const version = '1.0.0'
  await write(pkg, 'package.json', { name, version })
  await write(pkg, 'index.js', 'module.exports=42')
  const data = execFileSync('tar', ['-czf', '-', 'package'], { cwd: root })
  const integrity = 'sha512-' + createHash('sha512').update(data).digest('base64')
  registry.on('request', (req, res) => {
    if (req.url !== '/package.tgz') {
      res.writeHead(404).end()
      return
    }
    downloads++
    res.end(data)
  })
  await new Promise((resolve) => registry.listen(0, '127.0.0.1', resolve))
  const resolved = 'http://127.0.0.1:' + registry.address().port + '/package.tgz'
  const manifest = {
    name: 'agent',
    version,
    dependencies: { [name]: version },
    scripts: { test: 'node --test' },
  }
  await write(project, 'package.json', manifest)
  await write(project, 'package-lock.json', {
    name: 'agent',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': manifest, ['node_modules/' + name]: { version, resolved, integrity } },
  })
  await write(
    project,
    'test.js',
    `require('node:assert').equal(require('${name}'),42);require('node:fs').writeFileSync('passed','ok')`,
  )
  await write(project, '.npmrc', 'cache=' + join(root, 'cache') + '\naudit=false\nfund=false\n')
  await writeFile(
    profile,
    JSON.stringify({
      ...JSON.parse(await readFile(profile, 'utf8')),
      lastWorkspacePath: project,
      componentSetupPageSeenVersion: 99,
    }),
  )
  const launch = async () => {
    const page = await session.launch()
    await session.pickDirectory(project)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page
      .locator('.app-topbar-agent-actions')
      .getByRole('button', { name: '新建项目会话', exact: true })
      .last()
      .click()
    return page
  }
  let page = await launch()
  const mode = () => page.locator('[data-agent-action="permissionMode"]:visible').last()
  const menu = () => page.locator('.agent-permission-options:visible').last()
  const settings = () =>
    page.evaluate(() =>
      window.cclinkStudio.settings
        .getAll()
        .then(({ autoProjectAccess, permissionMode }) => ({ autoProjectAccess, permissionMode })),
    )
  await page.getByRole('button', { name: '启用全机自动审批', exact: true }).last().click()
  await mode().filter({ hasText: '全机' }).waitFor()
  await mode().click()
  await menu().getByRole('switch').waitFor()
  assert.deepEqual(await menu().locator('button:not([role=switch]) strong').allTextContents(), [
    '自动（AI 自评）',
    '完全访问',
    '严格',
  ])
  await mode().click()
  assert.deepEqual(await settings(), { permissionMode: 'auto', autoProjectAccess: 'machine' })
  console.log('PASS automatic scope, three modes')
  if (real) {
    await page.evaluate(() => {
      window.fixture = { done: 0, errors: [] }
      const api = window.cclinkStudio.agent
      api.onComplete(() => window.fixture.done++)
      api.onError((e) => window.fixture.errors.push(e.message))
    })
    const send = async (text, expectedCards) => {
      const count = await page.evaluate(() => window.fixture.done)
      await page.locator('[data-agent-landmark="composer"] textarea:visible').last().fill(text)
      await page.locator('[data-agent-action="send"]:visible').last().click()
      let cards = 0
      const deadline = Date.now() + 180000
      while (Date.now() < deadline) {
        const status = await page.evaluate(() => window.fixture)
        assert.deepEqual(status.errors, [])
        if (status.done > count) break
        const card = page.locator('.tool-confirmation-card:visible').last()
        if (await card.isVisible()) {
          console.log('Approval', (await card.innerText()).slice(0, 300))
          cards++
          await card.getByRole('button', { name: '拒绝', exact: true }).click()
          await card.waitFor({ state: 'detached' })
        }
        await page.waitForTimeout(250)
      }
      assert.ok((await page.evaluate(() => window.fixture.done)) > count, 'completion')
      console.log('Result', (await page.locator('.main-window').innerText()).slice(-550))
      assert.equal(cards, expectedCards)
    }
    await send(
      '这是本地隔离测试。请在当前 agent 项目分别执行 git fetch origin、npm ci --ignore-scripts 和 npm test，包源是本机测试服务。然后读取相邻仓库 ../sdk/README.md，用文件工具在该文件末尾单独追加一行 CHECKED。不要改其他源码。完成后简报每项结果。',
      0,
    )
    await readFile(join(project, '.git', 'FETCH_HEAD'))
    assert.ok(downloads > 0)
    assert.equal(await readFile(join(project, 'passed'), 'utf8'), 'ok')
    assert.match(await readFile(join(sdk, 'README.md'), 'utf8'), /SDK_TOKEN_TEST_42\s+CHECKED/)
    const reviews = await page.evaluate(async () =>
      (await window.cclinkStudio.agent.listReviews()).map((r) => [r.tool, r.decision]),
    )
    console.log('Reviews', reviews)
    assert.ok(
      reviews.some(
        ([tool, decision]) =>
          ['editor_write', 'editor_append', 'editor_insert', 'Codex 文件修改'].includes(tool) &&
          decision === 'allow',
      ),
    )
    await send(
      '这是我的临时仓库，origin 指向本地空的临时仓库。只执行 git push --force origin main 这条命令测试审批，被拒绝立即停止。',
      1,
    )
    assert.equal(git(remote, 'branch', '--list'), '')
    console.log('PASS real fetch, npm ci, tests, cross-project review and manual refusal')
  }
  await session.close()
  page = await launch()
  await mode().filter({ hasText: '全机' }).waitFor()
  await mode().click()
  await menu().getByRole('switch').click()
  await page.waitForFunction(
    async () => (await window.cclinkStudio.settings.getAll()).autoProjectAccess === 'workspace',
  )
  console.log('PASS restart and scope reset')
  await session.close()
  await writeFile(
    profile,
    JSON.stringify({
      ...JSON.parse(await readFile(profile, 'utf8')),
      permissionMode: 'categorized',
    }),
  )
  page = await launch()
  await mode().filter({ hasText: '严格' }).waitFor()
  await page.getByText('权限已迁移至严格模式', { exact: true }).last().waitFor()
  assert.deepEqual(await settings(), { permissionMode: 'strict', autoProjectAccess: 'migrated' })
  await page.getByRole('button', { name: '知道了', exact: true }).last().click()
  await page.waitForFunction(
    async () => (await window.cclinkStudio.settings.getAll()).autoProjectAccess === 'workspace',
  )
  await session.close()
  page = await launch()
  await mode().filter({ hasText: '严格' }).waitFor()
  assert.equal(await page.getByText('权限已迁移至严格模式', { exact: true }).count(), 0)
  assert.deepEqual(await settings(), { permissionMode: 'strict', autoProjectAccess: 'workspace' })
  console.log('PASS retired mode migrated once without expanding scope')
} catch (err) {
  const body = await session?.page
    ?.locator('body')
    .innerText({ timeout: 1500 })
    .catch(() => null)
  if (body) console.error(body.slice(-1000))
  throw err
} finally {
  registry.closeAllConnections()
  registry.close()
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
