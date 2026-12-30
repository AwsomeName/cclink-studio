// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, vi, expect, afterEach } from 'vitest'
import { DailyReports, DailyReportCard } from './DailyReport'
const state = vi.hoisted(() => ({
  activeWorkspaceRef: null as unknown,
  show: vi.fn(),
  terminal: vi.fn(),
}))
vi.mock('../../components/common/Toast', () => ({ useToastStore: { getState: () => state } }))
vi.mock('../../stores/workspace-store', () => ({ useWorkspaceStore: { getState: () => state } }))
vi.mock('../../stores/tab-store', () => ({
  useTabStore: {
    getState: () => ({ getActiveTab: () => ({ terminal: { sessionId: 'target' } }) }),
  },
}))
vi.mock('../workspace-open/workspace-open-controller', () => ({
  openWorkspaceRef: async (ref: unknown) => {
    state.activeWorkspaceRef = ref
  },
}))
vi.mock('../../bootstrap/commands/terminal-navigation', () => ({ newTerminal: state.terminal }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  state.activeWorkspaceRef = null
})
it.each([
  ['gh', true],
  ['gh', false],
  ['gh-missing', false],
] as const)('routes batch guidance for %s with PTY %s', async (error, pty) => {
  state.activeWorkspaceRef = { kind: 'local', path: '/hub' }
  const ref = {
    kind: 'remote',
    workspaceId: 'demo',
    transport: 'codexhost',
    endpointId: 'machine',
    endpointName: 'Mac',
    path: '/Users/test/demo',
  }
  const writeText = vi.fn(),
    writePty = vi.fn(async () => ({ success: true }))
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.stubGlobal('cclinkStudio', {
    terminal: { writePty },
    remote: { getStatus: async () => ({ capabilities: { shell: { pty } } }) },
    dailyReport: { command: async () => [{ ref, config: { repo: 'org/hub' }, error }] },
  })
  const el = document.createElement('div'),
    root = createRoot(el)
  const click = async (label: string) =>
    act(async () => {
      Array.from(el.querySelectorAll('button'))
        .find((b) => b.textContent === label)!
        .click()
    })
  try {
    await act(async () => root.render(<DailyReports />))
    await click('批量绑定…')
    await click('匹配项目')
    if (error === 'gh-missing') {
      expect(el.textContent).toContain('未安装 GitHub CLI')
      await click('复制安装命令')
      expect(writeText).toHaveBeenCalledWith('brew install gh')
    } else {
      await click('去登录')
      if (pty) {
        await vi.waitFor(() =>
          expect(writePty).toHaveBeenCalledWith({
            terminalSessionId: 'target',
            data: 'gh auth login',
          }),
        )
        expect(state.activeWorkspaceRef).toEqual(ref)
        expect(state.show).toHaveBeenCalledWith('已在 Mac 终端填入登录命令', 'info')
      } else {
        expect(writeText).toHaveBeenCalledWith('gh auth login')
        expect(state.show).toHaveBeenCalledWith('已复制登录命令，请到 Mac 执行', 'info')
      }
    }
    if (!pty) expect(state.terminal).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})
it.each([1, 2])('preserves %i fields typed before the initial read resolves', async (count) => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let done!: (rows: unknown[]) => void
  vi.stubGlobal('cclinkStudio', {
    dailyReport: { command: () => new Promise((resolve) => (done = resolve)) },
  })
  const el = document.createElement('div'),
    root = createRoot(el),
    ref = { kind: 'local' as const, path: '/app' }
  try {
    await act(async () => root.render(<DailyReportCard target={ref} />))
    const fields = Array.from(el.querySelectorAll('input'))
    await act(async () =>
      fields.slice(0, count).forEach((input, index) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          ['org/hub', 'demo'][index],
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }),
    )
    await act(async () => done([{ ref, config: { repo: 'old/hub', projectId: 'saved' } }]))
    expect(fields.map((x) => x.value)).toEqual(['org/hub', count === 1 ? 'saved' : 'demo'])
  } finally {
    await act(async () => root.unmount())
  }
})
vi.mock('../project-hub/navigation', () => ({ openResearchBoard: async () => false }))
it('does not refetch previews for unrelated rows and distinguishes navigation failures', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let refresh!: () => void
  const preview = vi.fn()
  const row = (path: string) => ({
    ref: { kind: 'local' as const, path },
    config: { repo: 'org/hub', projectId: 'app', enabled: true },
    reportedAt: '2026-12-30T10:00:00Z',
  })
  const rows = [row('/app'), row('/other')]
  vi.stubGlobal('cclinkStudio', {
    dailyReport: {
      onDailyReportChanged: (fn: () => void) => {
        refresh = fn
      },
      command: async ({ action }: { action: string }) => {
        if (action === 'preview') preview()
        return structuredClone(rows)
      },
    },
  })
  const el = document.createElement('div'),
    root = createRoot(el)
  try {
    await act(async () => root.render(<DailyReports />))
    await act(async () => el.querySelector<HTMLTableRowElement>('tbody tr')!.click())
    expect(preview).toHaveBeenCalledTimes(1)
    for (const i of [1, 0]) {
      rows[i].reportedAt = '2026-12-30T12:00:00Z'
      await act(async () => refresh())
      expect(preview).toHaveBeenCalledTimes(2 - i)
    }
    await act(async () => root.render(<DailyReportCard target={rows[0].ref} />))
    await act(async () =>
      Array.from(el.querySelectorAll('button'))
        .find((b) => b.textContent === '查看日报')!
        .click(),
    )
    expect(state.show).toHaveBeenCalledWith('请先在「项目管理」连接私有汇报仓库', 'info')
  } finally {
    await act(async () => root.unmount())
  }
})
