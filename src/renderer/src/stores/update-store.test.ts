import type { UpdateCommandResult, UpdateInstallPreparation, UpdateSnapshot } from '@shared/update'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUpdateStore } from './update-store'

const release = {
  tag: 'v0.1.29',
  version: '0.1.29',
  channel: 'stable' as const,
  architecture: 'arm64' as const,
  minimumSystemVersion: '13.0',
  publishedAt: '2026-08-13T07:01:51.000Z',
  releaseNotes: '',
  prerelease: false,
  asset: {
    kind: 'dmg' as const,
    name: 'cclink-studio-0.1.29-arm64.dmg',
    size: 212_383_949,
  },
}

const availableSnapshot: UpdateSnapshot = {
  schemaVersion: 1,
  phase: 'available',
  operationId: 'update-operation',
  currentVersion: '0.1.28',
  track: 'stable',
  availableRelease: release,
  progress: null,
  lastCheckedAt: '2026-08-13T07:02:00.000Z',
  ignoredVersion: null,
  error: null,
}

const downloadingSnapshot: UpdateSnapshot = {
  ...availableSnapshot,
  phase: 'downloading',
  progress: {
    fraction: 0,
    downloadedBytes: 0,
    totalBytes: release.asset.size,
    bytesPerSecond: 0,
  },
}

describe('update store', () => {
  beforeEach(() => {
    useUpdateStore.setState({
      snapshot: availableSnapshot,
      panelOpen: true,
      hydrated: true,
      manualInstallerBusy: false,
      manualInstallerError: null,
      installBusy: false,
      installPreparation: null,
    })
  })

  it('closes the modal immediately while the main process download continues', async () => {
    let finishDownload!: (result: UpdateCommandResult) => void
    const startDownload = vi.fn(
      () =>
        new Promise<UpdateCommandResult>((resolve) => {
          finishDownload = resolve
        }),
    )
    vi.stubGlobal('window', { cclinkStudio: { update: { startDownload } } })

    const pending = useUpdateStore.getState().startDownloadInBackground()

    expect(startDownload).toHaveBeenCalledTimes(1)
    expect(useUpdateStore.getState().panelOpen).toBe(false)

    finishDownload({ ok: true, snapshot: downloadingSnapshot })
    await pending
    expect(useUpdateStore.getState().snapshot).toEqual(downloadingSnapshot)
  })

  const ready: UpdateSnapshot = {
    ...availableSnapshot,
    phase: 'readyToInstall',
    canInstallAutomatically: true,
  }

  describe('initial installation failure', () => {
    const failure: UpdateSnapshot = {
      ...ready,
      error: { code: 'install_failed', userMessage: '上次自动安装失败', retryable: true },
    }

    beforeEach(() => {
      useUpdateStore.setState(useUpdateStore.getInitialState(), true)
    })

    it('opens the panel when hydration returns a previous failure', async () => {
      const getSnapshot = vi.fn().mockResolvedValue(failure)
      vi.stubGlobal('window', { cclinkStudio: { update: { getSnapshot } } })

      await useUpdateStore.getState().hydrate()

      expect(useUpdateStore.getState()).toMatchObject({
        hydrated: true,
        snapshot: failure,
        panelOpen: true,
      })
      useUpdateStore.getState().closePanel()
      await useUpdateStore.getState().hydrate()
      expect(useUpdateStore.getState().panelOpen).toBe(false)
    })

    it('opens once for the first pushed snapshot after hydration fails', async () => {
      const getSnapshot = vi.fn().mockRejectedValue(new Error('no handler'))
      vi.stubGlobal('window', { cclinkStudio: { update: { getSnapshot } } })
      const store = useUpdateStore.getState()
      await expect(store.hydrate()).rejects.toThrow('no handler')
      expect(useUpdateStore.getState()).toMatchObject({ hydrated: false, panelOpen: false })

      store.setSnapshot(failure)
      expect(useUpdateStore.getState()).toMatchObject({ hydrated: true, panelOpen: true })
      store.closePanel()
      store.setSnapshot({ ...failure })
      expect(useUpdateStore.getState().panelOpen).toBe(false)
    })

    it('does not interrupt an active installation with a previous failure', () => {
      useUpdateStore.setState({ installBusy: true })
      useUpdateStore.getState().setSnapshot(failure)
      expect(useUpdateStore.getState()).toMatchObject({ hydrated: true, panelOpen: false })
    })
  })

  function setupInstall(impacts: UpdateInstallPreparation['impacts'] = []) {
    useUpdateStore.setState({ snapshot: ready, panelOpen: false })
    const ok = !impacts.some((impact) => impact.severity === 'blocked')
    const prepareInstall = vi.fn(async () => ({
      ok,
      confirmationToken: ok ? 'one-time' : null,
      impacts,
      snapshot: ready,
    }))
    const installAndRestart = vi.fn(async () => ({
      ok: true,
      snapshot: { ...ready, phase: 'installing' as const },
    }))
    const defer = vi.fn(async () => ({ ok: true, snapshot: ready }))
    vi.stubGlobal('window', {
      cclinkStudio: { update: { prepareInstall, installAndRestart, defer } },
    })
    return { prepareInstall, installAndRestart, defer }
  }

  it('uses a single click and serializes repeated clicks through inspection and install', async () => {
    const api = setupInstall()
    const start = useUpdateStore.getState().installAndRestart
    useUpdateStore.getState().openPanel()
    const first = start()
    useUpdateStore.getState().closePanel()
    expect(useUpdateStore.getState().panelOpen).toBe(false)
    await Promise.all([first, start()])
    expect(api.prepareInstall).toHaveBeenCalledOnce()
    expect(api.installAndRestart).toHaveBeenCalledOnce()
    expect(api.installAndRestart).toHaveBeenCalledWith({ confirmationToken: 'one-time' })
    expect(useUpdateStore.getState().snapshot.phase).toBe('installing')
  })

  it('keeps the panel closed across preparation and handoff, and opens for asynchronous failure', () => {
    const store = useUpdateStore.getState()
    for (const phase of [
      'checkingInstaller',
      'copyingUpdate',
      'verifyingUpdate',
      'savingWorkspace',
      'installing',
    ] as const) {
      store.setSnapshot({ ...ready, phase })
      store.openPanel()
      expect(useUpdateStore.getState().panelOpen).toBe(false)
    }
    const failure = {
      ...ready,
      error: { code: 'install_failed' as const, userMessage: '安装进程已停止', retryable: true },
    }
    store.setSnapshot(failure)
    expect(useUpdateStore.getState().panelOpen).toBe(true)
    store.closePanel()
    store.setSnapshot(failure)
    expect(useUpdateStore.getState().panelOpen).toBe(false)
  })

  it('shows request failures without leaving the status bar busy', async () => {
    const api = setupInstall()
    api.installAndRestart.mockRejectedValueOnce(new Error('IPC failed'))
    await useUpdateStore.getState().installAndRestart()
    expect(useUpdateStore.getState()).toMatchObject({
      panelOpen: true,
      installBusy: false,
      manualInstallerError: expect.stringContaining('安装请求失败'),
    })
  })

  it('shows blockers and rechecks them on an explicit retry', async () => {
    const blocker = {
      kind: 'editor',
      severity: 'blocked',
      label: 'note.md',
      detail: '未保存',
    } as const
    const api = setupInstall([blocker])
    await useUpdateStore.getState().installAndRestart()
    expect(useUpdateStore.getState().installPreparation?.impacts).toEqual([blocker])
    expect(useUpdateStore.getState().panelOpen).toBe(true)
    expect(api.installAndRestart).not.toHaveBeenCalled()
    api.prepareInstall.mockResolvedValueOnce({
      ok: true,
      confirmationToken: 'retry-token',
      impacts: [],
      snapshot: ready,
    })
    await useUpdateStore.getState().installAndRestart()
    expect(api.installAndRestart).toHaveBeenCalledWith({ confirmationToken: 'retry-token' })
  })

  it('displays nonblocking impacts for confirmation and clears the token on cancellation', async () => {
    const api = setupInstall([
      { kind: 'long_task', severity: 'attention', label: '任务', detail: '请确认' },
    ])
    const start = useUpdateStore.getState().installAndRestart
    await start()
    expect(api.installAndRestart).not.toHaveBeenCalled()
    useUpdateStore.getState().closePanel()
    expect(api.defer).toHaveBeenCalledOnce()
    expect(useUpdateStore.getState().installPreparation).toBeNull()
    await start()
    expect(api.installAndRestart).not.toHaveBeenCalled()
    await start()
    expect(api.prepareInstall).toHaveBeenCalledTimes(2)
    expect(api.installAndRestart).toHaveBeenCalledWith({ confirmationToken: 'one-time' })
  })

  const busyTerminal = {
    kind: 'terminal',
    severity: 'blocked',
    label: '终端 · shop',
    detail: '正在运行：pnpm dev',
    terminal: { sessionId: 't1', canEnd: true },
  } as const

  it('ends only the listed terminals and then installs without another click', async () => {
    const api = setupInstall([busyTerminal])
    const terminatePty = vi.fn(async () => ({ success: true }))
    Object.assign(window.cclinkStudio, { terminal: { terminatePty } })
    await useUpdateStore.getState().installAndRestart()
    api.prepareInstall.mockResolvedValueOnce({
      ok: true,
      confirmationToken: 'after-end',
      impacts: [],
      snapshot: ready,
    })
    await useUpdateStore.getState().endTerminalsAndInstall()
    expect(terminatePty.mock.calls).toEqual([['t1']])
    expect(api.installAndRestart).toHaveBeenCalledWith({ confirmationToken: 'after-end' })
  })

  it('does not install when a terminal could not be ended or new work appeared', async () => {
    const api = setupInstall([busyTerminal])
    const terminatePty = vi.fn(async () => ({ success: false }))
    Object.assign(window.cclinkStudio, { terminal: { terminatePty } })
    await useUpdateStore.getState().installAndRestart()
    await useUpdateStore.getState().endTerminalsAndInstall()
    expect(useUpdateStore.getState().manualInstallerError).toContain('没能结束')
    terminatePty.mockResolvedValue({ success: true })
    await useUpdateStore.getState().endTerminalsAndInstall()
    expect(useUpdateStore.getState().installPreparation?.ok).toBe(false)
    expect(api.installAndRestart).not.toHaveBeenCalled()
    expect(useUpdateStore.getState().installBusy).toBe(false)
  })
})
