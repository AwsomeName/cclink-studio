import { inspectServices, managedHostPath, safeFile } from '../codexhost/codexhost-desktop-install'
import { probeMacApplication } from './mac-application'
import { probeFreerouting } from './freerouting-component'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ExternalToolId } from '../../shared/external-tools'
import type { ActiveLocalWorkspaceSnapshot } from '../../shared/ipc/workspace-state'
import type { FileService } from '../fs/file-service'
import { probeWrangler } from './wrangler'
import { resolveCodexExecutable } from '../agent-core/backends/codex-app-server'
import { AGY_PROFILE, probeAcpRuntime } from '../agent-core/backends/local-acp-backend'
import type { AdbBridge } from '../android/adb-bridge'
import { resolveBlender } from '../cad/blender-locator'
import { detectFreeCad } from '../cad/freecad-detector'
import { resolveKicadCli } from '../cad/kicad-locator'
import { firstOutputLine } from '../cad/runnable-copy'
import type { MediaRenderService } from '../media-production/media-render-service'
import type { ExternalToolProbe, ExternalToolProbeResult } from './external-tool-service'

const execFileAsync = promisify(execFile)

export interface ExternalToolProbeDependencies {
  workspace: () => ActiveLocalWorkspaceSnapshot
  files: Pick<FileService, 'readBoundedUtf8' | 'resolveLocalFile'>
  freecadPath: () => string | undefined
  mediaRender: () => MediaRenderService | null
  adbBridge: () => AdbBridge
}

/** Each probe reuses the detector the feature itself uses, so the card and the feature agree. */
export function createExternalToolProbes(
  deps: ExternalToolProbeDependencies,
): Record<ExternalToolId, ExternalToolProbe> {
  return {
    wrangler: () =>
      probeWrangler(
        deps.workspace().workspacePath,
        deps.files,
        executables(onPath('wrangler')),
        () => firstExecutable(onPath(process.platform === 'win32' ? 'node.exe' : 'node')),
      ),
    'bambu-studio': (signal) => probeMacApplication('BambuStudio.app', 'Bambu Studio', signal),
    freerouting: probeFreerouting,
    codexhost: async () => {
      if (process.platform !== 'darwin')
        return { state: 'unusable', installAction: 'blocked', detail: '本机启动仅支持 macOS' }
      const inspection = await inspectServices().catch(() => null)
      if (!inspection)
        return {
          state: 'unusable',
          installAction: 'blocked',
          detail: '未能核验本机进程或服务记录，请重新检测。',
        }
      const { launcher, conflict, damaged } = inspection
      if (conflict)
        return {
          state: 'unusable',
          installAction: 'blocked',
          detail: '运行中的服务与启动器来源不一致，请先检查现有 CodexHost。',
        }
      if (launcher) {
        const web = await safeFile(join(dirname(launcher.runtime), 'web-server.mjs')).catch(
          () => null,
        )
        if (!web)
          return {
            state: 'unusable',
            installAction: 'blocked',
            detail: '已有启动器缺少可核验的 Web 服务文件，请检查本机安装。',
          }
        const managed = launcher.node === join(managedHostPath() ?? '', 'bin/node')
        return {
          state: 'ready',
          version: launcher.version,
          path: launcher.binary,
          detail: managed ? '使用 Studio 管理的版本' : '使用本机已有安装，由你自行管理。',
          installAction: 'blocked',
        }
      }
      if (process.arch !== 'arm64')
        return {
          state: 'missing',
          installAction: 'blocked',
          detail: '一键安装仅支持 Apple 芯片的 Mac。',
        }
      if (damaged)
        return {
          state: 'unusable',
          installAction: 'repair',
          detail: '受管组件文件缺失或版本不匹配。',
        }
      return { state: 'missing', installAction: 'install', detail: '未检测到可用的本机启动器。' }
    },
    codex: async (signal) => {
      let executable: string
      try {
        executable = await resolveCodexExecutable()
      } catch (error) {
        return missing(error)
      }
      return {
        state: 'ready',
        path: executable,
        version: await firstLine(executable, ['--version'], signal),
      }
    },
    agy: async (signal) => {
      const readiness = await probeAcpRuntime(AGY_PROFILE, signal)
      if (readiness.state === 'missing') return { state: 'missing', detail: readiness.message }
      return {
        state: readiness.state === 'ready' ? 'ready' : 'unusable',
        path: readiness.executable,
        version: readiness.version,
        detail: readiness.state === 'ready' ? null : readiness.message,
      }
    },
    git: async (signal) => {
      // On macOS /usr/bin/git is a stub that pops the Command Line Tools installer when they are
      // missing; ask xcode-select first so checking never opens a system dialog.
      if (process.platform === 'darwin') {
        try {
          await execFileAsync('/usr/bin/xcode-select', ['-p'], { timeout: 5_000, signal })
        } catch {
          const brewGit = await firstExecutable(['/opt/homebrew/bin/git', '/usr/local/bin/git'])
          if (!brewGit) {
            return { state: 'missing', detail: '未安装 Xcode 命令行工具，系统里没有可用的 Git' }
          }
          return {
            state: 'ready',
            path: brewGit,
            version: await firstLine(brewGit, ['--version'], signal),
          }
        }
      }
      const git = await firstExecutable(onPath('git'))
      if (!git) return { state: 'missing', detail: 'PATH 中没有 git' }
      return { state: 'ready', path: git, version: await firstLine(git, ['--version'], signal) }
    },
    ffmpeg: async () => {
      const service = deps.mediaRender()
      if (!service) return { state: 'unusable', detail: '视频模块尚未启动' }
      const result = await service.getRuntimeStatus()
      if (!result.success) return { state: 'unusable', detail: result.error.message }
      const { runtime } = result
      if (runtime.available) return { state: 'ready', version: runtime.version }
      // A plain FFmpeg without libass/libx264 is installed but can't render subtitles.
      const plain =
        (await firstExecutable(onPath('ffmpeg'))) ??
        (await firstExecutable(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']))
      return { state: plain ? 'unusable' : 'missing', path: plain, detail: runtime.reason ?? null }
    },
    freecad: async (signal) => {
      const status = await detectFreeCad(deps.freecadPath(), { signal, fresh: true })
      if (status.available) return { state: 'ready', path: status.path, version: status.version }
      return {
        // A configured path, or a copy found that won't run: installed but unusable.
        state: status.path ? 'unusable' : 'missing',
        path: status.path,
        detail: status.error?.detail ?? status.error?.message ?? null,
      }
    },
    kicad: async (signal) => {
      const kicad = await resolveKicadCli(
        async (cli) => (await firstOutputLine(cli, ['version'], signal)) || '未知版本',
        { signal },
      )
      if (!kicad) {
        return {
          state: 'missing',
          detail: '应用程序、个人应用程序目录和 Homebrew 中都没有 KiCad（kicad-cli）',
        }
      }
      // The viewer resolves the same way; only when no copy runs is KiCad shown as unusable.
      if (kicad.problem !== null) {
        return {
          state: 'unusable',
          path: kicad.path,
          detail: '找到了 KiCad，但它无法运行，可能没装完整；点一键安装即可换上一份能用的',
        }
      }
      return { state: 'ready', path: kicad.path, version: kicad.version }
    },
    blender: async (signal) => {
      const blender = await resolveBlender({ signal, fresh: true })
      if (!blender)
        return {
          state: 'missing',
          detail: '应用程序、个人应用程序目录和 Homebrew 中都没有 Blender',
        }
      // Modelling resolves the same way; only when no copy runs is Blender unusable.
      if (blender.problem !== null) {
        return {
          state: 'unusable',
          path: blender.path,
          detail: '找到了 Blender，但它无法运行，可能没装完整；点一键安装即可换上一份能用的',
        }
      }
      return { state: 'ready', path: blender.path, version: blender.version }
    },
    adb: async (signal) => {
      let adb: string
      try {
        adb = await deps.adbBridge().discoverAdb()
      } catch (error) {
        return missing(error)
      }
      return { state: 'ready', path: adb, version: await firstLine(adb, ['version'], signal) }
    },
  }
}

function missing(error: unknown): ExternalToolProbeResult {
  return { state: 'missing', detail: error instanceof Error ? error.message : String(error) }
}

/** First output line of `<tool> --version`; a tool that can't print it is still reported. */
async function firstLine(
  executable: string,
  args: string[],
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, args, { timeout: 10_000, signal })
    return (
      `${stdout}\n${stderr}`
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean) ?? null
    )
  } catch {
    return null
  }
}

async function* executables(candidates: string[]): AsyncGenerator<string> {
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      yield candidate
    } catch {
      /* next */
    }
  }
}

async function firstExecutable(candidates: string[]): Promise<string | null> {
  for await (const candidate of executables(candidates)) return candidate
  return null
}

function onPath(name: string): string[] {
  const entries = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  return entries.map((entry) => join(entry, name))
}
