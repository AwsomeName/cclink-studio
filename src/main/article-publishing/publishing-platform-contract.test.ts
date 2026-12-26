import type { Page } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { PublishingAdapter, PublishingAdapterRegistry } from './publishing-adapter'
import {
  createSingleFollowupAuthorizer,
  isDefinitelyRejectedUploadError,
  wrapSingleArmImageUploadSession,
  wrapSingleArmPublicationSession,
  type ImageUploadSession,
  type PublicationHost,
  type PublicationReceipt,
  type PublicationSession,
} from './publishing-platform-contract'

describe('publishing-platform-contract fake adapter suite (Step 2b)', () => {
  it('guarantees arm() runs at most once and dispose() is idempotent across repeated host triggers', async () => {
    let rawArms = 0
    let rawDisposes = 0
    const rawSession: PublicationSession<PublicationReceipt> = {
      arm: () => {
        rawArms += 1
        if (rawArms > 1) throw new Error('adapter arm() must not be called twice')
      },
      settle: async () => ({
        kind: 'receipt',
        receipt: { uid: 'u1', id: '999', url: 'https://t.bilibili.com/999' },
      }),
      dispose: async () => {
        rawDisposes += 1
      },
    }

    const wrapped = wrapSingleArmPublicationSession(rawSession)
    // Repeated host dispatch guard calls must not re-invoke adapter arm()
    wrapped.arm()
    wrapped.arm()
    wrapped.arm()
    expect(rawArms).toBe(1)

    await Promise.all([wrapped.dispose(), wrapped.dispose()])
    await wrapped.dispose()
    expect(rawDisposes).toBe(1)
  })

  it('preserves post-dispatch receipt via settle(receipt-only) when the click action throws', async () => {
    const settleModes: string[] = []
    const fakeSession: PublicationSession<PublicationReceipt> = {
      arm: vi.fn(),
      settle: async (mode) => {
        settleModes.push(mode)
        if (mode === 'continue') {
          throw new Error('click timed out after server accepted')
        }
        return {
          kind: 'receipt',
          receipt: {
            uid: 'u1',
            id: '1246694229973925912',
            url: 'https://t.bilibili.com/1246694229973925912',
          },
        }
      },
      dispose: vi.fn(),
    }

    const registry = new PublishingAdapterRegistry({
      bilibili: {
        probe: vi.fn(),
        probeDraftList: vi.fn(),
        verifyBody: vi.fn(),
        openPublicationSession: async () => fakeSession,
      },
    })
    const adapter = new PublishingAdapter(registry)
    const host: PublicationHost = {
      isCurrent: () => false,
      isReceiptCurrent: () => true,
      recordProgress: vi.fn(async () => undefined),
      authorizeFollowupDispatch: createSingleFollowupAuthorizer(() => undefined),
    }

    const session = await adapter.openPublicationSession(
      'bilibili',
      { url: () => 'https://t.bilibili.com/' } as unknown as Page,
      { uid: 'u1', title: '标题', text: '正文', images: [] },
      host,
    )
    expect(session).not.toBeNull()
    session!.arm()
    await expect(session!.settle('continue')).rejects.toThrow('click timed out')
    // Catch path calls receipt-only and still recovers the durable receipt
    const recovered = await session!.settle('receipt-only')
    expect(recovered).toEqual({
      kind: 'receipt',
      receipt: {
        uid: 'u1',
        id: '1246694229973925912',
        url: 'https://t.bilibili.com/1246694229973925912',
      },
    })
    expect(settleModes).toEqual(['continue', 'receipt-only'])
  })

  it('enforces authorizeFollowupDispatch order (revalidate -> recheck -> markAttempted -> sync permit) and at-most-once limit', async () => {
    const order: string[] = []
    let active = true
    const authorize = createSingleFollowupAuthorizer(() => {
      if (!active) throw new Error('cancelled')
    })

    const permit = await authorize({
      id: 'bilibili.confirm-terms',
      revalidate: async () => {
        order.push('revalidate')
      },
      recheck: async () => {
        order.push('recheck')
      },
      markAttempted: async () => {
        order.push('markAttempted')
      },
    })
    expect(order).toEqual(['revalidate', 'recheck', 'markAttempted'])
    expect(() => permit()).not.toThrow()

    // Cancelled after markAttempted: sync permit immediately throws before click
    active = false
    expect(() => permit()).toThrow('cancelled')

    // Second followup authorization in the same session is forbidden even if active again
    active = true
    await expect(
      authorize({
        id: 'bilibili.confirm-terms',
        revalidate: async () => undefined,
        recheck: async () => undefined,
        markAttempted: async () => undefined,
      }),
    ).rejects.toThrow(/禁止重复授权后续派发/u)
  })

  it('separates ImageUploadSession single-arm and cross-package definitely-rejected error code without instanceof', async () => {
    let arms = 0
    let disposes = 0
    const rawUpload: ImageUploadSession = {
      arm: () => {
        arms += 1
      },
      receiptAfterSuccess: async () => ({ platformUrl: 'https://i0.hdslb.com/bfs/new_dyn/a.png' }),
      assertUnique: vi.fn(),
      dispose: () => {
        disposes += 1
      },
    }

    const wrapped = wrapSingleArmImageUploadSession(rawUpload)
    wrapped.arm()
    wrapped.arm()
    expect(arms).toBe(1)
    expect(await wrapped.receiptAfterSuccess()).toEqual({
      platformUrl: 'https://i0.hdslb.com/bfs/new_dyn/a.png',
    })
    await wrapped.dispose()
    await wrapped.dispose()
    expect(disposes).toBe(1)

    // Cross-package error check relies on code === 'definitely-rejected', not class instanceof
    const foreignPackError = Object.assign(new Error('upload rejected by platform'), {
      code: 'definitely-rejected' as const,
    })
    expect(isDefinitelyRejectedUploadError(foreignPackError)).toBe(true)
    expect(isDefinitelyRejectedUploadError(new Error('generic network error'))).toBe(false)
    expect(isDefinitelyRejectedUploadError({ code: 'definitely-rejected' })).toBe(false)
  })
})
