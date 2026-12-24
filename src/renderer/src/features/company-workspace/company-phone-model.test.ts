import { describe, expect, it } from 'vitest'
import {
  defaultSerial,
  phoneDeliveryTitle,
  phoneMaterialsFromInspect,
  buildPhoneDeliveryAffairInput,
  findPhoneDelivery,
  parseBindings,
  phoneDeliveryStage,
  removeBinding,
  upsertBinding,
  type PhoneDeliveryAffairLike,
} from './company-phone-model'

const ref = { kind: 'local' as const, path: '/ws' }
const binding = { serial: 'SER1', accountId: 'acc', appName: '小红书', deviceLabel: 'Mi 14' }

function affair(overrides: Partial<PhoneDeliveryAffairLike> = {}): PhoneDeliveryAffairLike {
  return {
    id: 'a1',
    title: '手机投递 · 账号 · post.md',
    status: 'active',
    accountIds: ['acc'],
    materials: [{ path: '/ws/post.md' }],
    phoneDelivery: { serial: 'SER1' },
    flow: { nodes: [{ id: 'n1', title: 't', status: 'ready' }] },
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  }
}

describe('company phone model', () => {
  it('builds createAffair input with phone delivery linkage', () => {
    const input = buildPhoneDeliveryAffairInput({
      workspaceRef: ref,
      accountId: 'acc',
      accountLabel: '账号',
      principalId: 'p',
      markdownPath: '/ws/post.md',
      imagePaths: ['/ws/a.png'],
      binding,
    })
    expect(input.title.startsWith('手机投递 · ')).toBe(true)
    expect(input.accountIds).toEqual(['acc'])
    expect(input.materialPaths).toEqual(['/ws/post.md', '/ws/a.png'])
    expect(input.phoneDelivery).toEqual({ serial: 'SER1' })
    expect(input.nodeTitles).toHaveLength(3)
  })

  it('parses bindings defensively and upserts/removes', () => {
    expect(parseBindings('not json')).toEqual([])
    expect(parseBindings(JSON.stringify([{ serial: 1 }]))).toEqual([])
    const list = upsertBinding(upsertBinding([], binding), { ...binding, appName: ' 新 ' })
    expect(list).toHaveLength(1)
    expect(list[0]!.appName).toBe('新')
    expect(removeBinding(list, 'SER1', 'acc')).toEqual([])
  })

  it('finds only phone deliveries for same account and manuscript', () => {
    expect(findPhoneDelivery([affair()], 'acc', '/ws/post.md')?.id).toBe('a1')
    expect(
      findPhoneDelivery([affair({ phoneDelivery: undefined })], 'acc', '/ws/post.md'),
    ).toBeNull()
    expect(findPhoneDelivery([affair({ title: '发布' })], 'acc', '/ws/post.md')?.id).toBe('a1')
    expect(findPhoneDelivery([affair()], 'other', '/ws/post.md')).toBeNull()
  })

  it('caps title, does not default among multiple devices, extracts local assets', () => {
    expect(phoneDeliveryTitle('x'.repeat(300), '/ws/p.md')).toHaveLength(160)
    expect(defaultSerial([binding])).toBe('SER1')
    expect(defaultSerial([binding, { ...binding, serial: 'SER2' }])).toBe('')
    expect(
      phoneMaterialsFromInspect({
        source: { markdownPath: '/ws/p.md' },
        assets: [
          { kind: 'local', sourcePath: '/ws/a.png' },
          { kind: 'remote', sourcePath: 'https://x' },
        ],
        blockers: [{ message: '缺图' }],
      }),
    ).toEqual({ markdownPath: '/ws/p.md', imagePaths: ['/ws/a.png'], blockers: ['缺图'] })
  })

  it('never reports verified publication from manual steps', () => {
    const done = { title: 't', status: 'completed' }
    expect(phoneDeliveryStage(affair())).toBe('transfer')
    expect(
      phoneDeliveryStage(
        affair({
          status: 'completed',
          flow: {
            nodes: [
              { id: '1', ...done },
              { id: '2', ...done },
              { id: '3', ...done },
            ],
          },
        }),
      ),
    ).toBe('awaiting-verification')
  })
})
