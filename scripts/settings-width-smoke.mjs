// Real Electron check: every settings surface (Studio 设置, 项目设置, Bot 设置) fills its
// available width, and Studio 设置 keeps its left edge between sections. Simulated data only.
//   pnpm exec electron-vite build --outDir .cache/settings-width-build && \
//     DIARY_BUILD=.cache/settings-width-build node scripts/settings-width-smoke.mjs [screenshot-dir]
import { openBotList } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const shots = process.argv[2]
if (shots) await mkdir(shots, { recursive: true })
const root = await makeRoot('.cclink-settings-width-')
const session = await makeHome(root, 'a', { browserAutomationMode: 'legacy-cdp' })
const problems = []
const deadline = setTimeout(() => {
  console.error('FAIL timed out')
  session.app?.process().kill()
  process.exit(1)
}, 180_000)
const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null)
const resize = async (page, width, height = 850) => {
  await session.app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
    [width, height],
  )
  await page.waitForTimeout(500)
}
// Content boxes of the column's blocks, plus any sideways overflow of the scroller.
const measure = (scroller, blocks) =>
  scroller.evaluate((el, selector) => {
    const padding = getComputedStyle(el)
    const inset = parseFloat(padding.paddingLeft)
    const leftEdge = el.getBoundingClientRect().left + el.clientLeft + inset
    const available = el.clientWidth - inset - parseFloat(padding.paddingRight)
    const boxes = [...el.querySelectorAll(selector)]
      .map((node) => {
        const rect = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        const left = rect.left + parseFloat(style.paddingLeft)
        return {
          left: Math.round(left),
          width: Math.round(rect.right - parseFloat(style.paddingRight) - left),
          height: rect.height,
        }
      })
      .filter((box) => box.width > 0 && box.height > 0)
    return {
      columns: [...new Set(boxes.map((box) => `${box.left}+${box.width}`))],
      expected: `${Math.round(leftEdge)}+${Math.round(available)}`,
      fits:
        boxes.length > 0 &&
        boxes.every(
          (box) => Math.abs(box.left - leftEdge) <= 1 && Math.abs(box.width - available) <= 1,
        ),
      overflow: el.scrollWidth - el.clientWidth,
    }
  }, blocks)
const check = (name, result) => {
  if (!result.fits)
    problems.push(`${name}: expected ${result.expected}, got ${result.columns.join(' | ')}`)
  if (result.overflow > 0) problems.push(`${name}: overflows by ${result.overflow}px`)
}

try {
  // Background jobs must not reach the real CLIs and spend the user's quota.
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy', 'opencode'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const page = await session.launch({ PATH: `${bin}:${process.env.PATH}` })
  await firstUse(session, { disableAutomation: true })

  await page.getByRole('button', { name: '项目设置', exact: true }).last().click()
  await page.getByRole('region', { name: '项目基本信息' }).waitFor()
  await page.waitForTimeout(800)
  const project = page.locator('.project-settings-page')
  for (const width of [2000, 1280, 820, 530]) {
    await resize(page, width)
    assert(await project.isVisible(), `Project settings disappeared at ${width}px`)
    const result = await measure(project, ':scope > .workspace-settings-form')
    check(`${width}-项目设置`, result)
    console.log(`项目设置 ${width}: ${result.columns}`)
    await shot(page, `${width}-project-settings`)
  }

  await resize(page, 1280)
  const bot = await page.evaluate(() =>
    window.cclinkStudio.ownerProfiles.create({
      name: '宽度验收',
      level: 'full',
      workspaceHome: { kind: 'personal' },
      roleRef: null,
      duty: '',
      avatar: { glyph: '验', color: 'blue' },
    }),
  )
  await page.reload()
  await openBotList(page)
  await page.locator(`[data-owner-contact="${bot.id}"]`).click()
  await page.locator('[data-owner-desk]').getByLabel('Bot 主聊天菜单').click()
  await page
    .locator(`[data-owner-desk="${bot.id}"]`)
    .getByRole('button', { name: '宽度验收 · 设置' })
    .click()
  const botBody = page.locator(`[data-owner-settings="${bot.id}"]`)
  await botBody.waitFor()
  await botBody.getByRole('button', { name: '编辑资料', exact: true }).click()
  // A very narrow multi-tab strip must not oscillate between showing and hiding +N.
  for (const width of [2400, 1280, 820, 640, 530, 1280]) {
    await resize(page, width)
    assert(await botBody.isVisible(), `Bot settings disappeared at ${width}px`)
    const editor = botBody.locator('.own-profile-edit')
    const fills = await editor.evaluate((el) => {
      const section = el.parentElement
      return Math.abs(el.offsetWidth - section.clientWidth) <= 1 && el.scrollWidth <= el.clientWidth
    })
    if (!fills) problems.push(`${width}-Bot profile editor does not fit its section`)
    const result = await measure(botBody, ':scope > *')
    check(`${width}-Bot 设置`, result)
    console.log(`Bot 设置 ${width}: ${result.columns}`)
    await shot(page, `${width}-bot-settings`)
  }

  // My Space has a fixed short title and does not render the Git sync setup form.
  const longName = 'width-' + 'abcdefgh'.repeat(8)
  const folder = join(session.home, longName)
  await mkdir(join(folder, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(folder, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: longName, type: 'general' }),
  )
  await session.pickDirectory(folder)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开文件夹 · 从本地文件夹打开已有项目/ }).click()
  await page.locator(`[data-project-path="${folder}"]`).first().waitFor()
  await page.getByRole('button', { name: '项目设置', exact: true }).last().click()
  await project.locator('.project-sync-scope').waitFor()
  await project.locator('.project-sync-advanced summary').click()
  await project.getByRole('button', { name: '新建提醒', exact: true }).click()
  await project.getByLabel('开始日期').waitFor()
  for (const width of [1280, 820, 530]) {
    await resize(page, width)
    const result = await measure(project, ':scope > .workspace-settings-form')
    check(`${width}-长项目名`, result)
    console.log(`长项目名与同步设置 ${width}: ${result.columns}`)
  }

  const settingsButton = page.getByRole('button', { name: 'Studio 设置', exact: true })
  for (const width of [801, 800, 640, 440, 530]) {
    await resize(page, width)
    const reachable = await settingsButton.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      return [rect.left + 4, rect.right - 4].every((x) =>
        button.contains(document.elementFromPoint(x, rect.top + rect.height / 2)),
      )
    })
    assert(reachable, `Studio settings button obscured at ${width}px`)
  }
  await settingsButton.click()
  const items = page.locator('.settings-nav-item')
  await items.first().waitFor()
  for (const [width, height] of [
    [2000, 850],
    [1280, 1400],
    [900, 850],
    [640, 850],
    [530, 850],
  ]) {
    await resize(page, width, height)
    const columns = new Set()
    const titles = new Map()
    for (let i = 0; i < (await items.count()); i++) {
      await items.nth(i).click()
      await page.waitForTimeout(250)
      const content = page.locator('.settings-content')
      const section = await content.getAttribute('data-section')
      const name = `${width}-${section}`
      if (['provider-keys', 'agent-models', 'search-service'].includes(section)) {
        const detail = content.locator('.mc-detail')
        await detail.waitFor()
        const fits = await detail.evaluate((el) => {
          const fieldset = el.parentElement.getBoundingClientRect()
          const rect = el.getBoundingClientRect()
          return Math.abs(fieldset.right - rect.right) <= 1 && el.scrollWidth <= el.clientWidth
        })
        if (!fits) problems.push(`${name}: provider detail does not fit`)
      }
      // Folded groups included: every row's content must line up with the block that holds it.
      const stray = await content.evaluate((el) => {
        el.querySelectorAll('details').forEach((details) => (details.open = true))
        return [...el.querySelectorAll('.settings-row')].filter((row) => {
          const rect = row.getBoundingClientRect()
          const parent = row.parentElement.getBoundingClientRect()
          const style = getComputedStyle(row)
          return (
            Math.abs(rect.left + parseFloat(style.paddingLeft) - parent.left) > 2 ||
            Math.abs(rect.right - parseFloat(style.paddingRight) - parent.right) > 2
          )
        }).length
      })
      if (stray) problems.push(`${name}: ${stray} rows are out of line`)
      // Include nested content that can be narrower than its full-width wrapper.
      const result = await measure(content, ':scope > *, .own-settings, .connections-layout')
      check(name, result)
      result.columns.forEach((column) => columns.add(column))
      const title = await content.evaluate((el) => {
        const rect = el.querySelector('h1, h2').getBoundingClientRect()
        return Math.round(
          rect.top + el.scrollTop + rect.height / 2 - el.getBoundingClientRect().top,
        )
      })
      titles.set(name, title)
      await shot(page, name)
      if (section === 'reminders') {
        await content.getByRole('button', { name: '新建提醒', exact: true }).click()
        await content.getByLabel('开始日期').waitFor()
        check(name + '-form', await measure(content, ':scope > *'))
      }
      if (section === 'shortcuts') {
        const gap = await content
          .locator('.keybindings-toolbar:has(.keybindings-search)')
          .evaluate((bar) => {
            const search = bar.querySelector('.keybindings-search-box').getBoundingClientRect()
            const next = bar.querySelector('.keybindings-scope-select').getBoundingClientRect()
            if (Math.abs(next.top - search.top) > 12) return 0
            return next.left - search.right - parseFloat(getComputedStyle(bar).columnGap)
          })
        if (Math.abs(gap) > 1) problems.push(`${name}: unused search space ${gap}px`)
      }
      if (section === 'connections') {
        const services = await content.locator('.connections-services button').all()
        assert(services.length > 0, 'No connection services rendered')
        for (const service of services) {
          await service.click()
          const detail = content.locator('.connections-detail')
          await detail.waitFor()
          const fits = await detail.evaluate((el) => {
            const layout = el.parentElement.getBoundingClientRect()
            const rect = el.getBoundingClientRect()
            return Math.abs(rect.right - layout.right) <= 1 && el.scrollWidth <= el.clientWidth
          })
          if (!fits) problems.push(`${name}: service ${await service.innerText()} does not fit`)
        }
      }
      if (section === 'agent-capabilities') {
        await content
          .locator('.agent-module-expand[title="展开工具列表"]')
          .evaluateAll((buttons) => {
            for (const button of buttons) button.click()
          })
        await content.locator('.agent-capabilities-add-button').click()
        await content.locator('.agent-mcp-form').waitFor()
        check(name + '-expanded', await measure(content, ':scope > *'))
      }
      if (section === 'codexhost') {
        await content.getByRole('button', { name: '＋ 添加主机' }).click()
        const dialog = page.locator('.cs-connect-dialog')
        const fits = await dialog.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return (
            rect.left >= 0 && rect.right <= window.innerWidth && el.scrollWidth <= el.clientWidth
          )
        })
        if (!fits) problems.push(`${name}: host dialog does not fit`)
        await dialog.getByRole('button', { name: '取消' }).click()
      }
      if (section === 'model-usage')
        assert.equal(
          await content.getByText(/^0 次调用/).count(),
          1,
          'the check must not make real model calls',
        )
    }
    console.log(`window ${width}: ${await items.count()} sections, columns ${[...columns]}`)
    const tops = [...titles.values()]
    console.log(`title centres ${Math.min(...tops)}-${Math.max(...tops)}px`)
    if (Math.max(...tops) - Math.min(...tops) > 4)
      problems.push(`window ${width}: titles jump ${JSON.stringify([...titles])}`)
    if (columns.size !== 1) problems.push(`window ${width}: sections do not share one left edge`)
  }
  assert.deepEqual(problems, [], 'settings surfaces must fill the available width')
  console.log('PASS settings surfaces fill the available width')
  clearTimeout(deadline)
  await session.close()
  await rm(root, { recursive: true, force: true })
} catch (error) {
  clearTimeout(deadline)
  await session.fail(error).finally(() => rm(root, { recursive: true, force: true }))
}
