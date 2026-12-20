// DIARY_BUILD=<electron-vite output> node scripts/provider-key-copy-smoke.mjs
// Exercise the actual settings UI and IPC with fixture keys. Intercept only the OS clipboard write.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ||= 'out'
const root = await mkdtemp(join(tmpdir(), 'studio-copy-key-'))
console.log('Isolated test profile', root)
let session
try {
  session = await makeHome(root, 'test')
  const settings = join(session.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings, 'utf8')),
      provider: 'deepseek',
      apiFormat: 'anthropic',
      apiBaseUrl: 'https://api.deepseek.com/anthropic',
      modelName: 'deepseek-flash',
    }),
  )
  const records = {}
  function seed(id, name, fields = {}) {
    records[id] = {
      updatedAt: new Date().toISOString(),
      kind: 'api-key',
      fields: { apiKey: 'fixture-' + name, ...fields },
    }
  }
  seed('agent:default', 'main')
  seed('extension:deepseek-search:default', 'search')
  for (const provider of ['openai', 'anthropic', 'opencode-go']) {
    const id = 'agent:connection:' + provider
    seed(id, provider, {
      connection: JSON.stringify({
        id,
        provider,
        label: '测试账户',
        rev: 'v1',
        bindings: {},
        models: [],
      }),
    })
  }
  const folder = join(session.profile, 'credentials')
  await mkdir(folder)
  const file = join(folder, 'credentials.json')
  const data = JSON.stringify({ schemaVersion: 1, records })
  await writeFile(file, data, { mode: 0o600 })
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy', 'opencode'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const page = await session.launch({ HOME: session.home, PATH: bin + ':' + process.env.PATH })
  await session.app.evaluate(({ clipboard }) => {
    globalThis.writes = []
    clipboard.writeText = (value) => {
      if (globalThis.refuseWrite) throw Error(value)
      globalThis.writes.push(value)
    }
  })
  await firstUse(session, { disableAutomation: true })
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.locator('.settings-nav-item').filter({ hasText: '服务商与密钥' }).click()
  const detail = page.locator('.mc-detail')
  const copy = detail.locator('.mc-copy')
  const writes = () => session.app.evaluate(() => globalThis.writes)
  const check = async (name) => {
    await copy.waitFor()
    assert.equal(await copy.innerText(), '复制')
    await copy.click()
    await detail.getByRole('button', { name: '已复制', exact: true }).waitFor()
    assert.equal((await writes()).at(-1), 'fixture-' + name)
    assert(!(await detail.innerText()).includes('fixture-'))
  }
  await check('main')
  await detail.getByRole('button', { name: '搜索专用', exact: true }).click()
  await check('search')
  await detail.getByRole('button', { name: '复制', exact: true }).waitFor({ timeout: 3500 })
  await session.app.evaluate(() => {
    globalThis.refuseWrite = true
  })
  await copy.click()
  await detail.getByText(/复制密钥失败/).waitFor()
  assert(!(await detail.innerText()).includes('fixture-'))
  assert.deepEqual(await writes(), ['fixture-main', 'fixture-search'])
  await session.app.evaluate(() => {
    globalThis.refuseWrite = false
  })
  await check('search')
  for (const [label, provider] of [
    ['OpenAI', 'openai'],
    ['Anthropic', 'anthropic'],
    ['OpenCode Go', 'opencode-go'],
  ]) {
    await page.locator('.mc-nav button').filter({ hasText: label }).click()
    await check(provider)
  }
  assert.equal(await readFile(file, 'utf8'), data)
  console.log('PASS: selected API key, feedback, failure, retry and unchanged storage')
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
