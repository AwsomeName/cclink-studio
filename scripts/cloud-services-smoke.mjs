import { selectHosting } from './sidebar-entry-lib.mjs'
import { makeHome } from './diary-acceptance-lib.mjs'
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

// Real workbench, trusted IPC, temporary Git repository and credential file.
// Replace only the two external providers. No real cloud writes.
await mkdir('.cache', { recursive: true })
const dir = await mkdtemp(resolve('.cache/cloud-smoke-'))
try {
  process.env.DIARY_BUILD = join(dir, 'build')
  execFileSync(
    resolve('node_modules/.bin/electron-vite'),
    ['build', '--outDir', process.env.DIARY_BUILD],
    { stdio: 'inherit' },
  )
  const s = await makeHome(dir, 'demo-' + Date.now(), {
    browserAutomationMode: 'legacy-cdp',
    background: true,
  })
  const project = join(s.home, 'Cloud test')
  await mkdir(project, { recursive: true })
  execFileSync('git', ['init', '-q', project])
  execFileSync('git', [
    '-C',
    project,
    'remote',
    'add',
    'origin',
    'https://github.com/demo/worker.git',
  ])
  const workflow = await readFile('docs/features/cloudflare-worker.yml.example', 'base64')
  try {
    const page = await s.launch({ HOME: s.home })
    page.setDefaultTimeout(20000)
    await s.app.evaluate(({}, content) => {
      const account = 'a'.repeat(32),
        sha = 'c'.repeat(40)
      let op, rollback
      globalThis.postCount = 0
      globalThis.fetch = async (url, init = {}) => {
        const api = String(url)
        const cf = (result) => Response.json({ success: true, result })
        if (api === 'https://api.cloudflare.com/client/v4/graphql')
          return Response.json({
            data: {
              viewer: {
                accounts: [
                  {
                    rows: [
                      {
                        dimensions: { key: 'demo-api', time: '2026-12-22T00:00:00Z' },
                        sum: { requests: 100, errors: 2 },
                      },
                    ],
                  },
                ],
              },
            },
          })
        if (api.endsWith('/workers/observability/telemetry/query'))
          return cf({
            events: {
              events: [
                {
                  timestamp: Date.now() - 1000,
                  dataset: 'cloudflare-workers',
                  $metadata: {
                    service: 'demo-api',
                    level: 'error',
                    statusCode: 503,
                    message: 'secret-do-not-render',
                  },
                  $workers: { scriptName: 'demo-api', eventType: 'fetch', outcome: 'exception' },
                },
              ],
            },
          })
        if (api.startsWith('https://api.cloudflare.com/client/v4/accounts/' + account + '/')) {
          if (api.endsWith('workers/scripts')) return cf([{ id: 'demo-api' }])
          if (api.endsWith('/deployments'))
            return cf({
              deployments: [
                {
                  created_on: '2026-12-22',
                  versions: [
                    {
                      version_id:
                        rollback ||
                        (op
                          ? '12345678-1234-4321-8123-123456789abc'
                          : '12345678-1234-4321-8123-123456789abd'),
                      percentage: 100,
                    },
                  ],
                  annotations: { 'workers/message': 'CCLink ' + op + ' ' + sha },
                },
                ...(op
                  ? [
                      {
                        created_on: '2026-12-21',
                        versions: [
                          { version_id: '12345678-1234-4321-8123-123456789abd', percentage: 100 },
                        ],
                      },
                    ]
                  : []),
              ],
            })
          return cf([])
        }
        const file = '.github/workflows/cclink-staging-demo-api.yml'
        if (api.startsWith('https://api.github.com/repos/demo/worker/')) {
          if (api.endsWith('commits/main')) return Response.json({ sha })
          if (api.endsWith('demo-api.yml')) return Response.json({ path: file, state: 'active' })
          if (api.includes('/contents/')) return Response.json({ content, encoding: 'base64' })
          if (api.endsWith('/dispatches')) {
            op = JSON.parse(init.body).inputs.operation
            rollback = JSON.parse(init.body).inputs.rollback
            globalThis.postCount++
            return Response.json({ workflow_run_id: 76 })
          }
          if (api.endsWith('/runs/76'))
            return Response.json({
              id: 76,
              path: file,
              event: 'workflow_dispatch',
              display_title: 'CCLink ' + op,
              head_sha: sha,
              status: 'completed',
              conclusion: 'success',
            })
          if (api.includes('/jobs?'))
            return Response.json({
              jobs: [{ steps: [{ name: 'CCLink health', conclusion: 'success' }] }],
            })
        }
        throw Error('offline')
      }
    }, workflow)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('新建或打开项目').waitFor()
    if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
    await s.pickDirectory(project)
    await button('新建或打开项目').click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page
      .locator('.project-strip-item[aria-current="page"]')
      .and(page.locator('[data-project-path="' + project + '"]'))
      .waitFor()
    await selectHosting(page, 'cloud')
    await page.locator('.hosting-sidebar button').filter({ hasText: 'Google Cloud Run' }).click()
    await page.getByText('二期规划 · 尚未接入').waitFor()
    assert.equal(await page.locator('.studio-cloud button,.studio-cloud input').count(), 0)
    await page
      .locator('.hosting-sidebar')
      .getByRole('button', { name: '＋ 添加', exact: true })
      .click()
    await button('Cloudflare').click()
    await button('前往 Studio 设置配置').click()
    const form = page.locator('.connections-form')
    await form.getByLabel('连接别名').fill('Demo')
    await form.getByLabel('Cloudflare 账户 ID').fill('a'.repeat(32))
    await form.getByLabel('API Token').fill('demo_token_123')
    await button('保存并验证').click()
    await page.locator('.cloud-choice').filter({ hasText: 'demo-api' }).click()
    await button('下一步').click()
    await page.evaluate(() =>
      window.cclinkStudio.credentials.set({
        id: 'git:github',
        kind: 'token',
        fields: { token: 'fakeGitToken' },
      }),
    )
    await page.getByText('启用单次部署', { exact: false }).click()
    await button('下一步').click()
    await button('保存关联（不发布）').click()
    await page.locator('.hosting-sidebar button').filter({ hasText: 'demo-api' }).click()
    await button('部署更新').click()
    await button('取消').click()
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 0)
    await button('部署更新').click()
    await button('确认部署到测试').waitFor()
    const second = join(s.home, 'Other workspace')
    await mkdir(second)
    await s.pickDirectory(second)
    await button('新建或打开项目').click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    const strip = (path) => page.locator('.project-strip-item[data-project-path="' + path + '"]')
    await strip(second).and(page.locator('[aria-current="page"]')).waitFor()
    await selectHosting(page, 'cloud')
    await page
      .locator('.studio-cloud .cloud-empty')
      .getByRole('button', { name: '添加云服务', exact: true })
      .waitFor()
    assert.equal(
      await page
        .locator('.hosting-sidebar')
        .getByText(/demo-api/)
        .count(),
      0,
    )
    assert.equal(await button('确认部署到测试').count(), 0)
    await strip(project).click()
    await strip(project).and(page.locator('[aria-current="page"]')).waitFor()
    await selectHosting(page, 'cloud')
    await button('部署更新').waitFor()
    assert.equal(await button('确认部署到测试').count(), 0)
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 0)
    await button('部署更新').click()
    await button('确认部署到测试').click()
    await button('重查原部署').click()
    await page.locator('.studio-cloud').getByText('已验证', { exact: true }).first().waitFor()
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 1)

    const panel = page.locator('.studio-cloud')
    await button('日志与用量').click()
    await button('用量').click()
    await panel.getByText(/错误率 2.00%/).waitFor()
    await button('日志').click()
    await panel.getByText(/HTTP 503/).waitFor()
    assert.doesNotMatch(await panel.innerText(), /secret-do-not-render/)
    await button('INFO').click()
    await panel.getByText('没有匹配的日志').waitFor()
    await button('回滚').click()
    await button('请 Agent 提议回滚').click()
    const draft = page.locator('[data-agent-landmark="composer"] .agent-input:visible').last()
    await draft.waitFor()
    assert.match(await draft.innerText(), /propose_rollback.*12345678-1234-4321-8123-123456789abd/)
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 1)
    await button('回滚到此版本').click()
    await button('确认回滚到测试').click()
    await button('重查原部署').click()
    await panel.getByText('回滚 · 已验证').waitFor()
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 2)
    console.log(
      'PASS Electron: connect, bind, cancel, deploy, usage, filtered logs, Agent draft, verified rollback (mock providers), 2 dispatches',
    )
  } catch (error) {
    const page = s.page
    console.error(
      'Cloud wizard step',
      await page
        ?.locator(
          '.studio-cloud h2,.studio-cloud [role=alert],.connections-status,.tab.active .tab-title',
        )
        .allTextContents(),
    )
    throw error
  } finally {
    await s.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
