// Run after electron-vite build. The SMS endpoint and account are local fixtures.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome, writeDiary } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ||= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-account-')))
console.log('Isolated test profile:', root)
const calls = []
const avatarRequests = []
let avatarPath = '/portrait.svg'
let offline = false
const cloud = createServer(async (req, res) => {
  if (req.method === 'GET') {
    avatarRequests.push({ path: req.url, referrer: req.headers.referer })
    if (req.url !== '/portrait.svg') return res.writeHead(404).end()
    res.setHeader('Content-Type', 'image/svg+xml')
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="80" height="80">
      <rect width="40" height="40" fill="#a6d9f8"/>
      <circle cx="27" cy="12" r="6" fill="#ffda86"/>
      <path d="M0 29 14 8 30 30H0" fill="#244d98"/>
      <path d="m9 16 5-8 6 8-5-2-2 3-2-2" fill="#fff"/>
      <path d="M0 25Q14 29 23 21T40 18V40H0" fill="#118884"/>
      <path d="M0 24 40 34V40H0" fill="#153f55"/>
    </svg>`)
  }
  let body = ''
  for await (const chunk of req) body += chunk
  const input = JSON.parse(body)
  calls.push(input)
  const reply = (value) => res.end(JSON.stringify(value))
  if (offline) return reply({ code: 'UNAVAILABLE', message: '请稍后重试' })
  if (input.type === 'desktopSendSmsCode') return reply({ code: 'OK' })
  if (input.type === 'desktopLoginByPhone' && input.code !== '123456')
    return reply({ code: 'SMS_INVALID', message: '验证码错误' })
  if (!['desktopLoginByPhone', 'desktopRefresh'].includes(input.type))
    return reply({ code: 'UNEXPECTED' })
  reply({
    code: 'OK',
    data: {
      user: {
        id: 'test-account',
        imUserId: 'test-account',
        phone: input.phone ?? '13800000001',
        avatarUrl: avatarPath ? `http://localhost:${cloud.address().port}${avatarPath}` : '',
      },
      session: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresIn: 3600 },
      im: { userId: 'test-client', sdkAppId: 123, userSig: 'test-sig' },
    },
  })
})
let s
try {
  cloud.listen(0, 'localhost')
  await once(cloud, 'listening')
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = {
    CCLINK_API_URL: `http://localhost:${cloud.address().port}`,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
  }
  s = await makeHome(root, 'account', { browserAutomationMode: 'legacy-cdp' })
  const history = join(s.home, 'CCLink Studio', '我的空间')
  const now = new Date()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  const file = `${now.getFullYear()}/${mm}/${mm}${dd}_周${'日一二三四五六'[now.getDay()]}.md`
  await writeDiary(history, '个人计划', file, '# 今天\n本机日记\n')
  const p = await s.launch(env)
  await firstUse(s, { disableAutomation: true })
  const diary = p
    .locator('.personal-diary-home .tiptap[contenteditable=true]')
    .filter({ hasText: '本机日记' })
    .first()
  await diary.click()
  await p.keyboard.insertText('登录前的文字')
  const button = p.getByRole('button', { name: 'CCLink 登录 / 注册' })
  const dialog = p.locator('.cclink-account-dialog')
  const shot = async (name, page = p) => {
    if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], name + '.png') })
  }
  const checkPortrait = async (page, expected) => {
    const trigger = await page.locator('.cclink-account-trigger').boundingBox()
    const menu = await page.locator('.cclink-account-dialog[data-menu=true]').boundingBox()
    assert.ok(menu.y >= trigger.y + trigger.height && menu.x >= 0, '账号菜单应在顶栏下方且完整可见')
    assert.ok(
      Math.abs(menu.x + menu.width - trigger.x - trigger.width) < 1,
      '账号菜单应与入口右对齐',
    )
    const label = await page.locator('.cclink-account-heading p').boundingBox()
    const close = await page.locator('.cclink-account-close').boundingBox()
    assert.ok(label.x + label.width + 6 <= close.x, 'account details overlap close button')
    for (const [parent, size] of [
      ['.cclink-account-trigger', 22],
      ['.cclink-account-heading', 37],
    ]) {
      const avatar = page.locator(parent + ' .cclink-account-avatar')
      await avatar.waitFor()
      if (expected === 'loaded') {
        await avatar.locator('img').waitFor()
        assert.equal(await avatar.locator('img').evaluate((el) => el.naturalWidth), 80)
      } else {
        if (expected === 'broken') {
          await page.waitForFunction((selector) => {
            const image = document.querySelector(selector + ' img')
            return image?.complete && !image.naturalWidth
          }, parent)
        } else assert.equal(await avatar.locator('img').count(), 0)
        assert.equal(await avatar.innerText(), 'CC')
        assert.equal(await avatar.locator('img:visible').count(), 0)
      }
      const box = await avatar.boundingBox()
      assert.equal(box.width, size)
      assert.equal(box.height, size)
    }
    console.log('PASS toolbar and menu avatar:', expected)
  }
  for (const [width, theme] of [
    [1000, 'light'],
    [1390, 'dark'],
  ]) {
    await s.app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 800),
      width,
    )
    await p.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    await button.waitFor()
    assert.ok(
      await button.evaluate(
        (el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth,
      ),
    )
    await shot('entry-' + theme)
    await button.click()
    await dialog.getByLabel('手机号').waitFor()
    await shot('login-' + theme)
    await dialog.getByLabel('手机号').fill('13800000001')
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.match(await diary.innerText(), /登录前的文字/)
  }
  assert.equal(calls.length, 0)
  assert.equal(avatarRequests.length, 0)
  await button.click()
  const phone = dialog.getByLabel('手机号')
  assert.equal(await phone.inputValue(), '')
  await phone.fill('13800000001')
  await dialog.getByText('获取验证码').click()
  await dialog.getByText(/秒后重发/).waitFor()
  const code = dialog.getByLabel('短信验证码')
  await code.fill('111111')
  await dialog.getByText('登录 / 注册', { exact: true }).click()
  await dialog.getByText('验证码错误').waitFor()
  await code.fill('123456')
  await code.press('Enter')
  const account = (s) => s.page.getByRole('button', { name: /CCLink 账号菜单，尾号 0001/ })
  await account(s).click()
  await dialog.getByText('退出本机账号').waitFor()
  await checkPortrait(p, 'loaded')
  assert.ok(avatarRequests.some((r) => r.path === '/portrait.svg'))
  await shot('account')
  assert.equal(await dialog.getByText(/13800000001/).count(), 0)
  for (const width of [400, 740, 1390]) {
    await s.app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 800),
      width,
    )
    await p.waitForFunction((w) => innerWidth === w, width)
    const menu = await dialog.boundingBox()
    const trigger = await p.locator('.cclink-account-trigger').boundingBox()
    const bot = await p.locator('.app-topbar-bot-actions').boundingBox()
    const chat = await p.locator('.app-topbar-agent-actions').boundingBox()
    for (const group of [bot, chat]) {
      assert.equal(group.y, trigger.y, `顶栏分组未对齐 ${width}`)
      assert.equal(group.height, trigger.height, `顶栏分组高度不一致 ${width}`)
    }
    const gaps = [bot.x - trigger.x - trigger.width, chat.x - bot.x - bot.width]
    assert.deepEqual(gaps, width <= 740 ? [2, 2] : [10, 6], `顶栏分组间距异常 ${width}`)
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width, `账号菜单超出窗口 ${width}`)
    assert.ok(
      Math.abs(menu.x - Math.max(10, trigger.x + trigger.width - menu.width)) < 1,
      `账号菜单未跟随入口或避让左边界 ${width}`,
    )
  }
  await p.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  if (process.argv[2]) {
    const bar = await p.locator('.app-topbar-right').boundingBox()
    await p.screenshot({
      path: join(process.argv[2], 'topbar.png'),
      clip: { ...bar, height: bar.height + 46 },
    })
  }
  await p.keyboard.press('Tab')
  assert.ok(
    await p.locator('[data-bot-list-button]').evaluate((el) => el === document.activeElement),
  )
  await account(s).click()
  await dialog.getByRole('button', { name: 'CCLink', exact: true }).click()
  await p.getByText('连接 CCLink 远程服务', { exact: true }).waitFor()
  await account(s).click()
  await p.keyboard.press('Escape')
  await p.getByText('连接 CCLink 远程服务', { exact: true }).waitFor()
  await p.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  assert.match(await diary.innerText(), /登录前的文字/)
  const path = join(s.profile, 'cclink-remote', 'cclink-session.json')
  const data = await readFile(path, 'utf8')
  assert.equal(JSON.parse(data).accountOnly, true)
  assert.doesNotMatch(data, /test-access|test-sig|13800000001/)
  await s.close()
  offline = true
  const restored = await s.launch(env)
  await restored.getByText('CCLink · 离线').click()
  assert.equal(await restored.locator('.cclink-account-avatar').count(), 0)
  offline = false
  await restored
    .locator('.cclink-account-dialog')
    .getByRole('button', { name: '重试', exact: true })
    .click()
  await restored.locator('.cclink-account-dialog[data-menu=true]').waitFor()
  await checkPortrait(restored, 'loaded')
  await restored.getByText('退出本机账号', { exact: true }).click()
  await restored.getByText('确认退出本机').click()
  await restored.getByRole('button', { name: 'CCLink 登录 / 注册' }).waitFor()
  assert.equal(await restored.locator('.cclink-account-avatar').count(), 0)
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  assert.match(await restored.locator('.personal-diary-home').first().innerText(), /登录前的文字/)
  assert.deepEqual(
    calls.map((c) => c.type),
    [
      'desktopSendSmsCode',
      'desktopLoginByPhone',
      'desktopLoginByPhone',
      'desktopRefresh',
      'desktopRefresh',
    ],
  )
  for (const [suffix, path, expected] of [
    ['0002', '', 'empty'],
    ['0003', '/missing.svg', 'broken'],
  ]) {
    avatarPath = path
    await restored.getByRole('button', { name: 'CCLink 登录 / 注册' }).click()
    const form = restored.locator('.cclink-account-dialog')
    await form.getByLabel('手机号').fill('1380000' + suffix)
    await form.getByLabel('短信验证码').fill('123456')
    await form.getByText('登录 / 注册', { exact: true }).click()
    await restored.getByRole('button', { name: 'CCLink 账号菜单，尾号 ' + suffix }).click()
    await checkPortrait(restored, expected)
    await shot('account-' + expected, restored)
    await form.getByText('退出本机账号', { exact: true }).click()
    await form.getByText('确认退出本机').click()
    await restored.getByRole('button', { name: 'CCLink 登录 / 注册' }).waitFor()
    assert.equal(await restored.locator('.cclink-account-avatar').count(), 0)
  }
  assert.ok(avatarRequests.some((r) => r.path === '/missing.svg'))
  assert.ok(avatarRequests.every((r) => !r.referrer))
  assert.ok(calls.every((c) => !('device_id' in c) && !('device_name' in c)))
  await s.close()
  const unconfigured = await s.launch({ ...env, CCLINK_API_URL: 'off' })
  await unconfigured.getByRole('button', { name: 'CCLink 登录 / 注册' }).click()
  await unconfigured.getByText(/未配置 CCLink 托管远程服务/).waitFor()
  await unconfigured.getByText('继续在本机使用', { exact: true }).click()
  assert.match(
    await unconfigured.locator('.personal-diary-home').first().innerText(),
    /登录前的文字/,
  )
  console.log(
    'PASS account entry, SMS, retry, restore, logout, local diary and no remote registration',
  )
} catch (error) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(-800))
  throw error
} finally {
  await s?.close()
  cloud.close()
  await rm(root, { recursive: true, force: true })
}
