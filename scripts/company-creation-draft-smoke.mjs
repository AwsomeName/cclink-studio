#!/usr/bin/env node
/** 真实窗口核对创作现场不丢：切页、刷新、重启、关提示、覆盖前确认、按工作空间隔离。不调用 Agent。 */
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const rootDir = resolve(import.meta.dirname, '..')
const userData = await realpath(await mkdtemp(join(tmpdir(), 'cclink-creation-smoke-')))
// WorkspaceState only authorizes local roots under the user's home directory.
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-creation-smoke-')))
await mkdir(join(root, '.cclink-studio'), { recursive: true })
await mkdir(join(root, '运营/原稿'), { recursive: true })
await writeFile(join(root, '运营/原稿/旧草稿.md'), '# 旧草稿\n')
await writeFile(
  join(root, '.cclink-studio/workspace-settings.json'),
  JSON.stringify({ version: 1, name: 'creation', type: 'company' }),
)
await writeFile(
  join(userData, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      smoke: {
        workspaceKey: root,
        workspacePath: root,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  }),
)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: root,
    recentWorkspacePaths: [root],
    componentSetupPageSeenVersion: 2,
    // Playwright 要通过调试端口连接窗口，默认的按需模式不开放端口。
    browserAutomationMode: 'legacy-cdp',
  }),
)

let app
let page
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const pass = (name) => console.log('PASS ' + name)
async function nav(label) {
  const bar = page.locator(`.activity-bar-icon[aria-label="${label}"]`)
  if (await bar.count()) return bar.first().click()
  return page.getByRole('button', { name: label, exact: true }).first().click()
}
async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [rootDir],
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
    },
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.waitForSelector('.main-window', { timeout: 30000 })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 960),
  )
}
async function openCreation() {
  await nav('推广')
  await page
    .getByRole('navigation', { name: '推广模块' })
    .getByRole('button', { name: '创作与适配' })
    .click()
  await page.locator('.company-creation').waitFor()
}
const title = () => page.getByPlaceholder('标题', { exact: true })
const body = () => page.getByPlaceholder('工作稿 Markdown')
async function check(where) {
  assert((await title().inputValue()) === '试戴报告', where + '：标题丢失')
  assert((await body().inputValue()).endsWith('手写补充'), where + '：工作稿丢失')
  assert((await page.locator('.cc-candidate').count()) >= 3, where + '：候选丢失')
  assert(
    (await page.getByPlaceholder('标签（逗号分隔）').inputValue()) === '眼镜,试戴',
    where + '：平台标签丢失',
  )
  pass(where + '后标题、工作稿、候选、平台内容都在')
}
/** 点击并处理一次确认框，返回弹窗文字。 */
async function withDialog(accept, action) {
  const answered = page.waitForEvent('dialog').then(async (dialog) => {
    const text = dialog.message()
    await (accept ? dialog.accept() : dialog.dismiss())
    return text
  })
  const [text] = await Promise.all([answered, action()])
  return text
}

try {
  await launch()
  await page.getByRole('heading', { name: '启用公司视图', exact: true }).waitFor()
  await page.getByLabel('公司显示名称').fill('眼镜研发公司')
  await page.getByRole('button', { name: '开始使用', exact: true }).click()
  await page.getByRole('heading', { name: '项目首页', exact: true }).waitFor()
  await openCreation()
  await title().fill('试戴报告')
  await page.getByPlaceholder('要点（每行一条）').fill('佩戴舒适\n鼻托可调')
  await page.getByRole('button', { name: /用本地模板生成/ }).click()
  await page.getByRole('button', { name: '采纳到工作稿' }).first().click()
  await body().fill((await body().inputValue()) + '\n手写补充')
  await page.getByRole('checkbox', { name: 'CSDN' }).check()
  await page.getByPlaceholder('标签（逗号分隔）').fill('眼镜,试戴')

  await nav('项目首页')
  await page.locator('.company-creation').waitFor({ state: 'detached' })
  await openCreation()
  await check('离开推广再回来')

  await page.reload()
  await page.waitForSelector('.main-window')
  await openCreation()
  await check('刷新窗口')

  await app.close()
  await launch()
  await openCreation()
  await check('重启 Studio')

  const asked = await withDialog(false, () =>
    page.locator('select', { hasText: '载入已有草稿' }).selectOption({ label: '旧草稿.md' }),
  )
  assert(asked.includes('工作稿里已有内容'), '载入草稿前没有确认')
  await check('取消载入旧草稿')

  // 模拟关闭期间留下的一次已完成 Agent 任务（不派工），核对结果会被收下且关掉提示不丢。
  await page.evaluate((path) => {
    localStorage.setItem(
      'cclink.companyCreation.job:' + path,
      JSON.stringify({
        id: 'j1',
        root: path,
        kind: 'candidates',
        ticket: 't',
        conversationId: 'c',
        runId: 'r',
        status: 'done',
        startedAt: 1,
        finishedAt: 2,
        issue: null,
        notice: null,
        stopRequested: false,
        stopError: null,
        platformIds: [],
        suggestions: null,
        candidates: [1, 2, 3].map((n) => ({
          id: 'agent-' + n,
          label: '角度' + n,
          title: 'T',
          body: '# 正文' + n,
        })),
      }),
    )
  }, root)
  await page.reload()
  await page.waitForSelector('.main-window')
  await openCreation()
  await page.getByText('角度3').waitFor()
  await page.getByRole('button', { name: '知道了' }).click()
  await page.locator('.cc-job').waitFor({ state: 'detached' })
  await check('收下 Agent 候选并点“知道了”')
  if (process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT })

  await withDialog(true, () => page.getByRole('button', { name: '清空，写新稿' }).click())
  await page.reload()
  await page.waitForSelector('.main-window')
  await openCreation()
  assert(!(await title().inputValue()) && !(await body().inputValue()), '清空后旧稿又出现')
  pass('清空后不会恢复旧稿')
} catch (error) {
  if (process.env.SMOKE_SCREENSHOT) await page?.screenshot({ path: process.env.SMOKE_SCREENSHOT })
  throw error
} finally {
  await app?.close().catch(() => {})
  await Promise.all([userData, root].map((path) => rm(path, { recursive: true, force: true })))
}
