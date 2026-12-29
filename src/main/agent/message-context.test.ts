import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentSendResource } from '../../shared/ipc/agent'
import { agentSendMessageInputSchema } from '../../shared/ipc/agent-schema'
import { describe, expect, it, vi } from 'vitest'
import { registerHostAgentExposure } from '../hosts/host-agent-exposure'
import { buildAgentMessageWithContext, resolveProductMessageResources } from './message-context'

describe('buildAgentMessageWithContext', () => {
  it('only supplies the PCB tool workflow to a scoped design run', () => {
    const request = '请设计 PCB'
    expect(buildAgentMessageWithContext(request, { boardDesign: false })).toBe(request)
    const prompt = buildAgentMessageWithContext('继续', { boardDesign: true })
    expect(prompt).toContain('board_edit')
    expect(prompt).not.toMatch(/脚本|录屏/)
  })

  it('only sends short refs to the model, never PTY keys or grants for selections', () => {
    const ref = { type: 'terminal' as const, tabId: 'tab', terminalMount: 'mount-key' }
    const resource = { kind: 'terminal' as const, id: 'A', label: 'A', ref }
    const prompt = buildAgentMessageWithContext('报错了', {
      resources: [resource],
      terminalMounts: [{ ref: 't1', tabId: 'tab', key: 'mount-key' }],
    })
    expect(prompt).toContain('terminal_read_output')
    expect(prompt).not.toContain('mount-key')
    expect(
      buildAgentMessageWithContext('这行', {
        resources: [{ ...resource, ref: { ...ref, selectedText: 'line' } }],
      }),
    ).not.toContain('terminal_read_output')
  })
  it('adds only the Hosts-page focus hint to ordinary local chats, and skips restricted runs', () => {
    const production = { known: true, any: false, match: () => null }
    const unregister = registerHostAgentExposure({
      focusContext: (path) => (path === '/hosts' ? 'HOST_FOCUS /hosts' : ''),
      environment: () => ({}),
      production: () => production,
    })
    const localHosts = { kind: 'local' as const, path: '/hosts' }
    const otherProject = { kind: 'local' as const, path: '/projects/demo' }
    const text = buildAgentMessageWithContext('看磁盘', { workspaceRef: localHosts })
    expect(text).toContain('HOST_FOCUS /hosts')
    expect(text.endsWith('看磁盘')).toBe(true)
    expect(buildAgentMessageWithContext('看磁盘', { workspaceRef: otherProject })).toBe('看磁盘')
    for (const context of [
      { workspaceRef: localHosts, automaticRuntime: true },
      { workspaceRef: localHosts, disableBuiltinTools: true },
      { workspaceRef: localHosts, allowedTools: ['Read'] },
      { workspaceRef: localHosts, ownerExecutionId: 'exec-1' },
      {
        workspaceRef: localHosts,
        ownerSession: { ownerId: 'bot-1', affairId: null },
      },
      {
        workspaceRef: {
          kind: 'remote' as const,
          transport: 'cclink' as const,
          endpointId: 'a',
          workspaceId: 'w',
          path: '/w',
        },
      },
    ])
      expect(buildAgentMessageWithContext('看磁盘', context)).not.toContain('HOST_FOCUS')
    unregister()
    expect(buildAgentMessageWithContext('看磁盘', { workspaceRef: localHosts })).toBe('看磁盘')
  })

  it('returns the original message when no resources are mounted', () => {
    expect(buildAgentMessageWithContext('继续整理')).toBe('继续整理')
    expect(buildAgentMessageWithContext('继续整理', { resources: [] })).toBe('继续整理')
  })

  it('injects mounted resource indexes without pretending they are file contents', () => {
    const message = buildAgentMessageWithContext('总结这些资料', {
      resources: [
        {
          id: 'file:/Users/apple/project/README.md',
          kind: 'file',
          label: 'README.md',
          detail: '/Users/apple/project/README.md',
          ref: { type: 'file', path: '/Users/apple/project/README.md' },
        },
        {
          id: 'browser:tab-1',
          kind: 'browser',
          label: 'CCLink Studio 官网',
          ref: { type: 'browser', tabId: 'tab-1' },
        },
      ],
    })

    expect(message).toContain('CCLink Studio 会话上下文')
    expect(message).toContain('不要把资源索引当作资源正文')
    expect(message).toContain('"label": "README.md"')
    expect(message).toContain('"tabId": "tab-1"')
    expect(message).toContain('在已绑定的原页核验')
    expect(message).toContain('browser_new_tab 另开同站页面时沿用已绑定页的登录环境')
    expect(message).toContain('web_accounts_list 核对唯一匹配后调用 web_account_open')
    expect(message).toContain('用户消息:\n总结这些资料')
  })

  it('limits the resource count to keep prompt context bounded', () => {
    const message = buildAgentMessageWithContext('处理资源', {
      resources: Array.from({ length: 25 }, (_, index) => ({
        id: `file:${index}`,
        kind: 'file',
        label: `file-${index}.md`,
        ref: { type: 'file' },
      })),
    })

    expect(message).toContain('"file-19.md"')
    expect(message).not.toContain('"file-20.md"')
    expect(message).not.toContain('web_account_open')
  })

  it('passes a bounded markdown selection snapshot to the agent as actual context', () => {
    const message = buildAgentMessageWithContext('解释这一段', {
      resources: [
        {
          id: 'file-range:guide:8:10',
          kind: 'file-range',
          label: 'guide.md:L8-L10',
          detail: '/workspace/guide.md 第 8-10 行',
          ref: {
            type: 'file-range',
            path: '/workspace/guide.md',
            tabId: 'tab-guide',
            format: 'markdown',
            startLine: 8,
            endLine: 10,
            startColumn: 1,
            endColumn: 7,
            selectedText: '原始选区内容',
            sourceSnapshot: '## 第二节\n\n原始选区内容',
            snapshotHash: 'snapshot-1',
            dirty: true,
          },
        },
      ],
    })

    expect(message).toContain('"kind": "file-range"')
    expect(message).toContain('"startLine": 8')
    expect(message).toContain('"sourceSnapshot": "## 第二节\\n\\n原始选区内容"')
    expect(message).toContain('"dirty": true')
  })

  it('drops an oversized markdown selection instead of truncating it ambiguously', () => {
    const message = buildAgentMessageWithContext('解释这一段', {
      resources: [
        {
          id: 'file-range:oversized',
          kind: 'file-range',
          label: 'oversized.md:L1-L2',
          ref: {
            type: 'file-range',
            format: 'markdown',
            startLine: 1,
            endLine: 2,
            sourceSnapshot: '中'.repeat(11_000),
          },
        },
      ],
    })

    expect(message).toBe('解释这一段')
  })

  it('keeps data source resource references traceable without injecting raw records', () => {
    const message = buildAgentMessageWithContext('基于这些素材写摘要', {
      resources: [
        {
          id: 'data-query:snapshot-1',
          kind: 'data-query',
          label: '文章素材库 / articles-*',
          detail: 'total 1280, returned 20, 已截断',
          ref: {
            type: 'data-query',
            sourceId: 'source-1',
            collection: 'articles-*',
            queryId: 'snapshot-1',
            executedAt: '2026-07-15T00:00:00.000Z',
            total: 1280,
            returned: 20,
            truncated: true,
          },
        },
        {
          id: 'data-record:source-1:articles-*:doc-1',
          kind: 'data-record',
          label: '第一篇文章',
          ref: {
            type: 'data-record',
            sourceId: 'source-1',
            collection: 'articles-*',
            recordId: 'doc-1',
            sourceUrl: 'https://example.com/article',
            publishedAt: '2026-07-14T00:00:00.000Z',
          },
        },
      ],
    })

    expect(message).toContain('"sourceId": "source-1"')
    expect(message).toContain('"queryId": "snapshot-1"')
    expect(message).toContain('"recordId": "doc-1"')
    expect(message).toContain('"sourceUrl": "https://example.com/article"')
    expect(message).not.toContain('"raw"')
  })

  it('injects mounted skills as execution preferences', () => {
    const message = buildAgentMessageWithContext('评审这个计划', {
      skills: [
        {
          skillId: 'grill-me',
          version: 1,
          label: 'grill-me',
          description: '用 /grilling 风格拷问方案。',
          source: 'builtin',
          contentHash: 'a'.repeat(64),
          markdown: '# 方案拷问\n\n检查假设和失败路径。',
        },
      ],
    })

    expect(message).toContain('"mountedSkills"')
    expect(message).toContain('"skillId": "grill-me"')
    expect(message).toContain('检查假设和失败路径')
    expect(message).toContain('Skill 表示用户希望本轮遵循的流程风格')
    expect(message).toContain('用户消息:\n评审这个计划')
  })

  it('does not persist the per-run resource context inside user message history', () => {
    const message = buildAgentMessageWithContext('登录我的知乎', {
      resourceContext: {
        version: 1,
        generatedAt: 1,
        scope: { kind: 'all' },
        activeBrowser: {
          tabId: 'tab-1',
          isVisible: true,
          url: 'https://www.baidu.com/s?wd=知乎',
          host: 'www.baidu.com',
          title: '知乎_百度搜索',
          profile: 'default',
          viewState: { viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 },
          suspectedChallenges: [],
          consoleIssueCount: 0,
          networkIssueCount: 0,
        },
        workspace: {
          ref: { kind: 'local', path: '/Users/apple/Desktop/woniu-forward' },
          key: '/Users/apple/Desktop/woniu-forward',
          rootPath: '/Users/apple/Desktop/woniu-forward',
          writable: true,
        },
        config: {
          permissionMode: 'auto',
          agentEngine: 'local-claude-code',
          defaultBrowserViewMode: 'desktop',
          defaultBrowserZoomMode: 'fit',
        },
        task: {
          kind: 'browser_login',
          confidence: 'high',
          targetSite: 'zhihu',
          expectedHosts: ['www.zhihu.com', 'zhihu.com'],
          preferredUrl: 'https://www.zhihu.com/signin',
          reason: '用户要求登录 zhihu',
        },
        mountedResourceIds: [],
        notes: ['当前浏览器 host 与任务目标 host 不一致；禁止声称已经打开目标站点。'],
      },
    })

    expect(message).toBe('登录我的知乎')
  })
})

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))

it('resolves product references from the trusted project after moves, and fails closed on loss or escape', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'studio-product-context-')))
  try {
    const workspaceRef = { kind: 'local' as const, path }
    const old = join(path, 'product/old')
    const dir = join(path, 'product/new')
    await mkdir(join(old, 'screens'), { recursive: true })
    await mkdir(join(old, 'mockups/b'), { recursive: true })
    await mkdir(join(old, 'cases/C1/issues'), { recursive: true })
    await writeFile(join(path, 'product/product.yaml'), 'id: P\n')
    await writeFile(join(old, 'node.yaml'), 'kind: feature\nid: F\nname: 首页\n')
    await writeFile(join(old, 'screens/S.yaml'), 'id: S\nname: 抽屉\n')
    await writeFile(join(old, 'mockups/b/S.html'), '<p>方案 B</p>')
    await writeFile(join(old, 'cases/C1/case.yaml'), 'id: C1\n')
    const freeIssue = 'runs/4-iterate/issues/ISSUE-0002.md'
    await mkdir(join(old, 'runs/4-iterate/issues'), { recursive: true })
    await writeFile(join(old, freeIssue), '# 实机问题')
    const issue = 'cases/C1/issues/ISSUE-0001.md'
    await writeFile(join(old, issue), '# 问题')
    const node = { productId: 'P', kind: 'screen', nodeId: 'S', featureId: 'F' } as const
    const feature = { ...node, kind: 'feature', nodeId: 'F' } as const
    const resources: AgentSendResource[] = [
      node,
      { ...node, item: { type: 'mockup', variant: 'b', state: '打开' } as const },
      { ...feature, item: { type: 'case', caseId: 'C1' } as const },
      { ...feature, item: { type: 'issue', caseId: 'C1', issueId: 'ISSUE-0001' } as const },
      { ...feature, item: { type: 'issue', issueId: 'ISSUE-0002' } as const },
    ].map((productNode) => ({
      kind: 'product-node',
      id: 'fake-path',
      label: 'fake-path',
      detail: 'fake-path',
      ref: { type: 'product-node', workspaceKey: path, productNode },
    }))
    const valid = (list: AgentSendResource[]) =>
      agentSendMessageInputSchema.safeParse({ message: '看', resources: list }).success
    expect(valid(resources)).toBe(true)
    const forged = { ...resources[0], ref: { ...resources[0].ref, path: '/fake-path' } }
    expect(valid([forged])).toBe(false)
    expect(valid([{ ...resources[0], kind: 'file' }])).toBe(false)
    expect(
      valid([
        {
          ...resources[0],
          ref: {
            ...resources[0].ref,
            productNode: { ...feature, item: { type: 'case', caseId: '..' } },
          },
        },
      ]),
    ).toBe(false)
    const prompt = async (resources: AgentSendResource[]) =>
      buildAgentMessageWithContext('核对', {
        workspaceRef,
        resources,
        productResources: await resolveProductMessageResources(resources, workspaceRef),
      })
    expect(await prompt([forged])).toContain('product/old/screens/S.yaml')
    await rename(old, dir)
    const text = await prompt(resources)
    expect(text).not.toMatch(/fake-path|product\/old|失联/)
    for (const suffix of [
      'screens/S.yaml',
      'mockups/b/S.html',
      'cases/C1/case.yaml',
      issue,
      freeIssue,
    ])
      expect(text).toContain('product/new/' + suffix)
    expect(text).toContain('打开')
    await rename(join(dir, issue), join(path, 'outside.md'))
    await symlink(join(path, 'outside.md'), join(dir, issue))
    await rm(join(dir, 'screens/S.yaml'))
    for (const lost of [
      resources[0],
      resources[3],
      { ...resources[2], ref: { ...resources[2].ref, workspaceKey: '/other' } },
      {
        ...resources[2],
        ref: { ...resources[2].ref, productNode: { ...feature, productId: 'other' } },
      },
    ]) {
      const warning = await prompt([lost])
      expect(warning).toContain('请重新挂载')
      expect(warning).not.toMatch(/fake-path|outside.md|product\//)
    }
    expect((await resolveProductMessageResources(resources, { kind: 'global' })).size).toBe(0)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})
