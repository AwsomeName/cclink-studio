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
    previewCodexHostInput: () => ({ ok: true, maskedToken: '••••' + link.slice(-4) }),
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
    maskedToken: '••••' + link.slice(-4),
  })
  expect((await add({}, { connection: { draftId: randomUUID() } })).success).toBe(false)
  expect((await add({}, { connection: { draftId } })).success).toBe(true)
  expect((await add({}, { connection: { draftId } })).success).toBe(false)
  expect(savedCorrectDraft).toBe(true)
  expect(mocks.readText).toHaveBeenCalledTimes(1)
})

it('accepts direct textarea and manual drafts and never echoes secret-bearing clipboard refusals', async () => {
  mocks.readText.mockClear()
  const secretToken = 'Ab3_' + 'x'.repeat(32) + '9z8y'
  const received: unknown[] = []
  const service = {
    previewCodexHostInput: (connection: {
      kind: 'paste' | 'manual'
      text?: string
      origin?: string
      token?: string
    }) => {
      received.push(connection)
      if (connection.kind === 'paste') {
        const text = connection.text ?? ''
        if (text.includes('127.0.0.1')) {
          return {
            ok: false,
            issue: 'local-link',
            message: '本机链接',
            host: '127.0.0.1:4400',
            prefillOrigin: null,
          }
        }
        if (text.includes('/app#token=')) {
          return {
            ok: false,
            issue: 'invalid-address',
            message: '带路径',
            host: '192.168.1.20:4400',
            prefillOrigin: null,
          }
        }
        if (!text.includes('#token=')) {
          return {
            ok: false,
            issue: 'missing-token',
            message: '缺少令牌',
            maskedEcho: text,
            detectedLabel: '地址',
            host: '192.168.1.20:4400',
            prefillOrigin: 'http://192.168.1.20:4400',
          }
        }
        return {
          ok: true,
          host: '192.168.1.20:4400',
          originKind: 'lan',
          maskedToken: '••••9z8y',
          tokenLength: secretToken.length,
          fromPairJson: false,
          existing: null,
        }
      }
      if (!connection.origin) {
        return {
          ok: false,
          issue: 'invalid-address',
          message: '请填写地址',
          host: null,
          prefillOrigin: null,
        }
      }
      return {
        ok: true,
        host: '192.168.1.20:4400',
        originKind: 'lan',
        maskedToken: '••••9z8y',
        tokenLength: (connection.token ?? '').length,
        fromPairJson: false,
        existing: null,
      }
    },
    addCodexHost: async () => ({ status: 'saved' }),
  }
  registerComputeSlotsIpc(() => service as unknown as ComputeSlotService, {
    assert: () => {},
  } as unknown as TrustedRendererGuard)
  const preview = mocks.handlers.get(computeSlotsIpc.previewCodexHostInput.channel)!
  const add = mocks.handlers.get(computeSlotsIpc.addCodexHost.channel)!

  // Direct textarea input: does not touch clipboard and preserves maskedToken tail.
  const typedDraftId = randomUUID()
  const typedPreview = await preview(
    {},
    {
      connection: { draftId: typedDraftId, text: `http://192.168.1.20:4400/#token=${secretToken}` },
    },
  )
  expect(typedPreview).toMatchObject({
    success: true,
    value: { ok: true, maskedToken: '••••9z8y' },
  })
  expect(mocks.readText).not.toHaveBeenCalled()
  expect((await add({}, { connection: { draftId: typedDraftId } })).success).toBe(true)

  // Non-secret clipboard text is echoed so the textarea shows what was pasted.
  mocks.readText.mockReturnValueOnce('http://192.168.1.20:4400/')
  const missingTokenClip = await preview({}, { connection: { draftId: randomUUID() } })
  expect(missingTokenClip).toMatchObject({
    success: true,
    value: { ok: false, issue: 'missing-token', maskedEcho: 'http://192.168.1.20:4400/' },
  })

  // Secret-bearing refused clipboard links never echo raw text back to renderer.
  mocks.readText.mockReturnValueOnce(`http://127.0.0.1:4400/?token=${secretToken}`)
  const localClip = await preview({}, { connection: { draftId: randomUUID() } })
  expect(JSON.stringify(localClip)).not.toContain(secretToken)

  mocks.readText.mockReturnValueOnce(`http://192.168.1.20:4400/app#token=${secretToken}`)
  const pathClip = await preview({}, { connection: { draftId: randomUUID() } })
  expect(JSON.stringify(pathClip)).not.toContain(secretToken)

  // Manual clipboard token pasted before origin can be reused once origin is typed.
  mocks.readText.mockReturnValueOnce(secretToken)
  const tokenDraftId = randomUUID()
  await preview({}, { connection: { draftId: tokenDraftId, origin: '' } })
  const manualReuseId = randomUUID()
  const manualReused = await preview(
    {},
    {
      connection: {
        draftId: manualReuseId,
        origin: 'http://192.168.1.20:4400',
        tokenDraftId,
      },
    },
  )
  expect(manualReused).toMatchObject({
    success: true,
    value: { ok: true, maskedToken: '••••9z8y' },
  })
  expect((await add({}, { connection: { draftId: manualReuseId } })).success).toBe(true)
  expect(received).toContainEqual({
    kind: 'manual',
    origin: 'http://192.168.1.20:4400',
    token: secretToken,
  })
})

it('ties a verified manifest to one draft, rejects forged fields and aborts on clear', async () => {
  const manifest = { hostname: 'Studio', platform: 'linux', version: '1', nodeId: 'peer' }
  let signal: AbortSignal | undefined
  const service = {
    previewCodexHostInput: () => ({ ok: true, maskedToken: '••••abcd' }),
    verifyCodexHostInput: vi.fn(async (_connection, current: AbortSignal) => {
      signal = current
      return { ok: true, manifest, matchedNodeId: null }
    }),
    addCodexHost: vi.fn(async () => ({ status: 'saved' })),
  }
  registerComputeSlotsIpc(() => service as unknown as ComputeSlotService, {
    assert: () => {},
  } as unknown as TrustedRendererGuard)
  const call = (channel: string, input: unknown) => mocks.handlers.get(channel)!({}, input)
  const connection = { draftId: randomUUID() }
  const preview = () =>
    call(computeSlotsIpc.previewCodexHostInput.channel, {
      connection: { ...connection, text: 'https://example.test/#token=' + 'a'.repeat(20) },
    })
  await preview()
  expect(
    (
      await call(computeSlotsIpc.verifyCodexHostInput.channel, {
        connection: { ...connection, manifest },
      })
    ).success,
  ).toBe(false)
  expect((await call(computeSlotsIpc.verifyCodexHostInput.channel, { connection })).success).toBe(
    true,
  )
  expect(service.addCodexHost).not.toHaveBeenCalled()
  await call(computeSlotsIpc.addCodexHost.channel, { connection })
  expect(service.addCodexHost).toHaveBeenCalledWith(expect.anything(), manifest)
  expect(service.verifyCodexHostInput).toHaveBeenCalledTimes(1)
  await preview()
  await call(computeSlotsIpc.verifyCodexHostInput.channel, { connection })
  await call(computeSlotsIpc.clearCodexHostDraft.channel, connection)
  expect(signal?.aborted).toBe(true)
  expect((await call(computeSlotsIpc.addCodexHost.channel, { connection })).success).toBe(false)
})
