import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  UpdateProvider,
  UpdateProviderCheckInput,
  UpdateProviderCheckResult,
} from './update-provider'
import { UpdateService, type UpdateServiceOptions } from './update-service'
import {
  MacDmgVerifier,
  UpdateAssetVerificationError,
  type VerifiedDmgInspector,
} from './mac-dmg-verifier'
import { UpdateInstallFlushError, UpdateQuitCancelled } from './update-installer'

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  )
})

function availableRelease(
  data: Buffer,
  sha256 = createHash('sha256').update(data).digest('hex'),
  prerelease = false,
) {
  const makeAsset = (kind: 'dmg', name: string, size: number) => ({
    kind,
    name,
    size,
    sha256,
    downloadUrl: new URL(
      `https://github.com/AwsomeName/cclink-studio/releases/download/v1.2.3/${name}`,
    ),
  })
  return {
    status: 'available' as const,
    release: {
      manifest: {
        schemaVersion: 3 as const,
        channel: 'stable' as const,
        tag: 'v1.2.3',
        version: '1.2.3',
        sourceSha: 'b'.repeat(40),
        minimumSystemVersion: '13.0',
        assets: {
          arm64: {
            dmg: { name: 'studio-arm64.dmg', size: data.length, sha256 },
          },
        },
      },
      architecture: 'arm64' as const,
      publishedAt: '2026-07-28T08:00:00.000Z',
      releaseNotes: 'Update notes',
      prerelease,
      assets: {
        dmg: makeAsset('dmg', 'studio-arm64.dmg', data.length),
      },
    },
  }
}

function availableReleaseAtVersion(data: Buffer, version: string) {
  const result = availableRelease(data)
  result.release.manifest.tag = `v${version}`
  result.release.manifest.version = version
  result.release.assets.dmg.downloadUrl = new URL(
    `https://github.com/AwsomeName/cclink-studio/releases/download/v${version}/studio-arm64.dmg`,
  )
  return result
}

class FixtureProvider implements UpdateProvider {
  readonly id = 'fixture'
  lastInput: UpdateProviderCheckInput | null = null

  constructor(private readonly result: UpdateProviderCheckResult) {}

  async check(input: UpdateProviderCheckInput): Promise<UpdateProviderCheckResult> {
    this.lastInput = input
    return this.result
  }
}

async function createService(
  result: UpdateProviderCheckResult,
  fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>,
  manualInstaller: {
    installationTrust?: UpdateServiceOptions['installationTrust']
    dmgInspector?: VerifiedDmgInspector
    openPath?: (path: string) => Promise<string>
    installer?: UpdateServiceOptions['installer']
    installLifecycle?: UpdateServiceOptions['installLifecycle']
    confirmOpenWithUnsavedWork?: UpdateServiceOptions['confirmOpenWithUnsavedWork']
  } = {},
): Promise<{ service: UpdateService; cacheRoot: string }> {
  const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-update-service-'))
  temporaryDirectories.push(cacheRoot)
  const service = new UpdateService({
    currentVersion: '1.0.0',
    architecture: 'arm64',
    systemVersion: '15.0',
    cacheRoot,
    provider: new FixtureProvider(result),
    fetch: fetchImpl,
    automaticChecks: false,
    ...manualInstaller,
  })
  await service.start()
  return { service, cacheRoot }
}

describe('updater startup lifetime', () => {
  async function setup(mode: 'automatic' | 'manual' | 'disabled' = 'automatic') {
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'update-start-'))
    temporaryDirectories.push(cacheRoot)
    const provider = new FixtureProvider(availableRelease(Buffer.from('test')))
    const service = new UpdateService({
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider: mode === 'disabled' ? { id: 'noop', check: vi.fn() } : provider,
      automaticChecks: mode !== 'manual',
    })
    return { service, cacheRoot, cache: service['updateCache'] }
  }
  it.each(['manual', 'disabled', 'automatic'] as const)(
    'keeps partial downloads across repeated %s start',
    async (mode) => {
      const { service, cache, cacheRoot } = await setup(mode)
      const init = vi.spyOn(cache, 'start')
      try {
        const first = service.start()
        expect(service.start()).toBe(first)
        await first
        const dir = join(cacheRoot, 'release')
        await fs.mkdir(dir)
        const file = join(dir, 'asset.dmg.part')
        await fs.writeFile(file, 'in progress')
        await service.start()
        expect(await fs.readFile(file, 'utf8')).toBe('in progress')
        expect(init).toHaveBeenCalledOnce()
      } finally {
        await service.stop()
      }
    },
  )
  it.each(['start', 'restore'] as const)(
    'drains stale %s before opening a new partial download',
    async (stage) => {
      const data = Buffer.from('new generation download')
      let finish: () => void = () => {}
      const { service, cacheRoot } = await createService(availableRelease(data), async () => {
        const response = new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(data.subarray(0, 8))
              finish = () => {
                finish = () => {}
                controller.enqueue(data.subarray(8))
                controller.close()
              }
            },
          }),
          { headers: { 'content-length': String(data.length) } },
        )
        Object.defineProperty(response, 'url', {
          value:
            'https://release-assets.githubusercontent.com/github-production-release-asset/file',
        })
        return response
      })
      await service.stop()
      const cache = service['updateCache']
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered!: () => void
      const pending = new Promise<void>((resolve) => {
        entered = resolve
      })
      const block = async () => {
        entered()
        await gate
      }
      if (stage === 'start') {
        const start = cache.start.bind(cache)
        vi.spyOn(cache, 'start').mockImplementationOnce(async () => {
          await block()
          await start()
        })
      } else {
        const restore = cache.restore.bind(cache)
        vi.spyOn(cache, 'restore').mockImplementationOnce(async () => {
          await block()
          return restore()
        })
      }
      const target = vi.spyOn(cache, 'createDownloadTarget')
      const old = service.start()
      await pending
      await service.stop()
      try {
        await service.start()
        await service.check()
        const download = service.startDownload()
        await new Promise((resolve) => setImmediate(resolve))
        const early = target.mock.calls.length
        const partial = () => waitFor(() => service.getSnapshot().progress?.downloadedBytes === 8)
        // If the transfer raced ahead, resume cleanup with a real .part already open.
        if (early) await partial()
        release()
        await old
        await partial()
        const part = target.mock.results[0]!.value.partialPath
        expect(await fs.readFile(part)).toEqual(data.subarray(0, 8))
        finish()
        expect((await download).snapshot.phase).toBe('readyToInstall')
        expect(early).toBe(0)
        expect(target).toHaveBeenCalledOnce()
        expect(
          await fs.readFile(join(await onlyReleaseDirectory(cacheRoot), 'studio-arm64.dmg')),
        ).toEqual(data)
      } finally {
        finish()
        release()
        await old
        await service.stop()
      }
    },
  )
  it('bounds a stalled maintenance wait and retries only once the old cache is safe', async () => {
    const data = Buffer.from('retry after cache cleanup')
    const fetch = vi.fn(async () => downloadResponse(data))
    const { service, cacheRoot } = await createService(availableRelease(data), fetch)
    await service.stop()
    const cache = service['updateCache']
    let release!: () => void
    vi.spyOn(cache, 'start').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const target = vi.spyOn(cache, 'createDownloadTarget')
    const old = service.start()
    await service.stop()
    try {
      await service.start()
      await service.check()
      const path = join(cacheRoot, 'protected.dmg.part')
      await fs.writeFile(path, 'untouched')
      vi.useFakeTimers()
      for (let i = 0; i < 2; i++) {
        const download = service.startDownload()
        await vi.advanceTimersByTimeAsync(31000)
        expect(service.getSnapshot().phase).toBe('failed')
        expect(await download).toMatchObject({
          ok: false,
          snapshot: { error: { retryable: true } },
        })
        expect(vi.getTimerCount()).toBe(0)
      }
      expect(target).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      expect(await fs.readFile(path, 'utf8')).toBe('untouched')
      vi.useRealTimers()
      release()
      await old
      expect((await service.startDownload()).snapshot.phase).toBe('readyToInstall')
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      release()
      await old
      await service.stop()
    }
  })
  it('cancels a queued transfer without waiting for old cache cleanup or opening a target', async () => {
    const { service, cache } = await setup('manual')
    let release!: () => void
    vi.spyOn(cache, 'start').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const target = vi.spyOn(cache, 'createDownloadTarget')
    const old = service.start()
    await service.stop()
    try {
      await service.start()
      await service.check()
      const download = service.startDownload()
      expect((await service.cancelDownload()).snapshot.phase).toBe('available')
      await download
      expect(target).not.toHaveBeenCalled()
    } finally {
      release()
      await old
      await service.stop()
    }
  })
  it.each(['start', 'restore'] as const)(
    'ignores stale %s and retains the new promise and timer pair',
    async (stage) => {
      const { service, cache } = await setup()
      vi.useFakeTimers()
      const releases: Array<() => void> = []
      const block = () => new Promise<void>((resolve) => releases.push(resolve))
      vi.spyOn(cache, 'start').mockImplementation(async () => {
        if (stage === 'start') await block()
      })
      vi.spyOn(cache, 'restore').mockImplementation(async () => {
        if (stage === 'restore') await block()
        return null
      })
      try {
        const first = service.start()
        await Promise.resolve()
        await service.stop()
        const second = service.start()
        await Promise.resolve()
        expect(releases).toHaveLength(2)
        releases[0]()
        await first
        expect(vi.getTimerCount()).toBe(0)
        expect(service.start()).toBe(second)
        releases[1]()
        await second
        await service.start()
        expect(vi.getTimerCount()).toBe(2)
        await service.stop()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        await service.stop()
        vi.useRealTimers()
      }
    },
  )
})
describe('transactional automatic installation', () => {
  it('preserves the DMG and receipts until the new workbench and helper both acknowledge startup', async () => {
    const data = Buffer.from('boot recovery fixture')
    const result = availableRelease(data)
    const { service, cacheRoot } = await createService(result, async () => downloadResponse(data))
    await service.check()
    await service.startDownload()
    await service.stop()
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    const receiptRoot = join(cacheRoot, 'installations', 'fixture')
    await fs.mkdir(receiptRoot, { recursive: true, mode: 0o700 })
    await fs.writeFile(join(receiptRoot, 'transaction.json'), 'fixture', { mode: 0o600 })
    const cleanupBackups = vi.fn(async () => {})
    const acknowledgeStartup = vi.fn(async () => true)
    const next = new UpdateService({
      currentVersion: '1.2.3',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider: new FixtureProvider(result),
      automaticChecks: false,
      pendingInstallStartup: true,
      installer: { stage: vi.fn(), acknowledgeStartup, cleanupBackups },
      installLifecycle: { inspect: async () => [], flush: async () => {}, quit: vi.fn() },
    })
    await next.start()
    expect((await fs.stat(releaseDirectory)).isDirectory()).toBe(true)
    expect((await next.check()).ok).toBe(false)
    expect(await next.acknowledgeStartup([])).toBe(false)
    expect(cleanupBackups).not.toHaveBeenCalled()
    expect(await next.acknowledgeStartup(['--cclink-update=fixture'])).toBe(true)
    expect(await next.acknowledgeStartup(['--cclink-update=fixture'])).toBe(false)
    expect(acknowledgeStartup).toHaveBeenCalledOnce()
    expect(cleanupBackups).toHaveBeenCalledOnce()
    expect(acknowledgeStartup.mock.invocationCallOrder[0]).toBeLessThan(
      cleanupBackups.mock.invocationCallOrder[0],
    )
    await expect(fs.stat(releaseDirectory)).rejects.toThrow()
    expect(await fs.readFile(join(receiptRoot, 'transaction.json'), 'utf8')).toBe('fixture')
    await next.stop()
  })

  it('cancels background verification before waiting for shutdown', async () => {
    const cleanupBackups = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        ),
    )
    const { service } = await createService(availableRelease(Buffer.from('data')), vi.fn(), {
      installer: { stage: vi.fn(), cleanupBackups },
    })
    const [signal] = cleanupBackups.mock.calls[0]
    expect(signal.aborted).toBe(false)
    await service.stop()
    expect(signal.aborted).toBe(true)
  })

  it('retries backup rotation on ordinary startup without blocking the workbench on failure', async () => {
    const cleanupBackups = vi.fn().mockRejectedValue(new Error('read-only volume'))
    const { service } = await createService(availableRelease(Buffer.from('data')), vi.fn(), {
      installer: { stage: vi.fn(), cleanupBackups },
    })
    expect(service.getSnapshot().phase).toBe('idle')
    await service.stop()
    expect(cleanupBackups).toHaveBeenCalledOnce()
  })

  async function fixture() {
    const data = Buffer.from('signed dmg fixture')
    const staged = {
      arm: vi.fn(async () => {}),
      commit: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
    }
    const installer = {
      stage: vi.fn(async (input: import('./mac-dmg-verifier').MacDmgVerificationInput) => {
        input.onStage?.('copyingUpdate')
        input.onStage?.('verifyingUpdate')
        return staged
      }),
    }
    const lifecycle = {
      inspect: vi.fn(async (): Promise<import('../../shared/update').UpdateInstallImpact[]> => []),
      flush: vi.fn(async () => {}),
      quit: vi.fn(),
      acquire: vi.fn(() => vi.fn()),
    }
    const { service, cacheRoot } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      { installationTrust: 'official', installer, installLifecycle: lifecycle },
    )
    await service.check()
    await service.startDownload()
    return { service, staged, installer, lifecycle, cacheRoot }
  }

  it('keeps staging and helper verification interactive, then guards the final save and restart', async () => {
    const { service, staged, installer, lifecycle } = await fixture()
    const phases: string[] = []
    service.subscribe(({ phase }) => phases.push(phase))
    const prepared = await service.prepareInstall()
    expect(prepared.ok).toBe(true)
    expect(installer.stage).not.toHaveBeenCalled()
    expect(lifecycle.flush).not.toHaveBeenCalled()
    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })
    expect(result.ok).toBe(true)
    expect(result.snapshot.phase).toBe('installing')
    expect(installer.stage).toHaveBeenCalledOnce()
    expect(lifecycle.flush).toHaveBeenCalledTimes(2)
    expect(staged.arm).toHaveBeenCalledOnce()
    expect(staged.commit).toHaveBeenCalledOnce()
    expect(lifecycle.quit).toHaveBeenCalledOnce()
    expect(lifecycle.flush.mock.invocationCallOrder[0]).toBeLessThan(
      installer.stage.mock.invocationCallOrder[0],
    )
    expect(installer.stage.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycle.flush.mock.invocationCallOrder[1],
    )
    expect(phases).toEqual([
      'checkingInstaller',
      'copyingUpdate',
      'verifyingUpdate',
      'savingWorkspace',
      'installing',
    ])
    expect(staged.arm.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycle.acquire.mock.invocationCallOrder[0],
    )
    expect(lifecycle.acquire.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycle.flush.mock.invocationCallOrder[1],
    )
    expect(lifecycle.flush.mock.invocationCallOrder[1]).toBeLessThan(
      staged.commit.mock.invocationCallOrder[0],
    )
    expect(staged.commit.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycle.quit.mock.invocationCallOrder[0],
    )
    expect(
      (await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })).ok,
    ).toBe(false)
    expect((await service.setTrack('beta')).ok).toBe(false)
    await service.stop()
  })

  it('cancels the staged update before commit when the quit guard declines', async () => {
    const { service, lifecycle, staged } = await fixture()
    const prepared = await service.prepareInstall()
    lifecycle.acquire.mockImplementationOnce(() => {
      throw new UpdateQuitCancelled()
    })
    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })
    expect(result.snapshot.phase).toBe('readyToInstall')
    expect(result.snapshot.error?.code).toBe('install_blocked')
    expect(result.snapshot.error?.userMessage).toContain('已取消退出')
    expect(staged.cancel).toHaveBeenCalledOnce()
    expect(staged.commit).not.toHaveBeenCalled()
    expect(lifecycle.quit).not.toHaveBeenCalled()
    await service.stop()
  })

  it('cancels when editing starts while the helper verifies the staged application', async () => {
    const { service, lifecycle, staged } = await fixture()
    const prepared = await service.prepareInstall()
    staged.arm.mockImplementationOnce(async () => {
      expect(service.getSnapshot().phase).toBe('verifyingUpdate')
      expect(lifecycle.acquire).not.toHaveBeenCalled()
      lifecycle.inspect.mockResolvedValue([
        { kind: 'editor', severity: 'blocked', label: 'notes.md', detail: '未保存' },
      ])
    })
    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })
    expect(result.snapshot.error?.userMessage).toContain('notes.md')
    expect(staged.cancel).toHaveBeenCalledOnce()
    expect(staged.commit).not.toHaveBeenCalled()
    expect(lifecycle.quit).not.toHaveBeenCalled()
    await service.stop()
  })

  it('waits for staged cleanup on stop and never commits a user quit', async () => {
    const { service, lifecycle, staged, installer } = await fixture()
    const prepared = await service.prepareInstall()
    let finish!: () => void
    installer.stage.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return staged
    })
    const install = service.installAndRestart({ confirmationToken: prepared.confirmationToken! })
    await waitFor(() => !!finish)
    const stop = service.stop()
    finish()
    await stop
    expect(staged.cancel).toHaveBeenCalledOnce()
    expect((await install).ok).toBe(false)
    expect(staged.arm).not.toHaveBeenCalled()
    expect(lifecycle.quit).not.toHaveBeenCalled()
  })

  it('blocks dirty documents without saving or starting the helper', async () => {
    const { service, installer, lifecycle } = await fixture()
    lifecycle.inspect.mockResolvedValue([
      { kind: 'editor', severity: 'blocked', label: 'note.md', detail: '未保存' },
    ])
    const prepared = await service.prepareInstall()
    expect(prepared.ok).toBe(false)
    expect(prepared.confirmationToken).toBeNull()
    expect(prepared.impacts[0].kind).toBe('editor')
    expect(installer.stage).not.toHaveBeenCalled()
    expect(lifecycle.flush).not.toHaveBeenCalled()
    await service.stop()
  })

  it('invalidates a changed cached DMG before installing and offers a fresh check instead of a stale retry', async () => {
    const { service, installer, lifecycle, cacheRoot } = await fixture()
    const prepared = await service.prepareInstall()
    const directory = await onlyReleaseDirectory(cacheRoot)
    await fs.writeFile(join(directory, 'studio-arm64.dmg'), 'changed after download')
    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })
    expect(result.ok).toBe(false)
    expect(result.snapshot.phase).toBe('failed')
    expect(result.snapshot.error?.code).toBe('download_corrupt')
    expect(result.snapshot.availableRelease).toBeNull()
    expect(installer.stage).not.toHaveBeenCalled()
    expect(lifecycle.quit).not.toHaveBeenCalled()
    expect((await service.check()).ok).toBe(true)
    await service.stop()
  })

  it('rejects a changed work scene after staging and preserves the downloaded installer', async () => {
    const { service, staged, lifecycle } = await fixture()
    const prepared = await service.prepareInstall()
    lifecycle.inspect
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ kind: 'agent', severity: 'blocked', label: 'Agent', detail: '运行中' }])
    expect(
      (await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })).ok,
    ).toBe(false)
    expect(service.getSnapshot().phase).toBe('readyToInstall')
    expect(service.getSnapshot().error?.code).toBe('install_blocked')
    expect(staged.cancel).toHaveBeenCalledOnce()
    expect(staged.commit).not.toHaveBeenCalled()
    expect(lifecycle.quit).not.toHaveBeenCalled()
    await service.stop()
  })

  it.each(['record-read', 'asset-stat', 'candidate-check'])(
    'keeps the download and performs a full retry after incomplete %s verification',
    async (step) => {
      const { service, installer, lifecycle, cacheRoot } = await fixture()
      const directory = await onlyReleaseDirectory(cacheRoot)
      const prepared = await service.prepareInstall()
      const failure = Object.assign(new Error('temporary I/O failure'), { code: 'EIO' })
      if (step === 'record-read') vi.spyOn(fs, 'readFile').mockRejectedValueOnce(failure)
      else if (step === 'asset-stat') vi.spyOn(fs, 'lstat').mockRejectedValueOnce(failure)
      else
        installer.stage.mockRejectedValueOnce(
          new UpdateAssetVerificationError('verification_failed', '暂存候选校验未完成'),
        )
      const result = await service.installAndRestart({
        confirmationToken: prepared.confirmationToken!,
      })
      expect(result).toMatchObject({
        ok: false,
        snapshot: {
          phase: 'readyToInstall',
          availableRelease: { version: '1.2.3' },
          error: { code: 'verification_failed', retryable: true },
        },
      })
      expect(lifecycle.quit).not.toHaveBeenCalled()
      if (step !== 'candidate-check') expect(installer.stage).not.toHaveBeenCalled()
      await expect(fs.stat(join(directory, 'studio-arm64.dmg'))).resolves.toBeDefined()
      const retry = await service.prepareInstall()
      expect(
        (await service.installAndRestart({ confirmationToken: retry.confirmationToken! })).ok,
      ).toBe(true)
      expect(lifecycle.quit).toHaveBeenCalledOnce()
      await service.stop()
    },
  )

  it('invalidates same-size checksum corruption instead of treating it as incomplete I/O', async () => {
    const { service, lifecycle, cacheRoot } = await fixture()
    const directory = await onlyReleaseDirectory(cacheRoot)
    const file = join(directory, 'studio-arm64.dmg')
    const original = await fs.readFile(file)
    await fs.writeFile(file, Buffer.alloc(original.length, 0xff))
    const prepared = await service.prepareInstall()
    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })
    expect(result.snapshot).toMatchObject({ phase: 'failed', error: { code: 'download_corrupt' } })
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    expect(lifecycle.quit).not.toHaveBeenCalled()
    await service.stop()
  })

  it.each(['preflight-flush', 'final-flush', 'arm'] as const)(
    'does not exit on %s failure and allows a fresh retry',
    async (step) => {
      const { service, staged, installer, lifecycle } = await fixture()
      const prepared = await service.prepareInstall()
      if (step === 'preflight-flush') {
        lifecycle.flush.mockRejectedValueOnce(new UpdateInstallFlushError('workspace_flush_failed'))
      } else if (step === 'final-flush') {
        lifecycle.flush
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new UpdateInstallFlushError('workspace_flush_failed'))
      } else staged.arm.mockRejectedValueOnce(new Error('helper failure'))
      expect(
        (await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })).ok,
      ).toBe(false)
      expect(service.getSnapshot().phase).toBe('readyToInstall')
      if (step !== 'arm') {
        expect(service.getSnapshot().error).toMatchObject({
          code: 'install_blocked',
          userMessage: expect.stringContaining('工作现场保存失败'),
        })
        expect(service.getSnapshot().error?.userMessage).toContain('重试保存')
        expect(service.getSnapshot().error?.userMessage).not.toContain('打开安装包')
      }
      if (step === 'final-flush')
        expect(lifecycle.acquire.mock.results[0].value).toHaveBeenCalledOnce()
      if (step === 'preflight-flush') {
        expect(installer.stage).not.toHaveBeenCalled()
        expect(staged.cancel).not.toHaveBeenCalled()
      } else {
        expect(staged.cancel).toHaveBeenCalledOnce()
      }
      expect(lifecycle.quit).not.toHaveBeenCalled()
      expect((await service.prepareInstall()).ok).toBe(true)
      await service.stop()
    },
  )

  it('shows the bounded conversation persistence reason without guessing about permissions', async () => {
    const { service, installer, lifecycle } = await fixture()
    const prepared = await service.prepareInstall()
    lifecycle.flush.mockRejectedValueOnce(
      new UpdateInstallFlushError('agent_conversations_too_large'),
    )

    const result = await service.installAndRestart({
      confirmationToken: prepared.confirmationToken!,
    })

    expect(result.ok).toBe(false)
    expect(installer.stage).not.toHaveBeenCalled()
    expect(result.snapshot.error).toMatchObject({
      code: 'install_blocked',
      userMessage: expect.stringContaining('Agent 会话历史无法保存'),
    })
    expect(result.snapshot.error?.userMessage).toContain('重试保存')
    expect(result.snapshot.error?.userMessage).not.toContain('打开安装包')
    expect(result.snapshot.error?.userMessage).not.toContain('替换权限')
    await service.stop()
  })

  it('rejects expired or unissued tokens', async () => {
    const { service, installer } = await fixture()
    expect((await service.installAndRestart({ confirmationToken: 'forged' })).ok).toBe(false)
    const prepared = await service.prepareInstall()
    const now = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
    try {
      expect(
        (await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })).ok,
      ).toBe(false)
    } finally {
      time.mockRestore()
    }
    expect(installer.stage).not.toHaveBeenCalled()
    await service.stop()
  })

  it('revokes confirmation on later/cancel without deleting the download or flushing user work', async () => {
    const { service, installer, lifecycle } = await fixture()
    const prepared = await service.prepareInstall()
    expect(service.defer().ok).toBe(true)
    expect(
      (await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })).ok,
    ).toBe(false)
    expect(service.getSnapshot().phase).toBe('readyToInstall')
    expect(installer.stage).not.toHaveBeenCalled()
    expect(lifecycle.flush).not.toHaveBeenCalled()
    expect((await service.prepareInstall()).ok).toBe(true)
    await service.stop()
  })

  it('keeps the existing manual path when no native installer is configured', async () => {
    const data = Buffer.from('manual dmg')
    const { service } = await createService(availableRelease(data), async () =>
      downloadResponse(data),
    )
    await service.check()
    await service.startDownload()
    expect(service.getSnapshot().canInstallAutomatically).toBe(false)
    expect((await service.prepareInstall()).ok).toBe(false)
    expect(service.getSnapshot().phase).toBe('readyToInstall')
    await service.stop()
  })
})

function serviceForCache(
  result: UpdateProviderCheckResult,
  cacheRoot: string,
  currentVersion = '1.0.0',
): UpdateService {
  return new UpdateService({
    currentVersion,
    architecture: 'arm64',
    systemVersion: '15.0',
    cacheRoot,
    provider: new FixtureProvider(result),
    fetch: async () => {
      throw new Error('Restoring a verified update must not access the network')
    },
    automaticChecks: false,
  })
}

async function onlyReleaseDirectory(cacheRoot: string): Promise<string> {
  const entries = await fs.readdir(cacheRoot, { withFileTypes: true })
  const directories = entries.filter((entry) => entry.isDirectory())
  expect(directories).toHaveLength(1)
  return join(cacheRoot, directories[0].name)
}

function downloadResponse(data: Buffer): Response {
  const response = new Response(Uint8Array.from(data), {
    status: 200,
    headers: { 'content-length': String(data.length) },
  })
  Object.defineProperty(response, 'url', {
    value: 'https://release-assets.githubusercontent.com/github-production-release-asset/file',
  })
  return response
}

describe('UpdateService', () => {
  it('checks, downloads to private cache, verifies SHA-256 and reaches readyToInstall', async () => {
    const data = Buffer.from('trusted update')
    const { service, cacheRoot } = await createService(availableRelease(data), async () =>
      downloadResponse(data),
    )

    expect((await service.check()).snapshot.phase).toBe('available')
    const downloaded = await service.startDownload()

    expect(downloaded.ok).toBe(true)
    expect(downloaded.snapshot.phase).toBe('readyToInstall')
    expect(JSON.stringify(downloaded.snapshot)).not.toContain(cacheRoot)
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    await expect(fs.readFile(join(releaseDirectory, 'studio-arm64.dmg'))).resolves.toEqual(data)
    await service.stop()
  })

  it('rechecks an available candidate without hiding it and replaces it with the newer release', async () => {
    const oldData = Buffer.from('old trusted update')
    const newData = Buffer.from('new trusted update')
    const provider: UpdateProvider = {
      id: 'fixture',
      check: vi
        .fn()
        .mockResolvedValueOnce(availableReleaseAtVersion(oldData, '1.2.3'))
        .mockResolvedValueOnce(availableReleaseAtVersion(newData, '1.2.4')),
    }
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-update-refresh-'))
    temporaryDirectories.push(cacheRoot)
    const service = new UpdateService({
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider,
      fetch: async () => downloadResponse(newData),
      automaticChecks: false,
    })
    await service.start()

    expect((await service.check()).snapshot.availableRelease?.version).toBe('1.2.3')
    const refreshing = service.check()
    expect(service.getSnapshot()).toMatchObject({
      phase: 'checking',
      availableRelease: { version: '1.2.3' },
      error: null,
    })

    const refreshed = await refreshing
    expect(refreshed).toMatchObject({
      ok: true,
      snapshot: {
        phase: 'available',
        availableRelease: { version: '1.2.4' },
        error: null,
      },
    })
    expect((await service.startDownload()).snapshot.phase).toBe('readyToInstall')
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    await expect(fs.readFile(join(releaseDirectory, 'studio-arm64.dmg'))).resolves.toEqual(newData)
    await service.stop()
  })

  it('keeps the available candidate and download path when a refresh fails', async () => {
    const data = Buffer.from('still trusted update')
    const provider: UpdateProvider = {
      id: 'fixture',
      check: vi
        .fn()
        .mockResolvedValueOnce(availableReleaseAtVersion(data, '1.2.3'))
        .mockRejectedValueOnce(new Error('offline')),
    }
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-update-refresh-failure-'))
    temporaryDirectories.push(cacheRoot)
    const service = new UpdateService({
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider,
      fetch: async () => downloadResponse(data),
      automaticChecks: false,
    })
    await service.start()

    const first = await service.check()
    const failed = await service.check()

    expect(failed).toMatchObject({
      ok: false,
      snapshot: {
        phase: 'available',
        availableRelease: { version: '1.2.3' },
        lastCheckedAt: first.snapshot.lastCheckedAt,
        error: {
          code: 'provider_unavailable',
          userMessage: '检查更新失败',
          retryable: true,
        },
      },
    })
    expect((await service.startDownload()).snapshot.phase).toBe('readyToInstall')
    await service.stop()
  })

  it('uses the selected track and clears active release state when the track changes', async () => {
    const data = Buffer.from('trusted beta update')
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-update-track-'))
    temporaryDirectories.push(cacheRoot)
    const provider = new FixtureProvider(availableRelease(data))
    const service = new UpdateService({
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider,
      initialTrack: 'beta',
      automaticChecks: false,
    })
    await service.start()

    expect((await service.check()).snapshot.track).toBe('beta')
    expect(provider.lastInput?.track).toBe('beta')
    const switched = await service.setTrack('stable')

    expect(switched.snapshot).toMatchObject({
      phase: 'idle',
      track: 'stable',
      availableRelease: null,
      lastCheckedAt: null,
    })
    await service.stop()
  })

  it('re-verifies a completed download and restores readyToInstall after restart', async () => {
    const data = Buffer.from('trusted update')
    const release = availableRelease(data)
    const { service, cacheRoot } = await createService(release, async () => downloadResponse(data))
    await service.check()
    await service.startDownload()
    await service.stop()

    const restoredService = serviceForCache(release, cacheRoot)
    await restoredService.start()

    expect(restoredService.getSnapshot()).toMatchObject({
      phase: 'readyToInstall',
      currentVersion: '1.0.0',
      availableRelease: {
        version: '1.2.3',
        architecture: 'arm64',
        asset: { name: 'studio-arm64.dmg', size: data.length },
      },
      error: null,
    })
    await restoredService.stop()
  })

  it('does not restore a prerelease cache after restarting on the stable track', async () => {
    const data = Buffer.from('trusted prerelease update')
    const release = availableRelease(data, createHash('sha256').update(data).digest('hex'), true)
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-update-beta-cache-'))
    temporaryDirectories.push(cacheRoot)
    const betaService = new UpdateService({
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      cacheRoot,
      provider: new FixtureProvider(release),
      fetch: async () => downloadResponse(data),
      initialTrack: 'beta',
      automaticChecks: false,
    })
    await betaService.start()
    await betaService.check()
    await betaService.startDownload()
    await betaService.stop()

    const stableService = serviceForCache(release, cacheRoot)
    await stableService.start()

    expect(stableService.getSnapshot()).toMatchObject({ phase: 'idle', track: 'stable' })
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    await stableService.stop()
  })

  it('rejects and deletes a verified cache whose DMG was changed after download', async () => {
    const data = Buffer.from('trusted update')
    const release = availableRelease(data)
    const { service, cacheRoot } = await createService(release, async () => downloadResponse(data))
    await service.check()
    await service.startDownload()
    await service.stop()
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    await fs.writeFile(join(releaseDirectory, 'studio-arm64.dmg'), 'tampered update')

    const restoredService = serviceForCache(release, cacheRoot)
    await restoredService.start()

    expect(restoredService.getSnapshot().phase).toBe('idle')
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    await restoredService.stop()
  })

  it('deletes a verified cache after the installed version catches up', async () => {
    const data = Buffer.from('trusted update')
    const release = availableRelease(data)
    const { service, cacheRoot } = await createService(release, async () => downloadResponse(data))
    await service.check()
    await service.startDownload()
    await service.stop()

    const restoredService = serviceForCache(release, cacheRoot, '1.2.3')
    await restoredService.start()

    expect(restoredService.getSnapshot().phase).toBe('idle')
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    await restoredService.stop()
  })

  it('does not block Studio startup when the update cache path is unusable', async () => {
    const data = Buffer.from('trusted update')
    const parent = await fs.mkdtemp(join(tmpdir(), 'cclink-update-cache-failure-'))
    temporaryDirectories.push(parent)
    const cacheRoot = join(parent, 'updates')
    await fs.writeFile(cacheRoot, 'not a directory')
    const service = serviceForCache(availableRelease(data), cacheRoot)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(service.start()).resolves.toBeUndefined()
    expect(service.getSnapshot().phase).toBe('idle')
    expect(consoleError).toHaveBeenCalledWith(
      '[UpdateService] 更新缓存初始化失败，已降级为空闲状态:',
      expect.anything(),
    )
    consoleError.mockRestore()
    await service.stop()
  })

  it('rejects a file whose SHA-256 differs from the manifest', async () => {
    const expected = Buffer.from('expected update')
    const corrupted = Buffer.from('corrupt update!')
    expect(corrupted.length).toBe(expected.length)
    const { service, cacheRoot } = await createService(availableRelease(expected), async () =>
      downloadResponse(corrupted),
    )

    await service.check()
    const result = await service.startDownload()

    expect(result.ok).toBe(false)
    expect(result.snapshot.phase).toBe('failed')
    expect(result.snapshot.error?.code).toBe('download_corrupt')
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    await expect(fs.stat(join(releaseDirectory, 'studio-arm64.dmg'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await service.stop()
  })

  it('retains a valid candidate so a failed download can retry without another check', async () => {
    const data = Buffer.from('trusted update')
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockImplementationOnce(async () => downloadResponse(data))
    const { service } = await createService(availableRelease(data), fetch)
    await service.check()
    expect(await service.startDownload()).toMatchObject({
      ok: false,
      snapshot: {
        phase: 'failed',
        availableRelease: { version: '1.2.3' },
        error: { retryable: true },
      },
    })
    expect(await service.startDownload()).toMatchObject({
      ok: true,
      snapshot: { phase: 'readyToInstall' },
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    await service.stop()
  })

  it('cancels an active stream, deletes the part file and returns to available', async () => {
    const data = Buffer.alloc(32, 7)
    const fetchImpl = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(data.subarray(0, 8))
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'))
          })
        },
      })
      const response = new Response(stream, {
        status: 200,
        headers: { 'content-length': String(data.length) },
      })
      Object.defineProperty(response, 'url', {
        value: 'https://release-assets.githubusercontent.com/github-production-release-asset/file',
      })
      return response
    }
    const { service, cacheRoot } = await createService(availableRelease(data), fetchImpl)
    await service.check()

    const active = service.startDownload()
    await waitFor(() => service.getSnapshot().progress?.downloadedBytes === 8)
    const cancelled = await service.cancelDownload()
    await active

    expect(cancelled.snapshot.phase).toBe('available')
    const files = await fs.readdir(await onlyReleaseDirectory(cacheRoot))
    expect(files.some((name) => name.endsWith('.part'))).toBe(false)
    await service.stop()
  })

  it('revalidates and opens only the internally verified DMG handle', async () => {
    const data = Buffer.from('trusted update')
    const verify = vi.fn(async () => undefined)
    const openPath = vi.fn(async () => '')
    const { service, cacheRoot } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      { dmgInspector: { verify }, openPath },
    )
    await service.check()
    await service.startDownload()

    const result = await service.openManualInstaller()

    expect(result).toMatchObject({
      ok: true,
      error: null,
      snapshot: { phase: 'readyToInstall' },
    })
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    const expectedPath = join(releaseDirectory, 'studio-arm64.dmg')
    expect(verify).toHaveBeenCalledWith({
      dmgPath: expectedPath,
      expectedVersion: '1.2.3',
    })
    expect(openPath).toHaveBeenCalledWith(expectedPath)
    await service.stop()
  })

  it('keeps the trusted cache and ready state when macOS cannot open the DMG', async () => {
    const data = Buffer.from('trusted update')
    const openPath = vi.fn().mockResolvedValueOnce('open failed').mockResolvedValueOnce('')
    const { service, cacheRoot } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      { dmgInspector: { verify: async () => undefined }, openPath },
    )
    await service.check()
    await service.startDownload()

    const failed = await service.openManualInstaller()
    const retried = await service.openManualInstaller()

    expect(failed).toMatchObject({
      ok: false,
      error: { code: 'install_failed', retryable: true },
      snapshot: { phase: 'readyToInstall' },
    })
    expect(retried.ok).toBe(true)
    await expect(fs.readdir(cacheRoot)).resolves.toHaveLength(1)
    await service.stop()
  })

  it('invalidates a DMG changed between download and the open action', async () => {
    const data = Buffer.from('trusted update')
    const verify = vi.fn(async () => undefined)
    const openPath = vi.fn(async () => '')
    const { service, cacheRoot } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      { dmgInspector: { verify }, openPath },
    )
    await service.check()
    await service.startDownload()
    const releaseDirectory = await onlyReleaseDirectory(cacheRoot)
    await fs.writeFile(join(releaseDirectory, 'studio-arm64.dmg'), 'tampered update')

    const result = await service.openManualInstaller()

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'download_corrupt', retryable: true },
      snapshot: { phase: 'failed', availableRelease: null, progress: null },
    })
    expect(verify).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    // The UI routes retry to check() only when the invalid summary is absent.
    expect((await service.check()).snapshot.phase).toBe('available')
    expect((await service.startDownload()).ok).toBe(true)
    expect((await service.openManualInstaller()).ok).toBe(true)
    expect(verify).toHaveBeenCalledOnce()
    expect(openPath).toHaveBeenCalledOnce()
    await service.stop()
  })

  it.each(['record-read', 'asset-stat', 'candidate-check'])(
    'does not open or delete a download after incomplete manual %s verification',
    async (step) => {
      const data = Buffer.from('trusted update')
      const verify = vi.fn(async () => undefined)
      const openPath = vi.fn(async () => '')
      const { service, cacheRoot } = await createService(
        availableRelease(data),
        async () => downloadResponse(data),
        { dmgInspector: { verify }, openPath },
      )
      await service.check()
      await service.startDownload()
      const directory = await onlyReleaseDirectory(cacheRoot)
      const error = Object.assign(new Error('read denied'), { code: 'EACCES' })
      if (step === 'record-read') vi.spyOn(fs, 'readFile').mockRejectedValueOnce(error)
      else if (step === 'asset-stat') vi.spyOn(fs, 'lstat').mockRejectedValueOnce(error)
      else verify.mockRejectedValueOnce(new Error('system assessment did not complete'))
      const failed = await service.openManualInstaller()
      expect(failed).toMatchObject({
        ok: false,
        error: { code: 'verification_failed', retryable: true },
        snapshot: { phase: 'readyToInstall', availableRelease: { version: '1.2.3' } },
      })
      expect(openPath).not.toHaveBeenCalled()
      if (step !== 'candidate-check') expect(verify).not.toHaveBeenCalled()
      await expect(fs.readFile(join(directory, 'studio-arm64.dmg'))).resolves.toEqual(data)
      expect((await service.openManualInstaller()).ok).toBe(true)
      expect(service.getSnapshot().error).toBeNull()
      expect(verify).toHaveBeenCalledTimes(step === 'candidate-check' ? 2 : 1)
      expect(openPath).toHaveBeenCalledOnce()
      await service.stop()
    },
  )

  it.each(['missing-asset', 'malformed-record'])(
    'invalidates confirmed %s during manual cache revalidation',
    async (kind) => {
      const data = Buffer.from('trusted update')
      const verify = vi.fn(async () => undefined)
      const openPath = vi.fn(async () => '')
      const { service, cacheRoot } = await createService(
        availableRelease(data),
        async () => downloadResponse(data),
        { dmgInspector: { verify }, openPath },
      )
      await service.check()
      await service.startDownload()
      const directory = await onlyReleaseDirectory(cacheRoot)
      if (kind === 'missing-asset') await fs.unlink(join(directory, 'studio-arm64.dmg'))
      else await fs.writeFile(join(directory, 'verified.json'), '{broken JSON')
      expect(await service.openManualInstaller()).toMatchObject({
        ok: false,
        error: { code: 'download_corrupt' },
        snapshot: { phase: 'failed' },
      })
      await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
      expect(verify).not.toHaveBeenCalled()
      expect(openPath).not.toHaveBeenCalled()
      await service.stop()
    },
  )

  it('keeps an unreadable cache on startup so a later restart can revalidate it', async () => {
    const data = Buffer.from('trusted update')
    const release = availableRelease(data)
    const { service, cacheRoot } = await createService(release, async () => downloadResponse(data))
    await service.check()
    await service.startDownload()
    await service.stop()
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(
      Object.assign(new Error('busy'), { code: 'EBUSY' }),
    )
    const incomplete = serviceForCache(release, cacheRoot)
    await incomplete.start()
    expect(incomplete.getSnapshot().phase).toBe('idle')
    await expect(fs.readdir(cacheRoot)).resolves.toHaveLength(1)
    await incomplete.stop()
    const retried = serviceForCache(release, cacheRoot)
    await retried.start()
    expect(retried.getSnapshot().phase).toBe('readyToInstall')
    await retried.stop()
  })

  it('invalidates a cache that fails publisher verification', async () => {
    const data = Buffer.from('trusted update')
    const { service, cacheRoot } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      {
        dmgInspector: {
          verify: async () => {
            throw new UpdateAssetVerificationError(
              'publisher_mismatch',
              '更新安装包的发布者身份不匹配',
            )
          },
        },
        openPath: async () => '',
      },
    )
    await service.check()
    await service.startDownload()

    const result = await service.openManualInstaller()

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'publisher_mismatch', retryable: false },
      snapshot: { phase: 'failed', availableRelease: null },
    })
    await expect(fs.readdir(cacheRoot)).resolves.toEqual([])
    await service.stop()
  })

  it('flushes workspace state before opening manual installer and opens directly on success', async () => {
    const data = Buffer.from('trusted update')
    const flush = vi.fn().mockResolvedValue(undefined)
    const confirmOpenWithUnsavedWork = vi.fn()
    const openPath = vi.fn(async () => '')
    const { service } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      {
        dmgInspector: { verify: async () => undefined },
        openPath,
        installLifecycle: {
          inspect: async () => [],
          flush,
          quit: vi.fn(),
        },
        confirmOpenWithUnsavedWork,
      },
    )
    await service.check()
    await service.startDownload()

    const result = await service.openManualInstaller()

    expect(result.ok).toBe(true)
    expect(flush).toHaveBeenCalledOnce()
    expect(confirmOpenWithUnsavedWork).not.toHaveBeenCalled()
    expect(openPath).toHaveBeenCalledOnce()
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(openPath.mock.invocationCallOrder[0])
    await service.stop()
  })

  it('keeps readyToInstall and does not open manual installer when flush fails and user cancels', async () => {
    const data = Buffer.from('trusted update')
    const flush = vi
      .fn()
      .mockRejectedValueOnce(new UpdateInstallFlushError('agent_conversations_too_large'))
    const confirmOpenWithUnsavedWork = vi.fn().mockResolvedValueOnce(false)
    const openPath = vi.fn(async () => '')
    const { service } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      {
        dmgInspector: { verify: async () => undefined },
        openPath,
        installLifecycle: {
          inspect: async () => [],
          flush,
          quit: vi.fn(),
        },
        confirmOpenWithUnsavedWork,
      },
    )
    await service.check()
    await service.startDownload()

    const result = await service.openManualInstaller()

    expect(result.ok).toBe(false)
    expect(confirmOpenWithUnsavedWork).toHaveBeenCalledWith('agent_conversations_too_large')
    expect(openPath).not.toHaveBeenCalled()
    expect(result.error).toMatchObject({
      code: 'install_blocked',
      userMessage: expect.stringContaining('重试保存'),
      retryable: true,
    })
    expect(result.snapshot.phase).toBe('readyToInstall')
    await service.stop()
  })

  it('opens manual installer when flush fails and user explicitly confirms proceeding', async () => {
    const data = Buffer.from('trusted update')
    const flush = vi
      .fn()
      .mockRejectedValueOnce(new UpdateInstallFlushError('workspace_flush_failed'))
    const confirmOpenWithUnsavedWork = vi.fn().mockResolvedValueOnce(true)
    const openPath = vi.fn(async () => '')
    const { service } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      {
        dmgInspector: { verify: async () => undefined },
        openPath,
        installLifecycle: {
          inspect: async () => [],
          flush,
          quit: vi.fn(),
        },
        confirmOpenWithUnsavedWork,
      },
    )
    await service.check()
    await service.startDownload()

    const result = await service.openManualInstaller()

    expect(result.ok).toBe(true)
    expect(confirmOpenWithUnsavedWork).toHaveBeenCalledWith('workspace_flush_failed')
    expect(openPath).toHaveBeenCalledOnce()
    expect(result.snapshot.phase).toBe('readyToInstall')
    await service.stop()
  })
})

describe('current App identity does not determine downloaded asset validity', () => {
  it.each(['manual', 'automatic'] as const)(
    'blocks %s installation but retains the verified download',
    async (mode) => {
      const data = Buffer.from('trusted update')
      const currentAppBundlePath = '/Applications/CCLink Studio 开源版.app'
      const runCommand = vi.fn(async (executable: string, args: string[]) => {
        expect(executable).toBe('/usr/bin/codesign')
        if (args.at(-1) !== currentAppBundlePath)
          throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
        expect(args).toEqual(['--display', '--verbose=4', currentAppBundlePath])
        return {
          stdout: '',
          stderr: 'Identifier=com.cclink.studio\nSignature=adhoc\nTeamIdentifier=not set\n',
        }
      })
      const verifier = new MacDmgVerifier({ currentAppBundlePath, runCommand })
      const staged = { arm: vi.fn(), commit: vi.fn(), cancel: vi.fn() }
      const stage = vi.fn(async (input: { dmgPath: string; expectedVersion: string }) => {
        await verifier.stage(input, '/unused/candidate.app')
        return staged
      })
      const openPath = vi.fn(async () => '')
      const quit = vi.fn()
      const release = vi.fn()
      const { service, cacheRoot } = await createService(
        availableRelease(data),
        async () => downloadResponse(data),
        {
          installationTrust: 'official',
          dmgInspector: verifier,
          openPath,
          installer: { stage },
          installLifecycle: {
            inspect: async () => [],
            flush: async () => {},
            acquire: () => release,
            quit,
          },
        },
      )
      try {
        await service.check()
        await service.startDownload()
        const summary = service.getSnapshot().availableRelease
        const directory = await onlyReleaseDirectory(cacheRoot)
        if (mode === 'manual') await service.openManualInstaller()
        else {
          const prepared = await service.prepareInstall()
          await service.installAndRestart({ confirmationToken: prepared.confirmationToken! })
        }
        expect(service.getSnapshot()).toMatchObject({
          phase: 'readyToInstall',
          availableRelease: summary,
          error: {
            code: mode === 'manual' ? 'verification_failed' : 'install_blocked',
            userMessage: expect.stringContaining(mode === 'manual' ? '校验未完成' : '没有官方签名'),
            retryable: true,
          },
        })
        await expect(fs.readFile(join(directory, 'studio-arm64.dmg'))).resolves.toEqual(data)
        await expect(fs.stat(join(directory, 'verified.json'))).resolves.toBeDefined()
        expect(runCommand).toHaveBeenCalledTimes(mode === 'manual' ? 2 : 1)
        expect(openPath).not.toHaveBeenCalled()
        expect(staged.arm).not.toHaveBeenCalled()
        expect(staged.commit).not.toHaveBeenCalled()
        expect(quit).not.toHaveBeenCalled()
        expect(release).not.toHaveBeenCalled()
      } finally {
        await service.stop()
      }
    },
  )
})

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for update state')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('refresh while a verified DMG is ready', () => {
  const oldBytes = Buffer.from('previous installer')
  const nextBytes = Buffer.from('a different installer')
  const old = availableRelease(oldBytes)
  const next = availableReleaseAtVersion(nextBytes, '1.2.5')
  async function setup() {
    const cacheRoot = await fs.mkdtemp(join(tmpdir(), 'cclink-ready-refresh-'))
    temporaryDirectories.push(cacheRoot)
    const check = vi.fn().mockResolvedValueOnce(old).mockResolvedValue(next)
    const fetch = vi.fn().mockResolvedValueOnce(downloadResponse(oldBytes))
    const openPath = vi.fn(async () => '')
    const verify = vi.fn(async () => undefined)
    const service = new UpdateService({
      cacheRoot,
      provider: { id: 'fixture', check },
      currentVersion: '1.0.0',
      architecture: 'arm64',
      systemVersion: '15.0',
      fetch,
      automaticChecks: false,
      installationTrust: 'unofficial',
      dmgInspector: { verify },
      openPath,
    })
    await service.start()
    await service.check()
    await service.startDownload()
    const oldDirectory = await onlyReleaseDirectory(cacheRoot)
    return { service, cacheRoot, check, fetch, verify, openPath, oldDirectory }
  }
  it('retains a usable handle during refresh, on failure, and when the remote is not newer', async () => {
    const { service, check, verify, oldDirectory } = await setup()
    check.mockResolvedValueOnce(old)
    const pending = service.check()
    expect(service.getSnapshot()).toMatchObject({
      phase: 'readyToInstall',
      readyCheck: 'checking',
      availableRelease: { version: '1.2.3' },
    })
    expect((await pending).snapshot).toMatchObject({ readyCheck: 'latest', newerRelease: null })
    check.mockRejectedValueOnce(Error('offline'))
    const failure = await service.check()
    expect(failure.snapshot).toMatchObject({
      readyCheck: 'failed',
      phase: 'readyToInstall',
      availableRelease: { version: '1.2.3' },
    })
    expect((await service.openManualInstaller()).ok).toBe(true)
    expect(verify).toHaveBeenCalledWith({
      dmgPath: join(oldDirectory, 'studio-arm64.dmg'),
      expectedVersion: '1.2.3',
    })
    await service.stop()
  })
  it.each(['cancel', 'network', 'hash', 'interrupted'] as const)(
    'rolls back on %s, including across restart',
    async (mode) => {
      const { service, fetch, cacheRoot, oldDirectory, verify } = await setup()
      const refreshed = await service.check(false)
      expect(refreshed.snapshot).toMatchObject({
        phase: 'readyToInstall',
        availableRelease: { version: '1.2.3' },
        newerRelease: { version: '1.2.5' },
      })
      expect(fetch).toHaveBeenCalledOnce()
      if (mode === 'cancel' || mode === 'interrupted') {
        fetch.mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError')),
              )
            }),
        )
      } else if (mode === 'hash')
        fetch.mockResolvedValueOnce(downloadResponse(Buffer.alloc(nextBytes.length)))
      else fetch.mockRejectedValueOnce(Error('offline'))
      const pending = service.startDownload()
      expect(service.getSnapshot()).toMatchObject({
        phase: 'downloading',
        availableRelease: { version: '1.2.5' },
        progress: { totalBytes: nextBytes.length },
      })
      if (mode === 'cancel' || mode === 'interrupted') {
        await waitFor(() => fetch.mock.calls.length === 2)
        if (mode === 'interrupted') await service.stop()
        else await service.cancelDownload()
      }
      const result = await pending
      expect(result.snapshot).toMatchObject({
        phase: 'readyToInstall',
        availableRelease: { version: '1.2.3', asset: { size: oldBytes.length } },
        newerRelease: { version: '1.2.5' },
      })
      if (mode !== 'interrupted') {
        expect((await service.openManualInstaller()).ok).toBe(true)
        expect(verify).toHaveBeenCalledWith({
          dmgPath: join(oldDirectory, 'studio-arm64.dmg'),
          expectedVersion: '1.2.3',
        })
      }
      await service.stop()
      const restarted = serviceForCache(next, cacheRoot)
      await restarted.start()
      expect(restarted.getSnapshot()).toMatchObject({
        phase: 'readyToInstall',
        availableRelease: { version: '1.2.3' },
        newerRelease: null,
      })
      await restarted.stop()
    },
  )
  it('commits the new pair before clearing the previous version and restores only the new package', async () => {
    const { service, cacheRoot, oldDirectory, fetch, verify } = await setup()
    await service.check()
    fetch.mockResolvedValueOnce(downloadResponse(nextBytes))
    expect((await service.startDownload()).snapshot).toMatchObject({
      phase: 'readyToInstall',
      availableRelease: { version: '1.2.5' },
      newerRelease: null,
    })
    expect(String(fetch.mock.calls[1][0])).toContain('/v1.2.5/')
    await expect(fs.stat(oldDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
    const directory = await onlyReleaseDirectory(cacheRoot)
    await service.openManualInstaller()
    expect(verify).toHaveBeenCalledWith({
      dmgPath: join(directory, 'studio-arm64.dmg'),
      expectedVersion: '1.2.5',
    })
    await service.stop()
    const restarted = serviceForCache(next, cacheRoot)
    await restarted.start()
    expect(restarted.getSnapshot().availableRelease?.version).toBe('1.2.5')
    await restarted.stop()
  })
})

describe('manual update exit', () => {
  const dirty = [{ kind: 'editor', severity: 'blocked', label: 'a.md', detail: '未保存' }] as const
  async function setup() {
    const data = Buffer.from('trusted')
    const inspect = vi.fn().mockResolvedValue([])
    const flush = vi.fn()
    const quit = vi.fn()
    const release = vi.fn()
    const acquire = vi.fn(() => release)
    const { service } = await createService(
      availableRelease(data),
      async () => downloadResponse(data),
      {
        dmgInspector: { verify: vi.fn() },
        openPath: async () => '',
        installLifecycle: { inspect, flush, quit, acquire },
      },
    )
    await service.check()
    await service.startDownload()
    const act = (action: Parameters<UpdateService['manualAction']>[0]['action']) =>
      service.manualAction({ action, guideId: service.getSnapshot().manualGuide!.id })
    return { inspect, flush, quit, release, acquire, service, act }
  }
  it('requires clean work and two separate clicks, rejects stale confirmation and rechecks both clicks', async () => {
    const { service, inspect, quit, act, acquire, flush } = await setup()
    inspect.mockResolvedValueOnce(dirty)
    expect((await service.openManualInstaller()).snapshot.manualGuide?.step).toBe('work')
    expect((await act('requestQuit')).ok).toBe(false)
    expect((await act('recheck')).snapshot.manualGuide?.step).toBe('guide')
    expect((await act('confirmQuit')).ok).toBe(false)
    inspect.mockResolvedValueOnce(dirty)
    expect((await act('requestQuit')).snapshot.manualGuide?.step).toBe('work')
    await act('recheck')
    const confirm = await act('requestQuit')
    expect(confirm.snapshot.manualGuide?.step).toBe('confirm')
    expect((await act('back')).snapshot.manualGuide?.step).toBe('guide')
    await act('requestQuit')
    expect(
      (
        await service.manualAction({
          action: 'confirmQuit',
          guideId: confirm.snapshot.manualGuide!.id,
        })
      ).ok,
    ).toBe(false)
    inspect.mockResolvedValueOnce(dirty)
    expect((await act('confirmQuit')).snapshot.manualGuide?.step).toBe('work')
    expect(quit).not.toHaveBeenCalled()
    expect(acquire).not.toHaveBeenCalled()
    await act('recheck')
    await act('requestQuit')
    expect((await act('confirmQuit')).ok).toBe(true)
    expect(acquire).toHaveBeenCalledOnce()
    expect(flush).toHaveBeenCalledTimes(2)
    expect(flush.mock.invocationCallOrder[1]).toBeLessThan(quit.mock.invocationCallOrder[0])
    expect(quit).toHaveBeenCalledOnce()
    await service.stop()
  })
  it('honors a declined compute quit in the manual installer guide', async () => {
    const { service, acquire, quit, act } = await setup()
    await service.openManualInstaller()
    await act('requestQuit')
    acquire.mockImplementationOnce(() => {
      throw new UpdateQuitCancelled()
    })
    const result = await act('confirmQuit')
    expect(result.ok).toBe(false)
    expect(result.snapshot.phase).toBe('readyToInstall')
    expect(quit).not.toHaveBeenCalled()
    await service.stop()
  })
  it.each(['late work', 'flush failure', 'inspection failure'])(
    'keeps the app open on %s',
    async (mode) => {
      const { service, inspect, quit, release, flush, act } = await setup()
      await service.openManualInstaller()
      await act('requestQuit')
      if (mode === 'late work')
        inspect.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(dirty)
      if (mode === 'flush failure') flush.mockRejectedValueOnce(Error())
      if (mode === 'inspection failure') inspect.mockRejectedValueOnce(Error())
      const result = await act('confirmQuit')
      expect(result.snapshot.phase).toBe('readyToInstall')
      if (mode !== 'flush failure') expect(result.snapshot.manualGuide?.step).toBe('work')
      if (mode !== 'inspection failure') expect(release).toHaveBeenCalledOnce()
      expect(quit).not.toHaveBeenCalled()
      await service.stop()
    },
  )
})

describe('manual package safety boundaries', () => {
  const bytes = Buffer.from('manual package')
  it.each(['unknown', 'unofficial'] as const)(
    'blocks native installation despite injected installer when trust is %s',
    async (installationTrust) => {
      const stage = vi.fn()
      const openPath = vi.fn(async () => '')
      const { service } = await createService(
        availableRelease(bytes),
        async () => downloadResponse(bytes),
        {
          installationTrust,
          installer: { stage },
          dmgInspector: { verify: vi.fn() },
          openPath,
          installLifecycle: { inspect: async () => [], flush: vi.fn(), quit: vi.fn() },
        },
      )
      await service.check()
      const ready = await service.startDownload()
      expect(ready.snapshot).toMatchObject({ installationTrust, canInstallAutomatically: false })
      expect(await service.prepareInstall()).toMatchObject({ ok: false, confirmationToken: null })
      expect((await service.installAndRestart({ confirmationToken: 'forged' })).ok).toBe(false)
      expect(stage).not.toHaveBeenCalled()
      expect((await service.openManualInstaller()).ok).toBe(true)
      expect(openPath).toHaveBeenCalledOnce()
      await service.stop()
    },
  )

  it.each(['symbolic record', 'changed after verification', 'symbolic directory'])(
    'rejects %s before any Finder action',
    async (mode) => {
      const openPath = vi.fn(async () => '')
      const verify = vi.fn(async ({ dmgPath }: { dmgPath: string }) => {
        if (mode === 'changed after verification')
          await fs.writeFile(dmgPath, Buffer.alloc(bytes.length))
      })
      const { service, cacheRoot } = await createService(
        availableRelease(bytes),
        async () => downloadResponse(bytes),
        { openPath, dmgInspector: { verify } },
      )
      await service.check()
      await service.startDownload()
      const directory = await onlyReleaseDirectory(cacheRoot)
      if (mode !== 'changed after verification') {
        const path = mode === 'symbolic directory' ? directory : join(directory, 'verified.json')
        const moved = join(cacheRoot, 'real')
        await fs.rename(path, moved)
        await fs.symlink(moved, path)
      }
      expect(await service.openManualInstaller()).toMatchObject({
        ok: false,
        snapshot: { phase: 'failed', error: { code: 'download_corrupt' } },
      })
      expect(openPath).not.toHaveBeenCalled()
      await service.stop()
    },
  )

  it('rejects an untrusted intermediate redirect before sending a request to it', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://untrusted.example/file' },
        }),
    )
    const { service } = await createService(availableRelease(bytes), fetch)
    await service.check()
    expect(await service.startDownload()).toMatchObject({
      ok: false,
      snapshot: { error: { code: 'release_invalid', retryable: false } },
    })
    expect(fetch).toHaveBeenCalledOnce()
    await service.stop()
  })
  it.each([
    ['hdiutil', 'attach', 1, false],
    ['spctl', '--assess', 1, false],
    ['spctl', '--assess', 2, false],
    ['spctl', '--assess', 3, true],
    ['codesign', '--verify', 1, true],
    ['codesign', '--verify', 2, false],
    ['codesign', '--check-notarization', 3, true],
    ['codesign', '--display', 1, false],
  ] as const)(
    'handles %s %s exit %i without opening the DMG',
    async (tool, operation, code, rejected) => {
      const currentAppBundlePath = '/Applications/Studio.app'
      const openPath = vi.fn(async () => '')
      const verifier = new MacDmgVerifier({
        currentAppBundlePath,
        async runCommand(command, args) {
          if (args.at(-1) === currentAppBundlePath) return { stdout: '', stderr: 'Signature=adhoc' }
          if (command.endsWith('/' + tool) && args.includes(operation))
            throw Object.assign(Error('system check failed'), { code })
          return {
            stdout: '',
            stderr: 'TeamIdentifier=H4NAWHF52C\nAuthority=Developer ID Application: Studio',
          }
        },
      })
      const { service, cacheRoot } = await createService(
        availableRelease(bytes),
        async () => downloadResponse(bytes),
        { openPath, dmgInspector: verifier },
      )
      try {
        await service.check()
        await service.startDownload()
        const dir = await onlyReleaseDirectory(cacheRoot)
        expect(await service.openManualInstaller()).toMatchObject({
          ok: false,
          snapshot: {
            phase: rejected ? 'failed' : 'readyToInstall',
            error: { packageFailure: rejected ? 'rejected' : 'incomplete', retryable: !rejected },
          },
        })
        expect(openPath).not.toHaveBeenCalled()
        if (rejected) expect(await fs.readdir(cacheRoot)).toEqual([])
        else expect(await fs.readFile(join(dir, 'studio-arm64.dmg'))).toEqual(bytes)
      } finally {
        await service.stop()
      }
    },
  )

  it.each([true, false])(
    'only keeps the failed assessment if incomplete (timeout=%s)',
    async (timeout) => {
      const openPath = vi.fn(async () => '')
      const verify = vi.fn(async () => {
        throw new UpdateAssetVerificationError('verification_failed', '未通过安全检查', {
          step: '挂载候选：应用安全评估',
          rejected: true,
          systemCode: 3,
          timedOut: timeout,
          detail: 'rejected',
        })
      })
      const { service, cacheRoot } = await createService(
        availableRelease(bytes),
        async () => downloadResponse(bytes),
        { openPath, dmgInspector: { verify } },
      )
      await service.check()
      await service.startDownload()
      expect(await service.openManualInstaller()).toMatchObject({
        ok: false,
        snapshot: {
          phase: timeout ? 'readyToInstall' : 'failed',
          error: { packageFailure: timeout ? 'incomplete' : 'rejected', retryable: timeout },
        },
      })
      expect(await fs.readdir(cacheRoot)).toHaveLength(timeout ? 1 : 0)
      expect(openPath).not.toHaveBeenCalled()
      await service.stop()
    },
  )
})
