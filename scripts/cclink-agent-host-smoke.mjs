// Real Electron + real npm download: turn on 允许远程访问这台电脑 in an isolated home, reach the
// pairing step, reject a malformed code, restart Studio, turn it off. No CCLink account involved.
//   pnpm build && DIARY_BUILD=out node scripts/cclink-agent-host-smoke.mjs [screenshot-dir]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const shots = process.argv[2]
if (shots) await mkdir(shots, { recursive: true })
const root = await makeRoot('.cclink-agent-host-')
const session = await makeHome(root, 'a', { browserAutomationMode: 'legacy-cdp' })
const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null)
const agentProcesses = () =>
  execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(join(root, 'a')) && line.includes('chatcc-agent'))

async function openPanel() {
  const page = await session.launch({ HOME: session.home })
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (await wizard.isVisible().catch(() => false)) await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.locator('.settings-nav-item', { hasText: 'CCLink' }).click()
  await page.getByRole('button', { name: '允许访问本机', exact: true }).click()
  await page
    .getByRole('switch', { name: '允许电脑或手机远程使用这台电脑' })
    .scrollIntoViewIfNeeded()
  return page
}

try {
  let page = await openPanel()
  const row = page.locator('.rd-agent')
  await row.getByText('未开启').waitFor()
  // ADR 0093: blank profile starts without claude-sdk; install the 1MB SDK via the proactive prompt first.
  const sdkNotice = row.locator('.rd-sdk-notice')
  await sdkNotice.getByText('远程使用 Claude 需补充 1 MB 组件').waitFor()
  await sdkNotice.getByRole('button', { name: '补充下载 (1MB)' }).click()
  await sdkNotice.waitFor({ state: 'hidden', timeout: 60_000 })
  await shot(page, '1-off')
  await row.getByRole('switch').click()
  const confirm = page.getByRole('alertdialog', { name: '确认开启远程访问' })
  await confirm.scrollIntoViewIfNeeded()
  await shot(page, '2-confirm')
  await confirm.getByRole('button', { name: '开启' }).click()
  await row.getByText(/等待配对/).waitFor({ timeout: 180_000 })
  const status = await page.evaluate(() => window.cclinkStudio.cclinkAgentHost.getStatus())
  const agent = join(
    session.profile,
    `agent-host/versions/${status.version}/lib/node_modules/chatcc-agent`,
  )
  assert.equal(
    JSON.parse(await readFile(join(agent, 'package.json'), 'utf8')).version,
    status.version,
  )
  for (const part of [
    'src/native/bin/chatcc-file-atomic',
    'node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
    '../node-pty/build/Release/spawn-helper',
  ])
    await access(join(agent, part))
  await page.getByLabel('配对码').fill('not-a-code')
  await page.getByRole('button', { name: '确认配对并授权', exact: true }).click()
  await page.getByText(/配对码格式不正确/).waitFor()
  await row.getByText('管理 Agent', { exact: true }).click()
  await row.getByText(/已是最新/).scrollIntoViewIfNeeded()
  await shot(page, '3-waiting-for-code')
  await session.close()

  page = await openPanel()
  const again = page.locator('.rd-agent')
  await again.getByText(/等待配对/).waitFor({ timeout: 60_000 })
  page.once('dialog', (dialog) => dialog.accept())
  await again.getByRole('switch').click()
  await again.getByText('未开启').waitFor()
  await session.close()
  assert.deepEqual(agentProcesses(), [])
  console.log(`PASS CCLink Agent ${status.version} downloaded, waiting for pairing, off again`)
  if (process.env.KEEP_SMOKE) console.log('KEPT', agent)
  else await rm(root, { recursive: true, force: true })
} catch (error) {
  await session.fail(error)
}
