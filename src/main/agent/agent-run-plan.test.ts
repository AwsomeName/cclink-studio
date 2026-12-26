import { describe, expect, it, vi } from 'vitest'
import type { AgentSendResource } from '../../shared/ipc/agent'
import { AGY_BINDING, OPEN_CODE_BINDING } from '../../shared/agent-runtime'
import type { AgentSendMessageContext } from './message-context'
import {
  continuityFor,
  hasExternalInput,
  hasOnlyImageAttachments,
  isInteractiveChat,
  isInteractiveRequest,
  isTextOnlyTurn,
  planPdfMounts,
  planPersonalMemory,
  planScheduledTaskTools,
  planSendOptions,
  planTerminalMounts,
  promptSuggestionWorkspaceKey,
  reviewContextFor,
  syncAddressPath,
  usesAutomaticMessageContext,
  usesOrdinaryLocalTools,
} from './agent-run-plan'

const CHAT = 'agent-default'
const ROOT = '/workspace/a'
const local = { kind: 'local' as const, path: ROOT }
const remote = {
  kind: 'remote' as const,
  transport: 'cclink' as const,
  endpointId: 'e',
  workspaceId: 'w',
  path: ROOT,
}
const desk = { ownerId: 'bot', affairId: null }
const affair = { ownerId: 'bot', affairId: 'affair-1' }
const policy = {} as never
const terminal: AgentSendResource = {
  id: 'terminal:t',
  kind: 'terminal',
  label: 't',
  ref: { type: 'terminal', tabId: 'tab-t', terminalMount: 'key-t' },
}
const noResources = { mountedResourceIds: [], activeBrowser: null } as never

interface Facts {
  scopeKind: 'all' | 'browser'
  hasWorkTask: boolean
  hasBrowserTask: boolean
  /** 只在总台解析出的身份；默认与 context.ownerSession 一致。 */
  ownerSession: AgentSendMessageContext['ownerSession']
  runtime: Parameters<typeof planPersonalMemory>[1]['runtime']
  enabled: boolean | undefined
  mode: 'full' | 'auto' | 'strict' | undefined
}

/** 各能力单独判定，挂载资源只传给依赖它的能力，避免行与行之间互相遮蔽。 */
function capabilities(
  id: string,
  patch: AgentSendMessageContext = {},
  factPatch: Partial<Facts> = {},
): string[] {
  const context: AgentSendMessageContext = {
    interactiveLocalMessage: true,
    workspaceRef: local,
    reviewContext: 'review',
    images: [{} as never],
    ...patch,
  }
  const facts: Facts = {
    scopeKind: 'all',
    hasWorkTask: false,
    hasBrowserTask: false,
    ownerSession: context.ownerSession,
    runtime: { kind: 'codex' },
    enabled: undefined,
    mode: 'full',
    ...factPatch,
  }
  const attached = planSendOptions({
    context,
    scopeKind: facts.scopeKind,
    explicitBrowserTabId: 'tab-b',
    browserTabId: 'tab-b',
    permissionMode: facts.mode,
  })
  const preparedFacts = {
    getScopeKind: () => facts.scopeKind,
    hasWorkTask: facts.hasWorkTask,
    hasBrowserTask: facts.hasBrowserTask,
    ownerSession: facts.ownerSession,
  }
  const ordinaryLocalTools = usesOrdinaryLocalTools(id, context)
  const row: Record<string, unknown> = {
    chat: isInteractiveChat(id, context),
    local: ordinaryLocalTools,
    terminal: planTerminalMounts(id, { ...context, resources: [terminal] }, preparedFacts)?.length,
    sync: syncAddressPath(id, context, preparedFacts),
    memory: planPersonalMemory(context, {
      ...preparedFacts,
      ordinaryLocalTools,
      runtime: facts.runtime,
      sendOptions: facts.hasBrowserTask ? attached : { forceVisibleBrowser: false },
    }),
    suggestion: promptSuggestionWorkspaceKey(id, context, {
      ...facts,
      workspaceKey: context.workspaceRef?.kind === 'local' ? ROOT : null,
    }),
    review: reviewContextFor(id, context, facts.hasWorkTask),
    attachment: attached.browserAttachment,
    images: hasOnlyImageAttachments(id, context, noResources),
    interactive: isInteractiveRequest(context),
  }
  return Object.keys(row).filter((key) => row[key])
}

const ALL = 'chat local terminal sync memory suggestion review attachment images interactive'

describe('agent run plan truth table', () => {
  it.each<[string, string, AgentSendMessageContext, Partial<Facts>, string]>([
    ['普通本地会话', CHAT, {}, {}, ALL],
    ['非交互来源', CHAT, { interactiveLocalMessage: undefined }, {}, ''],
    ['自动 runtime', CHAT, { automaticRuntime: true }, {}, 'images'],
    [
      '空工具清单也算限制',
      CHAT,
      { allowedTools: [] },
      {},
      'sync suggestion review images interactive',
    ],
    [
      '固定工具清单',
      CHAT,
      { allowedTools: ['x'] },
      {},
      'sync suggestion review images interactive',
    ],
    ['禁用内置工具', CHAT, { disableBuiltinTools: true }, {}, 'review images interactive'],
    ['文章发布策略', CHAT, { articlePublishingPolicy: policy }, {}, 'review images interactive'],
    ['图片研究策略', CHAT, { imageResearchPolicy: policy }, {}, 'review images interactive'],
    ['Bot 执行', CHAT, { ownerExecutionId: 'e' }, {}, 'sync suggestion review images interactive'],
    ['Bot 总台身份', CHAT, { ownerSession: desk }, {}, 'attachment images interactive'],
    ['Bot 交办身份', CHAT, { ownerSession: affair }, {}, 'images interactive'],
    [
      '仅主进程解析出 Bot 身份',
      CHAT,
      {},
      { ownerSession: desk },
      'chat local review attachment images interactive',
    ],
    ['Bot 总台会话', 'owner-desk-bot', { ownerSession: desk }, {}, 'attachment interactive'],
    ['产品会话', 'article-publishing-1', {}, {}, 'attachment interactive'],
    [
      '短工作（调用方不传权限档）',
      CHAT,
      {},
      { hasWorkTask: true, mode: undefined },
      'chat local images interactive',
    ],
    [
      '浏览器任务，完全访问附加网页',
      CHAT,
      {},
      { hasBrowserTask: true },
      'chat local terminal memory review attachment images interactive',
    ],
    [
      '浏览器任务，自动档锁定网页',
      CHAT,
      {},
      { hasBrowserTask: true, mode: 'auto' },
      'chat local terminal review images interactive',
    ],
    [
      'browser scope',
      CHAT,
      {},
      { scopeKind: 'browser' },
      'chat local suggestion review images interactive',
    ],
    [
      '未归档会话',
      CHAT,
      { workspaceRef: { kind: 'global' } },
      {},
      'chat terminal review attachment images interactive',
    ],
    ['远程工作区', CHAT, { workspaceRef: remote }, {}, 'chat terminal review images interactive'],
    ['agy', CHAT, {}, { runtime: AGY_BINDING }, ALL.replace('suggestion ', '')],
    ['OpenCode', CHAT, {}, { runtime: OPEN_CODE_BINDING }, ALL.replace('suggestion ', '')],
    ['关闭追问建议', CHAT, {}, { enabled: false }, ALL.replace('suggestion ', '')],
    ['带外部输入', CHAT, { ownerExternalInput: true }, {}, ALL.replace('images ', '')],
  ])('%s', (_name, id, context, facts, expected) => {
    expect(capabilities(id, context, facts)).toEqual(expected.split(' ').filter(Boolean))
  })

  it('没有 context 时不开放任何能力', () => {
    const facts = {
      getScopeKind: () => 'all' as const,
      hasWorkTask: false,
      hasBrowserTask: false,
      ownerSession: undefined,
      runtime: { kind: 'codex' as const },
    }
    expect(isInteractiveChat(CHAT, undefined)).toBe(false)
    expect(usesOrdinaryLocalTools(CHAT, undefined)).toBe(false)
    expect(planTerminalMounts(CHAT, undefined, facts)).toBeUndefined()
    expect(syncAddressPath(CHAT, undefined, facts)).toBeUndefined()
    expect(
      planPersonalMemory(undefined, {
        ...facts,
        ordinaryLocalTools: false,
        sendOptions: {},
      }),
    ).toBeUndefined()
    expect(isInteractiveRequest(undefined)).toBe(false)
    expect(isTextOnlyTurn(undefined, affair)).toBe(false)
    expect(hasExternalInput(undefined, noResources)).toBe(false)
  })

  it('短路前不读取 scope，个人记忆沿用准备前计算的 ordinaryLocalTools', () => {
    const getScopeKind = vi.fn(() => 'all' as const)
    const mutableContext: AgentSendMessageContext = {
      interactiveLocalMessage: true,
      workspaceRef: local,
      allowedTools: [],
    }
    const ordinaryLocalTools = usesOrdinaryLocalTools(CHAT, mutableContext)
    expect(ordinaryLocalTools).toBe(false)
    // 模拟 onRunPrepared 回调清除 allowedTools：个人记忆仍须沿用准备前快照，且短路不调用 getScopeKind
    mutableContext.allowedTools = undefined
    expect(
      planPersonalMemory(mutableContext, {
        ordinaryLocalTools,
        getScopeKind,
        hasWorkTask: false,
        hasBrowserTask: false,
        ownerSession: undefined,
        runtime: { kind: 'codex' },
        sendOptions: { forceVisibleBrowser: false },
      }),
    ).toBeUndefined()
    expect(getScopeKind).not.toHaveBeenCalled()

    // Bot / 非本地同步地址短路不读取 scope
    expect(
      syncAddressPath('owner-desk-bot', mutableContext, {
        getScopeKind,
        hasWorkTask: false,
        hasBrowserTask: false,
        ownerSession: desk,
      }),
    ).toBeUndefined()
    expect(getScopeKind).not.toHaveBeenCalled()
  })
})

describe('allowedTools boundary', () => {
  it('终端挂载检查 allowedTools，同步地址不检查', () => {
    const context = {
      interactiveLocalMessage: true as const,
      workspaceRef: local,
      allowedTools: [],
    }
    const facts = {
      getScopeKind: () => 'all' as const,
      hasWorkTask: false,
      hasBrowserTask: false,
      ownerSession: undefined,
    }
    expect(planTerminalMounts(CHAT, { ...context, resources: [terminal] }, facts)).toBeUndefined()
    expect(syncAddressPath(CHAT, context, facts)).toBe(ROOT)
    // 同步地址要求无挂载资源。
    expect(syncAddressPath(CHAT, { ...context, resources: [terminal] }, facts)).toBeUndefined()
  })

  it.each([
    [undefined, [], undefined, false],
    [true, undefined, undefined, false],
    [true, ['x'], undefined, false],
    [true, [], undefined, true],
    [true, ['x'], desk, false],
    [true, ['x'], affair, true],
    [true, undefined, affair, true],
  ])('纯文本回合 disable=%s tools=%j owner=%j => %s', (disable, tools, owner, expected) => {
    expect(isTextOnlyTurn({ disableBuiltinTools: disable, allowedTools: tools }, owner)).toBe(
      expected,
    )
  })

  it('定时任务只有固定只读工具，授权后才加联网搜索', () => {
    expect(planScheduledTaskTools(false)).toEqual({
      policyTools: ['editor_read', 'editor_list'],
      allowedTools: ['mcp__cclink_studio__editor_read', 'mcp__cclink_studio__editor_list'],
    })
    expect(planScheduledTaskTools(true).policyTools).toEqual([
      'editor_read',
      'editor_list',
      'web_search',
      'web_fetch',
    ])
    expect(planScheduledTaskTools(true).allowedTools).toHaveLength(4)
  })
})

describe('browser send options', () => {
  it.each(['strict', 'auto', undefined] as const)('%s 档锁定网页，不附加', (permissionMode) => {
    expect(
      planSendOptions({
        context: { interactiveLocalMessage: true, workspaceRef: local },
        scopeKind: 'all',
        explicitBrowserTabId: 'b',
        browserTabId: 'b',
        permissionMode,
      }),
    ).toEqual({ forceVisibleBrowser: true })
  })

  it('原样透传工具限制，没有网页时不锁定', () => {
    expect(
      planSendOptions({
        context: { allowedTools: ['x'], disableBuiltinTools: true },
        scopeKind: 'all',
        explicitBrowserTabId: null,
        browserTabId: null,
        permissionMode: 'full',
      }),
    ).toEqual({ forceVisibleBrowser: false, allowedTools: ['x'], disableBuiltinTools: true })
  })
})

describe('mount projection', () => {
  const facts = {
    getScopeKind: () => 'all' as const,
    hasWorkTask: false,
    ownerSession: undefined,
  }
  const pdf = (path?: string, workspaceKey?: string): AgentSendResource => ({
    id: 'file',
    kind: 'file',
    label: 'f',
    ref: { type: 'file', path, workspaceKey },
  })

  it('终端 ref 沿用原资源位置，排除选区和缺键资源，只看前 20 项', () => {
    const selected = { ...terminal, ref: { ...terminal.ref, selectedText: '' } }
    const unmounted = { ...terminal, ref: { ...terminal.ref, terminalMount: undefined } }
    const mounts = (resources?: AgentSendResource[]) =>
      planTerminalMounts(CHAT, { interactiveLocalMessage: true, resources }, facts)
    expect(mounts([selected, unmounted, terminal])).toEqual([
      { ref: 't3', tabId: 'tab-t', key: 'key-t' },
    ])
    expect(mounts(Array(25).fill(terminal))).toHaveLength(20)
    expect(mounts()).toBeUndefined()
  })

  it('PDF 只接受当前项目或未标项目的文件，ref 沿用原资源位置', () => {
    expect(
      planPdfMounts(
        [pdf('/a.txt'), pdf('/a.PDF'), pdf('/b.pdf', '/other'), pdf('/c.pdf', ROOT)],
        ROOT,
      ),
    ).toEqual([
      { ref: 'pdf2', path: '/a.PDF', workspaceKey: ROOT },
      { ref: 'pdf4', path: '/c.pdf', workspaceKey: ROOT },
    ])
    expect(planPdfMounts(Array(25).fill(pdf('/a.pdf')), ROOT)).toHaveLength(20)
    expect(planPdfMounts(undefined, ROOT)).toBeUndefined()
  })
})

describe('message context and continuity', () => {
  it.each([
    [CHAT, undefined, false, false],
    [CHAT, true, false, true],
    [CHAT, undefined, true, true],
    ['owner-desk-bot', undefined, false, true],
    ['article-publishing-1', undefined, false, true],
  ])('%s automatic=%s workTask=%s => %s', (id, automaticRuntime, workTask, expected) => {
    expect(usesAutomaticMessageContext(id, { automaticRuntime }, workTask)).toBe(expected)
  })

  it('Bot 会话和记忆重置后不回放 renderer 历史', () => {
    const continuity = {} as NonNullable<AgentSendMessageContext['continuity']>
    expect(continuityFor(CHAT, { continuity }, false)).toBe(continuity)
    expect(continuityFor(CHAT, { continuity }, true)).toBeUndefined()
    expect(continuityFor('owner-desk-bot', { continuity }, false)).toBeUndefined()
  })

  it.each([
    [{ ownerExternalInput: true }, noResources],
    [{ images: [{} as never] }, noResources],
    [{}, { mountedResourceIds: ['r'], activeBrowser: null } as never],
    [{}, { mountedResourceIds: [], activeBrowser: { title: 'page' } } as never],
  ])('任一外部来源都标记外部输入 %#', (context, resources) => {
    expect(hasExternalInput(context, resources)).toBe(true)
    expect(hasExternalInput({}, noResources)).toBe(false)
  })

  it('同时挂载资源或打开网页时，图片不再是唯一附件', () => {
    const context = { interactiveLocalMessage: true as const, images: [{} as never] }
    expect(hasOnlyImageAttachments(CHAT, context, noResources)).toBe(true)
    for (const resources of [
      { mountedResourceIds: ['r'], activeBrowser: null },
      { mountedResourceIds: [], activeBrowser: { title: 'page' } },
    ])
      expect(hasOnlyImageAttachments(CHAT, context, resources as never)).toBe(false)
  })
})
