#!/usr/bin/env node
// Owner runtime (ADR 0039) end to end in a real Electron window: an Owner drafts an agreement,
// it is confirmed, the affair's Tab is closed, and the main process alone dispatches execution
// session A, checks its receipts and delivers. Needs a signed-in Codex (or the runtime Owner
// settings pick) and public GitHub access.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-runtime-research-smoke.mjs
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-runtime-')
const s = await makeHome(root, 'runtime')
const step = (name) => console.log('✓ ' + name)
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const read = (page, id) => page.evaluate((x) => window.cclinkStudio.ownerDirectories.get(x), id)
async function until(page, id, test, label, ms) {
  const deadline = Date.now() + ms
  let last
  while (Date.now() < deadline) {
    last = await read(page, id).catch(() => null)
    if (last && test(last)) return last
    await page.waitForTimeout(3000)
  }
  throw new Error(
    label +
      ' 超时；最后状态：' +
      JSON.stringify({
        phase: last?.research?.phase,
        issue: last?.issue,
        log: last?.research?.log?.slice(-6),
      }),
  )
}

try {
  const page = await s.launch()
  await firstUse(s)
  const ownerId = await page.evaluate(
    async () =>
      (
        await window.cclinkStudio.ownerProfiles.create({
          workspaceHome: { kind: 'personal' },
          name: '研究员',
          avatar: { glyph: '研', color: 'blue' },
          roleRef: null,
          duty: '调研开源芯片',
          level: 'full',
        })
      ).id,
  )
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.getByRole('button', { name: '交办一件新事' }).click()
  await page
    .getByLabel('交办一件新事务')
    .fill(
      '只看 lowRISC/ibex 仓库的 README，交付一页中文简介：它是什么、主要特点，每条附出处。不要看源码。',
    )
  await page.getByLabel('主负责 Bot').selectOption(ownerId)
  await page.getByRole('button', { name: /^交给/ }).click()
  const id = await page.locator('.owner-host-tab [data-owner-id]').getAttribute('data-owner-id')
  step('交办给研究员，事务 ' + id)

  await until(
    page,
    id,
    (a) => a.research?.phase === 'ready' && a.research.plan,
    'Bot 起草约定',
    300000,
  )
  step('Bot 在主进程里起草了约定')

  await page.evaluate((x) => window.cclinkStudio.ownerRuntime.confirmResearch(x), id)
  // Close the affair's Tab: the main process must carry on by itself.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.tab-item, [role="tab"]'))
      if (/简介|ibex/i.test(el.textContent ?? ''))
        el.querySelector('[aria-label*="关闭"], .x, .tab-close')?.click()
  })
  step('确认约定，并关掉这件事务的 Tab')

  const done = await until(
    page,
    id,
    (a) =>
      a.research?.phase === 'done' ||
      a.research?.phase === 'error' ||
      a.research?.phase === 'decide',
    '推进到交付',
    900000,
  )
  await page.screenshot({ path: join(root, 'final.png') })
  await writeFile(join(root, 'affair.json'), JSON.stringify(done, null, 2))
  const r = done.research
  console.log('phase', r.phase, 'issue', done.issue, '\n', r.log.slice(-12).join('\n'))
  assert(
    r.decisions?.some((d) => d.workerRunId),
    '没有派出执行会话',
  )
  assert(r.phase === 'done' || r.phase === 'decide', '没有走到交付或等你决定：' + r.phase)
  step('主进程派出执行会话、核对回执并推进到「' + r.phase + '」')
  await s.close()
} catch (e) {
  await s.fail(e)
}
