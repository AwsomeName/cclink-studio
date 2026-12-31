// Real Electron project strip with an isolated profile and offline remote entries.
import { makeHome } from './diary-acceptance-lib.mjs'
import { mkdir, readFile, writeFile, rm, mkdtemp, realpath } from 'node:fs/promises'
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
  const drag = async (source, target, placement = 'before', cancel = false) => {
    const from = item(source),
      to = item(target)
    assert.equal(await from.getAttribute('draggable'), 'true')
    await from.hover()
    await page.mouse.down()
    // The strip may be narrower than its tabs. Hold at its edge until the target
    // leaves the auto-scroll zone or the strip cannot scroll further.
    const view = await page.locator('.project-strip-scroll').boundingBox()
    const ratio = placement === 'after' ? 0.75 : placement === 'gap' ? 0 : 0.25
    const zone = 32
    let box = await to.boundingBox()
    for (let i = 0, still = 0; i < 80 && still < 3; i++) {
      const x = box.x + box.width * ratio
      if (x > view.x + zone && x < view.x + view.width - zone) break
      const edge = x <= view.x + zone ? view.x + 6 : view.x + view.width - 6
      await page.mouse.move(edge + (i % 2), view.y + view.height / 2, { steps: 2 })
      const next = await to.boundingBox()
      still = next.x === box.x ? still + 1 : 0
      box = next
    }
    // Leaving the edge may still scroll. Measure again from the middle.
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2)
    await page.waitForTimeout(100)
    box = await to.boundingBox()
    const y = box.y + box.height / 2
    if (placement === 'gap') {
      // Move directly into the gap without first hovering over the insertion line.
      await page.mouse.move(box.x + box.width * 0.55, y, { steps: 8 })
      await page.mouse.move(Math.round(box.x - 1), y)
      await page
        .locator(selector + '.drop-before')
        .filter({ hasText: target })
        .waitFor()
    } else {
      await page.mouse.move(box.x + box.width * (placement === 'after' ? 0.75 : 0.25), y, {
        steps: 15,
      })
    }
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator(selector + '.dragging').waitFor({ state: 'hidden' })
  }
  await verify(a, d, b, c, e, f)
  await drag(e, c, 'gap')
  await verify(a, d, b, e, c, f)
  await drag(b, f, 'after')
  await verify(a, d, e, c, f, b)
  await drag(f, e)
  await verify(a, d, f, e, c, b)
  await drag(d, a)
  await verify(d, a, f, e, c, b)
  await drag(f, a)
  await verify(d, a, f, e, c, b)
  await drag(b, f, 'before', true)
  await verify(d, a, f, e, c, b)
  // Overshooting the last tab and releasing on the add button still means the end.
  const dragPastEnd = async (source) => {
    await item(source).hover()
    await page.mouse.down()
    const add = await page.locator('.project-strip-add').boundingBox()
    await page.mouse.move(add.x + add.width / 2, add.y + add.height / 2, { steps: 15 })
    await page.mouse.up()
    await page.locator(selector + '.dragging').waitFor({ state: 'hidden' })
  }
  await dragPastEnd(c)
  await verify(d, a, f, e, b, c)
  await dragPastEnd(b)
  await verify(d, a, f, e, c, b)
  // A pinned tab cannot leave its group.
  await dragPastEnd(d)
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
  await session.close()
  const file = join(session.profile, 'workspace-state.json')
  const snapshot = JSON.parse(await readFile(file, 'utf8'))
  const extra = Array.from({ length: 12 }, (_, i) => ({
    ...remotes[0],
    workspaceId: 'tail-' + i,
    label: 'sample-project-' + String(i).padStart(2, '0'),
    path: '/demo/tail-' + i,
  }))
  snapshot.workspaces.global.sections.projectStrip.openRemoteWorkspaceRefs.push(...extra)
  await writeFile(file, JSON.stringify(snapshot))
  page = await launch()
  const scroll = page.locator('.project-strip-scroll')
  const end = await scroll.evaluate((el) => {
    el.scrollLeft = el.scrollWidth
    return el.scrollLeft
  })
  assert.ok(end > 0)
  await drag(extra[11].label, extra[10].label)
  // A smooth scroll back to the active item starts after the order has changed.
  await page.waitForTimeout(800)
  assert.deepEqual(
    (await page.locator(selector + ' .project-strip-label').allTextContents()).slice(-2),
    [extra[11].label, extra[10].label],
  )
  assert.equal(await scroll.evaluate((el) => el.scrollLeft), end)
  console.log(
    'Mixed drag, gaps, pins, cancellation, restart, remote close and scroll position passed',
  )
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
