// Uses the built Electron application with a disposable profile. No model, upload or publication.
import { selectCapability } from './sidebar-entry-lib.mjs'
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { realpath, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
const root = await realpath(await mkdtemp(join(tmpdir(), 'affair-compat-')))
console.log('isolated root', root)
let s
try {
  s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
  const project = join(s.home, '本地样机')
  const folder = join(project, '交办', '旧调研')
  await mkdir(folder, { recursive: true })
  const id = randomUUID()
  const record = {
    id,
    title: '旧调研',
    goal: '检验光学参数',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  const hashes = {}
  for (const [name, content] of Object.entries({
    '事务.md': '# 旧调研\n',
    '工作记录.md': '# 工作记录\n\n原始备注\n',
  })) {
    await writeFile(join(folder, name), content)
    hashes[name] = createHash('sha256').update(content).digest('hex')
  }
  await writeFile(
    join(folder, '.owner.json'),
    JSON.stringify({
      version: 1,
      revision: 1,
      pending: false,
      record,
      hashes,
      history: [{ at: 1, text: '原始备注' }],
    }),
  )
  await writeFile(join(project, '样本.md'), '样本')
  const archive = join(project, '旧档.longterm.md')
  await writeFile(archive, '历史原文')
  const originals = new Map()
  const taskId = randomUUID()
  let linked = ''
  for (const mode of ['writing', 'ai-video', 'publishing', 'part-edit', 'board-check']) {
    for (const status of ['draft', 'running', 'waiting', 'done', 'dropped']) {
      const name = mode + '-' + status
      const path = join(project, name + '.work.md')
      if (name === 'writing-running') linked = path
      originals.set(
        path,
        [
          '---',
          'cclink: work/1',
          'id: ' + (path === linked ? taskId : randomUUID()),
          'mode: ' + mode,
          'status: ' + status,
          'title: ' + name,
          "created: '2026-12-31'",
          '---',
          '## 要做什么',
          '保留原始字节 ' + name,
          '',
        ].join('\r\n'),
      )
    }
  }
  for (const name of ['quote-done', 'quote-draft', 'review-done', 'review-draft']) {
    const file = name + '.work.md'
    originals.set(
      join(project, file),
      await readFile(join('src/shared/history/fixtures', file), 'utf8'),
    )
  }
  originals.set(join(project, '损坏.work.md'), '---\ncclink: [\n---\n保留损坏文件')
  for (const [path, bytes] of originals) await writeFile(path, bytes)
  const index = join(s.profile, 'work-task-sessions.json')
  const session = JSON.stringify({
    version: 1,
    tasks: {
      [taskId]: {
        root: project,
        taskPath: linked,
        conversationIds: ['old-chat'],
        current: 'old-chat',
      },
    },
  })
  await writeFile(index, session)
  const page = await s.launch({})
  const shot = async (win, name) => {
    if (process.argv[2]) {
      await mkdir(process.argv[2], { recursive: true })
      await win.screenshot({ path: join(process.argv[2], name + '.png') })
    }
  }

  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const show = async () => {
    if (!(await page.locator('.project-affair-sidebar').isVisible()))
      await selectCapability(page, '交办')
    await button('刷新交办').click()
  }
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  const notice = page.locator('.project-history-notice')
  await notice.waitFor()
  await notice.locator('summary').click()
  assert.equal(await notice.locator('details button').count(), 17)
  await shot(page, '01-pending')
  await button('知道了').click()
  await show()
  const catalog = await page.evaluate(() => window.cclinkStudio.projectAffair.listProjectAffairs())
  assert.deepEqual(catalog.data, [])
  assert.equal(await readFile(join(folder, '事务.md'), 'utf8'), '# 旧调研\n')
  assert.equal(JSON.parse(await readFile(join(folder, '.owner.json'), 'utf8')).record.id, id)
  console.log('✓ 旧调研不进入清单，保留原件和 journal')
  const check = async (win) => {
    const result = await win.evaluate(async (linked) => {
      const api = window.cclinkStudio.historyFiles
      const list = await api.list()
      if (!list.success) throw Error(list.error)
      const rows = await Promise.all(
        list.data.map(async (row) => {
          const read = await api.read({ path: row.path })
          if (!read.success) throw Error(read.error)
          return [
            row.path,
            read.data.hash,
            read.data.document?.properties.mode ?? null,
            read.data.document?.properties.status ?? null,
          ]
        }),
      )
      return {
        keys: Object.keys(api).sort(),
        rows,
        link: await api.getSession({ path: linked }),
        catalog: await window.cclinkStudio.projectAffair.listProjectAffairs(),
      }
    }, linked)
    assert.deepEqual(result.keys, ['getAffair', 'getSession', 'list', 'onChanged', 'read'])
    assert.deepEqual(result.link, { success: true, data: 'old-chat' })
    assert.deepEqual(result.catalog.data, [])
    assert.equal(result.rows.length, originals.size)
    for (const [path, hash, mode, status] of result.rows) {
      const bytes = originals.get(path)
      assert.equal(hash, createHash('sha256').update(bytes).digest('hex'))
      if (path.endsWith('损坏.work.md')) assert.equal(mode, null)
      else {
        assert.equal(mode, /^mode: (.*)$/m.exec(bytes)[1])
        assert.equal(status, /^status: (.*)$/m.exec(bytes)[1])
      }
      assert.equal(await readFile(path, 'utf8'), bytes)
    }
    assert.equal(await readFile(index, 'utf8'), session)
    assert.equal(await readFile(archive, 'utf8'), '历史原文')
  }
  await check(page)
  await selectCapability(page, '写作')
  const list = page.locator('.writing-sidebar details')
  await list.locator('summary').click()
  for (const [path, bytes] of originals) {
    const file = path.slice(project.length + 1)
    await list.locator('button[title="' + file + '"]').click()
    const view = page.locator('.history-view:visible')
    await view.getByRole('button', { name: '查看原文' }).click()
    await view.locator('pre').waitFor()
    assert.equal(
      (await view.locator('pre').textContent()).replaceAll('\r', ''),
      bytes.replaceAll('\r', ''),
    )
    if (file === 'quote-done.work.md' || file === '损坏.work.md')
      await shot(page, file === '损坏.work.md' ? '03-broken' : '02-custom')
  }
  await page.evaluate(async (workspace) => {
    const api = window.cclinkStudio
    const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
    const state = await api.workspaceState.get(workspace, owner)
    const value =
      state.sections.agentConversations ??
      (await api.workspaceState.get(null, owner)).sections.agentConversations
    const template = value.conversations[value.conversationOrder[0]]
    const id = 'old-chat'
    value.conversations[id] = {
      ...template,
      id,
      title: '旧文稿讨论',
      createdAt: 1,
      updatedAt: 2,
      runtime: { ...template.runtime, workspaceRef: { kind: 'local', path: workspace } },
      messages: [
        {
          id: 'legacy-reply',
          role: 'assistant',
          timestamp: 2,
          isStreaming: false,
          content: [{ type: 'text', text: '旧文稿原会话保留这句话' }],
        },
      ],
    }
    value.conversationOrder.push(id)
    const result = await api.workspaceState.setSection(
      workspace,
      'agentConversations',
      value,
      owner,
    )
    if (!result.success) throw Error(result.error)
  }, project)
  await s.close()
  const again = await s.launch({})
  await again
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  await check(again)
  assert.equal(await again.locator('.project-history-notice').count(), 0)
  await shot(again, '04-restart')
  await selectCapability(again, '写作')
  const records = again.locator('.writing-sidebar details')
  if (!(await records.evaluate((node) => node.open))) await records.locator('summary').click()
  await records.locator('button[title="writing-running.work.md"]').click()
  await again.getByRole('button', { name: '打开原会话', exact: true }).click()
  const source = again.locator('.history-source').filter({ hasText: '原会话 · 只读' })
  await source.getByText('旧文稿原会话保留这句话').waitFor({ timeout: 10000 })
  await shot(again, '05-original')
  await source.getByRole('button', { name: '返回当前会话' }).click()
  await check(again)
  console.log(
    'PASS 25 mode/status combinations, 4 legacy reviews, 1 broken document, session and byte preservation across restart',
  )
} catch (e) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(0, 950))
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
  await assert.rejects(realpath(root), { code: 'ENOENT' })
}
