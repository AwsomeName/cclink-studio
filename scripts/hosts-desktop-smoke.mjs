// DIARY_BUILD=.cache/hosts-desktop-build node scripts/hosts-desktop-smoke.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { firstUse } from './diary-acceptance-lib.mjs'
import { installFakeSsh } from './hosts-smoke-fixture.mjs'
import { withDesktopSmoke } from './remote-desktop-smoke-fixture.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await delay(80)
  }
  throw Error(message)
}

await withDesktopSmoke(async ({ s, launch, port, stats }) => {
  const bin = join(s.home, 'bin')
  const log = join(s.home, 'ssh.log')
  await mkdir(bin)
  await installFakeSsh(bin, log)
  const now = Date.now()
  const id = randomUUID()
  const second = randomUUID()
  const write = async (file, data) => {
    const path = join(s.profile, file)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, JSON.stringify(data), { mode: 0o600 })
  }
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: id,
    endpointName: 'Linked',
    path: '/demo',
    workspaceId: '/demo',
    label: 'Linked project',
  }
  await write('codexhost/connections.json', {
    schemaVersion: 1,
    connections: [
      { id, name: 'Linked', origin: 'http://127.0.0.1:1', token: randomUUID(), addedAt: now },
      {
        id: second,
        name: 'Fresh Mac',
        origin: 'http://studio-desktop-smoke.local:1',
        token: randomUUID(),
        addedAt: now,
      },
    ],
  })
  await write('hosts/hosts.json', {
    version: 1,
    hosts: [
      {
        id: randomUUID(),
        name: 'Studio Mac',
        source: 'manual',
        address: 'desktop.example.org',
        port: 22,
        auth: 'key',
        lan: false,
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
          projectStrip: { version: 3, openProjectPaths: [], openRemoteWorkspaceRefs: [ref] },
        },
      },
    },
  })
  const page = await launch({ PATH: bin + ':' + process.env.PATH })
  try {
    await firstUse(s, {})
    const entry = page.locator('.project-strip').getByRole('button', { name: '主机', exact: true })
    const row = (name) => page.locator('.hosts-sidebar .hosts-row').filter({ hasText: name })
    const desk = page.locator('section.remote-desktop:not([hidden])')
    const live = page.locator('.tab.remote-desktop-live')
    const strip = page.locator('.tab-bar .remote-desktop-launch')
    const same = async () => {
      await desk.locator('.remote-desktop-screen canvas').waitFor()
      await strip.locator('.remote-desktop-dot.connected').waitFor()
      assert.deepEqual(stats, { opened: 1, closed: 0 })
    }
    await entry.click()
    await row('Studio Mac').click()
    await strip.waitFor()
    await page.locator('.hosts-hero .remote-desktop-launch').click()
    const address = desk.getByLabel('主机名或 IP')
    await desk.getByText(/VNC 通常不加密/).waitFor()
    assert.equal(await address.inputValue(), 'desktop.example.org')
    assert.equal(stats.opened, 0)
    await address.fill('127.0.0.1')
    await desk.locator('summary').click()
    await desk.getByLabel('屏幕共享端口').fill(String(port))
    await desk.getByRole('button', { name: '连接', exact: true }).click()
    await same()
    await row('Fresh Mac').click()
    await page.locator('.tab-more-button .tab-background-dot').waitFor()
    assert.equal(await desk.count(), 0)
    await page.locator('.tab-more-button:visible').click()
    await page.getByRole('menuitem', { name: /Studio Mac/ }).click()
    await same()
    console.log('PASS SSH host, explicit public address confirmation and host switching')
    const project = page.locator('.project-strip-item').filter({ hasText: ref.label })
    await project.click()
    await page.locator('.project-strip-item.active').filter({ hasText: ref.label }).waitFor()
    await createFromTabMenu(page, '连接其他 VNC…')
    await desk.getByText('连接 VNC 桌面').waitFor()
    await page.getByRole('button', { name: '向右拆分' }).click()
    await page.locator('[data-group-side=right] .remote-desktop-launch.icon-only').waitFor()
    assert.equal(
      await page.locator('[data-group-side=left] section.remote-desktop[hidden] canvas').count(),
      1,
    )
    await entry.click()
    await same()
    await project.click()
    await page.locator('.project-strip-item.active').filter({ hasText: ref.label }).waitFor()
    await strip.click()
    await row('Studio Mac').waitFor()
    await same()
    console.log('PASS split project and linked project reuse the host socket')
    await live.hover()
    await live.locator('.tab-close').click()
    await until(() => stats.closed === 1, 'closing host Tab did not disconnect')
    await row('Fresh Mac').click()
    await strip.click()
    await desk.getByText('连接 VNC 桌面').waitFor()
    await desk.getByLabel('本机设备').selectOption({ label: 'Studio Mac · 127.0.0.1' })
    await desk.getByRole('button', { name: '连接', exact: true }).click()
    await strip.locator('.remote-desktop-dot.connected').waitFor()
    assert.deepEqual(stats, { opened: 2, closed: 1 })
    await page.getByRole('button', { name: '新建 SSH 终端' }).click()
    const dialog = page.getByRole('dialog')
    assert.equal(await dialog.getByLabel(/主机名称/).inputValue(), 'Fresh Mac')
    assert.equal(await dialog.getByLabel(/主机地址/).inputValue(), 'studio-desktop-smoke.local')
    assert.equal(await dialog.getByLabel(/环境标注/).inputValue(), 'lan')
    assert.equal(await dialog.getByLabel(/关联 CodexHost/).inputValue(), second)
    await dialog.getByRole('button', { name: '保存并连接' }).click()
    await dialog.waitFor({ state: 'detached' })
    await until(
      async () =>
        (await readFile(log, 'utf8').catch(() => '')).includes('studio-desktop-smoke.local'),
      'fake SSH did not start',
    )
    await page.locator('.xterm:visible').first().waitFor()
    assert.equal(await page.locator('.tab-bar [role=tab]').count(), 3)
    await live.click()
    await desk.locator('.remote-desktop-screen canvas').waitFor()
    assert.deepEqual(stats, { opened: 2, closed: 1 })
    const saved = JSON.parse(
      await readFile(join(s.profile, 'hosts/hosts.json'), 'utf8'),
    ).hosts.find((host) => host.links.codexhost === second)
    assert.equal(saved.allowAi, false)
    console.log(
      'PASS immediate close, SSH prefill, scope migration and terminal start without AI grant',
    )
  } catch (error) {
    await s.fail(error)
  }
})
