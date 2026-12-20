#!/usr/bin/env node
// Optional long fixture. Run once per projection, without connecting a device.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const channel = process.argv[2]
assert(['local', 'cclink', 'codexhost'].includes(channel))
const directory = await mkdtemp(join(tmpdir(), 'studio-question-idle-'))
const studio = createDevelopmentSmoke(import.meta.url, { directory })
try {
  const { page } = await studio.launch()
  await page.waitForSelector('.main-window')
  await page.evaluate(async (channel) => {
    const entry = await (await fetch('/src/main.tsx')).text()
    const { default: React } = await import(entry.match(/from "([^"]*\/react\.js[^"]*)"/)[1])
    const { default: ReactDOM } = await import(
      entry.match(/from "([^"]*\/react-dom_client\.js[^"]*)"/)[1]
    )
    const { ProjectConversation } =
      await import('/src/components/agent-panel/project-conversation.tsx')
    const { projectInteraction } =
      await import('/src/features/codexhost-workspace/CodexHostAgentPanel.tsx')
    const { remoteQuestionKey } =
      await import('/src/features/cclink-remote/remote-question-state.ts')
    const host = document.createElement('div')
    host.style.cssText =
      'position:fixed;inset:0;z-index:99999;background:var(--bg-primary);display:flex'
    document.body.append(host)
    const f = (window.idleFixture = { inputs: 0, received: [] })
    for (const name of ['pointerdown', 'keydown', 'click', 'input', 'change'])
      host.addEventListener(name, () => f.inputs++, true)
    const request = {
      id: 'one',
      requestId: 'request',
      toolUseId: 'tool',
      questions: [
        {
          id: 'focus',
          question: '选两项',
          multiSelect: true,
          options: [{ label: '一' }, { label: '二' }, { label: '三' }],
        },
      ],
    }
    const receive = (answers) => f.received.push(answers)
    function Harness() {
      const ref = React.useRef(null)
      const [state, set] = React.useState({ workspace: 'a' })
      f.update = (patch) => set((prev) => ({ ...prev, ...patch }))
      const q = structuredClone(request)
      const item =
        channel === 'codexhost'
          ? projectInteraction(
              {
                title: '选择',
                epoch: 1,
                turnId: 'turn',
                requestId: q.requestId,
                actions: [],
                questions: q.questions.map((x) => ({
                  id: x.id,
                  prompt: x.question,
                  multiple: true,
                  choices: x.options.map((o) => o.label),
                })),
              },
              'session',
              state.disabled,
              (_, answers) => receive(answers),
            ).question
          : {
              kind: 'question',
              id: channel === 'local' ? q.id : remoteQuestionKey(q),
              question: {
                ...q,
                title: '选择',
                disabled: state.disabled,
                onSubmit: receive,
                maxAnswerLength: 4096,
              },
            }
      f.identity = JSON.stringify([item.id, item.question.questions])
      return React.createElement(ProjectConversation, {
        session: {
          runtime: channel === 'local' ? 'local' : 'remote',
          variant: 'center',
          timelineKey: channel + state.workspace,
          title: 'Agent',
          status: { tone: 'ready', label: '就绪' },
          diagnostics: { state: 'disabled', label: '诊断', onInvoke() {} },
          context: { activeWorkspaceRef: { kind: 'global' }, scope: { kind: 'all' } },
          notices: [],
          activities: [],
          permissions: [],
          timeline: state.workspace === 'a' && !state.missing ? [item] : [],
          empty: { title: '空', description: '' },
          input: {
            textareaRef: ref,
            value: '',
            available: true,
            running: true,
            stopCapability: { state: 'hidden' },
            onChange() {},
            onSubmit() {},
            toolbar: { runtime: { label: '测试' } },
          },
        },
      })
    }
    ReactDOM.createRoot(host).render(React.createElement(Harness))
  }, channel)
  const card = page.locator('.agent-question-card')
  const boxes = card.getByRole('checkbox')
  const checked = () => boxes.evaluateAll((nodes) => nodes.map((n) => n.checked))
  const expected = [true, true, false]
  await boxes.nth(0).check()
  await boxes.nth(1).check()
  const monitor = await card.evaluateHandle((node) => {
    const f = window.idleFixture
    const { inputs, identity } = f
    const original = [...node.querySelectorAll('input[type=checkbox]')]
    const start = performance.now()
    let samples = 0
    function check() {
      if (
        f.inputs !== inputs ||
        f.received.length ||
        identity !== f.identity ||
        node.dataset.checkedCount !== '2' ||
        document.activeElement !== original[1] ||
        original.some((box, i) => !box.isConnected || box.checked !== i < 2)
      )
        throw Error('idle selection, focus, identity or input changed')
    }
    return async (seconds) => {
      do {
        check()
        samples++
        await new Promise((done) => setTimeout(done, 100))
      } while (performance.now() - start < seconds * 1000)
      check()
      return samples
    }
  })
  for (const seconds of [60, 300])
    console.log(channel, seconds, await monitor.evaluate((sample, s) => sample(s), seconds))
  await monitor.dispose()
  const refresh = (patch) => page.evaluate((p) => window.idleFixture.update(p), patch)
  for (const patch of [
    { disabled: true },
    { missing: true },
    { missing: false, disabled: false },
  ]) {
    await refresh(patch)
    if (patch.missing) await card.waitFor({ state: 'detached' })
    else {
      await card.waitFor()
      await page.waitForFunction(
        (disabled) =>
          document.querySelector('.agent-question-options input')?.disabled === disabled,
        patch.disabled,
      )
      assert.deepEqual(await checked(), expected)
    }
  }
  assert.deepEqual(await page.evaluate(() => window.idleFixture.received), [])
  await card.getByRole('button').click()
  assert.deepEqual(await page.evaluate(() => window.idleFixture.received), [
    { focus: ['一', '二'] },
  ])
  console.log(channel, 'PASS simulated reconnect, received both answers')
} finally {
  await studio.stop()
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}
