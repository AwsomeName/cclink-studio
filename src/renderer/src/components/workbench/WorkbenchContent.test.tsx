import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import {
  WorkbenchContent,
  collectTerminalBufferMatches,
  collectTerminalLineMatches,
  resolveTerminalFindMatch,
  type TerminalBufferCellLike,
  type TerminalBufferLike,
  type TerminalBufferLineLike,
} from './WorkbenchContent'

vi.mock('../../features/codexhost-workspace/CodexHostFileViewer', () => ({
  CodexHostFileViewer: () => null,
}))
vi.mock('../../features/owner/owner-panel', () => ({ OwnerTabView: () => null }))
vi.mock('../../features/remote-desktop/RemoteDesktopTab', () => ({
  RemoteDesktopTab: () => null,
}))
vi.mock('../../features/work-task/WorkTaskView', () => ({ WorkTaskView: () => null }))
vi.mock('../../features/company-workspace/CompanyWorkbench', () => ({
  CompanyWorkbench: () => null,
}))
vi.mock('../../features/workspace-open/WorkspaceHome', () => ({ WorkspaceHome: () => null }))
vi.mock('../data-sources/DataSourceQueryTab', () => ({ DataSourceQueryTab: () => null }))
vi.mock('../../features/web-resources/WebResourceDetailTab', () => ({
  WebResourceDetailTab: () => null,
}))
vi.mock('../../features/web-affairs/WebAffairTab', () => ({ WebAffairTab: () => null }))
vi.mock('../../features/web-affairs/WebAffairDraftTab', () => ({
  WebAffairDraftTab: () => null,
}))
vi.mock('../../features/article-publishing/ArticlePublishingTab', () => ({
  ArticlePublishingTab: () => null,
}))
vi.mock('./FilePreview', () => ({ FilePreview: () => null }))
vi.mock('./AndroidDisplay', () => ({ AndroidDisplay: () => null }))
vi.mock('./GerberLayerPreview', () => ({ GerberLayerPreview: () => null }))
vi.mock('./MarkdownEditor', () => ({ MarkdownEditor: () => null }))
vi.mock('./SourceTextEditor', () => ({ SourceTextEditor: () => null }))
vi.mock('./ModelViewer', () => ({ ModelViewer: () => null }))
vi.mock('../../features/cad/CadScriptVersionView', () => ({ CadScriptVersionView: () => null }))
vi.mock('./WorkbenchAgentConversation', () => ({ WorkbenchAgentConversation: () => null }))
vi.mock('./wechat/WeChatPreview', () => ({ WeChatPreview: () => null }))
vi.mock('../../features/scheduled-tasks/ScheduledTaskTab', () => ({
  ScheduledTaskTab: () => null,
}))
vi.mock('../../features/agent-roles/AgentRoleDetailTab', () => ({
  AgentRoleDetailTab: () => null,
}))
vi.mock('../../features/cclink-remote/RemoteFileViewer', () => ({ RemoteFileViewer: () => null }))
vi.mock('../../features/cclink-remote/remote-agent-controller', () => ({
  RemoteAgentController: () => null,
}))
vi.mock('../../features/part/PartView', () => ({ PartView: () => null }))
vi.mock('../../features/cad/ProductShapeView', () => ({
  ProductShapeView: () => null,
  isProductShapeModel: () => false,
}))
vi.mock('../../features/media-production/MediaProductionTab', () => ({
  MediaProductionTab: () => null,
}))
vi.mock('../../features/company-accounts/CompanyAccountsWorkbench', () => ({
  CompanyAccountsWorkbench: () => null,
}))
vi.mock('./BrowserNewTabPage', () => ({ BrowserNewTabPage: () => null }))
vi.mock('./BrowserNavigationStatusPage', () => ({ BrowserNavigationStatusPage: () => null }))

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff)
  )
}

/** 按真实 xterm 单元格模型构造测试缓冲行：宽字符占 2 列并紧跟宽度 0 的占位格，末尾补空单元格。 */
function buildMockLine(text: string, padToColumns = 40): TerminalBufferLineLike {
  const cells: TerminalBufferCellLike[] = []
  for (const symbol of Array.from(text)) {
    const codePoint = symbol.codePointAt(0) ?? 0
    const wide = isWideCodePoint(codePoint)
    cells.push({
      getChars: () => symbol,
      getWidth: () => (wide ? 2 : 1),
    })
    if (wide) {
      cells.push({
        getChars: () => '',
        getWidth: () => 0,
      })
    }
  }
  while (cells.length < padToColumns) {
    cells.push({
      getChars: () => '',
      getWidth: () => 1,
    })
  }
  return {
    length: cells.length,
    getCell: (x: number) => cells[x],
  }
}

function buildMockBuffer(lines: readonly string[]): TerminalBufferLike {
  const built = lines.map((line) => buildMockLine(line))
  return {
    length: built.length,
    getLine: (y: number) => built[y],
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('terminal wide-character column calculation & cyclic find', () => {
  it('finds all matches on the same line and trims trailing unwritten cells', () => {
    const line = buildMockLine('foo bar FOO baz foo', 60)
    expect(collectTerminalLineMatches(line, 2, 'foo')).toEqual([
      { row: 2, column: 0, length: 3 },
      { row: 2, column: 8, length: 3 },
      { row: 2, column: 16, length: 3 },
    ])
  })

  it('computes exact terminal buffer columns and column spans across CJK wide characters', () => {
    // '错'(0..2) '误'(2..4) ':'(4..5) ' '(5..6) 'f'(6..7)'o'(7..8)'o'(8..9) ' '(9..10) '且'(10..12) ' '(12..13) 'f'(13..14)'o'(14..15)'o'(15..16)
    const line = buildMockLine('错误: foo 且 foo')
    expect(collectTerminalLineMatches(line, 0, 'foo')).toEqual([
      { row: 0, column: 6, length: 3 },
      { row: 0, column: 13, length: 3 },
    ])
    expect(collectTerminalLineMatches(line, 0, '错误')).toEqual([{ row: 0, column: 0, length: 4 }])
    expect(collectTerminalLineMatches(line, 0, '误: foo')).toEqual([
      { row: 0, column: 2, length: 7 },
    ])
  })

  it('handles astral-plane emoji surrogate pairs with width 2 without column drift', () => {
    // '🚀'(0..2) ' '(2..3) 'o'(3..4)'k'(4..5) ' '(5..6) '🚀'(6..8)
    const line = buildMockLine('🚀 ok 🚀')
    expect(collectTerminalLineMatches(line, 1, 'ok')).toEqual([{ row: 1, column: 3, length: 2 }])
    expect(collectTerminalLineMatches(line, 1, '🚀')).toEqual([
      { row: 1, column: 0, length: 2 },
      { row: 1, column: 6, length: 2 },
    ])
  })

  it('cycles next and prev through multiple matches on the same row, across rows, and wraps around', () => {
    const buffer = buildMockBuffer(['alpha hit and hit', '中文 hit 结尾'])
    const matches = collectTerminalBufferMatches(buffer, 'hit')
    expect(matches).toEqual([
      { row: 0, column: 6, length: 3 },
      { row: 0, column: 14, length: 3 },
      { row: 1, column: 5, length: 3 },
    ])

    const first = resolveTerminalFindMatch(matches, null, 'next')
    expect(first).toEqual({ match: { row: 0, column: 6, length: 3 }, index: 0 })

    const second = resolveTerminalFindMatch(matches, first!.match, 'next')
    expect(second).toEqual({ match: { row: 0, column: 14, length: 3 }, index: 1 })

    const third = resolveTerminalFindMatch(matches, second!.match, 'next')
    expect(third).toEqual({ match: { row: 1, column: 5, length: 3 }, index: 2 })

    const wrappedFirst = resolveTerminalFindMatch(matches, third!.match, 'next')
    expect(wrappedFirst).toEqual({ match: { row: 0, column: 6, length: 3 }, index: 0 })

    const wrappedLast = resolveTerminalFindMatch(matches, wrappedFirst!.match, 'prev')
    expect(wrappedLast).toEqual({ match: { row: 1, column: 5, length: 3 }, index: 2 })

    const backToSecond = resolveTerminalFindMatch(matches, wrappedLast!.match, 'prev')
    expect(backToSecond).toEqual({ match: { row: 0, column: 14, length: 3 }, index: 1 })

    // Incremental typing ('current') keeps the current match anchored when it still matches.
    const anchored = resolveTerminalFindMatch(matches, { row: 0, column: 14 }, 'current')
    expect(anchored).toEqual({ match: { row: 0, column: 14, length: 3 }, index: 1 })
  })
})

describe('PtyTerminal PageBar rendering', () => {
  function createTerminalTab(status: 'running' | 'exited' | 'error'): Tab {
    const workspaceRef = localWorkspaceRef('/Users/apple/project')
    return {
      id: `term-${status}`,
      type: 'terminal',
      title: '终端',
      icon: '',
      workspaceRef,
      terminal: {
        sessionId: `session-${status}`,
        status,
        closePolicy: 'terminate-process',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef,
          cwd: '/Users/apple/project',
        },
        permissionPolicy: {
          mode: 'trusted-session',
          requireConfirmationFor: [],
        },
      },
    }
  }

  it('renders PageBar with working directory, find button, and restart status when exited or failed', () => {
    vi.stubGlobal('React', React)
    const runningHtml = renderToStaticMarkup(
      <WorkbenchContent
        activeTab={createTerminalTab('running')}
        isBrowserTab={false}
        showBrowserNewTab={false}
        browserNavigation={null}
        onOpenBrowserUrl={vi.fn()}
        onOpenBrowserAccount={vi.fn()}
        onAddBrowserAccount={vi.fn()}
        onRetryBrowserNavigation={vi.fn()}
        onCancelBrowserNavigation={vi.fn()}
        contentRef={{ current: null }}
      />,
    )
    expect(runningHtml).toContain('role="toolbar" aria-label="本页栏"')
    expect(runningHtml).toContain('/Users/apple/project')
    expect(runningHtml).toContain('aria-label="查找"')
    expect(runningHtml).not.toContain('重新启动')

    const errorHtml = renderToStaticMarkup(
      <WorkbenchContent
        activeTab={createTerminalTab('error')}
        isBrowserTab={false}
        showBrowserNewTab={false}
        browserNavigation={null}
        onOpenBrowserUrl={vi.fn()}
        onOpenBrowserAccount={vi.fn()}
        onAddBrowserAccount={vi.fn()}
        onRetryBrowserNavigation={vi.fn()}
        onCancelBrowserNavigation={vi.fn()}
        contentRef={{ current: null }}
      />,
    )
    expect(errorHtml).toContain('启动失败')
    expect(errorHtml).toContain('重试启动')
    for (const tag of errorHtml.match(/<button\b[^>]*>/g) ?? []) {
      expect(tag).toMatch(/\btitle="[^"]+"/)
      expect(tag).toMatch(/\baria-label="[^"]+"/)
    }
  })
})
