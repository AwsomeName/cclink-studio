import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadIsolatedTencentChatSdk } from './tencent-chat-sdk-context'

let tempDir: string | null = null

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('isolated Tencent Chat SDK context', () => {
  it('loads an external verified SDK file without adding or replacing host globals', async () => {
    const keys = [
      'window',
      'Image',
      'XMLHttpRequest',
      'WebSocket',
      'navigator',
      'location',
      'performance',
    ] as const
    const before = Object.fromEntries(
      keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
    )

    tempDir = await mkdtemp(join(tmpdir(), 'cclink-tim-ctx-'))
    const entryPath = join(tempDir, 'index.js')
    await writeFile(
      entryPath,
      `
        globalThis.__timSandboxTouch = true
        module.exports = {
          create: (opts) => ({ sdkAppId: opts.SDKAppID }),
          EVENT: { SDK_READY: 'sdkStateReady', SDK_NOT_READY: 'sdkStateNotReady', MESSAGE_RECEIVED: 'onMessageReceived' },
          TYPES: { CONV_C2C: 'C2C' },
        }
      `,
      'utf8',
    )

    const sdk = await loadIsolatedTencentChatSdk(entryPath)

    expect(sdk.create).toBeTypeOf('function')
    expect(sdk.EVENT.SDK_READY).toBe('sdkStateReady')
    expect(sdk.TYPES.CONV_C2C).toBe('C2C')
    expect(sdk.create({ SDKAppID: 1_400_000_000 })).toEqual({ sdkAppId: 1_400_000_000 })
    expect((globalThis as Record<string, unknown>).__timSandboxTouch).toBeUndefined()
    for (const key of keys) {
      expect(Object.getOwnPropertyDescriptor(globalThis, key)).toEqual(before[key])
    }
  })

  it('rejects when entryPath is empty', async () => {
    await expect(loadIsolatedTencentChatSdk('')).rejects.toThrow('缺少已校验的腾讯 IM 组件路径')
  })
})
