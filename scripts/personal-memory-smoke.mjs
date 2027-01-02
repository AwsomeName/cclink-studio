import { composerValue } from './lib/agent-composer.mjs'
import { makeHome } from './diary-acceptance-lib.mjs'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, realpath, stat, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-memory-check-')))
console.log('隔离目录', root)
let session
try {
  const bare = join(root, 'empty.git')
  const old = join(root, 'old.git')
  execFileSync('git', ['init', '--bare', '--initial-branch=main', old])
  const git = (repo, args, input) =>
    execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      input,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  execFileSync('git', ['init', '--bare', '--initial-branch=main', bare])
  // Exercise Git over the local filesystem only. Refuse any unrecognised transport.
  await writeFile(
    join(root, 'git'),
    `#!/bin/sh
case " $* " in
  *" fetch "*|*" push "*|*" ls-remote "*)
    test "$CCLINK_GIT_USERNAME" = tester && test -n "$CCLINK_GIT_TOKEN" || exit 2
    exec /usr/bin/git -c "url.$MEMORY_OLD.insteadOf=https://github.com/tester/my-space.git" -c protocol.allow=never -c protocol.file.allow=always -c "url.$MEMORY_BARE.insteadOf=https://github.com/tester/my-memory.git" "$@" ;;
  *) exec /usr/bin/git -c protocol.allow=never "$@" ;;
esac
`,
    { mode: 0o700 },
  )
  session = await makeHome(root, 'home', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
    launchTimeout: 60000,
  })
  const issues = []
  const start = async () => {
    const window = await session.launch({
      HOME: session.home,
      PATH: root + delimiter + process.env.PATH,
      MEMORY_BARE: bare,
      MEMORY_OLD: old,
      CFFIXED_USER_HOME: session.home,
      CODEX_HOME: join(root, 'codex'),
      CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    })
    window.on('pageerror', (error) => issues.push(error.message))
    window.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) issues.push(message.text())
    })
    return window
  }
  let page = await start()
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  const checkDialog = async (name) => {
    const dialog = page.getByRole('dialog', { name, exact: true })
    await dialog.waitFor()
    assert.equal(await page.locator('dialog.pm[open]').count(), 1)
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), '弹窗内容横向溢出')
  }
  const tab = async (name) => page.getByRole('tab', { name, exact: true }).click()
  const library = () => tab('记忆库')
  const cloud = async () => {
    await tab('云同步与知识库')
    await page.getByRole('tabpanel', { name: '1. Agent 知识库' }).waitFor()
    assert.equal(await page.locator('dialog.pm[open]').count(), 0)
  }
  const github = () => tab('2. GitHub 私有备份')
  const panel = () => page.getByRole('tabpanel', { name: '2. GitHub 私有备份' })
  const checkPanel = async (name = 'GitHub 私有备份') => {
    await panel().getByRole('heading', { name, exact: true }).waitFor()
    assert.equal(await page.locator('dialog.pm[open]').count(), 0)
    assert(await panel().evaluate((el) => el.scrollWidth <= el.clientWidth), '分页内容横向溢出')
  }
  const enter = async () => {
    await page.locator('.app-topbar-global-group .app-topbar-memory').waitFor()
    if (!(await page.locator('#studio-memory-page').count()))
      await page.locator('.app-topbar-global-group .app-topbar-memory').click()
    await page.locator('#studio-memory-page .pm-page').waitFor()
    await page.locator('.agent-side-shell').getByText('调整记忆', { exact: true }).waitFor()
  }
  await page.locator('.main-window').waitFor()
  await enter()
  const fixed = await page.evaluate(() => window.cclinkStudio.workspaceState.getFixedSpaces())
  assert.equal(fixed.memory.workspacePath, join(session.home, 'CCLink Studio', '记忆'))
  const composer = page.locator('.agent-side-shell .agent-input')
  await composer.fill('调整记忆专属草稿')
  // Symmetric toggle back to workbench and re-enter without initializing 我的空间
  await page.locator('.app-topbar-global-group .app-topbar-memory').click()
  await page.locator('#studio-memory-page').waitFor({ state: 'detached' })
  await enter()
  assert.equal(await composerValue(composer), '调整记忆专属草稿')
  await page.keyboard.press('Escape')
  await page.locator('#studio-memory-page').waitFor({ state: 'detached' })
  await enter()
  await page.locator('.pm-folders .pm-row button').click()
  await checkDialog('新建文件夹')
  await page.getByLabel('文件夹名称').fill('写作')
  await click('确认保存范围')
  await page.locator('.pm-folders>button').filter({ hasText: '写作' }).click()
  await click('＋ 新建记忆')
  await page.locator('dialog.pm input[aria-label="标题"]').fill('周报')
  await page.locator('dialog.pm textarea').fill('先写结论')
  await click('确认保存')
  await page
    .locator('.pm-grid pre')
    .getByText('先写结论')
    .or(page.locator('.pm-grid pre').filter({ hasText: '先写结论' }))
    .first()
    .waitFor()
  await page
    .locator('.pm-page input[type=file]')
    .setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('第二条') })
  await click('确认保存')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  await page.locator('.pm-page input[type=search]').fill('结论')
  await page.locator('.pm-grid pre').filter({ hasText: '先写结论' }).waitFor()
  await page.locator('.pm-grid article').getByText('文件夹设置').click()
  await page.locator('dialog.pm input[type=checkbox]').first().check()
  await click('确认保存范围')
  await click('调整范围与注入')
  await page.locator('dialog.pm input[type=checkbox]').last().check()
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  // Saving an edit clears the search. Set a filter for the round trip through Settings.
  await page.locator('.pm-page input[type=search]').fill('结论')
  await cloud()
  await github()
  await panel().getByText('先连接 GitHub 账号').waitFor()
  await checkPanel()
  assert(await panel().getByRole('switch', { name: '写作 · 同步到 GitHub' }).isDisabled())
  await tab('3. 手机只读阅读页')
  assert(await page.getByText('一键部署私人阅读服务').isDisabled())
  await github()
  await click('配置 GitHub 连接')
  const settings = page.locator('section[aria-label="Git 备份"]')
  await settings.getByLabel('GitHub 用户名').waitFor()
  const file = join(session.profile, 'personal-memory.json')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const legacy = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(legacy.entries.length, 2)
  const folder = legacy.folders.find((f) => f.name === '写作')
  const branch = 'studio-memory-' + legacy.installation.replaceAll('-', '').slice(0, 16)
  const ref = 'refs/heads/' + branch
  const installGithub = async (scenario) =>
    session.app.evaluate(
      (_, { scenario, branch }) => {
        const original = globalThis.fetch
        let created = scenario === 'retry'
        // Hold real service requests at each phase until the renderer has observed it.
        const stages = [1, 2, 3].map(() => Promise.withResolvers())
        globalThis.releaseStage = (stage) => stages[stage - 1].resolve()
        globalThis.memoryRequests = []
        globalThis.fetch = async (url, init) => {
          const base = 'https://api.github.com'
          if (!String(url).startsWith(base)) return original(url, init)
          const path = String(url).slice(base.length)
          const method = init?.method ?? 'GET'
          globalThis.memoryRequests.push(method + ' ' + path)
          if (path === '/user' && method === 'GET') return Response.json({ id: 1, login: 'tester' })
          if (method === 'GET' && path === '/repos/tester/my-memory/hash-algorithm' && created) {
            if (scenario === 'migrate') await stages[1].promise
            return Response.json({ hash_algorithm: 'sha1' })
          }
          const origin = path === '/repos/tester/my-space'
          const name = origin ? 'my-space' : 'my-memory'
          const repo = {
            id: origin ? 10 : 20,
            name,
            full_name: 'tester/' + name,
            private: true,
            permissions: { push: true },
            default_branch: origin ? 'main' : branch,
            clone_url: 'https://github.com/tester/' + name + '.git',
          }
          if (method === 'GET' && path.startsWith('/user/repos?'))
            return Response.json(created ? [repo] : [])
          if (path === '/user/repos' && method === 'POST') {
            const body = JSON.parse(init.body)
            if (
              !created &&
              body.private === true &&
              body.name === name &&
              body.auto_init === false
            ) {
              if (scenario === 'migrate') await stages[0].promise
              created = true
              return Response.json(repo, { status: 201 })
            }
          }
          if (method === 'GET' && origin) {
            // The preflight is allowed. The actual creation event starts the offline cleanup phase.
            if (created && scenario === 'migrate') {
              await stages[2].promise
              return Response.json({}, { status: 403 })
            }
            return Response.json(repo)
          }
          if (method === 'GET' && path === '/repos/tester/my-memory' && created)
            return Response.json(repo)
          return Response.json({}, { status: 404 })
        }
      },
      { scenario, branch },
    )
  await installGithub('fresh')
  await settings.getByLabel('GitHub 用户名').fill('tester')
  const token = settings.locator('input[type=password]')
  await token.fill('fixture-only')
  await settings.getByRole('button', { name: '仅保存' }).click()
  await settings.getByText('已保存', { exact: true }).first().waitFor()
  assert.equal(await token.inputValue(), '')
  await click('返回工作台')
  await settings.waitFor({ state: 'detached' })
  await page.locator('#studio-memory-page .pm-page').waitFor()
  assert.equal(await composerValue(composer), '调整记忆专属草稿')
  await library()
  assert.equal(await page.locator('.pm-page input[type=search]').inputValue(), '结论')
  await cloud()
  await github()
  const freshDialog = panel()
  await freshDialog.getByText('未绑定独立仓库').waitFor()
  assert.equal(await freshDialog.getByLabel('新私有仓库名').inputValue(), 'my-memory')
  await click('一键新建并绑定')
  await freshDialog.getByText(/已绑定独立私有仓库 tester\/my-memory/).waitFor()
  const fresh = JSON.parse(await readFile(file, 'utf8'))
  assert(fresh.github.absentAt && fresh.folders.every((f) => !f.github))
  assert.equal(git(bare, ['for-each-ref']), '')
  assert.deepEqual(
    await session.app.evaluate(() =>
      globalThis.memoryRequests.filter((r) => !r.startsWith('GET ')),
    ),
    ['POST /user/repos'],
  )
  await session.close()

  // Restore the pre-binding fixture as a historical shared installation.
  folder.github = folder.cloudflare = true
  const selected = legacy.entries.filter((e) => e.folder === folder.id)
  const rows = selected.map(({ id, title, text, version }) => ({
    id,
    title,
    text,
    version,
    folder: folder.name,
  }))
  assert(rows.length && rows.some((e) => e.text === '先写结论'))
  const blob = git(old, ['hash-object', '-w', '--stdin'], JSON.stringify(rows))
  const tree = git(old, ['mktree'], '100644 blob ' + blob + '\tmemory.json\n')
  const ident = 'Test <fixture@example.org> 1700000000 +0000'
  const head = git(
    old,
    ['hash-object', '-t', 'commit', '-w', '--stdin'],
    'tree ' + tree + '\nauthor ' + ident + '\ncommitter ' + ident + '\n\nfixture\n',
  )
  git(old, ['update-ref', ref, head])
  const diary = git(old, ['hash-object', '-w', '--stdin'], 'private diary')
  const diaryTree = git(old, ['mktree'], '100644 blob ' + diary + '\tdiary.md\n')
  const main = git(
    old,
    ['hash-object', '-t', 'commit', '-w', '--stdin'],
    'tree ' + diaryTree + '\nauthor ' + ident + '\ncommitter ' + ident + '\n\ndiary\n',
  )
  const other = 'refs/heads/studio-memory-ffffffffffffffff'
  git(old, ['update-ref', 'refs/heads/main', main])
  git(old, ['update-ref', other, head])
  legacy.github = {
    ...legacy.github,
    head,
    destination: 'tester/my-space',
    origin: 'diary',
    identity: { account: 'tester', accountId: 1, repositoryId: 10 },
    copies: rows.map(({ id, version }) => ({ id, version, at: 1 })),
  }
  legacy.cloudflare.copies = legacy.github.copies
  await writeFile(file, JSON.stringify(legacy))
  page = await start()
  await page.locator('.main-window').waitFor()
  await installGithub('migrate')
  await enter()
  let dialog = panel()
  await cloud()
  await github()
  await dialog.getByText('历史沿用「我的空间」').waitFor()
  await checkPanel()
  await click('一键剥离并新建独立仓库')
  await checkPanel('一键剥离并新建独立仓库')
  await dialog.locator('h3:focus').waitFor()
  assert.equal(await dialog.getByLabel('新独立仓库名').inputValue(), 'my-memory')
  assert(await dialog.getByRole('checkbox', { name: /写作/ }).isChecked())
  await dialog.locator('input[type=radio]:checked:not(:disabled)').first().waitFor()
  await dialog.locator('input[type=radio]').first().locator('xpath=..').getByText(/推荐/).waitFor()
  assert(await dialog.getByRole('radio').first().isChecked())
  await dialog.getByRole('radio').last().check()
  await checkPanel('更换并新建独立私有仓库')
  assert(!(await dialog.innerText()).includes('剥离'))
  await dialog.getByRole('button', { name: '确认新建并切换' }).waitFor()
  await dialog.getByRole('radio').first().check()
  const affected = dialog.locator('details').filter({ hasText: '先写结论' }).first()
  await affected.locator('summary').first().click()
  await affected.locator('details summary').filter({ hasText: '周报' }).click()
  await affected.locator('pre').filter({ hasText: '先写结论' }).waitFor()
  await click('确认新建并剥离迁移')
  for (const stage of [1, 2, 3]) {
    await dialog
      .locator('[aria-current=step]')
      .filter({ hasText: '阶段 ' + stage + '/3' })
      .waitFor()
    assert.equal(git(old, ['rev-parse', ref]), head)
    if (stage === 3) assert.deepEqual(JSON.parse(git(bare, ['show', ref + ':memory.json'])), rows)
    await session.app.evaluate((_, stage) => globalThis.releaseStage(stage), stage)
  }
  await dialog.getByText('原仓库记忆分支未清理成功').waitFor()
  await checkPanel()
  await dialog.getByText(/不会回滚新仓库/).waitFor()
  await page.locator('.pm-page .pm-repo-notice').filter({ hasText: 'tester/my-space' }).waitFor()
  await library()
  await page
    .locator('.pm-grid article')
    .getByText(/tester\/my-memory · 独立私有仓库/)
    .waitFor()
  assert.equal(await page.locator('.app-topbar-memory-badge').textContent(), '1')
  const migrated = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(migrated.githubRepository, 'tester/my-memory')
  assert.equal(migrated.github.identity.repositoryId, 20)
  assert.deepEqual(migrated.cloudflare, legacy.cloudflare)
  assert.deepEqual(migrated.folders, legacy.folders)
  assert.deepEqual(migrated.entries, legacy.entries)
  assert.equal(migrated.github.head, git(bare, ['rev-parse', ref]))
  assert.deepEqual(JSON.parse(git(bare, ['show', ref + ':memory.json'])), rows)
  assert.equal(git(old, ['rev-parse', ref]), head)
  assert.match(migrated.pendingCleanup[0].error, /权限/)
  assert.equal(migrated.pendingCleanup[0].migration.head, migrated.github.head)
  const requests = await session.app.evaluate(() => globalThis.memoryRequests)
  assert.deepEqual(
    requests.filter((r) => !r.startsWith('GET ')),
    ['POST /user/repos'],
  )
  assert(requests.includes('GET /repos/tester/my-memory/hash-algorithm'))
  assert(requests.lastIndexOf('GET /repos/tester/my-space') > requests.indexOf('POST /user/repos'))
  await session.close()
  page = await start()
  await page.locator('.main-window').waitFor()
  await installGithub('retry')
  await enter()
  await page.getByRole('button', { name: /原仓分支待处理/ }).click()
  dialog = panel()
  await click('重试删除原仓分支')
  await dialog.getByText('原仓库记忆分支未清理成功').waitFor({ state: 'detached' })
  assert.equal(git(old, ['for-each-ref', ref]), '')
  assert.equal(git(old, ['rev-parse', 'main']), main)
  assert.equal(git(old, ['show', 'main:diary.md']), 'private diary')
  assert.equal(git(old, ['rev-parse', other]), head)
  assert.equal(migrated.github.head, git(bare, ['rev-parse', ref]))
  const retryRequests = await session.app.evaluate(() => globalThis.memoryRequests)
  assert(
    retryRequests.includes('GET /repos/tester/my-memory') &&
      retryRequests.includes('GET /repos/tester/my-space'),
  )
  await dialog.getByText(/已核实原仓 tester\/my-space/).waitFor()
  assert.equal(await page.locator('.app-topbar-memory-badge').count(), 0)
  await click('更换仓库（可一键新建）')
  await checkPanel('更换并新建独立私有仓库')
  assert.equal(await dialog.getByLabel('新独立仓库名').inputValue(), 'my-memory-2')
  await click('← 返回')
  await click('解绑仓库')
  await checkPanel('解绑 GitHub 记忆仓库')
  await dialog.getByText(/这是 GitHub 默认分支/).waitFor()
  assert(await dialog.getByRole('radio').last().isChecked())
  await click('确认解绑')
  await dialog.getByText('未绑定独立仓库').waitFor()
  await checkPanel()
  assert.equal(await dialog.getByLabel('新私有仓库名').inputValue(), 'my-memory')
  await dialog.getByLabel('新私有仓库名').fill('notes-' + 'x'.repeat(94))
  await checkPanel()
  await dialog.getByRole('button', { name: '绑定已有私有仓库' }).click()
  await dialog.getByLabel('从已有私有仓库中选择').selectOption('tester/my-memory')
  await dialog.getByText(/仓库 ID 20/).waitFor()
  const input = dialog.getByLabel('选择或输入已有 GitHub 私有仓库')
  assert.equal(await input.inputValue(), 'tester/my-memory')
  await input.fill('https://github.com/tester/my-memory.git')
  await tab('1. Agent 知识库')
  await github()
  assert.equal(await input.inputValue(), 'https://github.com/tester/my-memory.git')
  await dialog.getByText(/仓库 ID 20/).waitFor()
  assert(await dialog.getByRole('button', { name: '校验并绑定' }).isEnabled())
  const unbound = JSON.parse(await readFile(file, 'utf8'))
  assert(!unbound.githubRepository && !unbound.github.destination && !unbound.pendingCleanup)
  assert(unbound.folders.every((f) => !f.github))
  assert.deepEqual(
    unbound.folders,
    legacy.folders.map((f) => ({ ...f, github: false })),
  )
  assert.deepEqual(unbound.cloudflare, legacy.cloudflare)
  assert.deepEqual(unbound.entries, legacy.entries)
  assert(!JSON.stringify(unbound).includes('fixture-only'))
  assert(
    !JSON.stringify(
      await page.evaluate(() => window.cclinkStudio.personalApp.memory({ op: 'list' })),
    ).includes('fixture-only'),
  )
  await library()
  await page.locator('.pm-item').filter({ hasText: '周报' }).click()
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  await click('编辑、移动或删除')
  await page.locator('dialog.pm select').first().selectOption({ label: '未分类' })
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/文件夹未授权/)
    .waitFor()
  await click('编辑、移动或删除')
  await click('删除')
  await click('确认删除')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  assert.ok(!(await readFile(file, 'utf8')).includes('先写结论'))
  await page.keyboard.press('Escape')
  await page.locator('#studio-memory-page').waitFor({ state: 'detached' })
  const project = join(session.home, 'Memory test')
  await mkdir(project)
  if (await page.getByRole('button', { name: '关闭首次使用' }).isVisible())
    await click('关闭首次使用')
  await session.pickDirectory(project)
  await click('新建或打开项目')
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.project-strip-item[aria-current="page"][data-project-path="' + project + '"]')
    .waitFor()
  await enter()
  // AI Search-only account. The mock sees every Cloudflare request in this disposable profile.
  await session.app.evaluate(() => {
    const original = globalThis.fetch
    let knowledgeInstance, key
    globalThis.cfAttempts = []
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('https://api.cloudflare.com/')) return original(url, init)
      const path = new URL(url).pathname
      globalThis.cfAttempts.push(init.method)
      if (!path.includes('/ai-search/')) return new Response(null, { status: 403 })
      const ok = (result) => Response.json({ success: true, result })
      if (path.endsWith('/instances'))
        return ok(init.method === 'POST' ? (knowledgeInstance = JSON.parse(init.body)) : [])
      if (knowledgeInstance && path.endsWith('/' + knowledgeInstance.id))
        return ok(knowledgeInstance)
      if (path.endsWith('/search') && init.method === 'POST') {
        const body = JSON.parse(init.body)
        globalThis.memoryFilter = body.ai_search_options.retrieval.filters
        return ok({ chunks: [{ item: { key }, text: '不得展示云端正文' }] })
      }
      if (path.endsWith('/items') && init.method === 'POST')
        return ok({
          id: 'fixture-item',
          key: (key = init.body.get('file').name),
          status: 'completed',
        })
      if (path.endsWith('/items/fixture-item') && init.method === 'DELETE') {
        if (!globalThis.allowDelete) return new Response(null, { status: 503 })
        globalThis.withdrawn = true
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 400 })
    }
  })
  await page.locator('.pm-shortcut').click()
  await click('连接 Cloudflare')
  await checkDialog('Cloudflare 统一连接')
  const form = page.locator('dialog.pm')
  await form.getByLabel('连接别名').fill('知识库测试')
  await form.getByLabel('Cloudflare 账户 ID').fill('a'.repeat(32))
  await form.getByLabel('API Token').fill('fixture-only')
  await click('保存并验证')
  await form.getByText('AI Search 可读').waitFor()
  assert.equal(await form.getByLabel('API Token').inputValue(), '')
  await click('关闭')
  assert.deepEqual(await session.app.evaluate(() => globalThis.cfAttempts), Array(6).fill('GET'))
  await page
    .locator('.pm-connections')
    .getByText(/已验证/)
    .waitFor()
  const access = await page.evaluate(async () => {
    const result = await window.cclinkStudio.cloudServices.settings({ action: 'list' })
    return result.ok ? result.value.accounts.map((a) => a.access) : []
  })
  assert.deepEqual(access, [['AISearch']])
  await click('一键启用知识库')
  await page.getByText(/已就绪 · studio-memory-/).waitFor()
  await library()
  await page.locator('.pm-grid article').getByText('文件夹设置').click()
  assert(await form.getByLabel(/加入 Cloudflare 知识库/).isDisabled())
  await form.getByLabel('允许 Agent 搜索', { exact: true }).check()
  await click('确认保存范围')
  await cloud()
  const narrow = await page.addStyleTag({ content: '.pm-page{max-width:492px!important}' })
  assert(await page.locator('.pm-page').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.locator('.agent-side-shell').getByText('调整记忆', { exact: true }).waitFor()
  await narrow.evaluate((el) => el.remove())
  const matrix = page.locator('.pm-matrix')
  const row = matrix.getByRole('row').filter({ hasText: '未分类' })
  const joinKnowledge = row.getByRole('switch', { name: /加入知识库/ })
  const before = JSON.parse(await readFile(file, 'utf8'))
  const attempts = () => session.app.evaluate(() => globalThis.cfAttempts.length)
  const count = await attempts()
  await joinKnowledge.click()
  await click('取消')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), before)
  assert.equal(await attempts(), count)
  await joinKnowledge.click()
  await click('确认保存范围')
  await row.getByText('已索引 1').waitFor()
  await page.getByRole('button', { name: '测试检索' }).click()
  await page.locator('.pm-result').getByText('via: cloud').waitFor()
  assert.match(await page.locator('.pm-result').innerText(), /第二条/)
  assert(!(await page.locator('.pm-result').innerText()).includes('不得展示云端正文'))
  await page.getByText(/本月查询.*1 \/ 900/).waitFor()
  const workspace = await page.getByLabel('测试项目').inputValue()
  assert.deepEqual(await session.app.evaluate(() => globalThis.memoryFilter), {
    scope_workspace: {
      $in: ['all', createHash('sha256').update(workspace).digest('hex').slice(0, 32)],
    },
    scope_agent: { $in: ['all', 'codex'] },
  })
  await library()
  const detail = page
    .locator('.pm-grid article section')
    .filter({ hasText: 'Agent 知识库' })
    .filter({ hasText: '已索引' })
  await detail.getByText('管理').click()
  await joinKnowledge.click()
  await click('确认保存范围')
  await row.getByText(/待撤回 1/).waitFor()
  await page.locator('.pm-cap [role=alert]').first().waitFor()
  await session.app.evaluate(() => {
    globalThis.allowDelete = true
  })
  await click('重试知识库')
  await row.locator('.pm-matrix-status').getByText('未加入', { exact: true }).waitFor()
  await page
    .locator('.pm-metrics')
    .filter({ hasText: /已索引 0.*待撤回 0/ })
    .waitFor()
  assert.equal(await session.app.evaluate(() => globalThis.withdrawn), true)
  assert.deepEqual(issues, [])
  console.log(
    'PASS 个人记忆 · 本机编辑与授权、未配 Token 引导、首次建仓、历史剥离三阶段、裸仓核实、清理失败重启重试、默认分支保护与解绑、日记及其他设备分支、Cloudflare 与 Agent 隔离、知识库启用与撤回',
  )
} catch (e) {
  if (session?.page && !session.page.isClosed())
    console.error(
      (
        await session.page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(0, 1200),
    )
  throw e
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
  assert.equal(await stat(root).catch(() => null), null)
}
