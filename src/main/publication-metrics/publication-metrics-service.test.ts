import { describe, expect, it, vi } from 'vitest'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import { readPublicationMetricsInputSchema } from '../../shared/ipc/publication-metrics-contract'
import {
  collectWithin,
  PublicationMetricsService,
  type PublicationMetricsDeps,
  type PublicationViewIdentity,
} from './publication-metrics-service'

const PATH = '/work/company'
const AFFAIR_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222'
const WORK_URL = 'https://blog.csdn.net/me/article/details/42'
const ARTICLE = `<p>${'正文'.repeat(20)}</p>`

function affair(over: Record<string, unknown> = {}, article: Record<string, unknown> = {}) {
  return {
    id: AFFAIR_ID,
    title: '我的文章',
    workspaceRef: { kind: 'local', path: PATH },
    articlePublishing: {
      adapterId: 'csdn',
      accountId: ACCOUNT_ID,
      execution: { status: 'published', currentGeneration: 1 },
      publication: { status: 'published', url: WORK_URL, observedAt: '2026-12-24T00:00:00Z' },
      ...article,
    },
    ...over,
  } as unknown as WebAffair
}

const pageSnapshot = (over: Record<string, unknown> = {}) => ({
  url: WORK_URL,
  title: '我的文章',
  text: ARTICLE,
  hasArticle: true,
  fields: { views: ['阅读量1,234'], likes: ['5'], favorites: ['6'], comments: ['1'] },
  data: {},
  comments: [{ id: '9', author: '甲', text: '好文' }],
  ...over,
})

function setup(over: Partial<PublicationMetricsDeps> = {}, pages: unknown[] = [pageSnapshot()]) {
  let clock = 0
  const view: PublicationViewIdentity = {
    workspaceKey: PATH,
    profileId: 'profile-a',
    accountId: ACCOUNT_ID,
    url: WORK_URL,
    runtimeGeneration: 1,
    webContentsId: 7,
    documentGeneration: 3,
  }
  const queue = [...pages]
  const deps: PublicationMetricsDeps = {
    canAccessWorkspace: () => true,
    resolveWorkspaceId: async () => 'ws-1',
    getAffair: () => affair(),
    getAccountSiteOrigin: (): string | null => 'https://www.csdn.net',
    resolveLaunch: () => ({
      webResourceRef: { accountId: ACCOUNT_ID },
      title: 'CSDN',
      entryUrl: 'https://www.csdn.net/',
      browserProfileId: 'profile-a',
    }),
    assertAccountAvailable: () => undefined,
    isWorkspaceActive: () => true,
    openTab: vi.fn(async () => 'browser-request-1'),
    viewIdentity: () => view,
    isTabClaimed: () => false,
    collect: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0])),
    closeTab: vi.fn(async () => undefined),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    ...over,
  }
  return { deps, view, service: new PublicationMetricsService(deps) }
}

const input = { workspaceRef: { kind: 'local' as const, path: PATH }, affairId: AFFAIR_ID }

describe('PublicationMetricsService', () => {
  it('opens the verified link with the bound account and returns parsed metrics', async () => {
    const { deps, service } = setup()
    const result = await service.read(input, 1)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.metrics.views).toEqual({ value: 1234, approximate: false })
    expect(result.data.comments[0].commentId).toBe('page:csdn:9')
    expect(deps.openTab).toHaveBeenCalledWith(input.workspaceRef, {
      webResourceRef: { accountId: ACCOUNT_ID },
      title: '读取数据 · 我的文章',
      entryUrl: WORK_URL,
      browserProfileId: 'profile-a',
    })
    expect(deps.closeTab).toHaveBeenCalledWith('browser-request-1')
  })

  it.each([
    ['untrusted workspace', { canAccessWorkspace: () => false }, 'WORKSPACE_REQUIRED'],
    ['unknown workspace', { resolveWorkspaceId: async () => null }, 'WORKSPACE_REQUIRED'],
    [
      'affair from another workspace',
      { getAffair: () => affair({ workspaceRef: { kind: 'local', path: '/other' } }) },
      'NOT_PUBLISHED',
    ],
    [
      'not yet published',
      { getAffair: () => affair({}, { publication: { status: 'verifying', url: WORK_URL } }) },
      'NOT_PUBLISHED',
    ],
    [
      'published without link',
      { getAffair: () => affair({}, { publication: { status: 'published' } }) },
      'NOT_PUBLISHED',
    ],
    [
      'unsupported platform',
      { getAffair: () => affair({}, { adapterId: 'weibo' }) },
      'UNSUPPORTED_PLATFORM',
    ],
    [
      'http link',
      {
        getAffair: () =>
          affair(
            {},
            {
              publication: {
                status: 'published',
                url: 'http://blog.csdn.net/me/article/details/42',
              },
            },
          ),
      },
      'SITE_MISMATCH',
    ],
    [
      'link not on the account site',
      { getAccountSiteOrigin: (): string | null => 'https://www.zhihu.com' },
      'SITE_MISMATCH',
    ],
    [
      'publishing still running',
      { getAffair: () => affair({}, { execution: { status: 'running' } }) },
      'BUSY',
    ],
    [
      'archived account',
      { getAccountSiteOrigin: (): string | null => null },
      'ACCOUNT_UNAVAILABLE',
    ],
    ['account profile changed', { resolveLaunch: () => null }, 'ACCOUNT_UNAVAILABLE'],
    [
      'account used by an agent task',
      {
        assertAccountAvailable: () => {
          throw new Error('该账号正在由另一个 Agent 任务使用')
        },
      },
      'BUSY',
    ],
    ['workspace not active', { isWorkspaceActive: () => false }, 'WORKSPACE_INACTIVE'],
  ] as const)('refuses %s without opening a page', async (_name, over, code) => {
    const { deps, service } = setup(over as Partial<PublicationMetricsDeps>)
    const result = await service.read(input, 1)
    expect(result).toMatchObject({ success: false, error: { code } })
    expect(deps.openTab).not.toHaveBeenCalled()
  })

  it('fails on a login redirect and still closes the page', async () => {
    const { deps, view, service } = setup()
    view.url = 'https://passport.csdn.net/login?from=x'
    const result = await service.read(input, 1)
    expect(result).toMatchObject({ success: false, error: { code: 'LOGIN_REQUIRED' } })
    expect(deps.collect).not.toHaveBeenCalled()
    expect(deps.closeTab).toHaveBeenCalled()
  })

  it('gives up on a verification page after the time limit', async () => {
    const { deps, service } = setup({}, [
      pageSnapshot({ hasArticle: false, text: '请完成安全验证', fields: {}, comments: [] }),
    ])
    const result = await service.read(input, 1)
    expect(result).toMatchObject({ success: false, error: { code: 'VERIFICATION_REQUIRED' } })
    expect((deps.collect as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1)
    expect(deps.closeTab).toHaveBeenCalled()
  })

  it('waits for a still-loading page and then reads it', async () => {
    const { service } = setup({}, [
      pageSnapshot({ hasArticle: false, text: '', fields: {}, comments: [] }),
      pageSnapshot(),
    ])
    expect((await service.read(input, 1)).success).toBe(true)
  })

  it('retries when a read hangs during a page redirect', async () => {
    const { service } = setup({}, [null, pageSnapshot()])
    expect((await service.read(input, 1)).success).toBe(true)
    expect(await collectWithin(new Promise(() => undefined), 5)).toBeNull()
    expect(await collectWithin(Promise.resolve('ok'), 1_000)).toBe('ok')
    await expect(collectWithin(Promise.reject(new Error('gone')), 1_000)).rejects.toThrow('gone')
  })

  it('keeps looking while counts are still loading', async () => {
    const { service } = setup({}, [
      pageSnapshot({ fields: { views: ['1,234 阅读'] }, comments: [] }),
      pageSnapshot(),
    ])
    const result = await service.read(input, 1)
    expect(result).toMatchObject({ success: true, data: { status: 'complete', missing: [] } })
  })

  it('returns the fullest partial reading after a bounded wait', async () => {
    const { deps, service } = setup({}, [
      pageSnapshot({ fields: { views: ['1,234 阅读'], likes: ['5'] }, comments: [] }),
      pageSnapshot({ fields: { views: ['1,234 阅读'] }, comments: [] }),
    ])
    const result = await service.read(input, 1)
    expect(result).toMatchObject({
      success: true,
      data: { status: 'partial', missing: ['favorites', 'comments'] },
    })
    expect(deps.collect).toHaveBeenCalledTimes(7)
  })

  it('stops immediately on a 404 page', async () => {
    const { deps, service } = setup({}, [
      pageSnapshot({ hasArticle: false, title: '404', fields: {}, comments: [] }),
    ])
    const result = await service.read(input, 1)
    expect(result).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } })
    expect(deps.collect).toHaveBeenCalledTimes(1)
  })

  it('refuses when the page navigated to another work or changed account', async () => {
    const moved = setup({}, [pageSnapshot({ url: 'https://blog.csdn.net/me/article/details/43' })])
    expect(await moved.service.read(input, 1)).toMatchObject({
      success: false,
      error: { code: 'PAGE_CHANGED' },
    })
    const swapped = setup()
    swapped.view.accountId = 'someone-else'
    expect(await swapped.service.read(input, 1)).toMatchObject({
      success: false,
      error: { code: 'PAGE_CHANGED' },
    })
    expect(swapped.deps.collect).not.toHaveBeenCalled()
  })

  it('backs off when another task claims the page', async () => {
    const { deps, service } = setup({ isTabClaimed: () => true })
    expect(await service.read(input, 1)).toMatchObject({ success: false, error: { code: 'BUSY' } })
    expect(deps.collect).not.toHaveBeenCalled()
    expect(deps.closeTab).toHaveBeenCalled()
  })

  it('reports an open failure without crashing', async () => {
    const { service } = setup({
      openTab: async () => Promise.reject(new Error('目标项目当前未激活')),
    })
    expect(await service.read(input, 1)).toMatchObject({
      success: false,
      error: { code: 'FAILED', message: '打开作品页失败：目标项目当前未激活' },
    })
  })

  it('runs one read at a time', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { service } = setup({
      openTab: async () => {
        await gate
        return 'tab'
      },
    })
    const first = service.read(input, 1)
    expect(await service.read(input, 1)).toMatchObject({ success: false, error: { code: 'BUSY' } })
    release()
    expect((await first).success).toBe(true)
  })
})

describe('readFromPage input contract', () => {
  it('accepts only a local workspace and affair id', () => {
    expect(readPublicationMetricsInputSchema.parse(input)).toEqual(input)
    for (const bad of [
      { ...input, url: WORK_URL },
      { ...input, script: 'alert(1)' },
      { ...input, affairId: 'not-a-uuid' },
      { workspaceRef: { kind: 'global' }, affairId: AFFAIR_ID },
      { workspaceRef: { kind: 'local', path: 'relative' }, affairId: AFFAIR_ID },
    ])
      expect(() => readPublicationMetricsInputSchema.parse(bad)).toThrow()
  })
})
