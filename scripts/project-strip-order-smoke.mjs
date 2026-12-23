// Real Electron project strip with an isolated profile and offline remote entries.
import { makeHome } from './diary-acceptance-lib.mjs'
import { mkdir, writeFile, rm, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { join } from 'node:path'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'strip-order-')))
let session
console.log(root)
try {
  session = await makeHome(root, 'studio', { background: true })
  const paths = ['产品设计', '调研笔记', '工作台'].map((n) => join(session.home, n))
  for (const p of paths) await mkdir(p)
  const remotes = ['demo-cloud', 'studio-demo', 'app-demo'].map((label, i) => ({
    kind: 'remote',
    transport: i === 2 ? 'cclink' : 'codexhost',
    endpointId: 'test' + i,
    workspaceId: 'demo' + i,
    path: '/demo/' + label,
    label,
  }))
  const strip = {
    version: 3,
    openProjectPaths: paths,
    openRemoteWorkspaceRefs: remotes,
    pinnedWorkspaceKeys: [paths[0], 'codexhost://test0/demo0'],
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
          updatedAt: Date.now(),
          sections: { projectStrip: strip },
        },
      },
      localWorkspaces: Object.fromEntries(
        paths.map((p) => [
          p,
          {
            workspaceKey: p,
            workspacePath: p,
            ownerKey: null,
            updatedAt: Date.now(),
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
  const [a, b, c] = paths.map((path) => path.split('/').at(-1))
  const [d, e, f] = remotes.map((ref) => ref.label)
  const selector = '.project-strip-list .project-strip-item'
  const item = (label) => page.locator(selector).filter({ hasText: label })
  const verify = async (...expected) => {
    const actual = await page.locator(selector + ' .project-strip-label').allTextContents()
    assert.deepEqual(actual, expected)
    assert.equal(
      await page.locator(selector + '.active').getAttribute('data-project-path'),
      paths[0],
    )
    console.log(actual.join(' | '))
  }
  const drag = async (source, target, after = false, cancel = false) => {
    const from = item(source),
      to = item(target)
    assert.equal(await from.getAttribute('draggable'), 'true')
    await from.hover()
    await page.mouse.down()
    const box = await to.boundingBox()
    await page.mouse.move(box.x + box.width * (after ? 0.75 : 0.25), box.y + box.height / 2, {
      steps: 15,
    })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator(selector + '.dragging').waitFor({ state: 'hidden' })
  }
  await verify(a, d, b, c, e, f)
  await drag(e, c)
  await verify(a, d, b, e, c, f)
  await drag(b, f, true)
  await verify(a, d, e, c, f, b)
  await drag(f, e)
  await verify(a, d, f, e, c, b)
  await drag(d, a)
  await verify(d, a, f, e, c, b)
  await drag(f, a)
  await verify(d, a, f, e, c, b)
  await drag(b, f, false, true)
  await verify(d, a, f, e, c, b)
  await session.close()
  page = await launch()
  await verify(d, a, f, e, c, b)
  await page.getByRole('button', { name: '移除远程项目 ' + f }).click()
  await item(f).waitFor({ state: 'detached' })
  await verify(d, a, e, c, b)
  await item(e).click()
  await page
    .locator(selector + '.active:enabled')
    .filter({ hasText: e })
    .waitFor()
  await page.getByRole('button', { name: '移除远程项目 ' + e }).click()
  await item(e).waitFor({ state: 'detached' })
  assert.equal(await page.locator(selector + '.active').getAttribute('data-project-path'), paths[2])
  console.log('Mixed drag, pins, cancellation, restart and remote close passed')
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
