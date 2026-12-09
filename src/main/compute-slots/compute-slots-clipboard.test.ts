import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { registerComputeSlotsIpc } from './compute-slots-ipc'
import { computeSlotsIpc } from '../../shared/ipc/compute-slots'
import type { ComputeSlotService } from './compute-slot-service'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'

const mocks = vi.hoisted(() => ({
  readText: vi.fn(),
  handlers: new Map<
    string,
    (event: unknown, input: unknown) => Promise<{ success: boolean; value?: unknown }>
  >(),
}))
vi.mock('electron', () => ({
  clipboard: { readText: mocks.readText },
  ipcMain: {
    handle: (name: string, fn: Parameters<typeof mocks.handlers.set>[1]) =>
      mocks.handlers.set(name, fn),
  },
}))

it('binds a masked preview to the exact main-process clipboard draft', async () => {
  const link = 'https://test.example/#token=' + randomUUID()
  mocks.readText.mockReturnValueOnce(link)
  let savedCorrectDraft = false
  const service = {
    previewCodexHostInput: () => ({ ok: true, maskedToken: link.slice(-4) }),
    addCodexHost: async (input: { connection: { text: string } }) => {
      savedCorrectDraft = input.connection.text === link
      return { status: 'saved' }
    },
  }
  registerComputeSlotsIpc(() => service as unknown as ComputeSlotService, {
    assert: () => {},
  } as unknown as TrustedRendererGuard)
  const preview = mocks.handlers.get(computeSlotsIpc.previewCodexHostInput.channel)!
  const add = mocks.handlers.get(computeSlotsIpc.addCodexHost.channel)!
  const draftId = randomUUID()
  expect((await preview({}, { connection: { kind: 'paste', text: 'invalid' } })).success).toBe(
    false,
  )
  expect(mocks.readText).not.toHaveBeenCalled()
  expect((await preview({}, { connection: { draftId } })).value).toEqual({
    ok: true,
    maskedToken: '••••',
  })
  expect((await add({}, { connection: { draftId: randomUUID() } })).success).toBe(false)
  expect((await add({}, { connection: { draftId } })).success).toBe(true)
  expect(savedCorrectDraft).toBe(true)
  expect(mocks.readText).toHaveBeenCalledTimes(1)
})
