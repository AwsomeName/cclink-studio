// Test-only Studio setup shared by both local experiments.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function openPicker(studio, profile, machineId, origin, token) {
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      permissionMode: 'strict',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  await writeFile(
    join(profile, 'codexhost/connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id: machineId, name: 'Fixture Mac', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  const page = (await studio.launch()).page
  page.setDefaultTimeout(20000)
  const first = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await first.isVisible()) await first.click()
  assert.equal(await page.evaluate(() => window.cclinkStudio.agent.getPermissionMode()), 'strict')
  return showPicker(page)
}

export async function showPicker(page) {
  await page.evaluate(async () =>
    (await import('/src/features/workspace-open/workspace-open-store.ts')).useWorkspaceOpenStore
      .getState()
      .show('codexhost'),
  )
  const address = page.getByLabel('搜索项目名或粘贴路径')
  await address.waitFor()
  return page
}

export async function verifyChild(page, machineId, parent, target, sha, opening = false) {
  if (!opening) {
    const address = page.getByLabel('搜索项目名或粘贴路径')
    await address.fill(target)
    await page.getByRole('button', { name: '检查并打开' }).click()
  }
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await page.locator('.status-remote-git').filter({ hasText: 'pilot' }).waitFor()
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: machineId,
    path: target,
    workspaceId: target,
  }
  const read = await page.evaluate(
    (ref) => window.cclinkStudio.git.readRemote({ ref, action: 'status' }),
    ref,
  )
  assert.equal(read.snapshot?.headOid, sha)
  const paths = await page.evaluate(async () =>
    (await import('/src/stores/open-projects-store.ts')).useOpenProjectsStore
      .getState()
      .openRemoteWorkspaceRefs.map((r) => r.path),
  )
  assert(!paths.includes(parent) && paths.includes(target))
}
