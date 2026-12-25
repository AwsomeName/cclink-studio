#!/usr/bin/env node
/**
 * 真实窗口核对运营数据读取：隔离数据里放两条已发布记录，指向公开文章，走完整的
 * “全部更新 → 后台打开作品页 → 读数 → 落盘 → 显示”。需要联网，只读，不登录、不评论。
 */
import { mkdtemp, mkdir, readFile, realpath, writeFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const rootDir = resolve(import.meta.dirname, '..')
const userData = await realpath(await mkdtemp(join(tmpdir(), 'cclink-operations-smoke-')))
// WorkspaceState only authorizes local roots under the user's home directory.
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-operations-smoke-')))
await mkdir(join(root, '.cclink-studio'), { recursive: true })
await writeFile(
  join(root, '.cclink-studio/workspace-settings.json'),
  JSON.stringify({ version: 1, name: 'operations', type: 'company' }),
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
async function openModule(label) {
  await nav('推广')
  await page
    .getByRole('navigation', { name: '推广模块' })
    .getByRole('button', { name: label })
    .click()
}
const WORKS = [
  {
    title: 'CSDN 公开文章',
    entryUrl: 'https://blog.csdn.net/',
    url: 'https://blog.csdn.net/cuclife/article/details/133301296',
  },
  {
    title: '掘金公开文章',
    entryUrl: 'https://juejin.cn/',
    // 掘金任务必须关联已有草稿；这里只是占位，不会打开。
    existingDraft: {
      url: 'https://juejin.cn/editor/drafts/7000000000000000001',
      platformAccountId: '1000000000000001',
    },
    url: 'https://juejin.cn/post/7714118505072017408',
  },
]
const row = (title) => page.locator('.company-publications li').filter({ hasText: title })
async function readAll(where) {
  await page.getByRole('button', { name: '全部更新' }).click()
  await page.getByRole('button', { name: '全部更新' }).waitFor({ timeout: 60000 })
  for (const work of WORKS) {
    const text = await row(work.title).innerText()
    console.log(where, text.replace(/\s+/g, ' '))
    assert(!(await row(work.title).locator('.ops-error').count()), work.title + '：读取失败')
  }
}
const tabs = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().length)

try {
  await launch()
  await page.getByRole('heading', { name: '启用公司视图', exact: true }).waitFor()
  await page.getByLabel('公司显示名称').fill('眼镜研发公司')
  await page.getByRole('button', { name: '开始使用', exact: true }).click()
  await page.getByRole('heading', { name: '项目首页', exact: true }).waitFor()
  for (const [index, work] of WORKS.entries()) {
    const markdownPath = join(root, `稿件${index + 1}.md`)
    await writeFile(markdownPath, `# ${work.title}\n\n仅用于读取验收。\n`)
    work.id = await page.evaluate(
      async ({ path, markdownPath, work }) => {
        const workspaceRef = { kind: 'local', path }
        const account = await window.cclinkStudio.webResources.createConnection({
          workspaceRef,
          websiteName: work.title,
          entryUrl: work.entryUrl,
          principalKind: 'company',
          principalName: '验收公司',
          accountLabel: work.title + '账号',
        })
        if (!account.success) throw new Error(account.error.message)
        const task = await window.cclinkStudio.articlePublishing.createTask({
          workspaceRef,
          markdownPath,
          accountId: account.data.account.id,
          ...(work.existingDraft && { existingDraft: work.existingDraft }),
          fields: { title: work.title, summary: '验收', tags: [], category: '' },
        })
        if (!task.success) throw new Error(task.error.message)
        return task.data.id
      },
      { path: root, markdownPath, work },
    )
  }
  await app.close()

  // 只在隔离数据里把两条记录标成已发布，不经过任何平台提交。
  const affairsFile = join(userData, 'web-affairs/web-affairs.json')
  const stored = JSON.parse(await readFile(affairsFile, 'utf8'))
  for (const affair of (stored.snapshot ?? stored).affairs) {
    const work = WORKS.find((item) => item.id === affair.id)
    affair.articlePublishing.execution.status = 'published'
    affair.articlePublishing.publication = {
      status: 'published',
      url: work.url,
      observedAt: new Date().toISOString(),
    }
  }
  await writeFile(affairsFile, JSON.stringify(stored))

  await launch()
  await openModule('运营效果')
  await row(WORKS[1].title).waitFor()
  const before = await tabs()
  await readAll('第一次读取')
  assert((await tabs()) <= before, '读取后作品页没有关闭')
  pass('两篇公开文章都读到数据，后台作品页已关闭')

  await readAll('第二次读取')
  await row(WORKS[1].title).getByRole('button', { name: '查看效果与互动' }).click()
  await page.locator('.company-operations').getByText('每天都在减肥').first().waitFor()
  const count = await page.locator('.company-operations').getByText('每天都在减肥').count()
  assert(count === 1, '重复读取后评论重复：' + count)
  const metrics = await page.locator('.ops-metrics').innerText()
  assert(/评论：(约 )?[1-9]/.test(metrics), '评论数不对：' + metrics)
  if (process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT })
  pass('重复读取不会重复记录评论')

  await app.close()
  await launch()
  await openModule('运营效果')
  await row(WORKS[0].title)
    .getByText(/上次读取/)
    .waitFor()
  await row(WORKS[1].title)
    .getByText(/上次读取/)
    .waitFor()
  pass('重启后读取记录还在')
} catch (error) {
  if (process.env.SMOKE_SCREENSHOT) await page?.screenshot({ path: process.env.SMOKE_SCREENSHOT })
  throw error
} finally {
  await app?.close().catch(() => {})
  await Promise.all([userData, root].map((path) => rm(path, { recursive: true, force: true })))
}
