#!/usr/bin/env node
// Real isolated Studio renderer and queue, deterministic Agent transport. No model calls.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { manual } from './smoke-pdf-sample.mjs'
import { openTestTerminal, writeAndObserve } from './terminal-smoke-pty.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { prepareComposerWorkspace, openComposer } from './lib/composer-fixture.mjs'
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1000))
const shots = resolve(process.env.SHOTS ?? '.cache/composer-inline-pills')
await mkdir(shots, { recursive: true })
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-pills-')))
const studio = createDevelopmentSmoke(import.meta.url, { directory })
const id = 'inline-pills-smoke'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
let page
try {
  const workspace = await prepareComposerWorkspace(studio)
  await writeFile(
    join(workspace, 'STUDIO_HOME.md'),
    '# 项目选区验收\n\n首页键盘测试，首页菜单测试。',
  )
  await writeFile(join(workspace, 'image-note.md'), '![local](pixel.png)')
  await writeFile(
    join(workspace, 'pixel.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  await mkdir(join(workspace, '资料'))
  await writeFile(join(workspace, 'guide.pdf'), manual())
  page = (await studio.launch()).page
  await openComposer(page, workspace, id)
  const path = join(workspace, 'notes.txt')
  await writeFile(path, '第一段\n第二段')
  const input = page.locator('[data-agent-panel-runtime="local"] .agent-input:visible').first()
  await input.waitFor()
  await input.evaluate(
    async (node, { workspace, path, id }) => {
      const { composerHandleOf } = await import('/src/features/agent-composer/composer-handle.ts')
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      window.chat = () => useAgentStore.getState().conversations[id]
      window.handle = () =>
        composerHandleOf(document.querySelector('[data-agent-panel-runtime="local"] .agent-input'))
      window.add = (line) => {
        const text = line === 1 ? '第一段' : '第二段'
        return window.handle().insertReference({
          kind: 'file-range',
          label: 'notes.txt:L' + line + '-L' + line,
          ref: {
            type: 'file-range',
            workspaceKey: workspace,
            path,
            startLine: line,
            endLine: line,
            selectedText: text,
            sourceSnapshot: text,
          },
        }).status
      }
    },
    { workspace, path, id },
  )
  const pills = input.locator('.reference-pill')
  const body = () => page.evaluate(() => window.handle().value)
  const count = async (n) => {
    await page.waitForFunction(
      (n) => document.querySelectorAll('.agent-input .reference-pill').length === n,
      n,
    )
  }
  const shot = async (name) => {
    await page.screenshot({ path: join(shots, 'composer-' + name + '.png') })
  }
  await input.focus()
  await page.keyboard.insertText('对比')
  const caret = () =>
    page.evaluate(() => [window.handle().selectionStart, window.handle().selectionEnd])
  await input.evaluate((node) => {
    node.blur()
    window.handle().focus()
  })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home')
  await page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  assert.deepEqual(await caret(), [0, 0])
  await page.evaluate(() => window.handle().setSelectionRange(2, 2))
  assert.equal(await page.evaluate(() => window.add(1)), 'inserted')
  const afterPill = (await body()).length
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(), [2, 2])
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await caret(), [afterPill, afterPill])
  console.log('PASS immediate line start after focus and collapsed arrow movement across pill')
  await page.keyboard.insertText('和')
  assert.equal(await page.evaluate(() => window.add(2)), 'inserted')
  await count(2)
  const before = await body()
  assert.match(before, /^对比\[引用1.*和\[引用2/)
  assert.equal(await page.evaluate(() => window.add(2)), 'duplicate')
  await input.press('Backspace')
  await count(1)
  await input.press(mod + '+z')
  await count(2)
  await input.press(mod + '+Shift+z')
  await count(1)
  await input.press(mod + '+z')
  await count(2)
  await pills
    .first()
    .getByRole('button', { name: /移除引用/ })
    .click()
  await count(1)
  await input.evaluate((node) =>
    node.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'historyUndo' }),
    ),
  )
  await count(2)
  assert.equal(await body(), before)
  await page.evaluate(() => {
    const edit = window.handle()
    const at = edit.value.indexOf('和')
    edit.replaceRange(at, at, '的结果', 'voice')
    edit.focus()
  })
  await page.keyboard.insertText('中文')
  assert.match(await body(), /的结果中文和/)
  console.log('PASS remembered caret, duplicate, atomic delete, undo, redo and voice splice')
  await page.evaluate(() => {
    const edit = window.handle()
    const position = edit.value.length
    edit.setSelectionRange(position, position)
  })
  const pending = await page.evaluate(() => window.chat().queuedMessages?.length ?? 0)
  await input.evaluate((node) => {
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    for (const key of ['Backspace', 'Enter'])
      node.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }))
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  })
  assert.equal(await page.evaluate(() => window.chat().queuedMessages?.length ?? 0), pending)
  await count(2)
  await input.press('Shift+Enter')
  await page.keyboard.insertText('给出差异和建议。')
  for (const themeSource of ['light', 'dark']) {
    await page.evaluate(async (themeSource) => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      await useSettingsStore.getState().updateSettings({ themeSource })
    }, themeSource)
    await shot(themeSource)
  }
  const separator = page.getByRole('separator', { name: '调整消息区和输入区高度' }).first()
  await separator.press('ArrowUp')
  const initialHeight = Number(await separator.getAttribute('aria-valuenow'))
  await separator.press('ArrowUp')
  assert.ok(Number(await separator.getAttribute('aria-valuenow')) > initialHeight)
  const width = await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const ui = useUIStore.getState()
    ui.setAgentPanelWidth(245)
    return ui.agentPanelWidth
  })
  await pills.first().hover()
  await page.locator('.reference-preview').waitFor()
  await shot('narrow')
  await page.evaluate(async (width) => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelWidth(width)
  }, width)
  await page.mouse.move(5, 5)
  const draft = await page.evaluate(() => window.handle().draft)
  await input.press('Enter')
  const queue = page.getByRole('region', { name: '待发送消息' })
  await queue.getByRole('button', { name: '编辑' }).first().click()
  await count(2)
  assert.equal(await page.evaluate(() => window.handle().draft), draft)
  await input.press('Enter')
  await queue.waitFor()
  const state = await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().finishStreamingMessage(id)
    const result = await window.queueSmokeDispatch()
    useAgentStore.getState().finishStreamingMessage(id)
    return {
      result,
      message: window.queuePayload?.message,
      resources: window.queuePayload?.resources,
      mounts: window.chat().mountedResources,
    }
  }, id)
  assert.equal(state.mounts.length, 0)
  assert.equal(state.resources?.length, 2, JSON.stringify(state.result))
  assert.ok(!state.message.includes('第一段'))
  assert.match(state.message, /引用1.*引用2/s)
  await count(0)
  const bubble = page.locator('.content-text .reference-pill')
  await bubble.nth(1).waitFor()
  assert.equal(await bubble.count(), 2)
  assert.equal(await bubble.getByRole('button', { name: /移除引用/ }).count(), 0)
  await shot('sent')
  await input.press(mod + '+z')
  await count(2)
  assert.equal(await page.evaluate(() => window.handle().draft), draft)
  await input.press(mod + '+Shift+z')
  await count(0)
  assert.equal(await page.evaluate(() => window.queueSmokeSent.length), 1)
  // A terminal selection is still a snapshot after the source tab has closed.
  const unsent = await page.evaluate((workspaceKey) => {
    const edit = window.handle()
    const result = edit.insertReference({
      kind: 'terminal',
      label: 'Terminal 选区',
      ref: {
        type: 'terminal',
        workspaceKey,
        tabId: 'closed-tab',
        sourceId: 'closed-session',
        selectedText: 'line one\nline two',
      },
    })
    if (result.status !== 'inserted') throw Error(result.reason ?? result.status)
    edit.setSelectionRange(0, 0)
    return edit.draft
  }, workspace)
  await input.press('ArrowUp')
  await count(2)
  assert.equal(await page.evaluate(() => window.handle().draft), draft)
  await input.press('ArrowDown')
  await count(1)
  assert.equal(await page.evaluate(() => window.handle().draft), unsent)
  await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().setMessageQueuePauseReason('smoke setup', id)
    useAgentStore.getState().beginRun(id)
  }, id)
  await input.press('Enter')
  await queue.waitFor()
  const selection = await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().finishStreamingMessage(id)
    const result = await window.queueSmokeDispatch()
    useAgentStore.getState().finishStreamingMessage(id)
    return {
      result,
      resources: window.queuePayload.resources,
      mounts: window.chat().mountedResources,
    }
  }, id)
  assert.equal(selection.result.status, 'accepted', JSON.stringify(selection.result))
  assert.equal(selection.resources.length, 1)
  assert.equal(selection.resources[0].ref.selectedText, 'line one\nline two')
  assert.equal(selection.resources[0].ref.terminalMount, undefined)
  assert.deepEqual(selection.mounts, [])
  await count(0)
  console.log('PASS resize, undo after dispatch, draft history and closed terminal snapshot')
  await page.evaluate(async (path) => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    useFsStore.getState().setSelectedPath(path)
  }, path)
  await input.focus()
  await page.keyboard.insertText('看后文')
  await page.evaluate(() => window.handle().setSelectionRange(1, 1))
  await page.keyboard.insertText('@notes')
  const pick = () =>
    page.locator('.agent-resource-menu-row').filter({ hasText: 'notes.txt' }).first().click()
  await pick()
  await count(1)
  assert.match(await body(), /^看\[引用1: notes.txt\]后文$/)
  assert.equal(await page.evaluate(() => window.chat().mountedResources.length), 0)
  await page.locator('.agent-resource-empty-trigger').first().click()
  await pick()
  await page.locator('.agent-resource-chip').filter({ hasText: 'notes.txt' }).first().waitFor()
  assert.equal(await page.evaluate(() => window.chat().mountedResources.length), 1)
  await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().setMessageQueuePauseReason('smoke setup', id)
    useAgentStore.getState().beginRun(id)
  }, id)
  await input.press('Enter')
  await queue.waitFor()
  const dispatched = await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().finishStreamingMessage(id)
    const result = await window.queueSmokeDispatch()
    useAgentStore.getState().finishStreamingMessage(id)
    return result
  }, id)
  assert.equal(dispatched.status, 'accepted', JSON.stringify(dispatched))
  await count(0)
  assert.equal(await page.evaluate(() => window.chat().mountedResources.length), 1)
  console.log('PASS typed @ is one turn, toolbar pin persists')
  await writeFile(path, '已修改\n第二段')
  await bubble.first().locator('.reference-link').click()
  await page.locator('.content-text .reference-pill[data-status="changed"]').waitFor()
  await bubble.nth(1).locator('.reference-link').click()
  console.log('PASS queue edit, dispatch, read-only transcript, history and changed source', shots)

  page.setDefaultTimeout(12000)
  await page.locator('[data-home-tab]:visible').first().click()
  await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const state = useAgentStore.getState()
    state.startStreamingMessage('reply-example', id)
    state.appendStreamDelta('回复键盘测试，回复菜单测试。', id)
    state.finishStreamingMessage(id)
  }, id)
  await input.click()
  await page.keyboard.insertText('前后')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(), [1, 1], 'ArrowLeft must commit before focus moves')
  await input.evaluate((node) => {
    const edit = window.handle()
    edit.setSelectionRange(2, 2)
    const selection = getSelection()
    selection.modify('move', 'backward', 'character')
    if (selection.focusOffset !== 1) throw Error('native caret not between 前 and 后')
    node.blur()
    selection.removeAllRanges()
  })
  assert.deepEqual(await caret(), [1, 1], 'blur before selectionchange')
  const currentDraft = () => page.evaluate(() => window.handle().draft)
  const check = async (name, label, text) => {
    await count(1)
    await input.locator('.reference-link').filter({ hasText: label }).waitFor()
    assert.equal(await body(), '前[引用1: ' + label + ']后')
    if (text) {
      assert((await currentDraft()).includes('\n' + text + '\n【行内引用结束'))
      await pills.first().hover()
      await page.locator('.reference-preview pre').filter({ hasText: text }).waitFor()
      await page.mouse.move(5, 5)
    }
    assert.equal(await page.evaluate(() => window.chat().mountedResources.length), 1)
    await shot(name)
    await input.press('Backspace')
    await count(0)
    assert.equal(await body(), '前后')
    await input.press(mod + '+z')
    await count(1)
    await input.press('Backspace')
    await count(0)
    console.log('PASS', name, label)
  }
  const select = async (locator, text, label, name, menu) => {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.evaluate((el, text) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const at = node.textContent.indexOf(text)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + text.length)
        const rect = range.getBoundingClientRect()
        return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 }
      }
    }, text)
    assert(box, text)
    await page.mouse.move(box.left, box.y)
    await page.mouse.down()
    await page.mouse.move(box.right, box.y, { steps: 15 })
    await page.mouse.up()
    assert.equal(await page.evaluate(() => window.getSelection().toString()), text)
    assert.deepEqual(await caret(), [1, 1], name + ' before insertion')
    if (menu) {
      await page.mouse.click((box.left + box.right) / 2, box.y, { button: 'right' })
      const action = page.getByRole('menuitem', { name: '发送到会话', exact: true })
      await action.waitFor()
      assert((await action.innerText()).includes(process.platform === 'darwin' ? '⌘L' : 'Ctrl+L'))
      await shot(name + '-menu')
      await action.click()
    } else await page.keyboard.press(mod + '+KeyL')
    await check(name, label, text)
  }
  for (const menu of [false, true]) {
    const suffix = menu ? '菜单测试' : '键盘测试'
    await select(
      page.getByText('首页键盘测试，首页菜单测试。', { exact: true }).first(),
      '首页' + suffix,
      '项目首页 · 选区',
      menu ? 'home-click' : 'home-key',
      menu,
    )
    await select(
      page.locator('.agent-message.assistant').filter({ hasText: '回复键盘测试' }).last(),
      '回复' + suffix,
      '助手回复选区',
      menu ? 'reply-click' : 'reply-key',
      menu,
    )
  }
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().showPanel('files')
  })
  await page
    .locator('.file-tree-item.file')
    .filter({ hasText: 'guide.pdf' })
    .first()
    .click({ button: 'right' })
  const actions = () => page.locator('.context-menu-item .context-menu-label').allInnerTexts()
  const order = async (mountFirst) => {
    const labels = await actions()
    const send = labels.findIndex((text) => text.includes('仅本条消息'))
    const mount = labels.findIndex((text) => text.includes('每条消息都带'))
    assert(
      send >= 0 && mount >= 0 && (mountFirst ? mount < send : send < mount),
      JSON.stringify(labels),
    )
  }
  await order(false)
  await shot('pdf-menu')
  await page.locator('[data-context-action="file.send"]').click()
  await check('file-tree-pdf', 'guide.pdf')
  await page
    .locator('[data-workbench-tab-id] .tab-title')
    .filter({ hasText: 'notes.txt' })
    .first()
    .click({ button: 'right' })
  await page.locator('[data-context-action="tab.send-to-conversation"]').click()
  await check('file-tab', 'notes.txt')
  if (process.platform === 'darwin') {
    const term = await openTestTerminal(page, 'Terminal · Inline')
    await writeAndObserve(page, term.id, "printf '%s%s\\n' 'INLINE-' 'OUTPUT'\r", 'INLINE-OUTPUT')
    const row = page
      .locator('.terminal-pty-surface .xterm-rows > div')
      .filter({ hasText: 'INLINE-OUTPUT' })
      .first()
    const rect = await row.boundingBox()
    assert(rect)
    const y = rect.y + rect.height / 2
    await page.mouse.move(rect.x + 1, y)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width - 2, y, { steps: 14 })
    await page.mouse.up()
    await page.keyboard.press('Meta+KeyL')
    await check('terminal-key', 'Terminal 选区', 'INLINE-OUTPUT')
  }
  await page
    .locator('.file-tree-item.directory')
    .filter({ hasText: '资料' })
    .first()
    .click({ button: 'right' })
  await order(true)
  await shot('folder-menu')
  await page.keyboard.press('Escape')
  const pdfMenu = async () =>
    page
      .locator('.file-tree-item.file')
      .filter({ hasText: 'guide.pdf' })
      .first()
      .click({ button: 'right' })
  await pdfMenu()
  await page.locator('[data-context-action="fileTree.mount"]').click()
  const chip = page.locator('.agent-resource-chip').filter({ hasText: 'guide.pdf' })
  await chip.waitFor()
  await count(0)
  await pdfMenu()
  await page.locator('[data-context-action="file.send"]').click()
  await count(1)
  assert.equal(await body(), '前[引用1: guide.pdf]后')
  const notice = await page.evaluate(async () => {
    const { useToastStore } = await import('/src/components/common/Toast.tsx')
    return useToastStore.getState().message
  })
  assert.match(notice, /只传一份，按 1 项计数/)
  await pdfMenu()
  await page.locator('[data-context-action="file.send"]').click()
  await count(1)
  await shot('pdf-both')
  await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().setMessageQueuePauseReason('smoke setup', id)
    useAgentStore.getState().beginRun(id)
  }, id)
  await input.press('Enter')
  await queue.waitFor()
  const sent = await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().finishStreamingMessage(id)
    const result = await window.queueSmokeDispatch()
    useAgentStore.getState().finishStreamingMessage(id)
    return { result, resources: window.queuePayload.resources }
  }, id)
  assert.equal(sent.result.status, 'accepted', JSON.stringify(sent.result))
  assert.equal(sent.resources.filter((r) => r.ref.path?.endsWith('/guide.pdf')).length, 1)
  await count(0)
  await chip.waitFor()
  await shot('pdf-after-send')
  console.log('PASS PDF menu, folder order, duplicate, one transmitted PDF and retained mount')
  await page
    .locator('.file-tree-item.file')
    .filter({ hasText: 'image-note.md' })
    .first()
    .click({ button: 'right' })
  await page.locator('[data-context-action="file.send"]').click()
  await count(1)
  await page.waitForFunction(() => window.chat().pendingImages?.length === 1)
  const imageId = await page.evaluate(() => window.chat().pendingImages[0].id)
  await input.press('Backspace')
  await count(0)
  assert.equal(await page.evaluate(() => window.chat().pendingImages.length), 0)
  await input.press(mod + '+z')
  await count(1)
  assert.equal(await page.evaluate(() => window.chat().pendingImages[0].id), imageId)
  await shot('markdown-undo')
  await input.press('Backspace')
  await count(0)
  console.log('PASS Markdown auto image, removal and undo')
  const other = 'inline-other'
  const beforeOther = await page.evaluate(async (other) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const state = useAgentStore.getState()
    state.createConversation({ id: other, activate: false, runtime: window.chat().runtime })
    state.setInput('目标草稿', other)
    state.setInput('原会话草稿', window.chat().id)
    return window.queueSmokeSent.length
  }, other)
  await page.waitForFunction(() => window.handle().value === '原会话草稿')
  await pdfMenu()
  await page.locator('[data-context-action="fileTree.other"]').click()
  await page.locator('[data-context-action="fileTree.other:inline-other"]').click()
  await count(1)
  assert((await body()).includes('目标草稿'))
  assert((await body()).includes('guide.pdf'))
  assert.equal(await page.evaluate(() => window.chat().input), '原会话草稿')
  assert.equal(await page.evaluate(() => window.queueSmokeSent.length), beforeOther)
  assert.equal(await chip.count(), 0)
  await shot('other-draft')
  console.log('PASS other draft, original draft preserved without submission')
} catch (error) {
  await page?.screenshot({ path: join(shots, 'composer-failure.png') }).catch(() => {})
  throw error
} finally {
  await studio.stop()
  await rm(directory, { recursive: true, force: true, maxRetries: 4 })
}
