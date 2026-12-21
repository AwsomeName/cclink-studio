import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// Await each IPC result explicitly. A Promise is truthy even before the PTY produces output.
async function until(check, description) {
  const deadline = Date.now() + 12000
  do {
    const value = await check()
    if (value) return value
    await delay(40)
  } while (Date.now() < deadline)
  throw Error('Timed out waiting for ' + description)
}

export async function openTestTerminal(page, title) {
  const target = await page.evaluate(async (title) => {
    const { newTerminal } = await import('/src/bootstrap/commands/terminal-navigation.ts')
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    await newTerminal()
    const state = useTabStore.getState()
    const tab = state.getActiveTab()
    state.updateTabTitle(tab.id, title)
    return { tabId: tab.id, id: tab.terminal.sessionId }
  }, title)
  await until(
    () =>
      page.evaluate(async ({ id, tabId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const tab = useTabStore.getState().tabs.find((t) => t.id === tabId)
        return tab?.terminal?.sessionId === id && tab.terminal.status === 'running'
      }, target),
    'running PTY',
  )
  return target
}

export async function writeAndObserve(page, id, data, expected) {
  assert(!data.includes(expected), 'the echoed command must not satisfy the output check')
  const result = await page.evaluate((input) => window.cclinkStudio.terminal.writePty(input), {
    terminalSessionId: id,
    data,
  })
  assert(result.success, result.error)
  await until(
    () =>
      page.evaluate(
        async ({ id, expected }) => {
          const session = (await window.cclinkStudio.terminal.listSessions()).find(
            (s) => s.sessionId === id,
          )
          return session?.outputBuffer
            .filter((l) => l.kind === 'stdout')
            .map((l) => l.text)
            .join('')
            .includes(expected)
        },
        { id, expected },
      ),
    'test result in the selected PTY',
  )
}
