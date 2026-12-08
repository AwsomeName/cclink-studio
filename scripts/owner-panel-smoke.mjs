#!/usr/bin/env node
// Owner affairs in a real Electron window, on the current workbench (ADR 0042): affairs are listed
// in the project's 交办 in the left column, each opens as a Tab in the middle, and the affair's
// conversation with its Bot is on the right. Expanding an affair in 交办 shows its documents and
// read-only folders; Bot 设置 sits at the foot of 交办. Isolated home and profile.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-panel-smoke.mjs [mode]
// Modes:
//   (none)            earlier 摘录 record: confirm → partially supply → restart → finish → export
//   --agent           … then the same with execution session A and the affair's main chat
//   --v2              compose → Bot 设置 → hand over at a chosen location → agreement →
//                     diagnostics → grant → 等你处理 → save conflict
//   --interruption    drafting interrupted by a restart → resume by hand → agreement ready
//   --chat            questions answered at every point; changes only become revision cards
//   --sessions        independent subtasks go to separate execution sessions
//   --worker-recovery evidence write interrupted → restart → retry reuses A's receipt
//   --research [--save-recovery]  Ibex research to a sourced delivery, restored after restart
// Every mode but the legacy one needs an available Bot runtime; --research, --sessions and
// --worker-recovery also need GitHub. Artifacts are removed on success and kept on failure.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile, readFile, rm, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-panel-')
const s = await makeHome(root, 'owner')
const dir = s.home
let app, page
async function launch() {
  page = await s.launch()
  app = s.app
  page.setDefaultTimeout(18000)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1340, 860),
  )
}
async function relaunch() {
  await s.close()
  await launch()
}
const click = (t) => page.getByRole('button', { name: t, exact: true }).click()
const botButton = async () => {
  const button = page.locator('.activity-bar').getByRole('button', { name: 'Bot', exact: true })
  if (!(await button.isVisible())) await page.locator('[data-project-nav-button]').click()
  return button
}
// The agreement in the middle and the conversation on the right both offer 确认约定，开始;
// the smoke confirms on the agreement itself.
const confirmAgreement = () => page.locator('.owner-host-tab [data-owner-confirm-doc]')
/** Back to the affair's agreement, the fixed first tab in the middle. */
const showAgreement = () =>
  page
    .locator('.owner-host-tab .own-tabs')
    .getByRole('tab', { name: /^§ 约定/ })
    .click()
const officer = () => page.locator('.owner-host-agent aside[data-owner-officer]')
const state = () =>
  page.evaluate(async () => (await window.cclinkStudio.ownerDirectories.list()).items[0])

/** The project's 交办 in the left column, reached from whatever the left column shows now. */
async function handoffs() {
  const tree = page.locator('.own-exec-tree')
  if (await tree.isVisible().catch(() => false)) return tree
  // From the Bot list or any sub-panel, the top bar's「项目导览」goes back to the navigation.
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.isVisible().catch(() => false)) await toNav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  await tree.waitFor()
  return tree
}
/** One affair's row in 交办. Folded groups (已交付, 已归档) are opened to find it. */
async function rowOf(id) {
  const tree = await handoffs()
  const row = tree.locator(`[data-owner-row="${id}"]`)
  if (!(await row.count()))
    for (const g of await tree.locator('.own-tree-archive-toggle[aria-expanded="false"]').all())
      await g.click()
  await row.waitFor()
  return row
}
/** Opens the affair's Tab from 交办; the row expands to show its documents and folders. */
async function openAffair(id) {
  const row = await rowOf(id)
  await row.locator('.own-tree-row').first().click()
  if ((await row.getAttribute('aria-expanded')) !== 'true')
    await row.locator('.own-tree-twisty').first().click()
  return row
}
/** Every affair needs a primary Bot (ADR 0038); there is no default one. */
let ownerId = null
async function ensureBot() {
  if (ownerId) return ownerId
  ownerId = await page.evaluate(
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
  const tree = await handoffs()
  await tree.getByRole('button', { name: '刷新交办' }).click()
  return ownerId
}
/** 交办一件新事 from the project's 交办: the compose form with the goal and the Bot filled in. */
async function compose(goal) {
  const id = await ensureBot()
  const tree = await handoffs()
  await tree.getByRole('button', { name: '交办一件新事' }).click()
  await page.getByRole('heading', { name: '交给 Bot 一件事' }).waitFor()
  if (goal) await page.getByLabel('交办一件新事务').fill(goal)
  await page.getByLabel('主负责 Bot').selectOption(id)
}
/** Hands the goal over; the affair's Tab opens in the middle. */
async function handOver(goal) {
  await compose(goal)
  await page.getByRole('button', { name: /^交给/ }).click()
  await page.locator('.owner-host-tab [data-owner-id]').waitFor({ timeout: 20000 })
}
/**
 * 摘录 affairs can no longer be created (2026-12-05); records saved by earlier versions stay
 * readable. Seeds one as an earlier version saved it, restarts, and confirms it from 交办.
 */
async function start(title, ai) {
  const id = await page.evaluate((title) => {
    const key = 'studio.owner.affairs.v1'
    const id = crypto.randomUUID()
    const items = JSON.parse(localStorage.getItem(key) ?? '[]')
    const affair = {
      id,
      title,
      goal: '为同事整理两份芯片说明中的架构原文',
      sources: [
        { name: '处理器说明', text: '' },
        { name: '系统说明', text: '' },
      ],
      confirmed: false,
      attempt: null,
      run: null,
      issue: '',
      result: null,
      method: null,
      updated: Date.now(),
    }
    localStorage.setItem(key, JSON.stringify([affair, ...items]))
    return id
  }, title)
  await relaunch()
  await openAffair(id)
  await click(ai ? '确认交办 · 由 A 选摘' : '仅在本机汇编摘录')
  return id
}
const a = '处理器采用两级流水线。',
  b = '系统芯片集成存储器和外设。'
let ok = false
try {
  await launch()
  await firstUse(s)
  if (process.argv.includes('--v2')) {
    // Owner v2 from an empty profile: compose, settings, hand-over, agreement, grant, 交办.
    const shots = process.env.OWNER_V2_SHOTS
    const snap = async (name) => shots && page.screenshot({ path: join(shots, name + '.png') })
    await ensureBot()
    let tree = await handoffs()
    await tree.getByText('这个项目还没有交办', { exact: false }).waitFor()
    await compose()
    const saveTo = () => page.locator('.own-compose-bar:not(.own-compose-home) small').first()
    assert.match(await saveTo().innerText(), /我的空间.*Owner 事务/)
    await snap('v2-01-entry-empty')
    // Settings: choose another save location and register a reference directory.
    await mkdir(join(dir, 'research-out'))
    await mkdir(join(dir, 'chip-notes', 'ibex'), { recursive: true })
    const out = await realpath(join(dir, 'research-out')),
      notes = await realpath(join(dir, 'chip-notes'))
    await writeFile(join(notes, 'ibex', '验证笔记.md'), '# 验证笔记\n')
    await app.evaluate(
      ({ dialog }, paths) => {
        const queue = [...paths]
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [queue.shift()] })
      },
      [out, notes],
    )
    tree = await handoffs()
    await tree.getByRole('button', { name: '⚙ Bot 设置' }).click()
    await page.getByRole('heading', { name: 'Bot 设置' }).waitFor()
    await click('更改…')
    await page.locator('[data-owner-save-location="' + out + '"]').waitFor()
    await click('＋ 登记目录…')
    await page.locator('[data-owner-root="chip-notes"]').getByText('未授权').waitFor()
    await snap('v2-09-settings')
    await compose('调研开源芯片 Ibex，交付一张有源码依据的中文入门卡。')
    assert.match(await saveTo().innerText(), /research-out/)
    await page.getByRole('button', { name: /^交给/ }).click()
    await page.locator('[data-owner-agreement]').waitFor({ timeout: 150000 })
    const affair = await state()
    assert.ok(affair.directory.path.startsWith(out + '/'), affair.directory.path)
    await confirmAgreement().waitFor()
    assert.match(await page.locator('[data-owner-chips]').innerText(), /待确认|等我确认/)
    await snap('v2-03-agreement')
    // Copy Bot diagnostics from the title row: this affair's facts, no chat or evidence text.
    const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
    await page.locator('.owner-host-tab').getByRole('button', { name: '⧉ 复制 Bot 诊断' }).click()
    const pop = page.getByRole('dialog', { name: 'Bot 诊断复制结果' })
    await pop.getByText(/已复制到剪贴板/).waitFor()
    let report = await clip()
    assert.ok(report.startsWith('# Bot 诊断'), report.slice(0, 80))
    assert.ok(report.includes('事务 ID：' + affair.id))
    assert.ok(report.includes('等你确认约定'))
    assert.ok(!/\/Users\/[^/~]/.test(report), '本机用户名已替换')
    // Stored as 'Owner' on disk (ADR 0042 §1); shown as the Bot's name.
    const ownerReply = (await state()).research.chat.find((m) => m.who === 'Owner')?.text
    if (ownerReply) assert.ok(!report.includes(ownerReply.slice(0, 20)), '不含聊天正文')
    await snap('v2-10-diagnostics-copied')
    await pop.getByRole('button', { name: '关闭' }).click()
    console.log('诊断已复制', Buffer.byteLength(report), 'bytes')
    // Grant the registered directory through the two-step confirmation, from the affair in 交办.
    const row = await openAffair(affair.id)
    await row.getByRole('button', { name: /配置参考目录/ }).click()
    await page.getByRole('button', { name: '📁 ' + notes }).click()
    await page.locator('[data-owner-candidate="' + notes + '"]').waitFor()
    await snap('v2-08-grant')
    await click('允许本事务只读')
    await row.getByRole('button', { name: /^[▸▾] chip-notes$/ }).waitFor()
    // Waiting for the agreement is blocked on you: 等你处理 in 交办 and counted on「Bot」.
    tree = await handoffs()
    await tree
      .locator('[data-handoff-group="wait"]')
      .locator(`[data-owner-row="${affair.id}"]`)
      .waitFor()
    await (await botButton())
      .getByRole('status', { name: '本项目 1 件交办卡住，等你处理' })
      .waitFor()
    await handoffs()
    await snap('v2-02-list')
    // Force a save conflict on confirmation: no dispatch, problem card offers retry and copy.
    await openAffair(affair.id)
    await writeFile(join(affair.directory.path, '事务配置.md'), '\n用户手改', { flag: 'a' })
    await confirmAgreement().click()
    await page.locator('[data-owner-phase="pending-save"]').waitFor({ timeout: 30000 })
    const card = page.locator('[data-owner-recover]')
    await card.getByRole('button', { name: '重试保存文件' }).waitFor()
    await card.getByRole('button', { name: '⧉ 复制 Bot 诊断' }).click()
    await pop.getByText(/已复制到剪贴板/).waitFor()
    report = await clip()
    assert.match(report, /待保存：.*事务配置\.md/)
    assert.deepEqual((await state()).research.decisions ?? [], [])
    await snap('v2-12-diagnostics-on-failure')
    console.log('保存冲突时从问题卡片复制诊断，未派工')
    await pop.getByRole('button', { name: '关闭' }).click()
    tree = await handoffs()
    await tree.getByRole('button', { name: '⚙ Bot 设置' }).click()
    await page.locator('[data-owner-root="chip-notes"]').getByText('已授权给 1 件事务').waitFor()
    console.log(
      'PASS v2 compose → settings → hand-over at chosen location → agreement → grant → 交办',
    )
  } else if (process.argv.includes('--sessions')) {
    // Independent subtasks should go to separate execution sessions; dependent ones continue.
    const shots = process.env.OWNER_V2_SHOTS
    const snap = async (name) => shots && page.screenshot({ path: join(shots, name + '.png') })
    await handOver(
      '对比开源 RISC-V 处理器 lowRISC/ibex 和 openhwgroup/cva6：两个项目各自的定位，以及各自默认流水线分几级、各级负责什么。交付一张中文对比简报，结论附官方仓库原文出处。',
    )
    await confirmAgreement().waitFor({ timeout: 150000 })
    await confirmAgreement().click()
    await page.waitForFunction(
      () =>
        ['done', 'error', 'pending-save'].includes(
          document.querySelector('[data-owner-phase]')?.dataset.ownerPhase,
        ),
      null,
      { timeout: 900000, polling: 2000 },
    )
    const a = await state()
    const r = a.research
    console.log('阶段', r.phase, a.issue || '')
    console.log(
      '执行会话',
      JSON.stringify((r.workers ?? []).map((w) => [w.key, w.purpose, w.reason, w.agent])),
    )
    for (const d of r.decisions ?? [])
      console.log(
        '判断',
        d.kind,
        d.worker ?? '-',
        d.workerChoice ?? '-',
        '|',
        (d.choiceReason ?? '').slice(0, 60),
        '| 完成标准:',
        (d.doneWhen ?? '').slice(0, 60),
        '| 验收:',
        d.verdict ? (d.verdict.met ? '满足' : '未满足 ' + d.verdict.note.slice(0, 40)) : '-',
      )
    // The delivery opens the report; the sessions card is on the agreement.
    await showAgreement()
    await page.locator('[data-owner-sessions]').scrollIntoViewIfNeeded()
    await snap('v2-13-sessions')
    const schedule = await readFile(join(a.directory.path, '调度.md'), 'utf8')
    const work = await readFile(join(a.directory.path, '工作记录.md'), 'utf8')
    assert.equal(r.phase, 'done', a.issue)
    assert.ok((r.workers ?? []).length >= 2, '独立子任务应分配到不同执行会话')
    assert.ok(r.decisions.some((d) => d.workerChoice === 'new' && d.worker !== 'a'))
    assert.ok(r.decisions.filter((d) => d.kind !== 'deliver').every((d) => d.ask && d.doneWhen))
    assert.ok(
      r.decisions.some((d) => d.verdict),
      '至少一次按完成标准验收',
    )
    for (const w of r.workers) {
      assert.ok(w.agent, '新会话记录了启动前选用的 Agent')
      const runs = r.decisions.filter((d) => (d.worker ?? 'a') === w.key && d.workerRunId)
      for (const d of runs)
        assert.equal(
          await page.evaluate(
            async ({ c, run }) => (await window.cclinkStudio.agent.getRunStatus(c, run))?.status,
            { c: 'owner-' + a.id + '-' + w.key, run: d.workerRunId },
          ),
          'succeeded',
        )
    }
    assert.match(work, /新开执行会话 B/)
    assert.match(schedule, /本步问题|## 执行会话/)
    console.log('PASS independent subtasks → separate sessions with dispatch sheets and verdicts')
  } else if (process.argv.includes('--worker-recovery')) {
    await handOver('调研 lowRISC/ibex，用官方 README 写一张项目定位卡，附一条原文出处。')
    const confirm = confirmAgreement()
    await confirm.waitFor({ timeout: 150000 })
    const id = (await state()).id
    const blocker = join((await state()).directory.path, '资料')
    await writeFile(blocker, '验收专用占位', { flag: 'wx' })
    await confirm.click()
    await page.locator('[data-owner-phase="pending-save"]').waitFor({ timeout: 180000 })
    const pending = await state()
    const order = pending.research.decisions.at(-1)
    assert.ok(order.workerRunId && order.workerFiles?.length && order.filesProcessed)
    await relaunch()
    await openAffair(id)
    await page.evaluate(() => {
      window.ownerSmokeRuns = new Set()
      window.cclinkStudio.agent.onRunStatus((run) => {
        if (/^owner-.*-a$/.test(run.conversationId)) window.ownerSmokeRuns.add(run.runId)
      })
    })
    assert.equal(await readFile(blocker, 'utf8'), '验收专用占位')
    await rm(blocker)
    await click('重试保存文件')
    await click('核对原委托并继续')
    await page.waitForFunction(
      async () => {
        const a = (await window.cclinkStudio.ownerDirectories.list()).items[0]
        return a.research.decisions[0].collectionClosed
      },
      null,
      { timeout: 90000 },
    )
    const restored = await state()
    assert.equal(restored.research.decisions[0].workerRunId, order.workerRunId)
    assert.equal(restored.research.decisions[0].filesProcessed, order.workerFiles.length)
    assert.ok(restored.research.docs.length >= pending.research.docs.length)
    assert.deepEqual(await page.evaluate(() => [...window.ownerSmokeRuns]), [])
    console.log(
      'PASS 证据写入中断 → 重启 → 重试保存 → 沿用原 A 回执完成取证',
      order.workerRunId,
      '新增 A 运行 0',
    )
  } else if (process.argv.includes('--interruption')) {
    await handOver('帮我调研开源芯片 Ibex，给我一张源码入门卡。')
    // Restart while the Bot is still drafting the agreement.
    await page.locator('[data-owner-phase="draft"]').waitFor()
    await page.waitForTimeout(1500)
    const drafting = await state()
    assert.ok(
      drafting.research.phase === 'draft' && !drafting.research.plan,
      '约定已起草完，没能中断',
    )
    const id = drafting.id
    await relaunch()
    const row = await openAffair(id)
    // Quitting while the Bot was writing leaves that save unfinished: 待保存 and its retry first.
    if (
      await page
        .locator('[data-owner-phase="pending-save"]')
        .isVisible()
        .catch(() => false)
    ) {
      console.log('重启时有一次保存没写完：先重试保存文件')
      assert.match(await row.innerText(), /待保存/)
      await officer().getByRole('button', { name: '重试保存文件' }).click()
      await page.locator('[data-owner-phase="pending-save"]').waitFor({ state: 'detached' })
    }
    // Nothing resumes by itself: the conversation offers to ask again (or 从这里继续).
    const resume = officer().getByRole('button', { name: /^(重新询问|从这里继续)$/ })
    await resume.first().waitFor()
    const how = await resume.first().innerText()
    // It waits on the user, so it counts as blocked: 等你处理 and the「Bot」red dot (ADR 0042 §3).
    await page.locator('[data-handoff-group="wait"] [data-owner-row="' + id + '"]').waitFor()
    assert.match(await row.innerText(), /待恢复/)
    await (await botButton())
      .getByRole('status', { name: '本项目 1 件交办卡住，等你处理' })
      .waitFor()
    await handoffs()
    console.log('重启后的恢复入口：' + how + '，已计入等你处理和「Bot」红点')
    await resume.first().click()
    await confirmAgreement().waitFor({ timeout: 150000 })
    console.log('PASS interrupted drafting → restart → resume by hand → agreement ready')
  } else if (process.argv.includes('--chat')) {
    // Bot chat acceptance: questions are answered at every point, changes only become drafts.
    page.on('console', (m) => {
      if (/Owner/.test(m.text())) console.log('[renderer]', m.text().slice(0, 600))
    })
    const shot = async (name) => {
      if (process.env.OWNER_CHAT_SHOTS)
        await page.screenshot({ path: join(process.env.OWNER_CHAT_SHOTS, name + '.png') })
    }
    await page.evaluate(() => {
      window.ownerChatSessions = new Set()
      window.cclinkStudio.agent.onRunStatus((run) =>
        window.ownerChatSessions.add(run.conversationId),
      )
    })
    const answers = () => officer().locator('.own-answer').count()
    const ask = async (q) => {
      const n = await answers()
      await officer().getByLabel('和 Bot 沟通').fill(q)
      await officer().getByRole('button', { name: '发送给 Bot', exact: true }).click()
      const t0 = Date.now()
      const failed = () => officer().getByRole('button', { name: '重新询问' }).count()
      const f0 = await failed()
      await page.waitForFunction(
        ([n, f0]) => {
          const box = document.querySelector('.owner-host-agent aside[data-owner-officer]')
          if (!box) return false
          return (
            box.querySelectorAll('.own-answer').length > n ||
            [...box.querySelectorAll('button')].filter((b) => b.textContent === '重新询问').length >
              f0
          )
        },
        [n, f0],
        { timeout: 300000 },
      )
      if ((await failed()) > f0) {
        const st = await state()
        throw Error('答复失败：' + st.research.chat.findLast((m) => m.answerError)?.answerError)
      }
      const text = await officer().locator('.own-answer').nth(n).innerText()
      console.log(
        '问：' + q + '（' + Math.round((Date.now() - t0) / 1000) + 's）\n答：',
        text.slice(0, 400),
      )
      return text
    }
    await handOver(
      '基于生物信息学探讨 FOXP3 在甲状腺乳头状癌中的表达、临床意义及其与 SII 的相关性。请交付一份给零基础初学者的中文调研简报。',
    )
    try {
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.owner-host-agent aside[data-owner-officer] .own-answer')
            .length > 0,
        null,
        { timeout: 300000 },
      )
    } catch (e) {
      const f = await state()
      console.log(
        '首轮无答复',
        JSON.stringify({ issue: f?.issue, research: f?.research }).slice(0, 3000),
      )
      await shot('0-first-turn-timeout')
      throw e
    }
    let st = await state()
    console.log(
      '首轮',
      st.research.phase,
      '有草案',
      !!st.research.plan,
      '\n答：',
      st.research.chat[0]?.answer?.slice(0, 300),
    )
    for (const q of [
      '请按这个目标拟一份约定。',
      '请用公开仓库 BioinformaticsFMRP/TCGAbiolinks 作为来源拟一份约定。',
    ]) {
      if (st.research.plan) break
      await ask(q)
      st = await state()
    }
    assert.equal(st.research.phase, 'ready', st.issue)
    // 1. A question while drafting keeps the draft.
    const draft = st.research.plan
    await ask('SII 是什么？它怎么计算？')
    st = await state()
    assert.equal(st.confirmed, false)
    assert.equal(st.research.phase, 'ready')
    assert.deepEqual(st.research.plan, draft)
    await shot('1-draft-question')
    console.log('✓ 验收 1：确认前提问直接作答，草案未变')
    await confirmAgreement().click()
    // 2. A question during execution is answered without waiting for the run to finish.
    await page.waitForFunction(() => !!document.querySelector('[data-owner-worker-run]'), null, {
      timeout: 200000,
    })
    await ask('现在进行到哪一步了？')
    const mid = await state()
    console.log('答复到达时阶段', mid.research.phase)
    const sessions = await page.evaluate(() => [...window.ownerChatSessions])
    assert.ok(
      sessions.some((c) => c.endsWith('-chat')),
      '答复没有走 Bot 对话会话：' + sessions,
    )
    await shot('2-running-question')
    console.log(
      ['done', 'decide', 'error'].includes(mid.research.phase)
        ? '△ 验收 2：答复到达时执行已结束，无法证明不排队'
        : '✓ 验收 2：执行中提问已作答，执行仍在进行',
    )
    await page.waitForFunction(
      () =>
        ['done', 'decide', 'error'].includes(
          document.querySelector('[data-owner-phase]')?.dataset.ownerPhase,
        ),
      null,
      { timeout: 1200000 },
    )
    st = await state()
    console.log(
      '终态',
      st.research.phase,
      st.issue || '',
      '缺口',
      st.research.report?.gaps?.length ?? 0,
      '停下',
      !!st.research.block,
    )
    assert.notEqual(st.research.phase, 'error', st.issue)
    await shot('3-terminal')
    // 3. A question after the stop is answered, not turned into a revision.
    const plan = st.research.plan
    await ask('你能否直接回答我，我应该如何从零开始研究这个方向？')
    st = await state()
    assert.equal(st.research.proposal, undefined)
    assert.deepEqual(st.research.plan, plan)
    await shot('4-stop-question')
    console.log('✓ 验收 3：停下后提问直接作答，没有修订卡')
    // 4. An explicit change becomes a revision card; the agreement holds until confirmed.
    await ask('把 SII 部分改成只写成待检验的假设，论文推荐改为可选。')
    st = await state()
    await shot('5-revision')
    const revisable =
      (st.research.phase === 'decide' && !!st.research.block) ||
      (st.research.phase === 'done' && !!st.research.report?.gaps?.length)
    if (revisable) {
      assert.ok(st.research.proposal, '明确修改没有生成修订卡')
      assert.deepEqual(st.research.plan, plan)
      await page.locator('[data-owner-confirm-revision]').waitFor()
      console.log('✓ 验收 4：明确修改生成修订卡，确认前约定不变')
    } else {
      assert.deepEqual(st.research.plan, plan)
      console.log('△ 验收 4：本次完整交付、无缺口，不可修订；Bot 应说明原因，约定未变')
    }
  } else if (process.argv.includes('--research')) {
    const snap = async (name) => {
      if (process.env.OWNER_RESEARCH_SHOTS)
        await page.screenshot({ path: join(process.env.OWNER_RESEARCH_SHOTS, name + '.png') })
    }
    const recovery = process.argv.includes('--save-recovery')
    const observeRuns = () =>
      page.evaluate(() => {
        window.ownerSmokeRuns = new Set()
        window.cclinkStudio.agent.onRunStatus((run) => {
          if (/^owner-.*-a$/.test(run.conversationId)) window.ownerSmokeRuns.add(run.runId)
        })
      })
    await observeRuns()
    let startPage = page
    await handOver(
      '开源芯片 Ibex 调研。请交付一张中文《Ibex 源码入门卡》，用这个标题。先从项目定位和默认流水线各级职责中选出适合初读的一级，再沿你选的级追到一处真实寄存器，用 RTL 中的更新条件和赋值解释它何时更新。',
    )
    const confirm = confirmAgreement()
    await page.waitForFunction(
      () =>
        ['ready', 'error'].includes(
          document.querySelector('[data-owner-phase]')?.dataset.ownerPhase,
        ),
      null,
      { timeout: 150000 },
    )
    const proposed = await state()
    assert.equal(proposed.research.phase, 'ready', proposed.issue)
    const id = proposed.id
    const folder = proposed.directory.path
    console.log('建档', folder)
    assert.deepEqual(
      (await readdir(folder)).filter((n) => !n.startsWith('.')).sort(),
      ['事务.md', '事务配置.md', '调度.md', '工作记录.md'].sort(),
    )
    assert.match(await readFile(join(folder, '事务.md'), 'utf8'), /Ibex/)
    assert.deepEqual(await page.evaluate(() => [...window.ownerSmokeRuns]), [])
    assert.match(await readFile(join(folder, '事务配置.md'), 'utf8'), /待确认草案/)
    assert.match(await readFile(join(folder, '调度.md'), 'utf8'), /尚未派工/)
    // The affair's documents are listed under it in 交办 and open in its Tab; the conversation
    // with its Bot stays on the right.
    const side = (await openAffair(id)).locator('.own-side')
    await side.getByRole('button', { name: '事务配置.md', exact: true }).click()
    await page.getByRole('heading', { name: '事务配置.md', exact: true }).waitFor()
    await officer().waitFor()
    await click('关闭 事务配置.md')
    await side.getByRole('button', { name: '调度.md', exact: true }).click()
    const schedulePreview = page
      .getByRole('heading', { name: '调度.md', exact: true })
      .locator('..')
    await schedulePreview
      .getByText(/尚未派工/)
      .first()
      .waitFor()
    await showAgreement()
    await confirm.waitFor()
    assert.equal((await state()).research.docs.length, 0)
    await snap('adaptive-01-plan')
    if (recovery) await writeFile(join(folder, '交付物'), '验收专用文件占位', { flag: 'wx' })
    await confirm.click()
    // Capture committed dispatch documents even when a native run finishes between UI polls.
    const dispatches = new Map()
    const readSchedule = async () => {
      const deadline = Date.now() + 450000
      while (Date.now() < deadline) {
        const journal = JSON.parse(await readFile(join(folder, '.owner.json'), 'utf8'))
        const r = journal.record.research
        if (['done', 'error'].includes(r.phase)) return
        const order = r.decisions?.at(-1)
        if (!journal.pending && order?.workerRunId && !dispatches.has(order.workerRunId)) {
          const md = await readFile(join(folder, '调度.md'), 'utf8')
          if (md.includes('revision: ' + journal.revision + '\n')) {
            assert.ok(md.includes(order.reason))
            assert.ok(md.includes(order.workerRunId))
            assert.match(md, /继续条件与下一步/)
            dispatches.set(order.workerRunId, md)
            console.log('已保存委托原因、运行和继续条件', order.kind, order.workerRunId)
            if (order.kind === 'more' && process.env.OWNER_RESEARCH_SHOTS)
              await writeFile(join(process.env.OWNER_RESEARCH_SHOTS, '补查中的调度.md'), md)
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw Error('等待调研终态超时')
    }
    const capture = readSchedule()
    // Keep a sampling failure observable at the join below while the UI assertions are running.
    void capture.catch(() => {})
    await page.waitForFunction(() => !!document.querySelector('[data-owner-worker-run]'), null, {
      timeout: 150000,
    })
    // Confirming happened on the agreement; the dispatch shows in the 调度.md tab still open.
    await page.locator('.owner-host-tab .own-tabs').getByRole('tab', { name: '调度.md' }).click()
    await schedulePreview
      .getByText(/新开执行会话|委派会话/)
      .first()
      .waitFor()
    await click('关闭 调度.md')
    const beforeQuestion = await state()
    assert.match(await readFile(join(folder, '事务配置.md'), 'utf8'), /已确认的约定/)
    const question = '为什么选择这些资料？目前还有哪些结论需要核对？'
    await officer().getByLabel('和 Bot 沟通').fill(question)
    await officer().getByRole('button', { name: '发送给 Bot', exact: true }).click()
    await snap('adaptive-02-followup')
    // Leave for the Bot list and come back through 交办: the answer is kept with the affair.
    await (await botButton()).click()
    await openAffair(id)
    await officer().locator('.own-answer').first().waitFor({ timeout: 240000 })
    const answer = await officer().locator('.own-answer p').first().innerText()
    assert.match(answer, /Ibex|取指|寄存器|流水线|RTL/i)
    assert.deepEqual((await state()).research.plan, beforeQuestion.research.plan)
    await snap('live-question')
    console.log('Bot answered during research:', answer)

    await page.waitForFunction(
      () =>
        ['done', 'pending-save', 'error'].includes(
          document.querySelector('[data-owner-phase]')?.dataset.ownerPhase,
        ),
      null,
      { timeout: 450000 },
    )
    await capture
    assert.ok(dispatches.size > 0)
    if (recovery) {
      const pending = await state()
      assert.ok(pending.directory.error)
      assert.equal(pending.research.phase, 'done', pending.issue)
      assert.match(await (await rowOf(id)).innerText(), /待保存/)
      await officer()
        .locator('[data-owner-thread]')
        .getByText(/原报告待保存/)
        .waitFor()
      assert.equal(await page.getByRole('button', { name: '打开交付物' }).count(), 0)
      const original = pending.research.report
      const runs = await page.evaluate(() => [...window.ownerSmokeRuns])
      for (const run of dispatches.keys()) assert.ok(runs.includes(run))
      console.log('待保存，已收到原生 A 运行', runs)
      await snap('01-pending-board-chat')
      await relaunch()
      startPage = page
      await observeRuns()
      assert.match(await (await rowOf(id)).innerText(), /待保存/)
      await snap('02-pending-list')
      await openAffair(id)
      assert.deepEqual((await state()).research.report, original)
      const blocker = join(folder, '交付物')
      assert.equal(await readFile(blocker, 'utf8'), '验收专用文件占位')
      await rm(blocker)
      await click('重试保存文件')
      await page.getByRole('button', { name: '打开交付物' }).waitFor()
      const saved = await state()
      assert.deepEqual(saved.research, pending.research)
      assert.deepEqual(await page.evaluate(() => [...window.ownerSmokeRuns]), [])
      const bytes = await readFile(join(folder, saved.directory.reportFile), 'utf8')
      assert.ok(bytes.startsWith(original.conclusion + '\n\n'))
      for (const item of original.items) {
        assert.ok(bytes.includes(item.finding))
        assert.ok(bytes.includes('> ' + item.quote.replaceAll('\n', '\n> ')))
      }
      console.log(
        '重启并重试，原报告一致，新增 A 运行 0，落盘 SHA-256',
        createHash('sha256').update(bytes).digest('hex'),
      )
      const tree = await handoffs()
      await rowOf(id)
      await tree
        .locator('[data-handoff-group="done"]')
        .locator(`[data-owner-row="${id}"]`)
        .waitFor()
      await snap('03-delivered-list')
      await openAffair(id)
    }
    const done = await state()
    assert.equal(done.research.phase, 'done', done.issue)
    for (const order of done.research.decisions.filter((d) => d.workerRunId)) {
      assert.equal(
        await page.evaluate(
          async ({ id, run }) =>
            (await window.cclinkStudio.agent.getRunStatus('owner-' + id + '-a', run))?.status,
          { id: done.id, run: order.workerRunId },
        ),
        'succeeded',
      )
      assert.equal(order.workerReturned, true)
      assert.ok(dispatches.has(order.workerRunId), '该次真实派工有对应的落盘调度')
    }
    assert.equal(done.research.decisions.at(-1).kind, 'deliver')
    assert.ok(done.research.docs.some((d) => d.path && !/^readme(\.md)?$/i.test(d.path)))
    assert.ok(
      done.research.report.items.every((item) =>
        done.research.docs.some(
          (d) =>
            d.url === item.url &&
            d.text.replace(/\s+/g, ' ').includes(item.quote.replace(/\s+/g, ' ')),
        ),
      ),
    )
    assert.ok(!done.directory.error, done.directory.error)
    const report = await readFile(join(folder, done.directory.reportFile), 'utf8')
    assert.match(report, /Ibex/i)
    assert.match(report, /\[本地证据\]/)
    const raw = await Promise.all(
      (await readdir(join(folder, '资料'))).map((f) => readFile(join(folder, '资料', f), 'utf8')),
    )
    assert.ok(raw.some((content) => content.includes('rtl/') && content.includes('always_ff')))
    for (const link of report.matchAll(/\[本地证据\]\(\.\.\/(.*?)\)/g))
      assert.ok(await readFile(join(folder, decodeURI(link[1].split('#')[0])), 'utf8'))
    // The delivery is announced in the conversation with a button that opens the report.
    const openReport = () =>
      officer().getByRole('button', { name: '📄 打开 ' + done.directory.reportFile, exact: true })
    await openReport().click()
    await page.getByRole('heading', { name: done.directory.reportFile, exact: true }).waitFor()
    const refs = [...report.matchAll(/\[本地证据\]\(\.\.\/(.*?)(?:#L(\d+))?\)/g)]
    const isRtl = (link) => link[2] && /\.sv\.md$/.test(decodeURI(link[1]))
    const assignment = refs.findIndex(
      (link, i) => isRtl(link) && /<=/.test(done.research.report.items[i].quote),
    )
    const rtl = assignment >= 0 ? assignment : refs.findIndex(isRtl)
    assert.ok(rtl >= 0)
    const ref = refs[rtl],
      sourceFile = decodeURI(ref[1]),
      line = Number(ref[2])
    const refButton = page.getByRole('button', { name: '本地证据', exact: true }).nth(rtl)
    await refButton.scrollIntoViewIfNeeded()
    await snap('04-card-reference')
    await refButton.click()
    const mark = page.locator('mark[data-source-line="' + line + '"]')
    await mark.waitFor()
    const disk = await readFile(join(folder, sourceFile), 'utf8')
    const start = Number(/片段起始行 (\d+)/.exec(disk)[1])
    const excerpt = disk.split(/^`{3,}text\r?\n/m)[1].split('\n')[line - start]
    assert.ok(excerpt.trim())
    assert.ok((await mark.textContent()).endsWith(excerpt))
    await page.getByRole('heading', { name: sourceFile, exact: true }).waitFor()
    await snap('05-rtl-line')
    console.log('引用打开', sourceFile, 'L' + line, excerpt)
    assert.ok(await officer().getByLabel('和 Bot 沟通').isVisible())
    await click('返回报告')
    await page.getByRole('heading', { name: done.directory.reportFile, exact: true }).waitFor()
    await click('关闭 ' + done.directory.reportFile.split('/').pop())
    await click('关闭 ' + sourceFile.split('/').pop())
    await page.locator('[data-owner-phase]').waitFor()
    await openReport().waitFor()
    await snap('06-delivered-board')

    // Read-only source directory for this affair only: pick, browse, preview, persist, revoke.
    const notes = join(dir, 'ibex-notes')
    await mkdir(join(notes, 'rtl'), { recursive: true })
    await writeFile(join(notes, '验证笔记.md'), '# 验证笔记\n\n取指级有效位需对照 RTL。\n')
    await writeFile(join(notes, 'rtl', 'if_note.sv'), 'line one\n// 验收笔记：有效位输出\n')
    await s.pickDirectory(notes)
    const sources = (await openAffair(id)).locator('.own-side')
    await sources.getByRole('button', { name: /配置参考目录/ }).click()
    await page
      .getByRole('dialog', { name: '授权本事务只读目录' })
      .getByText('含子目录 · 2 个文件')
      .waitFor()
    await click('允许本事务只读')
    await sources.getByRole('button', { name: /^[▸▾] ibex-notes$/ }).waitFor()
    await sources.getByRole('button', { name: /^▸ rtl\/$/ }).click()
    await sources.getByRole('button', { name: 'if_note.sv', exact: true }).click()
    await page.getByRole('heading', { name: 'ibex-notes/rtl/if_note.sv', exact: true }).waitFor()
    await page.locator('.own-doc').getByText('// 验收笔记：有效位输出').waitFor()
    await snap('06-source-directory')
    assert.deepEqual((await readdir(notes)).sort(), ['rtl', '验证笔记.md'].sort())
    console.log('参考目录已授权并可只读预览', notes)
    console.log(
      '成品',
      join(folder, done.directory.reportFile),
      '已核对引文',
      done.research.report.items.length,
    )
    assert.match(await readFile(join(folder, '调度.md'), 'utf8'), /无后续派工/)
    const count = done.research.report.items.length
    assert.equal(page, startPage)
    assert.equal((await app.windows()).length, 1)
    await snap('adaptive-03-delivery')
    await relaunch()
    const restoredSide = (await openAffair(id)).locator('.own-side')
    await openReport().waitFor()
    assert.equal((await state()).research.report.items.length, count)
    await restoredSide.getByRole('button', { name: /^[▸▾] ibex-notes$/ }).waitFor()
    await page.getByRole('button', { name: /撤销本事务对「ibex-notes」/ }).click()
    await page.waitForFunction(() => !document.querySelector('[data-owner-grant]'))
    const grants = await page.evaluate(async (id) => window.cclinkStudio.ownerSources.list(id), id)
    assert.deepEqual(grants, [])
    console.log('重启后参考目录授权仍在，撤销后不再列出')
    assert.equal(await officer().locator('.own-answer p').first().innerText(), answer)
    console.log(
      'PASS single Studio window → goal → evidence review → same A follows up → sourced delivery → restored',
    )
  } else {
    // No compose form offers 从已有材料做摘录 any more.
    const tree = await handoffs()
    await tree.getByRole('button', { name: '交办一件新事' }).click()
    await page.getByRole('heading', { name: '交给 Bot 一件事' }).waitFor()
    assert.equal(await page.getByRole('button', { name: '从已有材料做摘录' }).count(), 0)
    const id = await start('芯片调研 · 入门资料', false)
    await page.getByRole('textbox', { name: '处理器说明', exact: true }).fill(a)
    await click('保存材料并继续')
    // The affair's Tab says what is missing; 交办 says it waits for material.
    await page.locator('.own-call').getByText('缺：系统说明').waitFor()
    assert.match(await (await rowOf(id)).innerText(), /等我提供资料/)
    await relaunch()
    await openAffair(id)
    assert.equal(
      await page.getByRole('textbox', { name: '处理器说明', exact: true }).inputValue(),
      a,
    )
    await page.getByRole('textbox', { name: '系统说明', exact: true }).fill(b)
    await click('保存材料并继续')
    await page.getByText('摘录简报', { exact: true }).waitFor()
    assert.match(await page.locator('.own-detail pre').innerText(), /系统芯片集成/)
    const dest = join(dir, '验收.md')
    await app.evaluate(({ dialog }, dest) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest })
    }, dest)
    await click('导出 Markdown')
    await page.getByText('已保存：' + dest, { exact: true }).waitFor()
    assert.match(await readFile(dest, 'utf8'), /两级流水线/)

    console.log(
      'PASS earlier 摘录 record → confirm → partially supply → restart → finish → export Markdown',
    )
    if (process.argv.includes('--agent')) {
      await start('芯片资料 · Agent 摘录', true)
      await page.getByRole('textbox', { name: '处理器说明', exact: true }).fill(a)
      await page.getByRole('textbox', { name: '系统说明', exact: true }).fill(b)
      await click('保存材料并继续')
      await page.waitForFunction(
        () =>
          ['已交付', '需要处理'].includes(document.querySelector('.own-call small')?.textContent),
        null,
        { timeout: 120000 },
      )
      console.log('Agent result:', await page.locator('.own-call').innerText())
      assert.match(await page.locator('.own-call small').innerText(), /已交付/)
      console.log('PASS native Agent result verified')
      const chat = page.locator('.own-detail aside')
      await chat
        .getByRole('textbox', { name: '询问 Bot' })
        .fill('用一句话说明这份简报引用了几份材料。')
      await chat.getByRole('button', { name: '发送给 Bot', exact: true }).click()
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('.own-detail aside .own-thread div')].some(
            (el) =>
              el.querySelector('b')?.textContent === 'Bot' &&
              el.querySelector('p')?.textContent?.trim(),
          ),
        null,
        { timeout: 95000 },
      )
      await chat.getByRole('button', { name: '发送给 Bot', exact: true }).waitFor()
      if (process.env.OWNER_SCREENSHOT)
        await page.screenshot({ path: process.env.OWNER_SCREENSHOT })
      console.log('PASS independent main chat replied with the affair context')
    }
  }
  ok = true
} catch (e) {
  console.error('Artifacts kept at', root)
  await s.fail(e)
} finally {
  await s.close().catch(() => {})
  if (ok) await rm(root, { recursive: true, force: true })
}
