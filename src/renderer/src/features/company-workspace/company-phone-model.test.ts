import { describe, expect, it } from 'vitest'
import {
  defaultSerial,
  phoneDeliveryTitle,
  phoneMaterialsFromInspect,
  buildPhoneDeliveryAffairInput,
  findPhoneDelivery,
  parseLegacyBindings,
  phoneDeliveryStage,
  phoneDeliverySteps,
  phoneStepNode,
  readLegacyBindings,
  withoutLegacy,
  writeLegacyLeftovers,
  type PhoneDeliveryAffairLike,
} from './company-phone-model'

const ref = { kind: 'local' as const, path: '/ws' }
const binding = {
  serial: 'SER1',
  accountId: 'acc',
  packageName: 'com.xingin.xhs',
  platform: 'xiaohongshu',
  deviceLabel: 'Mi 14',
  boundAt: '2026-12-24T00:00:00Z',
} as const
const legacy = { serial: 'SER1', accountId: 'acc', appName: '小红书', deviceLabel: 'Mi 14' }
const appDelivery = { serial: 'SER1', packageName: 'com.xingin.xhs', platform: 'xiaohongshu' }

const nodes = (...statuses: string[]) => ({
  nodes: statuses.map((status, index) => ({ id: `n${index + 1}`, title: 't', status })),
})

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  } as unknown as Storage
}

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
    expect(input.phoneDelivery).toEqual(appDelivery)
    expect(input.nodeTitles).toHaveLength(4)
  })

  it('parses legacy bindings defensively and keeps only what still needs the user', () => {
    expect(parseLegacyBindings('not json')).toEqual([])
    expect(parseLegacyBindings(JSON.stringify([{ serial: 1 }]))).toEqual([])
    const storage = memoryStorage()
    const other = { ...legacy, appName: '某个 App' }
    writeLegacyLeftovers(ref, [legacy, other], storage)
    expect(readLegacyBindings(ref, storage)).toEqual([legacy, other])
    writeLegacyLeftovers(ref, withoutLegacy([legacy, other], legacy), storage)
    expect(readLegacyBindings(ref, storage)).toEqual([other])
    writeLegacyLeftovers(ref, [], storage)
    expect(readLegacyBindings(ref, storage)).toEqual([])
  })

  it('walks four steps for App deliveries and three for older ones', () => {
    const next = (...statuses: string[]) =>
      affair({ phoneDelivery: appDelivery, flow: nodes(...statuses) })
    expect(phoneDeliveryStage(next('ready', 'pending', 'pending', 'pending'))).toBe('transfer')
    expect(phoneDeliveryStage(next('completed', 'ready', 'pending', 'pending'))).toBe('open-app')
    expect(phoneDeliveryStage(next('completed', 'completed', 'ready', 'pending'))).toBe('manual')
    expect(phoneStepNode(next('completed', 'ready', 'pending', 'pending'), 'open-app')?.id).toBe(
      'n2',
    )
    const old = affair({ flow: nodes('completed', 'ready', 'pending') })
    expect(phoneDeliverySteps(old)).toEqual(['transfer', 'manual', 'credential'])
    expect(phoneDeliveryStage(old)).toBe('manual')
    expect(phoneStepNode(old, 'open-app')).toBeNull()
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
