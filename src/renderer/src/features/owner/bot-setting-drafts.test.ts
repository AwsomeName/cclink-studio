import { afterEach, expect, it, vi } from 'vitest'
import {
  confirmBotPageClose,
  setBotEdit,
  useBotEdits,
  useBotSaveState,
  saveBotSettings,
  forgetBotEdits,
} from './bot-setting-drafts'
import { emptyDescriptionEditor, useDescriptionDrafts } from './owner-description-drafts'

afterEach(() => {
  useBotEdits.setState({}, true)
  useBotSaveState.setState({}, true)
  useDescriptionDrafts.setState({ byOwner: {} })
  vi.unstubAllGlobals()
})

function setup() {
  const showMessageBox = vi.fn()
  const saveDescription = vi.fn()
  vi.stubGlobal('window', {
    cclinkStudio: { dialog: { showMessageBox }, ownerProfiles: { saveDescription } },
  })
  return { showMessageBox, saveDescription }
}

it('keeps settings by Bot and discards only the explicitly closed edits', async () => {
  const { showMessageBox } = setup()
  setBotEdit('a', 'webLimit', '42')
  setBotEdit('b', 'rule', '保留引用')
  expect(await confirmBotPageClose('c')).toBe(true)
  expect(showMessageBox).not.toHaveBeenCalled()
  showMessageBox.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
  expect(await confirmBotPageClose('a')).toBe(false)
  expect(useBotEdits.getState().a.webLimit).toBe('42')
  expect(await confirmBotPageClose('a')).toBe(true)
  expect(useBotEdits.getState().a.webLimit).toBeUndefined()
  expect(useBotEdits.getState().b.rule).toBe('保留引用')
})

it('does not discard edits made while a close prompt is open', async () => {
  const { showMessageBox } = setup()
  setBotEdit('a', 'writableSubdirs', '草稿')
  showMessageBox.mockResolvedValue({ response: 1 })
  const closing = confirmBotPageClose('a')
  setBotEdit('a', 'writableSubdirs', '草稿/新')
  expect(await closing).toBe(false)
  expect(useBotEdits.getState().a.writableSubdirs).toBe('草稿/新')
})

it('keeps a failed description save for retry before closing', async () => {
  const { showMessageBox, saveDescription } = setup()
  useDescriptionDrafts.setState({
    byOwner: {
      a: { ...emptyDescriptionEditor, base: { content: 'old', hash: 'old-hash' }, draft: 'new' },
    },
  })
  showMessageBox.mockResolvedValue({ response: 2 })
  saveDescription
    .mockRejectedValueOnce(Error('只读'))
    .mockResolvedValueOnce({ status: 'saved', hash: 'new-hash' })
  expect(await confirmBotPageClose('a')).toBe(false)
  expect(useDescriptionDrafts.getState().byOwner.a.draft).toBe('new')
  expect(await confirmBotPageClose('a')).toBe(true)
  expect(saveDescription).toHaveBeenLastCalledWith('a', 'new', 'old-hash')
})

it('blocks a second full-profile write across sections, but allows other Bots and retries', async () => {
  let finish!: () => void
  const write = saveBotSettings(
    'a',
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const stale = vi.fn(async () => {})
  await saveBotSettings('a', stale)
  expect(stale).not.toHaveBeenCalled()
  expect(await confirmBotPageClose('a')).toBe(false)
  await saveBotSettings('b', stale)
  expect(stale).toHaveBeenCalledTimes(1)
  finish()
  await write
  setBotEdit('a', 'webLimit', '42')
  await saveBotSettings('a', async () => {
    throw Error('只读')
  })
  expect(useBotSaveState.getState().a).toEqual({ busy: false, error: '只读' })
  expect(useBotEdits.getState().a.webLimit).toBe('42')
  await saveBotSettings('a', stale)
  expect(stale).toHaveBeenCalledTimes(2)
  expect(useBotSaveState.getState().a.error).toBeUndefined()
})

it('defers discard until the main process confirms deletion', async () => {
  const { showMessageBox } = setup()
  setBotEdit('a', 'rule', '保留资料')
  showMessageBox.mockResolvedValue({ response: 1 })
  expect(await confirmBotPageClose('a', 'delete')).toBe(true)
  expect(useBotEdits.getState().a.rule).toBe('保留资料')
  forgetBotEdits('a')
  expect(useBotEdits.getState().a.rule).toBeUndefined()
})
