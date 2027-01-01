// DIARY_BUILD=<isolated electron-vite output> node scripts/remote-project-desktop-smoke.mjs
// Two offline CodexHost projects, one linked SSH address, and a real loopback RFB socket.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { firstUse } from './diary-acceptance-lib.mjs'
import { withDesktopSmoke } from './remote-desktop-smoke-fixture.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

const evidence = resolve(
  process.env.CCLINK_DESKTOP_EVIDENCE_DIR ||
    '.cache/agent-artifacts/remote-project-desktop-acceptance',
)
await mkdir(evidence, { recursive: true })

async function until(check, description) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(80)
  }
  throw new Error(description)
}

await withDesktopSmoke(async ({ s, launch, port, stats }) => {
  const id = randomUUID()
  const name = 'Acceptance Mac'
  const refs = ['Desktop A', 'Desktop B'].map((label, index) => ({
    kind: 'remote',
    transport: 'codexhost',
    endpointId: id,
    endpointName: name,
    workspaceId: '/demo/repo' + index,
    path: '/demo/repo' + index,
    label,
  }))
  const write = async (file, value) => {
    const path = join(s.profile, file)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, JSON.stringify(value), { mode: 0o600 })
  }
  const now = Date.now()
  await write('settings.json', {
    componentSetupPageSeenVersion: 99,
    browserAutomationMode: 'legacy-cdp',
    startupWorkspaceTarget: 'resume',
  })
  await write('codexhost/connections.json', {
    schemaVersion: 1,
    connections: [{ id, name, origin: 'http://127.0.0.1:1', token: randomUUID(), addedAt: now }],
  })
  await write('hosts/hosts.json', {
    version: 1,
    hosts: [
      {
        id: randomUUID(),
        name,
        source: 'manual',
        address: 'acceptance.local',
        port: 22,
        auth: 'key',
        lan: true,
        production: false,
        allowAi: false,
        note: '',
        links: { codexhost: id },
        createdAt: now,
        updatedAt: now,
      },
    ],
  })
  await write('workspace-state.json', {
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
          projectStrip: { version: 3, openProjectPaths: [], openRemoteWorkspaceRefs: refs },
        },
      },
    },
  })
  const file = join(s.profile, 'remote-desktop/devices.json')
  const catalog = async () => JSON.parse(await readFile(file, 'utf8'))
  let page
  const shot = async (label) =>
    page.screenshot({ path: join(evidence, label + '.png'), scale: 'css' })
  const button = () => page.locator('.remote-desktop-launch')
  const desk = () => page.locator('section.remote-desktop:not([hidden])')
  const select = async (index) => {
    const item = page.locator('.project-strip-item').filter({ hasText: refs[index].label })
    await item.waitFor()
    const dismiss = page.getByRole('button', { name: '关闭首次使用' }).first()
    if (await dismiss.isVisible()) await dismiss.click()
    if ((await item.getAttribute('aria-current')) !== 'page') await item.click()
    await page
      .locator('.toast-error')
      .or(page.locator('.project-strip-item.active').filter({ hasText: refs[index].label }))
      .first()
      .waitFor()
    if (await page.locator('.toast-error').count())
      throw Error(await page.locator('.toast-error').first().innerText())
    await page
      .locator('.project-strip-item.active')
      .filter({ hasText: refs[index].label })
      .waitFor()
    await button().waitFor()
  }
  const verifyStrip = async () => {
    const metrics = await button().evaluate((el) => {
      const bar = el.closest('.tab-bar')
      const shell = el.closest('.tab-strip-shell')
      const more = bar.querySelector('.tab-more-button').getBoundingClientRect()
      const split = bar.querySelector('.editor-group-action').getBoundingClientRect()
      const launch = el.getBoundingClientRect()
      return {
        shell: shell.clientWidth,
        tools: bar.querySelector('.tab-quick-tools').getBoundingClientRect().width,
        width: launch.width,
        clear:
          launch.right <= more.left + 1 &&
          more.right <= split.left + 1 &&
          split.right <= bar.getBoundingClientRect().right + 1,
      }
    })
    console.log('Tab strip:', metrics)
    assert.equal(metrics.width, 28)
    assert.equal(metrics.tools, 118)
    assert.ok(metrics.clear, 'desktop, create and split controls must not overlap')
  }
  const connected = async (count) => {
    await desk().locator('.remote-desktop-screen canvas').waitFor()
    await button().locator('.remote-desktop-dot.connected').waitFor()
    assert.equal(stats.opened, count)
  }
  try {
    page = await launch()
    await firstUse(s, {})
    await select(0)
    assert.equal(await button().count(), 1)
    assert.ok(await button().evaluate((el) => el.nextElementSibling?.matches('.tab-more-button')))
    await shot('01-entry')
    await button().click()
    const address = desk().getByLabel('主机名或 IP')
    await until(
      async () => (await address.inputValue()) === 'acceptance.local',
      'linked address did not prefill',
    )
    assert.equal(await desk().getByLabel('设备名称').inputValue(), name)
    assert.match(await desk().innerText(), /记为『Acceptance Mac』/)
    assert.equal(stats.opened, 0)
    await shot('02-prefill')
    await address.fill('127.0.0.1')
    await desk().locator('summary').click()
    await desk().getByLabel('屏幕共享端口').fill(String(port))
    await desk().getByRole('button', { name: '连接', exact: true }).click()
    await connected(1)
    await until(
      async () => Boolean((await catalog()).hostBindings['codexhost:' + id]),
      'no verified binding',
    )
    const data = await catalog()
    assert.equal(data.hostBindings['codexhost:' + id], data.devices[0].id)
    assert.deepEqual(Object.keys(data.devices[0]).sort(), [
      'createdAt',
      'host',
      'id',
      'name',
      'port',
      'updatedAt',
    ])
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.doesNotMatch(JSON.stringify(data), /password|token|credential/i)
    await verifyStrip()
    await shot('03-connected')
    console.log('PASS first confirmation, RFB connection and local binding')
    await createFromTabMenu(page, '连接其他 VNC…')
    await desk().getByText('连接 VNC 桌面').waitFor()
    await button().click()
    await connected(1)
    assert.equal(stats.closed, 0)
    await page.locator('.tab:not(.remote-desktop-live):not(.pinned)').last().click()
    await page.getByRole('button', { name: '向右拆分' }).click()
    await page.locator('[data-group-side=right] .remote-desktop-launch.icon-only').waitFor()
    assert.equal(await button().count(), 1)
    assert.equal(await button().innerText(), '')
    assert.match(await button().getAttribute('aria-label'), /已连接/)
    await button().click()
    await page.locator('[data-group-side=left].focused .remote-desktop-live').waitFor()
    assert.equal(stats.opened, 1)
    assert.equal(stats.closed, 0)
    await verifyStrip()
    await shot('04-split')
    await page.getByRole('button', { name: '合并分栏' }).first().click()
    await page.locator('[data-group-side=right]').waitFor({ state: 'detached' })
    await button().click()
    await connected(1)
    console.log('PASS switch back and activate left from right on the original socket')
    const live = page.locator('.tab.remote-desktop-live')
    await live.hover()
    await live.locator('.tab-close').click()
    await until(() => stats.closed === 1, 'closing desktop did not disconnect')
    await button().click()
    await connected(2)
    await shot('05-reopened')
    await select(1)
    await button().locator('.remote-desktop-dot.parked').waitFor()
    await button().click()
    await page.locator('.project-strip-item.active').filter({ hasText: refs[0].label }).waitFor()
    await connected(2)
    assert.equal(await page.locator('section.remote-desktop').count(), 2)
    assert.equal(stats.closed, 1)
    await shot('06-second-project')
    console.log(
      'PASS reopen and second project returns to the first project on the original socket',
    )
    await s.close()
    await until(() => stats.closed === 2, 'quit did not close sockets')
    page = await launch()
    await select(0)
    await desk().getByText('连接 VNC 桌面').waitFor()
    await until(
      async () => (await desk().getByLabel('主机名或 IP').inputValue()) === '127.0.0.1',
      'restored form missing address',
    )
    assert.equal(stats.opened, 2)
    await shot('07-restored')
    await button().click()
    await connected(3)
    await shot('08-reconnected')
    console.log('PASS restart restores idle form and waits for explicit click')
  } catch (error) {
    if (page && !page.isClosed()) {
      console.log((await page.locator('body').innerText()).slice(0, 1700))
      await shot('failure')
    }
    throw error
  }
})
