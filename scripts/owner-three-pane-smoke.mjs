// Isolated real Electron workbench, fixed test affairs. No runtime call, network or real account.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'handoff-three-pane-'))
const s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp' })
try {
  const page = await s.launch()
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900),
  )
  await firstUse(s, { disableAutomation: true })
  const project = join(s.home, '轻量眼镜')
  await mkdir(project)
  await s.pickDirectory(project)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  const fixtures = await page.evaluate(async (path) => {
    const { ownerProfiles, ownerDirectories } = window.cclinkStudio
    const result = []
    for (const name of ['光学', '散热']) {
      const { id: ownerId } = await ownerProfiles.create({
        name: name + '调研',
        workspaceHome: { kind: 'local', path },
        duty: '',
        level: 'ask',
        roleRef: null,
        avatar: { color: 'blue', glyph: name[0] },
      })
      for (const title of name === '光学'
        ? ['衍射光波导选型', '镜片透过率对比']
        : ['镜腿温升调研']) {
        const id = crypto.randomUUID()
        await ownerDirectories.save(
          {
            id,
            ownerId,
            workspaceHome: { kind: 'local', path },
            title,
            goal: title,
            sources: [],
            confirmed: false,
            updated: Date.now(),
            attempt: null,
            run: null,
            issue: '',
            method: null,
            result: null,
            research: {
              phase: 'ready',
              plan: {
                scope: '核对样机测试记录和供应商规格书',
                output: '选型对比简报',
                repos: ['lens-lab/prototype-notes'],
                outcomes: [{ text: '列明实测依据', required: true }],
              },
              docs: [],
              report: null,
              chat: [],
              log: [],
            },
          },
          0,
        )
        result.push({ id, ownerId, title })
      }
    }
    return result
  }, project)
  await page.reload()
  const [a, b, c] = fixtures
  const row = (t) => page.locator('[data-owner-row="' + t.id + '"]')
  const select = async (t) => row(t).locator('.own-tree-row').click()
  const desk = page.locator('[data-owner-desk]')
  const input = desk.locator('textarea.agent-input')
  const current = async (t, draft = '') => {
    await page.locator('.owner-host-tab [data-owner-id="' + t.id + '"]').waitFor()
    await page
      .locator('[data-owner-desk="' + t.ownerId + '"] [data-current-affair="' + t.id + '"]')
      .waitFor()
    await desk.locator('[data-desk-ask="' + t.id + '"]').waitFor()
    assert.equal(await desk.locator('[data-desk-ask]').count(), 1)
    await desk.locator('.agent-resource-chip').filter({ hasText: t.title }).waitFor()
    assert.equal(await input.inputValue(), draft)
    assert.equal(await desk.locator('.agent-message.user').count(), 0)
    console.log('✓', t.title, '左栏、看板、负责人、待决、引用和草稿')
  }
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const shortcuts = page.locator('.activity-bar .activity-grid')
  await page.locator('.activity-bar .activity-all').waitFor()
  const labels = await shortcuts
    .locator('button')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')))
  assert.ok(labels.includes('交办'))
  assert.ok(!labels.includes('Bot'))
  await page.locator('.project-sidebar-footer button').waitFor()
  await page.locator('[data-bot-list-button]').waitFor()
  await button('交办').click()
  await button('交办').locator('.activity-handoff-dot').waitFor()
  await select(a)
  await current(a)
  await input.fill('甲的追问')
  assert.equal(await input.inputValue(), '甲的追问')
  await row(a).locator('.own-tree-twisty').click()
  await row(a).locator('.own-files .own-side-item').first().click()
  const doc = page.locator('.owner-host-tab [data-owner-doc]')
  await doc.waitFor()
  const file = await doc.getAttribute('data-owner-doc')
  await select(b)
  await current(b)
  const question = '能把可见光和近红外的透过率分开列吗？'
  await input.fill(question)
  await desk.getByRole('button', { name: /全部待决/ }).click()
  assert.equal(await desk.locator('[data-desk-ask]').count(), 2)
  await select(c)
  await current(c)
  await input.fill('丙的追问')
  await button('文件').click()
  await page
    .getByRole('tablist', { name: '切页栏' })
    .getByRole('tab')
    .filter({ hasText: a.title })
    .click()
  await current(a, '甲的追问')
  await row(a).locator('.own-tree-row.current').waitFor()
  await doc.waitFor()
  assert.equal(await doc.getAttribute('data-owner-doc'), file)
  const filter = page.getByRole('combobox', { name: '按 Bot' })
  await filter.selectOption(c.ownerId)
  await current(c, '丙的追问')
  assert.equal(await page.locator('[data-owner-row]').count(), 1)
  await filter.selectOption('')
  await select(b)
  await current(b, question)
  await desk
    .getByRole('navigation', { name: '本项目其他 Bot' })
    .getByRole('button', { name: /散热调研/ })
    .click()
  const other = page.locator('[data-owner-desk="' + c.ownerId + '"]')
  await other.getByRole('button', { name: /查看散热调研的待决/ }).waitFor()
  assert.equal(await other.locator('[data-desk-ask]').count(), 0)
  await select(b)
  await current(b, question)
  const edit = page.getByLabel('验收项 1', { exact: true })
  await edit.fill('列明透过率的测量波段')
  await edit.press('Enter')
  await desk.getByText('必需 · 列明透过率的测量波段').waitFor()
  await current(b, question)
  await button('项目首页').click()
  await page.locator('.owner-host-tab').waitFor({ state: 'hidden' })
  await button('文件').click()
  await button('交办').click()
  await current(b, question)
  await row(b).locator('.own-tree-row.current').waitFor()
  await desk.getByText('必需 · 列明透过率的测量波段').waitFor()
  if (process.env.OWNER_PANE_SHOT)
    await page.screenshot({ path: process.env.OWNER_PANE_SHOT, scale: 'css' })
  // A question on another card of this same Bot must reopen that affair's own composer.
  await page.evaluate(async (id) => {
    const api = window.cclinkStudio.ownerDirectories
    const affair = await api.get(id)
    affair.research.phase = 'draft'
    affair.research.plan = null
    affair.research.chat.push({ who: 'Owner', text: '请问需要对比哪些型号？' })
    await api.save(affair, affair.directory.revision)
  }, a.id)
  await button('刷新交办').click()
  await desk.getByRole('button', { name: /全部待决/ }).click()
  await desk
    .locator('[data-desk-ask="' + a.id + '"]')
    .getByRole('button', { name: '去主聊天补充要求' })
    .click({ timeout: 8000 })
  await current(a, '甲的追问')
  assert.equal(await desk.locator('.agent-resource-chip').count(), 1)
  await select(b)
  await current(b, question)
  console.log('PASS 交办三栏联动')
} catch (error) {
  console.log(
    (
      await s.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1900),
  )
  throw error
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
