import { useSettingsStore } from '../../stores/settings-store'
// @vitest-environment jsdom
import { changeFixture } from '../remote-session/project-change-fixture'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workspaceRefKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import { emptyTopicPlan } from '@shared/promotion-topics'
import { planPath } from '@shared/promotion-remote'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCodexHostSessionStore as host } from '../codexhost-workspace/codexhost-session-store'
import { remoteAssets, remoteTopics, remoteWriting } from './remote-commands'
import { observe } from '../remote-session/remote-session-command'
import { storageKey } from '../remote-session/project-session-port'
import * as remoteSession from '../remote-session/remote-session-command'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import { indexPath } from '@shared/promotion-remote'
import { textDigest as digest } from '@shared/project-remote-read'
import { draftStatus, isVerifiedFinal, topicProgress, useWriting } from './writing-store'
import { remoteSource } from './remote-data'
import { writingMessage, useWritingContext } from './writing-context'

const ref = remoteWorkspaceRef(
  { endpointId: 'host', workspaceId: 'id', path: '/project' },
  'codexhost',
)
const session = {
  id: 's',
  workspacePath: ref.path,
  machineId: ref.endpointId,
  title: 't',
  harness: 'codex' as const,
  createdAt: 1,
  updatedAt: 1,
}
const topic = {
  date: '2027-01-01',
  title: '功能演示',
  feature: null,
  angle: '角度',
  platforms: ['知乎'] as ['知乎'],
}
const files = new Map<string, string>()
function applyCreate(value: { path: string; append: { scheduled: unknown } }) {
  const path = ref.path + '/' + value.path
  const plan = JSON.parse(files.get(path)!)
  plan.scheduled.push(value.append.scheduled)
  files.set(path, JSON.stringify(plan))
}
function setup(
  apply: boolean,
  options?: { id: string; name: string; ready: boolean; verified: boolean }[],
) {
  const listFileTree = vi.fn(async ({ path }: { path: string }) => {
    const names = new Set(
      [...files.keys()]
        .filter((n) => n.startsWith(path + '/'))
        .map((n) => n.slice(path.length + 1).split('/')[0]),
    )
    return {
      success: true,
      tree: {
        path,
        type: 'directory',
        children: [...names].map((name) => ({
          name,
          size: 123,
          lastModified: 100,
          path: path + '/' + name,
          type: files.has(path + '/' + name) ? 'file' : 'directory',
        })),
      },
    }
  })
  const readFile = vi.fn(async ({ path }: { path: string }) => ({
    success: true,
    file: { path, complete: true, content: files.get(path) },
  }))
  const createSession = vi.fn(async ({ text }: { text: string }) => {
    const value = JSON.parse(text.slice(text.indexOf('{"path"')))
    if (apply) applyCreate(value)
    return { success: true, value: { ...session, turnId: 'turn' } }
  })
  const data = {
    sessions: [session],
    harnesses: options,
    link: 'online' as const,
    machineName: 'Mac',
    chatEnabled: true,
  }
  host.setState({
    workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: null, data } },
    links: { host: 'online' },
    views: {
      s: {
        session,
        link: 'online',
        turns: [{ id: 'turn', state: 'completed', items: [] }],
        interactions: [],
      },
    },
    loadSession: vi.fn(async () => {}),
    loadWorkspace: vi.fn(async () => {}),
    select: vi.fn(),
  })
  vi.stubGlobal('cclinkStudio', {
    projectChange: changeFixture((path) => files.get(ref.path + '/' + path)),
    remote: { listFileTree, readFile },
    codexHostWorkspace: {
      createSession,
      listSessions: vi.fn(async () => ({ success: true, value: data })),
    },
  })
  return { createSession, readFile }
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, committing: false })
  files.set(ref.path + '/' + planPath, JSON.stringify(emptyTopicPlan()))
})
afterEach(() => {
  files.clear()
  localStorage.clear()
  host.setState(host.getInitialState(), true)
  useWritingContext.setState(null, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('sends the bounded request once and accepts only a matching file', async () => {
  const { createSession } = setup(true)
  const result = await remoteTopics(ref, { type: 'create', topic })
  expect(result).toMatchObject({ ok: true, data: { scheduled: [{ ...topic, status: 'ready' }] } })
  expect(createSession.mock.calls[0][0]).toMatchObject({
    ref,
    text: expect.stringContaining(planPath),
  })
  expect(host.getState().select).toHaveBeenCalledWith(ref, 's')
  expect(localStorage.getItem(storageKey(ref, 'pending'))).toBeNull()
})
it('keeps the receipt on mismatch and never replays the instruction', async () => {
  const { createSession } = setup(false)
  await expect(remoteTopics(ref, { type: 'create', topic })).rejects.toThrow('不符')
  await expect(remoteTopics(ref, { type: 'create', topic })).rejects.toThrow('上一条')
  expect(createSession).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(storageKey(ref, 'pending'))).toBeNull()
  expect(
    await window.cclinkStudio.projectChange({
      workspaceRef: ref,
      request: { op: 'pending', scope: 'promotion' },
    }),
  ).toMatchObject({ status: { turn: 'turn', state: 'completed' } })
  expect(storageKey({ ...ref, path: '/other' }, 'pending')).not.toBe(storageKey(ref, 'pending'))
})
it('drops even an A → B → A read and isolates the writing context', async () => {
  const { readFile } = setup(false)
  const old = remoteSource(ref)
  const other = { ...ref, endpointId: 'other' }
  useWorkspaceStore.getState().commitActiveWorkspace(other)
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  await expect(old.topics()).rejects.toThrow('切换')
  expect(readFile).not.toHaveBeenCalled()
  useWritingContext.setState(
    {
      tabId: 'tab',
      workspacePath: ref.path,
      remote: ref,
      conversationId: 's',
      platformId: 'zhihu',
      mode: 'body',
      folder: '宣发稿件/知乎/稿件',
      topic: '演示',
    },
    true,
  )
  expect(writingMessage('润色', 's', ref)).toMatch(/演示.*知乎.*正文模式.*正文.md/)
  expect(writingMessage('润色', 's', other)).toBe('润色')
  expect(writingMessage('润色', 'other', ref)).toBe('润色')
})
it('reads the shared writing index, strips invalid final hashes and observes only the matching turn', async () => {
  setup(false)
  const draft = { folder: '稿件', platformId: 'zhihu' as const }
  files.set(
    '/project/宣发/写稿.json',
    JSON.stringify({
      version: 1,
      topics: [{ id: 't', title: '演示', scheduled: false }],
      drafts: [
        { ...draft, topicId: 't', final: { body: 'a'.repeat(64), outline: 'b'.repeat(64) } },
      ],
    }),
  )
  files.set('/project/宣发稿件/知乎/稿件/正文.md', '修改后')
  files.set('/project/宣发稿件/知乎/稿件/大纲.md', '# 演示')
  const result = await remoteWriting(ref, { action: 'open', target: draft })
  expect(result).toMatchObject({ success: true, packet: { body: { content: '修改后' } } })
  expect(result.success && result.index.drafts[0].final).toBeUndefined()
  expect(observe(ref, { session: 's', marker: 'not-this-turn' }).done).toBeFalsy()
  host.setState({ links: {} })
  expect(observe(ref, { session: 's', turn: 'turn', marker: 'id' }).message).toContain('中断')
})

it('keeps an approval distinct from an interrupted turn even if files match', async () => {
  setup(true)
  const view = host.getState().views.s
  host.setState({
    views: { s: { ...view, turns: [{ id: 'turn', state: 'waiting-approval', items: [] }] } },
  })
  expect(observe(ref, { session: 's', turn: 'turn', marker: 'id' }).message).toContain('审批')
  host.setState({
    views: { s: { ...view, turns: [{ id: 'turn', state: 'interrupted', items: [] }] } },
  })
  await expect(remoteTopics(ref, { type: 'create', topic })).rejects.toThrow('中断')
  expect(
    await window.cclinkStudio.projectChange({
      workspaceRef: ref,
      request: { op: 'pending', scope: 'promotion' },
    }),
  ).toMatchObject({ status: { state: 'failed', failure: expect.stringContaining('中断') } })
})

it('queues a follow-up in the same session without consuming the user draft', async () => {
  const { createSession } = setup(false)
  localStorage.setItem(storageKey(ref, '选题'), 's')
  const advance = vi.fn(async () => {
    const state = host.getState()
    const text = state.outboxes.s.items[0].content
    const value = JSON.parse(text.slice(text.indexOf('{"path"')))
    applyCreate(value)
    host.setState({
      views: {
        s: {
          ...state.views.s,
          turns: [{ id: 'next', state: 'completed', items: [{ kind: 'user', id: 'u', text }] }],
        },
      },
    })
  })
  host.setState({ advance, drafts: { s: { text: '保留', images: [] } } })
  await expect(remoteTopics(ref, { type: 'create', topic })).resolves.toMatchObject({ ok: true })
  expect(advance).toHaveBeenCalledTimes(1)
  expect(createSession).not.toHaveBeenCalled()
  expect(host.getState().drafts.s.text).toBe('保留')
})

function largeIndexes() {
  const now = new Date()
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const candidate = {
    id: crypto.randomUUID(),
    title: '推荐',
    feature: null,
    angle: '切入点',
    reason: '依据',
    platforms: ['知乎'],
  }
  const scheduled = Array.from({ length: 120 }, (_, i) => ({
    ...topic,
    id: crypto.randomUUID(),
    title: '历史主题' + i,
    status: 'ready',
  }))
  const topics = scheduled.map(({ id, title }) => ({ id, title, scheduled: false }))
  const drafts = topics.map(({ id }, i) => ({
    topicId: id,
    folder: '稿件' + i,
    platformId: 'zhihu',
  }))
  files.set(
    '/project/' + planPath,
    JSON.stringify({
      ...emptyTopicPlan(),
      lastGeneratedDate: today,
      scheduled,
      candidates: [candidate],
    }),
  )
  files.set('/project/' + indexPath, JSON.stringify({ version: 1, topics, drafts }))
  files.set('/project/宣发稿件/知乎/稿件0/正文.md', '初稿')
  files.set('/project/宣发稿件/知乎/稿件0/大纲.md', '# 大纲')
  return { candidate, scheduled, topics, drafts }
}

it.each(['codexhost', 'cclink'] as const)(
  'keeps actual %s instructions small with 120 scheduled topics and drafts',
  async (transport) => {
    setup(false)
    const workspace = { ...ref, transport }
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
    const { candidate, scheduled, topics } = largeIndexes()
    const id = scheduled[0].id
    const send = vi.spyOn(remoteSession, 'dispatchRemote').mockRejectedValue(Error('仅捕获指令'))
    const target = { folder: '稿件0', platformId: 'zhihu' } as const
    const expected = { body: await digest('初稿'), outline: await digest('# 大纲') }
    for (const action of [
      () => remoteTopics(workspace, { type: 'generate' }),
      () => remoteTopics(workspace, { type: 'adopt', id: candidate.id }),
      () => remoteTopics(workspace, { type: 'skip', id: candidate.id }),
      () => remoteTopics(workspace, { type: 'create', topic }),
      () => remoteTopics(workspace, { type: 'edit', id, date: '2027-02-02', platforms: ['掘金'] }),
      () => remoteTopics(workspace, { type: 'handoff', id }),
      () => remoteTopics(workspace, { type: 'remove', id }),
      () => remoteWriting(workspace, { action: 'createTopic', title: '新选题' }),
      () =>
        remoteWriting(workspace, {
          action: 'create',
          topicId: topics[0].id,
          platformId: 'xiaohongshu',
        }),
      () => remoteWriting(workspace, { action: 'finalize', target, expected }),
    ]) {
      await expect(action()).rejects.toThrow('仅捕获指令')
      const text = send.mock.calls.at(-1)![2]
      expect(text).toContain('oldSHA256')
      expect(text).not.toContain('历史主题119')
      expect(text).not.toContain('稿件119')
      expect(text.length).toBeLessThanOrEqual(MAX_CODEXHOST_MESSAGE_LENGTH)
      expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(8192)
      expect(localStorage.getItem(storageKey(workspace, 'pending'))).toBeNull()
    }
    expect(send).toHaveBeenCalledTimes(10)
  },
)

it('rejects a correct append that also changed an unrelated scheduled entry', async () => {
  const { createSession } = setup(false)
  largeIndexes()
  createSession.mockImplementationOnce(async ({ text }) => {
    applyCreate(JSON.parse(text.slice(text.indexOf('{"path"'))))
    const path = '/project/' + planPath
    const plan = JSON.parse(files.get(path)!)
    plan.scheduled[119].title = '意外覆盖'
    files.set(path, JSON.stringify(plan))
    return { success: true, value: { ...session, turnId: 'turn' } }
  })
  await expect(remoteTopics(ref, { type: 'create', topic })).rejects.toThrow('不符')
})
it('verifies unrelated writing rows even after a valid finalization', async () => {
  const { createSession } = setup(false)
  largeIndexes()
  const expected = { body: await digest('初稿'), outline: await digest('# 大纲') }
  createSession.mockImplementationOnce(async ({ text }) => {
    expect(text).toContain('"set":{"final":')
    const path = '/project/' + indexPath
    const index = JSON.parse(files.get(path)!)
    index.drafts[0].final = expected
    index.drafts.pop()
    files.set(path, JSON.stringify(index))
    return { success: true, value: { ...session, turnId: 'turn' } }
  })
  await expect(
    remoteWriting(ref, {
      action: 'finalize',
      target: { folder: '稿件0', platformId: 'zhihu' },
      expected,
    }),
  ).rejects.toThrow('不符')
})

it.each(['codexhost', 'cclink'] as const)(
  'rejects oversize %s text before pending or session creation',
  async (transport) => {
    setup(false)
    const workspace = { ...ref, transport }
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
    const send = vi.spyOn(remoteSession, 'dispatchRemote')
    const content =
      transport === 'cclink' ? '中'.repeat(3000) : 'x'.repeat(MAX_CODEXHOST_MESSAGE_LENGTH)
    await expect(
      remoteAssets(workspace, { action: 'save', folder: '视频', expectedHash: null, content }),
    ).rejects.toThrow('未发送')
    expect(send).not.toHaveBeenCalled()
    expect(localStorage.getItem(storageKey(workspace, 'pending'))).toBeNull()
  },
)
it.each([true, false])(
  'uses the selected remote model or a ready non-Codex default (picked=%s)',
  async (picked) => {
    const other = { id: 'claude-code', name: 'Claude', ready: true, verified: true }
    const { createSession } = setup(true, picked ? [{ ...other, id: 'codex' }, other] : [other])
    if (picked)
      host.setState({
        draftHarness: {
          [workspaceRefKey(ref)!]: { path: ref.path, id: other.id, model: 'chosen' },
        },
      })
    await remoteTopics(ref, { type: 'create', topic })
    expect(createSession.mock.calls[0][0]).toMatchObject({
      harness: other.id,
      ...(picked && { model: 'chosen' }),
    })
  },
)
it('lists video metadata without downloading, hashes on demand and caches only marked files', async () => {
  setup(false)
  const assetHash = vi.fn(async () => ({ size: 123, hash: 'a'.repeat(64) }))
  Object.assign(window.cclinkStudio, { promotionTopics: { assetHash } })
  const dir = '/project/宣发素材库/功能/'
  for (let i = 0; i < 20; i++) files.set(dir + i + '.mp4', '')
  const source = remoteSource(ref)
  const list = () => source.assets({ folder: '功能' })
  const asset = (await list()).library.selected!.assets[0]
  expect(asset).toMatchObject({ size: 123, lastModified: 100 })
  expect(assetHash).not.toHaveBeenCalled()
  await source.assetVersion('功能', asset.name, asset.revision)
  expect(assetHash).toHaveBeenCalledTimes(1)
  files.set(
    dir + '.assets-meta.json',
    JSON.stringify({ version: 1, outdated: [{ name: asset.name, revision: 'a'.repeat(64) }] }),
  )
  expect((await list()).library.selected!.assets[0].outdated).toBe(true)
  await list()
  expect(assetHash).toHaveBeenCalledTimes(2)
})

it('starts a new remote session with the first usable AI in this host order', async () => {
  const before = useSettingsStore.getState().settings
  const all = ['codex', 'claude-code', 'antigravity'].map((id) => ({
    id,
    name: id,
    ready: id !== 'antigravity',
    verified: true,
  }))
  useSettingsStore.setState({
    settings: {
      ...before,
      runtimeOrders: { hosts: { [ref.endpointId]: ['antigravity', 'claude-code', 'codex'] } },
    },
  })
  try {
    const { createSession } = setup(true, all)
    await remoteTopics(ref, { type: 'create', topic })
    expect(createSession.mock.calls[0][0]).toMatchObject({ harness: 'claude-code' })
  } finally {
    useSettingsStore.setState({ settings: before })
  }
})

it('reads root files without expanding the remote media hash or mutation scope', async () => {
  const { createSession } = setup(false)
  const assetHash = vi.fn()
  Object.assign(window.cclinkStudio, { promotionTopics: { assetHash } })
  files.set('/project/宣发素材库/笔记.md', '# 测试')
  files.set('/project/宣发素材库/素材/录音.mp3', 'audio')
  files.set(
    '/project/宣发素材库/素材/.assets-meta.json',
    JSON.stringify({ version: 1, outdated: [{ name: '录音.mp3', revision: 'old' }] }),
  )
  const { library, summaries } = await remoteSource(ref).assets({ includeFiles: true })
  expect(library.files).toMatchObject([
    { kind: 'audio', outdated: true },
    { kind: 'markdown', folder: '' },
  ])
  expect(summaries).toMatchObject([{ available: { image: 0, gif: 0, video: 0 }, outdatedCount: 0 }])
  expect(assetHash).not.toHaveBeenCalled()
  await expect(
    remoteAssets(ref, { action: 'trash', folder: '素材', name: '录音.mp3', revision: 'old' }),
  ).rejects.toThrow('只读')
  await expect(
    remoteAssets(ref, {
      action: 'save',
      folder: '',
      name: '笔记.md',
      content: 'x',
      expectedHash: null,
    }),
  ).rejects.toThrow('只读')
  expect(createSession).not.toHaveBeenCalled()
})

it('records a disconnected turn as unknown and never sends it again', async () => {
  const { createSession } = setup(false)
  host.setState({ links: { host: 'offline' } })
  const send = () => remoteTopics(ref, { type: 'create', topic })
  await expect(send()).rejects.toThrow('结果未知')
  expect(
    await window.cclinkStudio.projectChange({
      workspaceRef: ref,
      request: { op: 'pending', scope: 'promotion' },
    }),
  ).toMatchObject({ status: { session: 's', turn: 'turn', state: 'unknown' } })
  await expect(send()).rejects.toThrow('上一条')
  expect(createSession).toHaveBeenCalledOnce()
})

it.each(['failed', 'success', 'replaced'] as const)(
  'removes only an acknowledged, unchanged legacy receipt (%s)',
  async (mode) => {
    const { createSession } = setup(false)
    const key = storageKey(ref, 'pending')
    const marker = crypto.randomUUID()
    const raw = JSON.stringify({ marker, proofs: [{ path: planPath, hash: 'a'.repeat(64) }] })
    localStorage.setItem(key, raw)
    const migrate = vi.mocked(window.cclinkStudio.projectChange)
    migrate
      .mockImplementationOnce(async (input) => {
        expect(input.request).toEqual({ op: 'migrate', raw, key })
        expect(localStorage.getItem(key)).toBe(raw)
        if (mode === 'failed') throw Error('无法保存回执')
        if (mode === 'replaced') localStorage.setItem(key, 'other')
        return { status: { marker, state: 'unknown', checks: [] } }
      })
      .mockRejectedValueOnce(Error('请先核对上一条远程指令'))
    await expect(remoteTopics(ref, { type: 'create', topic })).rejects.toThrow(
      mode === 'failed' ? '无法保存' : mode === 'replaced' ? '已变化' : '上一条',
    )
    expect(localStorage.getItem(key)).toBe(
      mode === 'success' ? null : mode === 'replaced' ? 'other' : raw,
    )
    expect(createSession).not.toHaveBeenCalled()
  },
)

async function finalizedDraft() {
  const cc = { ...ref, transport: 'cclink' as const }
  useWorkspaceStore.setState({ activeWorkspaceRef: cc })
  const { readFile } = setup(false)
  const dir = '/project/宣发稿件/知乎/稿件/'
  const final = { body: await digest('正文'), outline: await digest('大纲') }
  const draft = { folder: '稿件', platformId: 'zhihu' as const, topicId: 't', final }
  files.set(
    '/project/' + indexPath,
    JSON.stringify({
      version: 1,
      topics: [{ id: 't', title: '演示', scheduled: false }],
      drafts: [draft],
    }),
  )
  files.set(dir + '正文.md', '正文')
  files.set(dir + '大纲.md', '大纲')
  return { cc, readFile, dir, draft, final }
}

it.each(['500 项', '断线', '超时', '未读完'])(
  'keeps the final pending verification after %s and rechecks on refresh',
  async (failure) => {
    const { cc, readFile, dir, draft, final } = await finalizedDraft()
    const read = readFile.getMockImplementation()!
    if (failure === '500 项') {
      for (let i = 0; i < 498; i++) files.set(dir + i + '.png', '')
    } else {
      readFile.mockImplementation(async (request) => {
        const result = await read(request)
        if (request.path === dir + '正文.md') {
          if (failure !== '未读完') throw Error(failure)
          result.file.complete = false
        }
        return result
      })
    }
    const source = remoteSource(cc)
    const result = await source.writing()
    expect(result.warning).toContain(failure)
    expect(result.stored.drafts).toEqual([draft])
    const target = { folder: draft.folder, platformId: 'zhihu' as const }
    const opened = await remoteWriting(cc, { action: 'open', target })
    expect(opened.success && opened.packet).toBeUndefined()
    expect(opened.success && opened.warning).toContain('待核对')
    await expect(
      remoteWriting(cc, { action: 'finalize', target, expected: final }),
    ).rejects.toThrow()
    expect(result.index.drafts[0].final).toEqual(final)
    expect(draftStatus(result.index.drafts[0])).toBe('待核对')
    expect(isVerifiedFinal(result.index.drafts[0])).toBe(false)
    expect(topicProgress(result.index.drafts)).toMatchObject({ status: '待核对', done: 0 })
    files.delete(dir + '0.png')
    readFile.mockImplementation(read)
    expect(topicProgress((await source.writing()).index.drafts).status).toBe('已定稿')
    files.set(dir + '大纲.md', '改动')
    const changed = await source.writing()
    expect(changed.index.drafts[0].final).toBeUndefined()
    expect(topicProgress(changed.index.drafts).status).toBe('写作中')
  },
)

it('drops a previously opened packet when a refresh cannot verify its final', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { cc, dir, draft } = await finalizedDraft()
  const writing = { ...draft, mode: 'body' as const }
  const root = createRoot(document.createElement('div'))
  let state!: ReturnType<typeof useWriting>
  function Projection() {
    state = useWriting(cc)
    return null
  }
  try {
    await act(async () => root.render(createElement(Projection)))
    await act(() => state.refresh(writing))
    expect(state.packet?.body.content).toBe('正文')
    files.delete(dir + '正文.md')
    await act(() => state.refresh())
    expect(state.packet).toBeUndefined()
    expect(state.warning).toContain('待核对')
    await act(() => state.refresh(writing))
    expect(state.packet).toBeUndefined()
    expect(state.error).toContain('待核对')
    files.set(dir + '正文.md', '正文')
    await act(() => state.refresh(writing))
    expect(state.packet?.body.content).toBe('正文')
    expect(state.error).toBeUndefined()
  } finally {
    act(() => root.unmount())
  }
})
