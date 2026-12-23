import { hostRelease } from './codexhost-bundle'
import { describe, expect, it, vi } from 'vitest'
import { EXTERNAL_TOOL_IDS, type ExternalToolId } from '../../shared/external-tools'
import { ExternalToolService, type ExternalToolProbe } from './external-tool-service'
import { runtimeComponentsIpcContracts } from '../../shared/ipc/runtime-components-contract'

function probes(
  overrides: Partial<Record<ExternalToolId, ExternalToolProbe>> = {},
): Record<ExternalToolId, ExternalToolProbe> {
  const all = {} as Record<ExternalToolId, ExternalToolProbe>
  for (const id of EXTERNAL_TOOL_IDS) {
    all[id] = overrides[id] ?? (async () => ({ state: 'missing', detail: `${id} not found` }))
  }
  return all
}

describe('ExternalToolService', () => {
  it('detects every tool once and serves the remembered answer afterwards', async () => {
    const git = vi.fn<ExternalToolProbe>(async () => ({
      state: 'ready',
      path: '/usr/bin/git',
      version: 'git version 2.50.1',
    }))
    const service = new ExternalToolService({
      probes: probes({ git }),
      openWebsite: async () => undefined,
      now: () => 42,
    })

    const first = await service.list()
    const second = await service.list()

    expect(first.map((item) => item.id)).toEqual([...EXTERNAL_TOOL_IDS])
    expect(first.find((item) => item.id === 'git')).toEqual({
      id: 'git',
      state: 'ready',
      path: '/usr/bin/git',
      version: 'git version 2.50.1',
      detail: null,
      checkedAt: 42,
      install: null,
      installedByStudio: null,
    })
    expect(second).toEqual(first)
    expect(git).toHaveBeenCalledTimes(1)
  })

  it('re-detects on check, so a tool installed meanwhile turns ready', async () => {
    let installed = false
    const service = new ExternalToolService({
      probes: probes({
        ffmpeg: async () =>
          installed ? { state: 'ready', version: 'ffmpeg 8' } : { state: 'missing' },
      }),
      openWebsite: async () => undefined,
    })
    expect((await service.check('ffmpeg')).state).toBe('missing')
    installed = true
    expect((await service.check('ffmpeg')).state).toBe('ready')
    expect((await service.list()).find((item) => item.id === 'ffmpeg')?.state).toBe('ready')
  })

  it('shows the home directory as ~ in paths and details', async () => {
    const service = new ExternalToolService({
      probes: probes({
        blender: async () => ({
          state: 'unusable',
          path: '/Users/alice/Applications/Blender.app/Contents/MacOS/Blender',
          detail: 'cannot run /Users/alice/Applications/Blender.app',
        }),
      }),
      openWebsite: async () => undefined,
      home: '/Users/alice',
    })
    const status = await service.check('blender')
    expect(status.path).toBe('~/Applications/Blender.app/Contents/MacOS/Blender')
    expect(status.detail).toBe('cannot run ~/Applications/Blender.app')
  })

  it('reports a probe that throws or hangs as unusable instead of failing the list', async () => {
    const service = new ExternalToolService({
      probes: probes({
        agy: async () => {
          throw new Error('agy crashed')
        },
        codex: (signal) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      }),
      openWebsite: async () => undefined,
      timeoutMs: 20,
    })
    const list = await service.list()
    expect(list.find((item) => item.id === 'agy')).toMatchObject({
      state: 'unusable',
      detail: 'agy crashed',
    })
    expect(list.find((item) => item.id === 'codex')).toMatchObject({
      state: 'unusable',
      detail: '检测超过 0 秒未完成',
    })
  })

  it('re-detects after a chosen path and does nothing when the dialog is cancelled', async () => {
    let configured = false
    const choosePath = vi.fn(async () => (configured ? '/opt/FreeCADCmd' : null))
    const service = new ExternalToolService({
      probes: probes({
        freecad: async () =>
          configured ? { state: 'ready', path: '/opt/FreeCADCmd' } : { state: 'missing' },
      }),
      choosePath,
      openWebsite: async () => undefined,
    })
    expect(await service.choosePath('freecad')).toBeNull()
    configured = true
    expect(await service.choosePath('freecad')).toMatchObject({
      state: 'ready',
      path: '/opt/FreeCADCmd',
    })
  })

  it('keeps the current project result when an older Wrangler check finishes late', async () => {
    let generation = 1
    let finish!: () => void
    const pending = new Promise<void>((resolve) => (finish = resolve))
    const wrangler = vi.fn<ExternalToolProbe>(async () => {
      const version = String(generation)
      if (generation === 1) await pending
      return { state: 'ready', version }
    })
    const service = new ExternalToolService({
      probes: probes({ wrangler }),
      workspaceGeneration: () => generation,
      openWebsite: async () => undefined,
    })
    const first = service.list()
    generation++
    const listVersion = async () =>
      (await service.list()).find((tool) => tool.id === 'wrangler')?.version
    expect(await listVersion()).toBe('2')
    finish()
    await first
    expect(await listVersion()).toBe('2')
    generation++
    expect(await listVersion()).toBe('3')
    expect(wrangler).toHaveBeenCalledTimes(3)
  })

  it('only accepts catalog tool ids over IPC', () => {
    const parse = runtimeComponentsIpcContracts.checkExternalTool.parseArgs
    expect(parse(['ffmpeg'])).toEqual(['ffmpeg'])
    expect(parse(['wrangler'])).toEqual(['wrangler'])
    expect(() => parse(['wrangler', 'deploy'])).toThrow()
    expect(() => parse(['rm -rf'])).toThrow('外部工具 ID 不在允许目录')
    expect(() => parse(['git', 'extra'])).toThrow()
  })

  it('runs a one-click install in the background, reports progress, then re-detects', async () => {
    let installed = false
    let finish!: () => void
    const done = new Promise<void>((resolve) => (finish = resolve))
    const release = {
      toolId: 'blender' as const,
      version: '5.3.0',
      url: 'https://download.blender.org/x.dmg',
      hosts: ['download.blender.org'],
      sha256: 'a'.repeat(64),
      sizeBytes: 100,
      installedBytes: 100,
      layout: { kind: 'dmg-app' as const, source: 'Blender.app' },
      teamId: 'T',
      runCheck: { paths: ['Contents/MacOS/Blender'], args: ['--version'] },
    }
    const service = new ExternalToolService({
      probes: probes({
        blender: async () => {
          if (!installed) return { state: 'missing' }
          await new Promise((resolve) => setTimeout(resolve, 20)) // `blender --version` takes time
          return { state: 'ready', path: '/Users/alice/Applications/Blender.app' }
        },
      }),
      openWebsite: async () => undefined,
      home: '/Users/alice',
      installer: {
        release: (id) => (id === 'blender' ? release : null),
        install: async (_release, _signal, onProgress) => {
          onProgress({ phase: 'downloading', receivedBytes: 40, totalBytes: 100 })
          await done
          installed = true
          return {
            toolId: 'blender',
            version: '5.3.0',
            path: '/Users/alice/Applications/Blender.app',
            sha256: release.sha256,
            installedAt: 'now',
          }
        },
        uninstall: async () => undefined,
        readReceipt: async () =>
          installed
            ? {
                toolId: 'blender',
                version: '5.3.0',
                path: '/Users/alice/Applications/Blender.app',
                sha256: release.sha256,
                installedAt: 'now',
              }
            : null,
      },
    })
    await expect(service.install('git')).rejects.toThrow('不支持一键安装')
    const started = await service.install('blender')
    expect(started.install?.phase).toBe('downloading')
    expect((await service.list()).find((item) => item.id === 'blender')?.install).toMatchObject({
      phase: 'downloading',
      percent: 40,
    })
    finish()
    // Like the card: poll only until the install clears, then trust that last answer.
    let last: Awaited<ReturnType<typeof service.list>>[number] | undefined
    await vi.waitFor(async () => {
      last = (await service.list()).find((item) => item.id === 'blender')
      expect(last?.install).toBeNull()
    })
    expect(last).toMatchObject({
      state: 'ready',
      install: null,
      installedByStudio: '~/Applications/Blender.app',
    })
  })

  it('keeps CodexHost in one lifecycle and rechecks ownership before every action', async () => {
    let result: Awaited<ReturnType<ExternalToolProbe>> = {
      state: 'missing',
      installAction: 'install',
    }
    let version = ''
    const install = vi.fn(async () => {
      throw new Error('unexpected install')
    })
    const service = new ExternalToolService({
      probes: probes({ codexhost: async () => result }),
      openWebsite: async () => {},
      installer: {
        release: () => hostRelease,
        install,
        uninstall: async () => {},
        readReceipt: async () =>
          version
            ? {
                toolId: 'codexhost',
                path: '/studio/codexhost',
                version,
                sha256: hostRelease.sha256,
                installedAt: 'now',
              }
            : null,
      },
    })
    expect((await service.check('codexhost')).installAction).toBe('install')
    result = { state: 'ready', installAction: 'blocked', path: '/external' }
    expect((await service.install('codexhost')).installedByStudio).toBeNull()
    result = { state: 'unusable', installAction: 'blocked', detail: '版本冲突' }
    expect((await service.install('codexhost')).detail).toBe('版本冲突')
    result = { state: 'unusable', installAction: 'repair' }
    expect((await service.install('codexhost')).installAction).toBe('blocked')
    expect(install).not.toHaveBeenCalled()
    version = '0.41.0'
    expect((await service.check('codexhost')).installAction).toBe('update')
    version = hostRelease.version
    expect((await service.check('codexhost')).installAction).toBe('repair')
    for (version of ['0.100.0', '1.0.0', 'invalid']) {
      expect((await service.install('codexhost')).installAction).toBe('blocked')
      expect(install).not.toHaveBeenCalled()
    }
  })

  it('keeps a paused install as cancelled so the next click resumes it', async () => {
    const service = new ExternalToolService({
      probes: probes(),
      openWebsite: async () => undefined,
      installer: {
        release: () => ({
          toolId: 'blender',
          version: '5.3.0',
          url: 'https://download.blender.org/x.dmg',
          hosts: ['download.blender.org'],
          sha256: 'a'.repeat(64),
          sizeBytes: 100,
          installedBytes: 100,
          layout: { kind: 'dmg-app', source: 'Blender.app' },
          runCheck: { paths: ['Contents/MacOS/Blender'], args: ['--version'] },
          teamId: 'T',
        }),
        install: (_release, signal) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
        uninstall: async () => undefined,
        readReceipt: async () => null,
      },
    })
    await service.install('blender')
    await service.cancelInstall('blender')
    await vi.waitFor(async () =>
      expect((await service.list()).find((item) => item.id === 'blender')?.install?.phase).toBe(
        'cancelled',
      ),
    )
  })

  it('opens the system installer for Git and turns ready once it is installed', async () => {
    let installed = false
    const opened: string[] = []
    const service = new ExternalToolService({
      probes: probes({
        git: async () =>
          installed ? { state: 'ready', version: 'git 2.50' } : { state: 'missing' },
      }),
      openWebsite: async () => undefined,
      systemInstall: async (id) => {
        opened.push(id)
      },
      systemInstallPollMs: 5,
    })
    const started = await service.install('git')
    expect(opened).toEqual(['git'])
    expect(started.install).toMatchObject({ phase: 'installing' })
    expect(started.install?.message).toContain('Apple 的安装窗口')
    installed = true
    await vi.waitFor(async () =>
      expect((await service.list()).find((item) => item.id === 'git')).toMatchObject({
        state: 'ready',
        install: null,
      }),
    )

    // Already installed: no system window at all.
    await service.install('git')
    expect(opened).toEqual(['git'])
  })

  it('stops waiting on the system installer when cancelled', async () => {
    const service = new ExternalToolService({
      probes: probes(),
      openWebsite: async () => undefined,
      systemInstall: async () => undefined,
      systemInstallPollMs: 5,
    })
    await service.install('git')
    await service.cancelInstall('git')
    await vi.waitFor(async () =>
      expect((await service.list()).find((item) => item.id === 'git')?.install).toMatchObject({
        phase: 'cancelled',
      }),
    )
  })
})
