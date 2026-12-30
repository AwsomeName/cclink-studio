#!/usr/bin/env node
import { composerValue } from './lib/agent-composer.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// Real Electron UI with fixture question events, no account or remote model calls.
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-question-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(44500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const userData = join(runDir, 'user-data')
await mkdir(userData)
let page
try {
  page = (await studio.launch()).page
  assert(page, 'Studio renderer did not start')
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(async () => {
    const entry = await (await fetch('/src/main.tsx')).text()
    const reactUrl = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)[1]
    const reactDomUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)[1]
    const { default: React } = await import(reactUrl)
    const { default: ReactDOM } = await import(reactDomUrl)
    const { ProjectConversation } =
      await import('/src/components/agent-panel/project-conversation.tsx')
    const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
    const host = document.createElement('div')
    host.style.cssText =
      'position:fixed;inset:0;z-index:99999;background:var(--bg-primary);display:flex'
    host.id = 'project-chat-smoke'
    document.body.append(host)
    const question = {
      type: 'userQuestion',
      id: 'question-1',
      timestamp: 1,
      requestId: 'run-1',
      toolUseId: 'tool-1',
      questions: [
        {
          id: 'market',
          header: '市场范围',
          question: '哪个市场？',
          options: [{ label: 'A股' }, { label: '美股' }],
        },
        {
          id: 'focus',
          header: '分析重点',
          question: '分析哪些维度？',
          multiSelect: true,
          options: [{ label: '牛熊周期复盘' }, { label: '估值与历史位置' }, { label: '趋势预测' }],
        },
        {
          id: 'output',
          header: '产出形式',
          question: '以什么形式产出？',
          options: [{ label: '深度报告+图表' }],
        },
      ],
    }
    const { remoteAgentComposerKey } =
      await import('/src/features/cclink-remote/remote-message-queue-state.ts')
    const ref = {
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'agent-1',
      workspaceId: 'questions',
      path: '/questions',
    }
    const messageKey = remoteAgentComposerKey(ref, 'session-1')
    useCclinkStore.setState({
      messages: {
        [messageKey]: [
          question,
          { type: 'agentText', id: 'text-1', content: '请确认三个选择', timestamp: 2 },
        ],
      },
    })
    const fixture = (window.questionSmoke = { submitted: [], patch: null, fail: null })
    fixture.changes = []
    fixture.inputs = 0
    fixture.current = () => useCclinkStore.getState().messages[messageKey][0]
    for (const type of [
      'pointerdown',
      'pointerup',
      'pointercancel',
      'keydown',
      'keyup',
      'click',
      'input',
      'change',
    ]) {
      host.addEventListener(
        type,
        (event) => {
          fixture.inputs++
          const label = event.target.closest('.agent-question-options label')
          if (!label) return
          fixture.changes.push({
            type,
            index: [...host.querySelectorAll('.agent-question-options label')].indexOf(label),
            checked: label.control.checked,
            space: event.code === 'Space',
            trusted: event.isTrusted,
          })
        },
        true,
      )
    }
    fixture.patch = (patch) => {
      const current = fixture.current()
      useCclinkStore.getState().handleRealtimeEvent({
        type: 'conversation',
        ref,
        serverId: 'agent-1',
        sessionId: 'session-1',
        phase: 'message',
        message: { ...current, ...patch },
      })
    }
    fixture.secondLabel = (label) => {
      const questions = structuredClone(question.questions)
      questions[1].options[1].label = label
      fixture.patch({ questions })
    }
    const image = document.createElement('canvas').toDataURL()
    function Harness() {
      const [checkLayout, setCheckLayout] = React.useState(true)
      fixture.finishLayout = () => setCheckLayout(false)
      const messages = useCclinkStore((state) => state.messages[messageKey])
      const [historyOnly, setHistoryOnly] = React.useState(false)
      fixture.historyOnly = setHistoryOnly
      const [control, setControl] = React.useState({ submitting: false })
      fixture.fail = () => setControl({ submitting: false, error: '等待远程设备响应超时，请重试' })
      const q = messages[0]
      const ref = React.useRef(null)
      const [draft, setDraft] = React.useState('')
      const candidates = {
        open: true,
        items: [],
        selectedIndex: 0,
        onRequestClose: () => setDraft(''),
      }
      const [variant, setVariant] = React.useState('center')
      const [source, setSource] = React.useState('remote')
      fixture.variant = setVariant
      fixture.source = setSource
      fixture.restart = (runtime, id) => {
        fixture.submitted = []
        fixture.changes = []
        setControl({ submitting: false })
        setSource(runtime)
        fixture.patch({ requestId: id, status: undefined, answered: false, resolution: undefined })
      }
      return React.createElement(ProjectConversation, {
        session: {
          runtime: source,
          variant,
          timelineKey: 'question-smoke',
          title: 'Agent',
          status: { tone: 'ready', label: 'Agent 就绪', detail: '隔离协议夹具' },
          diagnostics: { state: 'disabled', label: '诊断', onInvoke() {} },
          context: { activeWorkspaceRef: { kind: 'global' }, scope: { kind: 'all' } },
          notices: [],
          activities: [
            {
              id: 'tool',
              title: '正在执行工具',
              status: 'Bash',
              tone: 'info',
              rows: [],
              actions: [],
            },
          ],
          permissions: [],
          timeline: [
            {
              kind: 'message',
              id: 'history',
              conversationId: 'session-1',
              workspaceKey: 'fixture',
              detached: true,
              message: {
                id: 'history',
                role: 'user',
                timestamp: 1,
                rawText: '上一条',
                resources: checkLayout
                  ? [
                      {
                        id: 'image',
                        kind: 'image',
                        label: '图.png',
                        ref: {},
                        previewDataUrl: image,
                      },
                    ]
                  : [],
                content: [{ type: 'text', text: '上一条' }],
              },
            },
            {
              kind: 'question',
              id: JSON.stringify([q.id, q.requestId, q.toolUseId]),
              question: {
                ...q,
                title: 'Agent 需要你的选择',
                ...control,
                maxAnswerLength: 4096,
                onSubmit(answers) {
                  fixture.submitted.push(answers)
                  setControl({ submitting: true })
                },
              },
            },
            { kind: 'status', id: 'later-text', label: '请确认三个选择' },
          ].filter((item) => !historyOnly || item.kind !== 'question'),
          empty: { title: '开始', description: '' },
          input: {
            textareaRef: ref,
            value: draft,
            queue: checkLayout
              ? {
                  items: [{ id: 'queued', content: '队列中的消息', pendingImages: [] }],
                  onPause() {},
                  onResume() {},
                  onEdit() {},
                  onRemove() {},
                }
              : undefined,
            enhancements: {
              resourceCandidates: draft === '@' ? candidates : undefined,
              skillCandidates: draft === '/' ? candidates : undefined,
            },
            available: true,
            running: true,
            stopCapability: { state: checkLayout ? 'enabled' : 'hidden' },
            onChange: setDraft,
            onSubmit() {
              fixture.enqueued = draft
              setDraft('')
            },
            toolbar: checkLayout
              ? {
                  runtime: { label: '本机 Claude', detail: '我的登录' },
                  permissionMode: 'auto',
                  activePermissionMode: 'strict',
                  contextUsageSupported: true,
                }
              : { runtime: { label: '隔离测试' } },
          },
        },
      })
    }
    const root = ReactDOM.createRoot(host)
    root.render(React.createElement(Harness))
    fixture.openPinned = async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { WorkbenchAgentConversation } =
        await import('/src/components/workbench/WorkbenchAgentConversation.tsx')
      const store = useAgentStore.getState()
      const active = store.activeConversationId
      const id = store.createConversation({
        activate: false,
        runtime: store.conversations[active].runtime,
      })
      store.setInput('固定会话草稿', id)
      fixture.inspect = () => {
        const current = useAgentStore.getState()
        return {
          active: current.activeConversationId === active,
          original: current.conversations[active]?.input,
          pinned: current.conversations[id]?.input,
        }
      }
      root.render(
        React.createElement(WorkbenchAgentConversation, { tabId: 'smoke-tab', conversationId: id }),
      )
      return store.conversations[active].input
    }
  })
  const card = page.locator('#project-chat-smoke .agent-question-card')
  await card.waitFor()
  const host = page.locator('#project-chat-smoke')
  const composer = host.locator('.agent-input')
  const separator = host.locator('.agent-composer-resize-handle')
  await composer.fill('长草稿'.repeat(600))
  await separator.evaluate((handle) => {
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: 0 }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientY: window.innerHeight }))
    window.dispatchEvent(new PointerEvent('pointerup'))
  })
  await host.locator('.agent-composer-wrap.resized').waitFor()
  async function checkColumn(width, variant) {
    const layout = await host.evaluate((node, width) => {
      node.style.width = width + 'px'
      const bounds = (selector) => {
        const { left, right } = node.querySelector(selector).getBoundingClientRect()
        return [left, right]
      }
      const list = node.querySelector('.agent-messages')
      const toolbar = node.querySelector('.agent-composer-toolbar')
      const toolbarBox = toolbar.getBoundingClientRect()
      const textarea = node.querySelector('.agent-input')
      const buttons = [...toolbar.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
      // AI reviews and cloud proposals use the same inline row, without a live service here.
      const review = document.createElement('div')
      review.className = 'ai-reviews ai-reviews-inline'
      review.append(document.createElement('div'))
      node.querySelector('.agent-composer-resize-handle').before(review)
      const reviewBounds = bounds('.ai-reviews-inline > div')
      review.remove()
      return {
        reviewBounds,
        main: bounds('.agent-conversation-main'),
        queue: bounds('.agent-message-queue'),
        permission: bounds('.agent-turn-permission'),
        selectorLabels: ['.agent-runtime-label', '.agent-mode-btn-label'].map(
          (selector) => toolbar.querySelector(selector).clientWidth,
        ),
        draftFits:
          textarea.scrollHeight > textarea.clientHeight &&
          textarea.getBoundingClientRect().bottom <= toolbarBox.top &&
          toolbarBox.bottom <= node.getBoundingClientRect().bottom,
        imageActions: bounds('.agent-message.user.has-images > .message-actions'),
        overlapping: buttons.some((a, i) =>
          buttons
            .slice(i + 1)
            .some(
              (b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
            ),
        ),
        toolbarOverflow: toolbar.scrollWidth > toolbar.clientWidth + 1,
        reply: bounds('.agent-message.assistant'),
        userRight: bounds('.agent-message.user')[1],
        activity: bounds('.agent-panel-activity'),
        input: bounds('.agent-input-card'),
        overflow: list.scrollWidth > list.clientWidth,
      }
    }, width)
    const inset = Math.max(10, (width - 1000) / 2)
    const column = [layout.main[0] + inset, layout.main[1] - inset]
    assert.deepEqual(layout.reply, column, variant + ' reply at ' + width)
    assert.deepEqual(layout.queue, column)
    assert.deepEqual(layout.permission, column)
    assert(
      layout.selectorLabels.every((size) => size >= 28),
      variant + ' collapsed selector at ' + width,
    )
    assert.equal(layout.userRight, layout.reply[1])
    assert.deepEqual(layout.activity, layout.reply)
    assert.deepEqual(layout.input, layout.reply)
    assert.deepEqual(layout.reviewBounds, layout.input)
    assert(layout.draftFits, 'long draft must scroll without covering the toolbar at ' + width)
    assert(layout.imageActions[0] >= column[0] && layout.imageActions[1] <= layout.userRight)
    assert.equal(layout.overlapping, false, 'overlapping toolbar buttons at ' + width)
    assert.equal(layout.toolbarOverflow, false, 'toolbar overflow at ' + width)
    assert.equal(layout.overflow, false)
  }
  async function setVariant(variant) {
    await host.evaluate((node, variant) => {
      node.style.left = variant === 'side' ? 'auto' : '0'
      window.questionSmoke.variant(variant)
    }, variant)
    await host.locator('.agent-panel-' + variant).waitFor()
  }
  for (const variant of ['center', 'side']) {
    await setVariant(variant)
    for (const width of [2360, 1020, 960, 840, 720, 453, 420, 360, 350, 320, 280, 220])
      await checkColumn(width, variant)
  }
  await host.locator('.agent-follow-up-toggle').click()
  const followUp = host.locator('.agent-follow-up-menu')
  await followUp.waitFor()
  assert(
    await followUp.evaluate((menu) => {
      const card = menu.closest('.agent-input-card').getBoundingClientRect()
      const box = menu.getBoundingClientRect()
      return (
        box.left >= card.left && box.right <= card.right && menu.scrollWidth <= menu.clientWidth
      )
    }),
    'follow-up menu clipped in narrow panel',
  )
  await page.keyboard.press('Escape')
  await setVariant('center')
  await host.evaluate((node) => (node.style.width = '960px'))
  await separator.dblclick()
  await host.locator('.agent-composer-wrap.resized').waitFor({ state: 'detached' })
  await composer.fill('')
  // Resize only the pane. Above 1020px the composer moves without changing width.
  for (const action of ['addContext', 'permissionMode', 'contextUsage', 'runtime']) {
    await host.evaluate((node) => (node.style.width = '1000px'))
    const trigger = host.locator('[data-agent-action="' + action + '"]')
    await trigger.click()
    const menu = page.locator('.floating-surface.agent-composer-menu')
    await menu.waitFor({ state: 'visible' })
    for (const width of [1000, 1200, 1100]) {
      await host.evaluate((node, width) => (node.style.width = width + 'px'), width)
      await page.waitForFunction(
        (action) => {
          const anchor = document.querySelector(
            '#project-chat-smoke [data-agent-action="' + action + '"]',
          ).parentElement
          const popup = document.querySelector('.floating-surface.agent-composer-menu')
          const edge = popup.dataset.placement.endsWith('end') ? 'right' : 'left'
          return (
            Math.abs(anchor.getBoundingClientRect()[edge] - popup.getBoundingClientRect()[edge]) < 1
          )
        },
        action,
        { timeout: 3000 },
      )
    }
    await trigger.click()
    await menu.waitFor({ state: 'hidden' })
  }
  await page.evaluate(() => window.questionSmoke.finishLayout())
  await host.locator('.agent-message.user.has-images').waitFor({ state: 'detached' })
  async function checkCandidates(trigger, widths) {
    await host.evaluate((node, width) => (node.style.width = width + 'px'), widths[0])
    await composer.fill(trigger)
    const menu = page.locator(
      trigger === '@' ? '.agent-resource-menu:not(.agent-slash-menu)' : '.agent-slash-menu',
    )
    await menu.waitFor({ state: 'visible' })
    for (const width of widths) {
      await host.evaluate((node, width) => (node.style.width = width + 'px'), width)
      await page.waitForFunction(
        () => {
          const input = document
            .querySelector('#project-chat-smoke .agent-input-card')
            .getBoundingClientRect()
          const popup = document
            .querySelector('.floating-surface.agent-resource-menu')
            ?.getBoundingClientRect()
          return popup && popup.left === input.left && popup.right === input.right
        },
        null,
        { timeout: 3000 },
      )
    }
    await composer.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }
  for (const trigger of ['@', '/']) await checkCandidates(trigger, [1000, 1200, 1100, 850, 1000])
  await setVariant('side')
  for (const trigger of ['@', '/']) await checkCandidates(trigger, [350, 220, 960, 320])
  await setVariant('center')
  await host.evaluate((node) => (node.style.width = ''))
  const answers = []
  for (const runtime of ['local', 'remote']) {
    await page.evaluate((source) => window.questionSmoke.restart(source, 'run-' + source), runtime)
    await page.locator('#project-chat-smoke [data-agent-panel-runtime="' + runtime + '"]').waitFor()
    const first = card.getByRole('checkbox', { name: '牛熊周期复盘' })
    const second = card.getByRole('checkbox', { name: '估值与历史位置' })
    const checkBoth = async (step, third = false) => {
      assert.deepEqual(
        await card.getByRole('checkbox').evaluateAll((boxes) => boxes.map((box) => box.checked)),
        [true, true, third],
        runtime + ' ' + step,
      )
    }
    const submit = card.getByRole('button')
    assert(await submit.isDisabled())
    assert.equal(await first.isChecked(), false)
    assert.equal(await second.isChecked(), false)
    await first.check()
    await second.check()
    await checkBoth('after checking')
    await card.getByText('估值与历史位置', { exact: true }).click()
    assert.equal(await second.isChecked(), false)
    await second.press('Space')
    await checkBoth('after keyboard reselect')
    const inputs = await page.evaluate(() => window.questionSmoke.inputs)
    for (const label of ['估值与历史位置 ', '估值与历史位置\n', '估值与历史位置']) {
      await page.evaluate((value) => window.questionSmoke.secondLabel(value), label)
      await page.waitForFunction(
        (value) =>
          document.querySelectorAll('#project-chat-smoke .agent-question-options label > span')[1]
            ?.textContent === value,
        label,
      )
      assert.equal(await page.evaluate(() => window.questionSmoke.inputs), inputs)
      await checkBoth('second label refresh without input')
      assert(await second.evaluate((box) => box === document.activeElement))
    }
    // selectOption dispatches change without moving keyboard focus like a user does.
    await card.getByLabel('产出形式').focus()
    await card.getByLabel('产出形式').selectOption('深度报告+图表')
    assert(await submit.isDisabled())
    assert.equal(
      await card.locator('.agent-question-hint').innerText(),
      '按选项回答时，请先完成：市场范围',
    )
    await card.getByLabel('市场范围').focus()
    await card.getByLabel('市场范围').selectOption('A股')
    assert(await submit.isEnabled())
    // Between these reads only snapshots change. Never click, focus or re-check a box.
    const idle = () =>
      page.evaluate(() => [window.questionSmoke.inputs, window.questionSmoke.submitted.length])
    const before = await idle()
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.questionSmoke.historyOnly(true))
      await card.waitFor({ state: 'detached' })
      await page.evaluate(() => window.questionSmoke.historyOnly(false))
      await card.waitFor()
      assert.deepEqual(await idle(), before, runtime + ' unexpected input or auto-submit')
      await checkBoth('return from history-only snapshot')
      assert.equal(await card.getByLabel('产出形式').inputValue(), '深度报告+图表')
      assert.equal(await card.getByLabel('市场范围').inputValue(), 'A股')
    }
    await page.evaluate(() => window.questionSmoke.patch({ status: 'expired' }))
    await card.getByRole('button', { name: '提交答案并继续' }).waitFor()
    assert.equal(await card.getByLabel('市场范围').inputValue(), 'A股')
    await checkBoth('expired')
    await page.screenshot({ path: join(runDir, runtime + '-expired-with-answers.png') })
    assert.deepEqual(await idle(), before, runtime + ' unexpected input during expiry')
    await checkBoth('before submit')
    await submit.click()
    await card.getByRole('button', { name: '等待 Agent 确认…' }).waitFor()
    assert(await submit.isDisabled())
    await checkBoth('waiting for confirmation')
    await page.evaluate(() => window.questionSmoke.fail())
    await card.getByText('等待远程设备响应超时，请重试').waitFor()
    assert(await submit.isEnabled())
    await checkBoth('before retry')
    await submit.click()
    await page.evaluate(() =>
      window.questionSmoke.patch({ status: 'resolved', answered: true, resolution: 'new_turn' }),
    )
    await card.getByRole('button', { name: '已提交为新一轮消息' }).waitFor()
    assert(await submit.isDisabled())
    const submitted = await page.evaluate(() => window.questionSmoke.submitted)
    answers.push(submitted)
    assert.deepEqual(
      submitted,
      Array.from({ length: 2 }, () => ({
        market: ['A股'],
        focus: ['牛熊周期复盘', '估值与历史位置'],
        output: ['深度报告+图表'],
      })),
    )
    await page.screenshot({ path: join(runDir, runtime + '-accepted-as-new-turn.png') })
    // Replay the original order. Leave focus on checkbox 2 even after filling the selects.
    await page.evaluate(
      (source) => window.questionSmoke.restart(source, crypto.randomUUID()),
      runtime,
    )
    await card.getByRole('button', { name: '提交回答' }).waitFor()
    await first.check()
    await second.check()
    await card.getByLabel('产出形式').selectOption('深度报告+图表')
    await card.getByLabel('市场范围').selectOption('A股')
    await checkBoth('before idle')
    const idleCheck = await card.evaluateHandle((node) => {
      const f = window.questionSmoke
      const inputs = f.inputs
      const original = JSON.stringify(f.current().questions)
      const boxes = [...node.querySelectorAll('input[type=checkbox]')]
      const expected = [true, true, false]
      return () => {
        if (inputs !== f.inputs || f.submitted.length) throw Error('unexpected input or submit')
        if (original !== JSON.stringify(f.current().questions)) throw Error('questions changed')
        if (document.activeElement !== boxes[1]) throw Error('second checkbox lost focus')
        if (boxes.some((box, i) => !box.isConnected || box.checked !== expected[i]))
          throw Error('checkbox changed while idle')
      }
    })
    try {
      await idleCheck.evaluate(async (check) => {
        const f = window.questionSmoke
        for (let frame = 0; frame < 36; frame++) {
          check()
          if (frame === 12) f.patch({ status: 'expired' })
          if (frame > 12) f.patch(structuredClone(f.current()))
          await new Promise((done) => requestAnimationFrame(done))
        }
        check()
      })
      await card.getByRole('button', { name: '提交答案并继续' }).waitFor()
      await page.screenshot({ path: join(runDir, runtime + '-idle-second-focused.png') })
      await idleCheck.evaluate((check) => check())
    } finally {
      await idleCheck.dispose()
    }
    await submit.click()
    assert.deepEqual(await page.evaluate(() => window.questionSmoke.submitted), [submitted[0]])
    // Aim at the next answer, then expire BEFORE pointerdown. Locator.click()
    // would track the moving row and hide a click that clears the previous answer.
    const third = card.getByRole('checkbox', { name: '趋势预测' })
    for (const width of [960, 360]) {
      for (const target of [third, card.getByText('趋势预测', { exact: true })]) {
        await page.evaluate(
          ({ runtime, width }) => {
            const host = document.querySelector('#project-chat-smoke')
            host.style.width = width + 'px'
            // Exercise both a short timeline and a scrolling one following the bottom.
            host.querySelector('.agent-messages').firstElementChild.style.marginTop =
              width === 360 ? '1000px' : ''
            window.questionSmoke.restart(runtime, crypto.randomUUID())
          },
          { runtime, width },
        )
        await card.getByRole('button', { name: '提交回答' }).waitFor()
        await card.getByLabel('市场范围').selectOption('A股')
        await card.getByLabel('产出形式').selectOption('深度报告+图表')
        await first.check()
        await second.check()
        await card.evaluate((node) => {
          const list = node.closest('.agent-messages')
          list.scrollTop = list.scrollHeight
        })
        const box = await target.boundingBox()
        assert(box)
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await checkBoth('before expiry')
        await page.evaluate(() => window.questionSmoke.patch({ status: 'expired' }))
        await card.getByText(/原问题等待已超时/).waitFor()
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        )
        await checkBoth('after expiry without input')
        await page.mouse.down()
        await page.mouse.up()
        await checkBoth('click next option after expiry at ' + width, true)
        assert.deepEqual(await target.boundingBox(), box, runtime + ' option moved before press')
        await submit.click()
        await card.getByRole('button', { name: '等待 Agent 确认…' }).waitFor()
        assert.deepEqual(await page.evaluate(() => window.questionSmoke.submitted), [
          { ...submitted[0], focus: [...submitted[0].focus, '趋势预测'] },
        ])
      }
    }
    await page.evaluate(() => {
      const host = document.querySelector('#project-chat-smoke')
      host.style.width = ''
      host.querySelector('.agent-messages').firstElementChild.style.marginTop = ''
    })
    // Deliver the status update BETWEEN down and up. A locator click would
    // recompute the target after layout changes and miss this race.
    for (const target of [second, card.getByText('估值与历史位置', { exact: true })]) {
      await page.evaluate(
        (source) => window.questionSmoke.restart(source, crypto.randomUUID()),
        runtime,
      )
      await card.getByRole('button', { name: '提交回答' }).waitFor()
      await card.getByLabel('市场范围').selectOption('A股')
      await card.getByLabel('产出形式').selectOption('深度报告+图表')
      await first.check()
      const box = await target.boundingBox()
      assert(box)
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      try {
        await page.evaluate(() => window.questionSmoke.patch({ status: 'expired' }))
        await card.getByRole('button', { name: '提交答案并继续' }).waitFor()
        assert.deepEqual(await target.boundingBox(), box, runtime + ' option moved during press')
      } finally {
        await page.mouse.up()
      }
      await card.getByText(/原问题等待已超时/).waitFor()
      await checkBoth('expired during press')
      await submit.click()
      await card.getByRole('button', { name: '等待 Agent 确认…' }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.questionSmoke.submitted), [submitted[0]])
      await page.evaluate(() =>
        window.questionSmoke.patch({ status: 'resolved', answered: true, resolution: 'new_turn' }),
      )
      await card.getByRole('button', { name: '已提交为新一轮消息' }).waitFor()
    }
  }
  assert.deepEqual(answers[0], answers[1])
  // Identical session facts must produce the same layout regardless of the source.
  const panel = page.locator('#project-chat-smoke .agent-panel')
  await host.evaluate((node) => (node.style.width = '320px'))
  await setVariant('side')
  const input = panel.locator('.agent-input')
  await page.mouse.move(0, 0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value
    }, theme)
    for (const width of [320, 420, 820]) {
      await page.locator('#project-chat-smoke').evaluate((node, w) => {
        node.style.width = w + 'px'
      }, width)
      const layouts = []
      const screenshots = []
      for (const source of ['local', 'remote']) {
        await page.evaluate((src) => window.questionSmoke.source(src), source)
        await page
          .locator('#project-chat-smoke [data-agent-panel-runtime="' + source + '"]')
          .waitFor()
        const layout = await panel.evaluate(async (node) => {
          const tools = node.querySelector('.agent-composer-toolbar')
          await document.fonts.ready
          await Promise.allSettled(
            tools
              .getAnimations({ subtree: true })
              .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
              .map((animation) => animation.finished),
          )
          return {
            theme: document.documentElement.dataset.theme,
            icons: [...tools.querySelectorAll('svg')].map((icon) => [
              icon.outerHTML,
              icon.getBoundingClientRect().toJSON(),
              getComputedStyle(icon).color,
            ]),
            inputs: node.querySelectorAll('.agent-input').length,
            overflow: tools.scrollWidth > tools.clientWidth + 1,
            actions: [...node.querySelectorAll('[data-agent-action]')].map((el) => [
              el.dataset.agentAction,
              el.offsetLeft,
              el.offsetTop,
              el.offsetWidth,
              el.offsetHeight,
            ]),
          }
        })
        assert.equal(layout.theme, theme)
        assert.equal(layout.inputs, 1)
        assert.equal(layout.overflow, false, 'toolbar overflow at ' + width)
        layouts.push({ ...layout, accessible: await panel.ariaSnapshot() })
        // Require two byte-identical paints of each source before comparing the pair.
        // A first paint of the same SVG can differ at its antialiased edge.
        let previous
        let stable = false
        for (let frame = 0; frame < 5; frame++) {
          const shot = await panel.locator('.agent-composer-toolbar').screenshot({
            animations: 'disabled',
            path: join(runDir, `toolbar-${theme}-${width}-${source}-${frame}.png`),
          })
          if (previous?.equals(shot)) {
            screenshots.push(shot)
            stable = true
            if (frame > 1) console.log('Toolbar stabilized', theme, width, source, frame + 1)
            break
          }
          previous = shot
        }
        assert(stable, `unstable toolbar at ${theme} ${width} ${source}`)
      }
      assert.deepEqual(layouts[0], layouts[1])
      assert(
        screenshots[0].equals(screenshots[1]),
        'toolbar screenshot mismatch at ' + theme + ' ' + width,
      )
    }
  }
  async function moveToStart() {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home')
    // Native cursor navigation updates the editor on the next selectionchange.
    await page.waitForFunction(async () => {
      const { composerHandleOf } = await import('/src/features/agent-composer/composer-handle.ts')
      const edit = composerHandleOf(document.querySelector('#project-chat-smoke .agent-input'))
      return (
        edit?.isFocused() &&
        edit.selectionStart === 0 &&
        edit.selectionEnd === 0 &&
        document.getSelection()?.anchorOffset === 0
      )
    })
  }
  // A real click tells ProseMirror the next move to position zero is intentional,
  // not Chromium resetting the selection after an automatic focus.
  await input.click()
  await input.fill('原始草稿')
  await moveToStart()
  await page.keyboard.press('ArrowUp')
  assert.equal(await composerValue(input), '上一条')
  await page.keyboard.press('ArrowDown')
  assert.equal(await composerValue(input), '原始草稿')
  await moveToStart()
  await page.keyboard.press('ArrowUp')
  await input.fill('修改后的历史')
  await page.keyboard.press('ArrowDown')
  assert.equal(await composerValue(input), '修改后的历史')
  await input.fill('起草')
  await input.press('Shift+Enter')
  assert.equal(await composerValue(input), '起草\n')
  await input.press('Enter')
  assert.equal(await page.evaluate(() => window.questionSmoke.enqueued), '起草\n')
  await input.fill('保留草稿')
  await panel.locator('.agent-follow-up-toggle').click()
  assert.equal(await panel.locator('.agent-follow-up-menu button:disabled').count(), 2)
  await page.keyboard.press('Escape')
  assert.equal(await composerValue(input), '保留草稿')
  const original = await page.evaluate(() => window.questionSmoke.openPinned())
  const pinned = page.locator('#project-chat-smoke .agent-panel-center .agent-input')
  await pinned.waitFor({ timeout: 8000 })
  assert.equal(await composerValue(pinned), '固定会话草稿')
  await pinned.fill('编辑固定会话')
  assert.deepEqual(await page.evaluate(() => window.questionSmoke.inspect()), {
    active: true,
    original,
    pinned: '编辑固定会话',
  })
  await writeFile(
    join(runDir, 'result.json'),
    JSON.stringify(
      {
        ok: true,
        remoteWasStubbed: true,
        checked: [
          'same timeline, inline reviews, image actions and toolbar in both positions from 220 to 2360 px',
          'five open toolbar menus follow their triggers when only the pane resizes',
          'selector labels, resized draft and narrow follow-up menu',
          'open @ and / menus follow the composer in both layouts when only the pane resizes',
          'single toolbar at 320, 420 and 820 px',
          'local and remote action positions match',
          'history navigation restores the draft and preserves edited history',
          'newline, queue and disabled follow-ups',
          'pinned workbench draft stays separate from the active conversation',
          'missing selection hint',
          'history-only snapshots preserve answers without any input',
          'unchanged questions keep both checks and second focus through idle, expiry and capture',
          'second checkbox retains selection and focus through whitespace-only updates',
          'expiry preserves selections',
          'expiry before pressing the next option never toggles the previous answer',
          'expiry during checkbox and label press preserves native clicks',
          'retry preserves answers',
          'confirmed new turn state',
        ],
        answers,
      },
      null,
      2,
    ),
  )
  console.log(JSON.stringify({ ok: true, remoteWasStubbed: true, runDir }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  const changes = await page?.evaluate(() => window.questionSmoke?.changes).catch(() => undefined)
  console.error(JSON.stringify({ ok: false, error: error.message, changes, runDir }))
  process.exitCode = 1
} finally {
  await studio.stop()
}
