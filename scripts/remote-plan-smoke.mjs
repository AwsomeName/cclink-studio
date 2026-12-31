// Manual loopback acceptance for editing a remote project's plan. Uses a disposable Host,
// Studio profile and project, and one real Codex turn with this machine's Codex login.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endSmokeProcesses, startSmokeHost } from './codexhost-smoke-processes.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { rememberOfflineProject } from './smoke-workspace-profile.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-remote-plan-')))
console.log('Isolated remote plan smoke', directory)
const studio = createDevelopmentSmoke(import.meta.url, { directory })
const path = join(directory, 'demo')
const file = join(path, 'STUDIO_HOME.md')
const profile = join(directory, 'user-data')
const source = `---
schema: studio-home/v2
project: demo
updated: 2026-12-31
---
# Demo
远程计划验收
## 项目概览
## 未来规划
### 待排期 · 检查 · 当前
- [ ] 核对 '引号'、$HOME 与 \`命令\`
- [ ] 第二项
**验收** 完成
### 待排期 · 发布
- [ ] 第三项
**验收** 下载
`
let page
try {
  await mkdir(path)
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  await writeFile(file, source)
  const { origin, token } = await startSmokeHost(directory, { cwd: path })
  const id = randomUUID()
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id, name: 'Test Mac', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      permissionMode: 'full',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  page = (await studio.launch()).page
  page.setDefaultTimeout(20000)
  const startup = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await startup.isVisible()) await startup.click()
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: id,
    workspaceId: path,
    path,
    endpointName: 'Test Mac',
  }
  await rememberOfflineProject(page, ref)
  await page.evaluate(async (ref) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    const { showWorkspaceHome } =
      await import('/src/features/workspace-open/workspace-home-navigation.ts')
    await openWorkspaceRef(ref, { confirmedRemote: true })
    if (!showWorkspaceHome(ref)) throw Error('Activation failed')
  }, ref)
  const plan = page.locator('.ph-plan')
  const jobs = plan.locator('.task-item')
  await jobs.nth(2).waitFor()
  await jobs.nth(0).click()
  await jobs.nth(2).click()
  assert.equal(await jobs.nth(0).getAttribute('aria-checked'), 'true')
  assert.equal(await readFile(file, 'utf8'), source, 'clicks must not write')
  await page.screenshot({ path: join(directory, 'draft.png') })
  await plan.getByRole('button', { name: '保存 (⌘S)' }).click()
  await plan.getByText('远端 Agent 正在写入').waitFor()
  await page.screenshot({ path: join(directory, 'saving.png') })
  const saved = plan.getByText('已保存并回读 STUDIO_HOME.md')
  await saved.or(plan.locator('.plan-banner.error')).first().waitFor({ timeout: 150000 })
  await page.screenshot({ path: join(directory, 'saved.png') })
  assert(await saved.isVisible(), await plan.innerText())
  assert.equal(
    await readFile(file, 'utf8'),
    source.replace('- [ ] 核对', '- [x] 核对').replace('- [ ] 第三项', '- [x] 第三项'),
  )
  assert.equal(await jobs.nth(2).getAttribute('aria-checked'), 'true')
  assert.equal(await plan.locator('.ph-notepad').count(), 0)
  console.log('Remote plan: two stages, one save, exact bytes and read-back passed')

  // A change made on the remote side after editing starts is never overwritten.
  await jobs.nth(1).click()
  const other = (await readFile(file, 'utf8')).replace('第二项', '远端改过')
  await writeFile(file, other)
  await plan.getByRole('button', { name: '保存 (⌘S)' }).click()
  await plan.getByText('未覆盖').first().waitFor()
  assert.equal(await readFile(file, 'utf8'), other)
  console.log('Remote plan: concurrent change kept, draft preserved')
} catch (error) {
  await page?.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
  throw error
} finally {
  try {
    await studio.stop()
  } finally {
    await endSmokeProcesses(directory)
    // Allow the disposable launcher to finish writing its shutdown log.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    if (process.env.KEEP) console.log('Kept', directory)
    else await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
