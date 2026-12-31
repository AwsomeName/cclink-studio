// Real Electron project rename from the strip menu, with an isolated profile and an offline remote.
import { makeHome } from './diary-acceptance-lib.mjs'
import { mkdir, readFile, writeFile, rm, mkdtemp, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { join } from 'node:path'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'project-rename-')))
let session
try {
  session = await makeHome(root, 'studio', { background: true })
  const paths = ['alpha', 'beta'].map((n) => join(session.home, n))
  for (const p of paths) await mkdir(p)
  const remote = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'test0',
    workspaceId: '/demo/gamma',
    path: '/demo/gamma',
    label: 'gamma',
  }
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      browserAutomationMode: 'legacy-cdp',
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: paths[0],
      claudeRuntimeSource: 'system',
    }),
  )
  const now = Date.now()
  await writeFile(
    join(session.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {
        global: {
          version: 1,
          workspaceId: 'global',
          workspaceKey: null,
          workspacePath: null,
          ownerKey: null,
          updatedAt: now,
          sections: {
            projectStrip: {
              version: 3,
              openProjectPaths: paths,
              openRemoteWorkspaceRefs: [remote],
            },
          },
        },
      },
      localWorkspaces: Object.fromEntries(
        paths.map((p) => [
          p,
          {
            workspaceKey: p,
            workspacePath: p,
            ownerKey: null,
            updatedAt: now,
            storage: 'fallback',
            projectId: null,
          },
        ]),
      ),
    }),
  )
  const launch = async () => {
    const page = await session.launch({
      HOME: session.home,
      CODEX_HOME: join(root, 'codex'),
      TMPDIR: root,
    })
    await page.locator('.project-strip-list .project-strip-item.active:enabled').waitFor()
    const wizard = page.getByRole('button', { name: '关闭首次使用' })
    if (await wizard.isVisible()) await wizard.click()
    return page
  }
  let page = await launch()
  const items = '.project-strip-list .project-strip-item'
  const label = (name) =>
    page.locator(items + ' .project-strip-label').getByText(name, { exact: true })
  const rename = async (from, to, key = 'Enter') => {
    await label(from).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    assert.equal(await input.inputValue(), from)
    await input.fill(to)
    if (process.env.SHOT && to === 'Alpha 改名') await page.screenshot({ path: process.env.SHOT })
    await page.keyboard.press(key)
    if (key === 'Enter') await label(to).waitFor()
  }
  const names = () => page.locator(items + ' .project-strip-label').allTextContents()
  await rename('alpha', '放弃', 'Escape')
  await page.keyboard.press('Escape')
  assert.deepEqual(await names(), ['alpha', 'beta', 'gamma'])
  await rename('alpha', 'Alpha 改名')
  await page.locator('.status-bar-workspace').getByText('Alpha 改名').waitFor()
  await rename('beta', 'Beta 后台')
  await rename('gamma', 'Gamma 远程')
  const expected = ['Alpha 改名', 'Beta 后台', 'Gamma 远程']
  assert.deepEqual(await names(), expected)
  // Renaming never switches projects or touches the folders.
  assert.equal(await page.locator(items + '.active').getAttribute('data-project-path'), paths[0])
  for (const p of paths) assert.ok((await stat(p)).isDirectory())
  const saved = JSON.parse(
    await readFile(join(paths[1], '.cclink-studio/workspace-settings.json'), 'utf8'),
  )
  assert.equal(saved.name, 'Beta 后台')
  await page.locator('.project-strip-space[aria-label="主机"]').click({ button: 'right' })
  assert.equal(await page.getByRole('menuitem', { name: '重命名', exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await session.close()
  page = await launch()
  await label('Beta 后台').waitFor()
  assert.deepEqual(await names(), expected)
  await page.getByRole('button', { name: '移除远程项目 Gamma 远程' }).click()
  await label('Gamma 远程').waitFor({ state: 'detached' })
  console.log('Local, background and remote rename, cancel, restart and close passed')
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
