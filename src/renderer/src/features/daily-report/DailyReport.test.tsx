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
  const edit = (index: number, value: string) =>
    act(async () => {
      const field = el.querySelectorAll('input')[index]
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  return {
    el,
    root,
    ref,
    button,
    edit,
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

it.each(['enable', 'disable', 'take', 'run'])(
  'keeps %s labels and pending controls independent',
  async (action) => {
    const config = { version: 1, repo: 'acme/hub', projectId: 'app', enabled: action !== 'enable' }
    let finish!: (rows: unknown[]) => void
    const card = mountCard(async (input) => {
      if (input.action === 'read') return [{ ref: card.ref, config, owned: action !== 'take' }]
      return new Promise((resolve) => (finish = resolve))
    }, '/app')
    try {
      await card.render()
      const button =
        action === 'run'
          ? card.button('立即汇报')
          : action === 'take'
            ? card.button('由本机定时触发')
            : card.toggle()
      await act(async () => button.click())
      expect(card.toggle().disabled).toBe(action !== 'run')
      expect(card.toggle().textContent).toBe(
        action === 'enable' ? '开启中…' : action === 'disable' ? '关闭中…' : '已开启（每天 00:00）',
      )
      expect(card.toggle().getAttribute('aria-checked')).toBe(String(action !== 'disable'))
      expect(card.button(action === 'run' ? '汇报中…' : '立即汇报').disabled).toBe(true)
      if (action === 'take') expect(button.textContent).toBe('接管中…')
      expect(card.el.textContent).not.toContain('处理中')
      await act(async () => finish([{ ref: card.ref, config, error: '网络暂时不可用' }]))
      expect(card.el.querySelector('[role="alert"]')?.textContent).toBe('网络暂时不可用')
      expect(card.toggle().disabled).toBe(false)
      expect(card.toggle().getAttribute('aria-checked')).toBe(String(config.enabled))
    } finally {
      await act(async () => card.root.unmount())
    }
  },
)

it.each(['enable', 'run'])(
  'restores %s on mount and accepts progress only for this project until completion',
  async (action) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const ref = { kind: 'local' as const, path: '/app' }
    const config = { version: 1, repo: 'acme/hub', projectId: 'registered', enabled: true }
    const progress = {
      action,
      step: 2,
      total: 4,
      label: '第二步',
      target: action === 'enable' ? config : undefined,
    }
    const row = {
      ref,
      config: action === 'enable' ? undefined : config,
      owned: action === 'run',
      progress,
    }
    const command = vi.fn(async () => [row])
    const dispose = vi.fn()
    let update!: (row: unknown) => void
    vi.stubGlobal('cclinkStudio', {
      dailyReport: {
        command,
        onDailyReportChanged: (callback: typeof update) => {
          update = callback
          return dispose
        },
      },
    })
    const el = document.createElement('div'),
      root = createRoot(el)
    try {
      await act(async () => root.render(<DailyReportCard target={ref} />))
      expect(command).toHaveBeenCalledExactlyOnceWith({ action: 'read', ref })
      expect(el.textContent).toContain('acme/hub · registered')
      expect(el.textContent).toContain(action === 'run' ? '汇报中…' : '开启中…')
      expect(el.textContent).toContain('第二步2/4')
      expect(el.querySelector<HTMLButtonElement>('[role=switch]')!.disabled).toBe(action !== 'run')
      expect(el.querySelector<HTMLButtonElement>('.dr-primary')!.disabled).toBe(true)
      await act(async () => update({ ref: { ...ref, path: '/other' } }))
      expect(el.querySelector('progress')?.value).toBe(2)
      await act(async () => update({ ...row, progress: { ...progress, step: 3, label: '第三步' } }))
      expect(el.textContent).toContain('第三步3/4')
      await act(async () => update({ ref, config, owned: true, status: '已汇报' }))
      expect(el.querySelector('progress')).toBeNull()
      expect(el.textContent).toContain('已汇报')
      expect(el.querySelector<HTMLButtonElement>('.dr-primary')!.disabled).toBe(false)
    } finally {
      await act(async () => root.unmount())
      expect(dispose).toHaveBeenCalledOnce()
    }
  },
)

it('shows the actual stage per list row without locking unrelated projects', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rows = ['one', 'two', 'three'].map((id) => ({
    ref: { kind: 'local', path: '/' + id },
    config: { enabled: true, repo: 'org/hub', projectId: id },
    owned: true,
    progress:
      id === 'one' ? { action: 'run', step: 3, total: 4, label: 'AI 采编生成日报' } : undefined,
  }))
  let update!: (row: unknown) => void
  let finish!: (rows: unknown[]) => void
  vi.stubGlobal('cclinkStudio', {
    dailyReport: {
      onDailyReportChanged: (callback: typeof update) => {
        update = callback
      },
      command: async ({ action }: { action: string }) =>
        action === 'run' ? new Promise((resolve) => (finish = resolve)) : rows,
    },
  })
  const el = document.createElement('div'),
    root = createRoot(el)
  try {
    await act(async () => root.render(<DailyReports />))
    const buttons = el.querySelectorAll<HTMLButtonElement>('tbody button')
    expect(buttons[0].disabled).toBe(true)
    expect(buttons[0].textContent).toBe('汇报中…')
    expect(el.querySelector('tbody tr')?.textContent).toContain('AI 采编生成日报3/4')
    await act(async () => buttons[1].click())
    expect(buttons[1].textContent).toBe('汇报中…')
    await act(async () =>
      update({
        ...rows[1],
        progress: { action: 'run', step: 1, total: 5, label: '等待同主机队列' },
      }),
    )
    expect(el.querySelectorAll('tbody tr')[1].textContent).toContain('等待同主机队列1/5')
    expect(el.querySelector('tbody tr')?.textContent).toContain('AI 采编生成日报3/4')
    expect(buttons[2].textContent).toBe('立即汇报')
    expect(buttons[2].disabled).toBe(false)
    await act(async () => finish([{ ...rows[1], status: '昨日无新进展' }]))
    expect(el.textContent).toContain('昨日无新进展')
    expect(buttons[1].disabled).toBe(false)
    expect(buttons[0].disabled).toBe(true)
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows login guidance after leaving before bind fails and reopening the card', async () => {
  let finish!: () => void
  let error: string | undefined
  const card = mountCard(async ({ action }) => {
    if (action === 'bind') {
      await new Promise<void>((resolve) => (finish = resolve))
      error = 'gh'
    }
    return [{ ref: card.ref, error }]
  }, '/app')
  try {
    await card.render()
    await act(async () => card.toggle().click())
    expect(card.toggle().textContent).toBe('开启中…')
    await act(async () => card.root.render(null))
    await act(async () => finish())
    await card.render()
    expect(card.el.querySelector('[role="alert"]')?.textContent).toContain('尚未登录 GitHub')
    expect(card.button('去登录')).toBeTruthy()
    expect(card.toggle().getAttribute('aria-checked')).toBe('false')
  } finally {
    await act(async () => card.root.unmount())
  }
})

it('prefills and matches after a missing config notification arrives before read resolves', async () => {
  let update!: (row: unknown) => void
  let matched!: (rows: unknown[]) => void
  const command = vi.fn(async ({ action }: { action: string }) => {
    if (action === 'match') return new Promise((resolve) => (matched = resolve))
    const missing = { ref: card.ref, error: '汇报配置已丢失，请重新绑定', status: '配置已丢失' }
    update(missing)
    return [missing]
  })
  const card = mountCard(command, '/app')
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { getFixedSpaces: async () => ({ hubRepository: 'acme/hub' }) },
    dailyReport: {
      command,
      onDailyReportChanged: (callback: typeof update) => {
        update = callback
      },
    },
  })
  try {
    await card.render()
    expect(card.el.textContent).toContain('acme/hub · app')
    expect(card.el.textContent).toContain('汇报配置已丢失')
    expect(command).toHaveBeenLastCalledWith({ action: 'match', ref: card.ref, repo: 'acme/hub' })
    await act(async () => matched([{ ref: card.ref, match: 'registered' }]))
    expect(card.el.textContent).toContain('acme/hub · registered（已自动匹配）')
    expect(card.toggle().disabled).toBe(false)
  } finally {
    await act(async () => card.root.unmount())
  }
})

it('allows closing during a run and preserves both labels through queue, remount and handoff', async () => {
  let update!: (row: unknown) => void
  let finishRun!: (rows: unknown[]) => void
  let finishClose!: (rows: unknown[]) => void
  const config = { version: 1, repo: 'acme/hub', projectId: 'app', enabled: true }
  const ref = { kind: 'local', path: '/app' }
  const saved = { ref, config, owned: true }
  const running = {
    ...saved,
    progress: { action: 'run', step: 3, total: 4, label: 'AI 采编生成日报' },
  }
  const queued = { ...saved, progress: { ...running.progress, disableQueued: true } }
  let snapshot: unknown = saved
  const command = vi.fn(async ({ action }: { action: string }) => {
    if (action === 'run') return new Promise((resolve) => (finishRun = resolve))
    if (action === 'bind') return new Promise((resolve) => (finishClose = resolve))
    return [snapshot]
  })
  const card = mountCard(command, '/app')
  vi.stubGlobal('cclinkStudio', {
    dailyReport: {
      command,
      onDailyReportChanged: (callback: typeof update) => {
        update = callback
      },
    },
  })
  try {
    await card.render()
    await act(async () => card.button('立即汇报').click())
    await act(async () => update(running))
    expect(card.toggle().disabled).toBe(false)
    await act(async () => card.toggle().click())
    expect(command).toHaveBeenLastCalledWith({
      action: 'bind',
      ref,
      config: { ...config, enabled: false },
    })
    expect(card.toggle().textContent).toBe('关闭中…')
    expect(card.toggle().disabled).toBe(true)
    expect(card.button('汇报中…').disabled).toBe(true)
    snapshot = queued
    await act(async () => update(queued))
    await act(async () => card.root.render(null))
    await card.render()
    expect(card.toggle().textContent).toBe('关闭中…')
    expect(card.el.textContent).toContain('AI 采编生成日报 · 关闭已排队')
    expect(card.button('汇报中…').disabled).toBe(true)
    const closing = {
      ...saved,
      progress: { action: 'disable', step: 2, total: 3, label: '同步关闭配置' },
    }
    await act(async () => {
      update(closing)
      finishRun([closing])
    })
    expect(card.toggle().textContent).toBe('关闭中…')
    expect(card.el.textContent).toContain('同步关闭配置')
    expect(card.button('立即汇报').disabled).toBe(true)
    const off = { ref, config: { ...config, enabled: false }, owned: false }
    await act(async () => {
      update(off)
      finishClose([off])
    })
    expect(card.toggle().textContent).toBe('已关闭')
    expect(card.el.querySelector('progress')).toBeNull()
  } finally {
    await act(async () => card.root.unmount())
  }
})

it('rechecks a newly private repository and cleans IPC exceptions', async () => {
  const command = vi.fn(async ({ action }: { action: string }) => {
    if (action === 'read') return [{ ref: card.ref, error: '不是私有仓库' }]
    throw Error("Error invoking remote method 'dailyReport:command': Error: 主机拒绝")
  })
  const card = mountCard(command, '/repo')
  try {
    await card.render()
    expect(card.toggle().disabled).toBe(true)
    await act(async () => card.button('重新检查').click())
    expect(card.el.textContent).toContain('主机拒绝')
    expect(card.el.textContent).not.toContain('invoking remote')
  } finally {
    await act(async () => card.root.unmount())
  }
})

it('retries the same repository after a private visibility failure and remount', async () => {
  const failedTarget = { repo: 'acme/hub', projectId: 'app' }
  const error = '不是私有仓库，无法用于汇报。请更换为私有仓库。'
  let attempts = 0
  const command = vi.fn(async (input: { action: string; config?: unknown }) => {
    if (input.action === 'bind' && ++attempts === 2)
      return [{ ref: card.ref, config: input.config, owned: true }]
    return [{ ref: card.ref, ...(attempts ? { error, failedTarget } : {}) }]
  })
  const card = mountCard(command, '/app')
  try {
    await card.render()
    await act(async () => card.toggle().click())
    expect(card.el.textContent).toContain(error)
    await act(async () => card.root.render(null))
    await card.render()
    expect(card.el.textContent).toContain(error)
    expect(card.toggle().disabled).toBe(false)
    await act(async () => card.toggle().click())
    const binds = command.mock.calls.filter(([input]) => input.action === 'bind')
    expect(binds).toHaveLength(2)
    expect(binds[1]).toEqual(binds[0])
    expect(card.toggle().textContent).toBe('已开启（每天 00:00）')
    expect(card.el.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await act(async () => card.root.unmount())
  }
})

it('restores a manually entered failed target without auto-matching and allows edits before retry', async () => {
  let failedTarget: { repo: string; projectId: string } | undefined
  const command = vi.fn(async (input: { action: string; config?: typeof failedTarget }) => {
    if (input.action === 'match') return [{ ref: card.ref, match: 'registered' }]
    if (input.action === 'bind') {
      if (failedTarget) return [{ ref: card.ref, config: input.config, owned: true }]
      const { repo, projectId } = input.config!
      failedTarget = { repo, projectId }
    }
    return [
      { ref: card.ref, failedTarget, error: failedTarget ? '项目标识未登记 custom' : undefined },
    ]
  })
  const card = mountCard(command, '/app')
  try {
    await card.render()
    await act(async () => card.button('修改').click())
    await card.edit(0, 'me/other')
    await card.edit(1, 'custom')
    await act(async () => card.toggle().click())
    await act(async () => card.root.render(null))
    command.mockClear()
    await card.render()
    expect(command).toHaveBeenCalledExactlyOnceWith({ action: 'read', ref: card.ref })
    expect(card.el.textContent).toContain('me/other · custom')
    expect(card.el.textContent).toContain('项目标识未登记 custom')
    await act(async () => card.button('修改').click())
    await card.edit(1, 'corrected')
    expect(card.el.querySelector('[role="alert"]')).toBeNull()
    await act(async () => card.toggle().click())
    expect(command).toHaveBeenLastCalledWith({
      action: 'bind',
      ref: card.ref,
      config: { version: 1, enabled: true, repo: 'me/other', projectId: 'corrected' },
    })
    expect(card.toggle().getAttribute('aria-checked')).toBe('true')
  } finally {
    await act(async () => card.root.unmount())
  }
})

it.each([false, true])(
  'restores and retries the failed replacement after remount (old binding enabled: %s)',
  async (enabled) => {
    const config = { version: 1, repo: 'old/hub', projectId: 'saved', enabled }
    const failedTarget = { repo: 'me/other', projectId: 'custom' }
    const error = '项目标识未登记 custom'
    let attempts = 0
    const command = vi.fn(async (input: { action: string; config?: unknown }) => {
      if (input.action === 'bind' && ++attempts === 2)
        return [{ ref: card.ref, config: input.config, owned: true }]
      return [
        { ref: card.ref, config, owned: enabled, ...(attempts ? { failedTarget, error } : {}) },
      ]
    })
    const card = mountCard(command, '/app')
    const replacement = {
      action: 'bind',
      ref: card.ref,
      config: { version: 1, ...failedTarget, enabled: true },
    }
    try {
      await card.render()
      expect(card.toggle().getAttribute('aria-checked')).toBe(String(enabled))
      await act(async () => card.button('修改').click())
      await card.edit(0, failedTarget.repo)
      await card.edit(1, failedTarget.projectId)
      await act(async () => card.toggle().click())
      expect(command).toHaveBeenLastCalledWith(replacement)
      await act(async () => card.root.render(null))
      await card.render()
      expect(card.el.querySelector('.dr-target span')?.textContent).toContain('me/other · custom')
      expect(card.el.querySelector('[role="alert"]')?.textContent).toBe(error)
      expect(card.toggle().getAttribute('aria-checked')).toBe('false')
      await act(async () => card.toggle().click())
      expect(command).toHaveBeenLastCalledWith(replacement)
      expect(card.toggle().getAttribute('aria-checked')).toBe('true')
      expect(card.el.querySelector('[role="alert"]')).toBeNull()
    } finally {
      await act(async () => card.root.unmount())
    }
  },
)

it('allows manual project IDs and keeps failed sessions alongside rejected IPC calls', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const refs = ['one', 'two', 'three'].map((path) => ({
    kind: 'remote',
    transport: 'codexhost',
    workspaceId: path,
    path: '/' + path,
    endpointId: 'host',
  }))
  const command = vi.fn(
    async ({ action, ref }: { action: string; ref?: (typeof refs)[number] }) => {
      if (action === 'list') return [{ ref: refs[0], config: { repo: ' org/hub ' } }]
      if (action === 'match')
        return refs.map((ref, i) => ({ ref, match: i ? ref.workspaceId : undefined }))
      if (ref === refs[1]) throw Error('IPC offline')
      return ref === refs[0] ? [{ ref, error: '同步失败', sessionId: 'failed' }] : [{ ref }]
    },
  )
  vi.stubGlobal('cclinkStudio', { dailyReport: { command } })
  const el = document.createElement('div'),
    root = createRoot(el)
  const click = (label: string) =>
    act(async () =>
      Array.from(el.querySelectorAll('button'))
        .find((b) => b.textContent === label)!
        .click(),
    )
  try {
    await act(async () => root.render(<DailyReports />))
    await click('批量绑定…')
    await click('匹配项目')
    const input = el.querySelector<HTMLInputElement>('tbody input[aria-label]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        ' manual ',
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await click('绑定并开启')
    expect(command).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { version: 1, repo: 'org/hub', projectId: 'manual', enabled: true },
      }),
    )
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(el.textContent).toContain('IPC offline')
    expect(el.textContent).toContain('查看执行会话')
  } finally {
    await act(async () => root.unmount())
  }
})
