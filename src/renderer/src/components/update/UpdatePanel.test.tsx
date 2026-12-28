import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { UpdateSnapshot } from '@shared/update'

const { useEscapeDismiss, useFloatingSurfaceRegistration, updateState } = vi.hoisted(() => ({
  useEscapeDismiss: vi.fn(),
  useFloatingSurfaceRegistration: vi.fn(),
  updateState: {
    snapshot: {
      schemaVersion: 1,
      phase: 'idle',
      operationId: null,
      currentVersion: '0.1.26',
      track: 'stable',
      availableRelease: null,
      progress: null,
      lastCheckedAt: null,
      ignoredVersion: null,
      error: null,
    } as UpdateSnapshot,
    panelOpen: false,
    closePanel: vi.fn(),
    check: vi.fn(),
    startDownload: vi.fn(),
    startDownloadInBackground: vi.fn(),
    cancelDownload: vi.fn(),
    defer: vi.fn(),
    ignoreVersion: vi.fn(),
    openManualInstaller: vi.fn(),
    manualInstallerBusy: false,
    manualInstallerError: null,
    installPreparation: null as
      | import('../../features/update/update-tasks').PanelPreparation
      | null,
    installBusy: false,
    installAndRestart: vi.fn(),
    endTerminalsAndInstall: vi.fn(),
  },
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (effect: () => void | (() => void)) => effect(),
}))

vi.mock('../common/dismissable-layer', () => ({ useEscapeDismiss }))
vi.mock('../common/floating-surface-registry', () => ({ useFloatingSurfaceRegistration }))

vi.mock('../../features/terminal/view-terminal-session', () => ({ viewTerminalSession: vi.fn() }))
vi.mock('../../stores/update-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../stores/update-store')>()),
  useUpdateStore: (selector: (state: typeof updateState) => unknown) => selector(updateState),
}))

import { UpdatePanel } from './UpdatePanel'

vi.stubGlobal('React', React)

describe('UpdatePanel installer error hint', () => {
  it.each([true, false])('只在可重试时提示直接重试 retryable=%s', (retryable) => {
    updateState.panelOpen = true
    updateState.snapshot = {
      ...updateState.snapshot,
      phase: 'readyToInstall',
      error: { code: 'install_blocked', userMessage: '当前 Studio 没有官方签名', retryable },
    }
    const html = renderToStaticMarkup(<UpdatePanel />)
    expect(html).toContain('当前版本不会被替换')
    expect(html.includes('可以直接重试')).toBe(retryable)
  })
})

describe('UpdatePanel native browser occlusion', () => {
  beforeEach(() => {
    useEscapeDismiss.mockClear()
    useFloatingSurfaceRegistration.mockClear()
    updateState.check.mockClear()
    updateState.startDownload.mockClear()
    updateState.panelOpen = false
    updateState.installPreparation = null
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    updateState.snapshot = {
      schemaVersion: 1,
      phase: 'idle',
      operationId: null,
      currentVersion: '0.1.26',
      track: 'stable',
      availableRelease: null,
      progress: null,
      lastCheckedAt: null,
      ignoredVersion: null,
      error: null,
    }
  })

  it('does not suspend the native browser view while closed', () => {
    expect(UpdatePanel()).toBeNull()
    expect(useFloatingSurfaceRegistration).toHaveBeenCalledWith(false)
    expect(useEscapeDismiss).toHaveBeenCalledWith(false, updateState.closePanel)
  })

  it('registers as a floating surface while open so the native browser view is hidden', () => {
    updateState.panelOpen = true

    expect(UpdatePanel()).not.toBeNull()
    expect(useFloatingSurfaceRegistration).toHaveBeenCalledWith(true)
    expect(useEscapeDismiss).toHaveBeenCalledWith(true, updateState.closePanel)
  })

  it('offers an explicit recheck and shows the last successful check for a candidate', () => {
    updateState.panelOpen = true
    updateState.snapshot = availableSnapshot()

    const markup = renderToStaticMarkup(React.createElement(UpdatePanel))

    expect(markup).toContain('重新检查')
    expect(markup).toContain('上次成功检查')
    expect(markup).toContain('v0.1.38')
  })

  it('keeps the candidate visible when a recheck fails', () => {
    updateState.panelOpen = true
    updateState.snapshot = {
      ...availableSnapshot(),
      error: {
        code: 'network_offline',
        userMessage: '无法连接更新服务',
        retryable: true,
      },
    }

    const markup = renderToStaticMarkup(React.createElement(UpdatePanel))

    expect(markup).toContain('未能刷新最新版本')
    expect(markup).toContain('已保留 v0.1.38')
    expect(markup).toContain('后台下载')
  })

  it('offers automatic installation only when the main process exposes that capability', () => {
    updateState.panelOpen = true
    updateState.snapshot = {
      ...availableSnapshot(),
      phase: 'readyToInstall',
      canInstallAutomatically: true,
    }
    expect(renderToStaticMarkup(React.createElement(UpdatePanel))).toContain('安装并重启')
    updateState.snapshot.canInstallAutomatically = false
    const manual = renderToStaticMarkup(React.createElement(UpdatePanel))
    expect(manual).not.toContain('安装并重启')
    expect(manual).toContain('打开安装包')
  })

  it.each([false, true])(
    'routes retry to the valid next action when a candidate is present=%s',
    (hasCandidate) => {
      updateState.panelOpen = true
      updateState.snapshot = {
        ...availableSnapshot(),
        phase: 'failed',
        availableRelease: hasCandidate ? availableSnapshot().availableRelease : null,
        error: { code: 'download_corrupt', userMessage: '下载失败，请重试', retryable: true },
      }
      const click = findRetryAction(UpdatePanel())
      expect(click).toBeTypeOf('function')
      click!()
      expect(updateState.check).toHaveBeenCalledTimes(hasCandidate ? 0 : 1)
      expect(updateState.startDownload).toHaveBeenCalledTimes(hasCandidate ? 1 : 0)
    },
  )

  it.each(['checkingInstaller', 'copyingUpdate', 'verifyingUpdate'] as const)(
    'keeps input and native views usable during %s',
    (phase) => {
      updateState.snapshot.phase = phase
      expect(UpdatePanel()).toBeNull()
      expect(window.addEventListener).not.toHaveBeenCalled()
      expect(useFloatingSurfaceRegistration).toHaveBeenCalledWith(false)
    },
  )

  it('shows real preparation blockers and prevents dismissal during installation', () => {
    updateState.panelOpen = true
    updateState.snapshot = {
      ...availableSnapshot(),
      phase: 'readyToInstall',
      canInstallAutomatically: true,
    }
    updateState.installPreparation = {
      ok: false,
      confirmationToken: null,
      snapshot: updateState.snapshot,
      impacts: [{ kind: 'editor', severity: 'blocked', label: 'note.md', detail: '未保存' }],
    }
    expect(renderToStaticMarkup(React.createElement(UpdatePanel))).toContain('note.md')
    updateState.snapshot.phase = 'installing'
    const installing = renderToStaticMarkup(React.createElement(UpdatePanel))
    expect(installing).not.toContain('role="dialog"')
    expect(installing).toContain('update-input-guard')
    expect(useFloatingSurfaceRegistration).toHaveBeenLastCalledWith(true)
    expect(useEscapeDismiss).toHaveBeenLastCalledWith(false, updateState.closePanel)
  })
})

describe('UpdatePanel active tasks', () => {
  it('shows the scope of a single stop, and switches to recheck after a partial failure', () => {
    updateState.panelOpen = true
    updateState.snapshot = {
      ...availableSnapshot(),
      phase: 'readyToInstall',
      canInstallAutomatically: true,
    }
    const tasks: import('../../features/update/update-tasks').UpdateTask[] = [
      '整理纪要',
      '科技简报',
    ].map((title, i) => ({
      title,
      createdAt: 10,
      owner: 1,
      state: '运行中',
      run: {
        conversationId: 'agent-1-' + i,
        runId: 'run-' + i,
        startedAt: 12,
        workspaceKey: '/test/project-' + i,
        source: i ? 'scheduled' : 'chat',
        status: 'running',
        canStop: true,
      },
    }))
    updateState.installPreparation = {
      snapshot: updateState.snapshot,
      ok: false,
      confirmationToken: null,
      tasks,
      impacts: tasks.map(({ run }) => ({
        kind: 'agent',
        severity: 'blocked',
        label: '重复拦截',
        detail: '',
        run,
      })),
    }
    const render = () => renderToStaticMarkup(React.createElement(UpdatePanel))
    const markup = render()
    for (const text of [
      '停止 2 项并重启',
      '稍后安装',
      '查看整理纪要',
      '科技简报',
      'project-0',
      'project-1',
      '定时任务',
      '开始',
    ])
      expect(markup).toContain(text)
    expect(markup).not.toContain('重复拦截')
    expect(markup).not.toContain('Update notes')
    tasks[0].state = '已停止'
    tasks[1].state = '未确认停止'
    expect(render()).toContain('还有 1 项未确认停止')
    expect(render()).toContain('重新检查')
    expect(render()).not.toContain('停止 2 项并重启')
  })
})

describe('UpdatePanel terminals', () => {
  it('names each busy terminal and offers to end them only when nothing else blocks', () => {
    const impact = {
      kind: 'terminal',
      severity: 'blocked',
      label: '终端 · shop',
      detail: '/code/shop\n正在运行：pnpm dev',
      terminal: { sessionId: 't1', canEnd: true },
    } as const
    updateState.panelOpen = true
    updateState.snapshot = {
      ...availableSnapshot(),
      phase: 'readyToInstall',
      canInstallAutomatically: true,
    }
    const prepare = (
      impacts: import('@shared/update').UpdateInstallPreparation['impacts'],
    ): string => {
      updateState.installPreparation = {
        ok: false,
        confirmationToken: null,
        snapshot: updateState.snapshot,
        impacts,
      }
      return renderToStaticMarkup(React.createElement(UpdatePanel))
    }
    const markup = prepare([impact])
    expect(markup).toContain('终端 · shop')
    expect(markup).toContain('pnpm dev')
    expect(markup).toContain('查看')
    expect(markup).toContain('结束这些命令并安装')
    expect(
      prepare([impact, { kind: 'editor', severity: 'blocked', label: 'a.md', detail: '未保存' }]),
    ).not.toContain('结束这些命令并安装')
  })
})

function findRetryAction(node: React.ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(findRetryAction).find(Boolean)
  if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(node))
    return undefined
  if (node.type === 'button' && node.props.children === '重试') return node.props.onClick
  return findRetryAction(node.props.children)
}

function availableSnapshot(): UpdateSnapshot {
  return {
    schemaVersion: 1,
    phase: 'available',
    operationId: 'update-operation',
    currentVersion: '0.1.37',
    track: 'stable',
    availableRelease: {
      tag: 'v0.1.38',
      version: '0.1.38',
      channel: 'stable',
      architecture: 'arm64',
      minimumSystemVersion: '13.0',
      publishedAt: '2026-08-16T01:06:58.000Z',
      releaseNotes: 'Update notes',
      prerelease: false,
      asset: {
        kind: 'dmg',
        name: 'cclink-studio-0.1.38-arm64.dmg',
        size: 143_314_001,
      },
    },
    progress: null,
    lastCheckedAt: '2026-08-16T01:07:30.000Z',
    ignoredVersion: null,
    error: null,
  }
}

describe('manual installation projection', () => {
  beforeEach(() => {
    updateState.panelOpen = true
    updateState.installPreparation = null
    updateState.manualInstallerBusy = false
    updateState.snapshot = {
      ...availableSnapshot(),
      installationTrust: 'unofficial',
      installedInApplications: true,
      canInstallAutomatically: false,
    }
  })
  const render = () => renderToStaticMarkup(<UpdatePanel />)
  it.each(['official', 'unofficial', 'unknown'] as const)(
    'projects %s without inferring trust from an unavailable helper',
    (trust) => {
      const snapshot = updateState.snapshot
      snapshot.installationTrust = trust
      snapshot.canInstallAutomatically = trust === 'official'
      const available = render()
      expect(available.includes('手工替换')).toBe(trust !== 'official')
      expect(available.includes('非官方签名版本')).toBe(trust === 'unofficial')
      expect(available.includes('暂时无法确认')).toBe(trust === 'unknown')
      snapshot.phase = 'downloading'
      snapshot.progress = { fraction: 0.5, totalBytes: 10, downloadedBytes: 5, bytesPerSecond: 2 }
      expect(render().includes('当前不会自动退出')).toBe(trust !== 'official')
      snapshot.phase = 'readyToInstall'
      snapshot.progress = null
      expect(render()).toContain('检查更新')
      snapshot.newerRelease = {
        ...snapshot.availableRelease!,
        version: '0.1.39',
        releaseNotes: 'new notes',
      }
      const newer = render()
      expect(newer).toContain('下载 v0.1.39')
      expect(newer).toContain(trust === 'official' ? '仍安装 v0.1.38' : '仍打开 v0.1.38 安装包')
      expect(newer.match(/class="primary"/g)).toHaveLength(1)
      expect(newer).not.toContain('Update notes')
      expect(newer).toContain('new notes')
    },
  )
  it.each([true, false])(
    'separates work, instructions and final confirmation, inside Applications=%s',
    (inside) => {
      updateState.snapshot = {
        ...updateState.snapshot,
        phase: 'readyToInstall',
        installedInApplications: inside,
        currentAppFolderLabel: inside ? null : '下载',
        manualGuide: {
          id: 'a',
          step: 'work',
          impacts: [
            {
              kind: 'editor',
              editorTabId: 'a',
              severity: 'blocked',
              label: 'a.md',
              detail: '未保存',
            },
          ],
        },
      }
      const work = render()
      expect(work).toContain('查看')
      expect(work).toContain('重新检查')
      expect(work).not.toContain('在 Studio 内完成')
      expect(work).not.toContain('退出 Studio</button>')
      for (const step of ['guide', 'confirm'] as const) {
        updateState.snapshot.manualGuide = { id: 'b', step, impacts: [] }
        const html = render()
        expect(html).toContain('CCLink Studio 开源版')
        expect(html).toContain(step === 'guide' ? '在 Studio 内完成' : '退出并去替换')
        expect(html.includes('「下载」')).toBe(!inside)
        expect(html.includes('移到废纸篓')).toBe(!inside)
        expect(html.match(/class="primary"/g)).toHaveLength(1)
        expect(html).not.toContain('Update notes')
      }
    },
  )
  it.each([
    ['corrupt', '安装包文件损坏或不完整', '重新下载'],
    ['publisher', '安装包不是 CCLink 官方发布', '重新检查更新'],
    ['differentPublisher', '安装包与当前应用的发布者不同', '重新检查更新'],
    ['rejected', '安装包未通过 Apple 安全检查', '重新检查更新'],
    ['incomplete', '安装包安全检查未完成', '重试检查'],
    ['open', '没能打开安装包', '重试打开安装包'],
  ] as const)('maps %s to one safe action', (packageFailure, title, button) => {
    const keep = packageFailure === 'incomplete' || packageFailure === 'open'
    updateState.snapshot.phase = keep ? 'readyToInstall' : 'failed'
    updateState.snapshot.error = {
      code: 'verification_failed',
      userMessage: 'failure',
      packageFailure,
      retryable: keep,
    }
    const html = render()
    expect(html).toContain(title)
    expect(html).toContain(button)
    expect(html.match(/class="primary"/g)).toHaveLength(1)
    expect(html).not.toContain('Update notes')
    if (packageFailure === 'differentPublisher') expect(html).not.toContain('不是 CCLink 官方发布')
  })
})
