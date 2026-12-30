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
it('falls back to a labelled directory name, stays collapsed and expands on demand', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref = {
    kind: 'remote' as const,
    workspaceId: 'codexhost:mac:cclink-studio',
    transport: 'codexhost' as const,
    endpointId: 'mac',
    endpointName: '副Mac-Pro',
    path: '/Users/apple/Desktop/cclink-dev/cclink-studio',
  }
  const command = vi.fn(async (_input: unknown) => [{ ref }])
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      getFixedSpaces: async () => ({ hubRepository: 'acme/private-hub' }),
    },
    dailyReport: { command },
  })
  const el = document.createElement('div'),
    root = createRoot(el)
  try {
    await act(async () => root.render(<DailyReportCard target={ref} />))
    const values = () => Array.from(el.querySelectorAll('input')).map((x) => x.value)
    const click = (label: string) =>
      act(async () =>
        Array.from(el.querySelectorAll('button'))
          .find((b) => b.textContent === label)!
          .click(),
      )
    const toggle = el.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(command).toHaveBeenCalledWith({ action: 'match', repo: 'acme/private-hub', ref })
    expect(values()).toEqual([])
    expect(el.textContent).toContain('汇报目标：acme/private-hub · cclink-studio（按目录名预填）')
    expect(toggle.disabled).toBe(false)
    expect(el.textContent).toContain('report/cclink-studio')
    await click('修改')
    expect(values()).toEqual(['acme/private-hub', 'cclink-studio'])
    await click('收起')
    expect(values()).toEqual([])
  } finally {
    await act(async () => root.unmount())
  }
})
it('explains why the toggle is disabled when hub repository is not configured', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref = {
    kind: 'remote' as const,
    workspaceId: 'codexhost:mac:demo',
    transport: 'codexhost' as const,
    endpointId: 'mac',
    endpointName: '副Mac-Pro',
    path: '/Users/apple/Desktop/中文目录',
  }
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      getFixedSpaces: async () => ({}),
    },
    dailyReport: { command: async () => [{ ref }] },
  })
  const el = document.createElement('div'),
    root = createRoot(el)
  try {
    await act(async () => root.render(<DailyReportCard target={ref} />))
    const inputs = Array.from(el.querySelectorAll('input'))
    const toggle = el.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(inputs.map((x) => x.value)).toEqual(['', ''])
    expect(toggle.disabled).toBe(true)
    expect(toggle.title).toContain('私有汇报仓库')
    expect(el.textContent).toContain('请先填写私有汇报仓库和项目标识后再开启开关')
  } finally {
    await act(async () => root.unmount())
  }
})

function mountCard(command: (input: { action: string }) => Promise<unknown>, path: string) {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { getFixedSpaces: async () => ({ hubRepository: 'acme/hub' }) },
    dailyReport: { command },
  })
  const el = document.createElement('div'),
    root = createRoot(el),
    ref = { kind: 'local' as const, path }
  const button = (label: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent === label)!
  return {
    el,
    root,
    ref,
    button,
    toggle: () => el.querySelector<HTMLButtonElement>('button[role="switch"]')!,
    render: () => act(async () => root.render(<DailyReportCard target={ref} />)),
  }
}
it('waits for the exact origin match, then enables it with a single click', async () => {
  let matched!: (rows: unknown[]) => void
  const command = vi.fn(async (input: { action: string; config?: unknown }) => {
    if (input.action === 'match') return new Promise((resolve) => (matched = resolve))
    return [{ ref: card.ref, config: input.config, owned: !!input.config }]
  })
  const card = mountCard(command, '/work/中文目录旧名-renamed')
  try {
    await card.render()
    expect(card.el.textContent).toContain('正在匹配…')
    expect(card.toggle().disabled).toBe(true)
    await act(async () => matched([{ ref: card.ref, match: 'cclink-studio' }]))
    expect(card.el.querySelector('input')).toBeNull()
    expect(card.el.textContent).toContain('汇报目标：acme/hub · cclink-studio（已自动匹配）')
    await act(async () => card.toggle().click())
    expect(command).toHaveBeenLastCalledWith({
      action: 'bind',
      ref: card.ref,
      config: { version: 1, repo: 'acme/hub', projectId: 'cclink-studio', enabled: true },
    })
    expect(card.toggle().getAttribute('aria-checked')).toBe('true')
    expect(card.el.textContent).not.toContain('已自动匹配')
  } finally {
    await act(async () => card.root.unmount())
  }
})
it('keeps user edits made while the match is still running', async () => {
  let matched!: (rows: unknown[]) => void
  const card = mountCard(
    async ({ action }) =>
      action === 'match' ? new Promise((resolve) => (matched = resolve)) : [{ ref: card.ref }],
    '/work/demo',
  )
  try {
    await card.render()
    await act(async () => card.button('修改').click())
    const input = card.el.querySelectorAll('input')[1]
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'mine')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(card.toggle().disabled).toBe(false)
    await act(async () => matched([{ ref: card.ref, match: 'registered' }]))
    expect(input.value).toBe('mine')
    await act(async () => card.button('收起').click())
    expect(card.el.textContent).toContain('acme/hub · mine（修改未保存）')
  } finally {
    await act(async () => card.root.unmount())
  }
})
it('collapses a saved binding without matching and survives a failed match', async () => {
  const saved = vi.fn(async (_input: { action: string }) => [
    { ref: first.ref, config: { version: 1, repo: 'old/hub', projectId: 'saved', enabled: true } },
  ])
  const first = mountCard(saved, '/work/demo')
  try {
    await first.render()
    expect(first.el.querySelector('input')).toBeNull()
    expect(first.el.querySelector('.dr-target span')!.textContent).toBe('汇报目标：old/hub · saved')
    expect(saved.mock.calls.map(([x]) => x.action)).toEqual(['read'])
  } finally {
    await act(async () => first.root.unmount())
  }
  const failed = mountCard(async ({ action }) => {
    if (action === 'match') throw Error('offline')
    return [{ ref: failed.ref }]
  }, '/work/中文')
  try {
    await failed.render()
    expect(Array.from(failed.el.querySelectorAll('input')).map((x) => x.value)).toEqual([
      'acme/hub',
      '',
    ])
    expect(failed.toggle().disabled).toBe(true)
    expect(failed.el.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await act(async () => failed.root.unmount())
  }
})
