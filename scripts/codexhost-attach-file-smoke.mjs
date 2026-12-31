// Real Electron + isolated CodexHost: paste local files into a remote conversation draft.
// Build first: npx electron-vite build (or set DIARY_BUILD to another output directory).
// Sends no message and starts no AI. The Host token stays in the disposable profile.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { endSmokeProcesses, startSmokeHost } from './codexhost-smoke-processes.mjs'

await mkdir(resolve('.cache'), { recursive: true })
const root = await realpath(await mkdtemp(resolve('.cache/attach-smoke-')))
process.env.DIARY_BUILD ??= 'out'
let session
try {
  // The Host must use its default data folder; `host` lets the cleanup recognise its processes.
  const hostHome = join(root, 'remote-home')
  await mkdir(join(hostHome, '.codexhost'), { recursive: true })
  await symlink(join(hostHome, '.codexhost'), join(root, 'host'))
  const project = join(hostHome, 'project')
  await mkdir(project)
  await writeFile(join(project, 'README.md'), '# remote\n')
  const host = await startSmokeHost(root, { cwd: project, env: { ...process.env, HOME: hostHome } })

  session = await makeHome(root, 'studio', {
    background: true,
    browserAutomationMode: 'legacy-cdp',
  })
  const files = [join(session.home, '报价 单.pdf'), join(session.home, 'data.bin')]
  const contents = [randomBytes(300_001), randomBytes(9 * 1024 * 1024 + 7)]
  await Promise.all(files.map((file, i) => writeFile(file, contents[i])))
  await mkdir(join(session.profile, 'codexhost'))
  await writeFile(
    join(session.profile, 'codexhost/connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id: randomUUID(), name: 'Acceptance Mac', ...host, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  const p = await session.launch({ HOME: session.home, CODEX_HOME: join(root, 'codex') })
  const close = p.getByRole('button', { name: '关闭首次使用' }).first()
  if (await close.isVisible()) await close.click()
  await p.getByRole('button', { name: '新建或打开项目' }).click()
  await p.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await p.getByRole('button', { name: /CodexHost 远程/ }).click()
  await p.getByLabel('搜索项目名或粘贴路径').fill(project)
  await p.getByRole('button', { name: '检查并打开' }).click()
  const panel = p.locator('.chs-panel')
  await panel.locator('.agent-panel-status', { hasText: '已连接' }).waitFor()
  console.log('PASS remote project opened')

  await session.app.evaluate(({ dialog }) => {
    globalThis.confirmations = []
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (options.title !== '附加本机文件') return { response: options.cancelId ?? 1 }
      globalThis.confirmations.push(options.message + '\n' + options.detail)
      return { response: globalThis.confirmations.length === 1 ? 1 : 0 }
    }
  })
  // Real disk-backed Chromium Files. Only the paste event is synthesized.
  const picker = panel.locator('.agent-composer-menu-wrap input[type=file]').first()
  const paste = async () => {
    await picker.evaluate((el) =>
      el.addEventListener(
        'change',
        (e) => {
          e.stopImmediatePropagation()
          const data = new DataTransfer()
          for (const f of el.files) data.items.add(f)
          document
            .querySelector('.chs-panel .agent-input')
            .dispatchEvent(
              new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
            )
          el.value = ''
        },
        { once: true, capture: true },
      ),
    )
    await picker.setInputFiles(files)
  }
  const confirmed = async (count) => {
    for (let i = 0; i < 100; i++) {
      if ((await session.app.evaluate(() => globalThis.confirmations.length)) === count) return
      await p.waitForTimeout(50)
    }
    throw Error('Confirmation not shown')
  }
  await panel.locator('.agent-input').fill('请看')
  const pills = panel.locator('.agent-input .reference-pill')
  await paste()
  await confirmed(1)
  await p.waitForTimeout(300)
  assert.equal(await pills.count(), 0)
  console.log('PASS cancel uploads nothing')

  await paste()
  await confirmed(2)
  await pills.nth(1).waitFor()
  await panel.locator('.agent-upload-progress').waitFor({ state: 'detached' })
  assert.match(
    (await session.app.evaluate(() => globalThis.confirmations))[1],
    /上传到“Acceptance Mac”/,
  )
  for (let i = 0; i < files.length; i++) {
    const pill = pills.nth(i)
    await pill.locator('.reference-link').hover()
    const preview = await p.locator('.reference-preview').innerText()
    const path = /引用\d+ · (\/.+)/.exec(preview)[1].trim()
    assert(path.startsWith(join(hostHome, '.codexhost/web/attachments/files/')), path)
    assert((await readFile(path)).equals(contents[i]), 'Remote copy differs')
    assert.equal(await pill.getAttribute('data-status'), 'ready')
    await p.mouse.move(0, 0)
    await p.locator('.reference-preview').waitFor({ state: 'detached' })
  }
  await panel.locator('[data-agent-action="send"]:enabled').waitFor()
  if (process.argv[2]) await p.screenshot({ path: resolve(process.argv[2]) })
  console.log(
    'PASS both files are on the remote computer byte for byte and referenced in the draft',
  )
} catch (error) {
  if (session?.page) {
    console.log((await session.page.locator('body').innerText()).slice(-1500))
    if (process.argv[2]) await session.page.screenshot({ path: resolve(process.argv[2]) })
  }
  throw error
} finally {
  await session?.close().catch(() => undefined)
  await endSmokeProcesses(root)
  await rm(root, { recursive: true, force: true })
}
