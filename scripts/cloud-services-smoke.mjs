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
    page.setDefaultTimeout(8000)
    await s.app.evaluate(({}, content) => {
      const account = 'a'.repeat(32),
        sha = 'c'.repeat(40)
      let op
      globalThis.postCount = 0
      globalThis.fetch = async (url, init = {}) => {
        const api = String(url)
        const cf = (result) => Response.json({ success: true, result })
        if (api.startsWith('https://api.cloudflare.com/client/v4/accounts/' + account + '/')) {
          if (api.endsWith('workers/scripts')) return cf([{ id: 'demo-api' }])
          if (api.endsWith('/deployments'))
            return cf({
              deployments: [
                {
                  created_on: '2026-12-22',
                  versions: [
                    {
                      version_id: op
                        ? '12345678-1234-4321-8123-123456789abc'
                        : '12345678-1234-4321-8123-123456789abd',
                      percentage: 100,
                    },
                  ],
                  annotations: { 'workers/message': 'CCLink ' + op + ' ' + sha },
                },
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
    await page.locator('.activity-grid .activity-all').click()
    await page
      .locator('.activity-popup')
      .getByRole('button', { name: '云服务', exact: true })
      .click()
    await button('添加云服务').click()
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
    await button('部署更新').click()
    await button('取消').click()
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 0)
    await button('部署更新').click()
    await button('确认部署到测试').click()
    await button('重查原部署').click()
    await page.locator('.studio-cloud').getByText('已验证', { exact: true }).first().waitFor()
    assert.equal(await s.app.evaluate(() => globalThis.postCount), 1)

    console.log(
      'PASS Electron: settings -> add -> review/cancel -> dispatch -> verified (mock providers), 1 POST',
    )
  } finally {
    await s.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
