import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { InstallationTrust, UpdateSnapshot } from '../../shared/update'
import { verifyPureArm64Executable } from './mach-o-architecture'
import { UpdateAssetVerificationError, verificationFailure } from './update-verification-error'

export { UpdateAssetVerificationError } from './update-verification-error'

const execFileAsync = promisify(execFile)
const EXPECTED_BUNDLE_ID = 'com.cclink.studio'

export const OFFICIAL_TEAM = 'H4NAWHF52C'

export function installationLocation(
  bundle: string,
): Pick<UpdateSnapshot, 'installedInApplications' | 'currentAppFolderLabel'> {
  const home = homedir()
  const installedInApplications = ['/Applications', join(home, 'Applications')].some((root) =>
    isDescendant(root, bundle),
  )
  const currentAppFolderLabel = installedInApplications
    ? null
    : isDescendant(join(home, 'Downloads'), bundle)
      ? '下载'
      : isDescendant(join(home, 'Desktop'), bundle)
        ? '桌面'
        : isDescendant('/Volumes', bundle)
          ? '挂载卷'
          : '当前所在文件夹'
  return { installedInApplications, currentAppFolderLabel }
}

interface CommandResult {
  stdout: string
  stderr: string
}

type RunCommand = (executable: string, args: string[]) => Promise<CommandResult>

export interface MacDmgVerificationInput {
  dmgPath: string
  expectedVersion: string
  onStage?: (phase: 'copyingUpdate' | 'verifyingUpdate') => void
}

export interface VerifiedDmgInspector {
  verify(input: MacDmgVerificationInput): Promise<void>
}

export interface MacDmgVerifierOptions {
  currentAppBundlePath: string
  runCommand?: RunCommand
}

interface MountedImage {
  mountPoints: string[]
  cleanupRoot: string
}

interface CodeSignatureIdentity {
  identifier: string
  teamIdentifier: string
  developerIdAuthority: string
  adHoc: boolean
}

export class MacDmgVerifier implements VerifiedDmgInspector {
  private readonly runCommand: RunCommand

  constructor(private readonly options: MacDmgVerifierOptions) {
    this.runCommand = options.runCommand ?? runSystemCommand
  }

  // Pin a verified fork's identity for the process lifetime, including later read failures.
  private manualTeam?: string
  private trust?: InstallationTrust

  async inspectInstallation(helperPath: string): Promise<InstallationTrust> {
    this.trust = 'unknown'
    try {
      const identity = await this.readCurrentIdentity('identity')
      if (identity === null) {
        this.trust = 'unofficial'
      } else {
        this.manualTeam = identity.teamIdentifier
        if (!isOfficial(identity)) {
          this.trust = 'unofficial'
        } else {
          await this.runCommand('/usr/bin/codesign', [
            '--verify',
            '--strict',
            '-R',
            `=anchor apple generic and certificate leaf[subject.OU] = "${OFFICIAL_TEAM}"`,
            helperPath,
          ])
          this.trust = 'official'
        }
      }
    } catch {
      // A failed system call or an unverifiable helper says nothing about the publisher.
    }
    return this.trust
  }

  async verify(input: MacDmgVerificationInput): Promise<void> {
    if (!this.manualTeam && this.trust === undefined) {
      const identity = await this.readCurrentIdentity('full').catch(() => null)
      this.manualTeam = identity?.teamIdentifier
    }
    await this.inspect(input, this.manualTeam ?? OFFICIAL_TEAM)
  }

  async stage(input: MacDmgVerificationInput, destination: string): Promise<string> {
    const current = await this.readCurrentIdentity('full')
    if (
      !destination ||
      !current ||
      !isOfficial(current) ||
      (this.trust && this.trust !== 'official')
    ) {
      throw verificationFailure(
        '当前应用身份读取',
        new UpdateAssetVerificationError(
          'install_blocked',
          '当前 Studio 没有官方签名或无法确认安装条件，请手工替换',
        ),
      )
    }
    await this.inspect(input, current.teamIdentifier, destination)
    return current.teamIdentifier
  }

  private async inspect(
    input: MacDmgVerificationInput,
    team: string,
    destination?: string,
  ): Promise<void> {
    await this.verifyDiskImageSignature(input.dmgPath, team)

    const mounted = await this.attachReadOnly(input.dmgPath)
    let verificationError: unknown = null
    let step = '挂载候选定位'
    try {
      const candidateApp = await this.findCandidateApp(mounted.mountPoints)
      await this.verifyCandidateApp(candidateApp, input.expectedVersion, team, '挂载候选')
      if (destination) {
        step = '候选复制'
        input.onStage?.('copyingUpdate')
        await this.runCommand('/usr/bin/ditto', [candidateApp, destination])
        input.onStage?.('verifyingUpdate')
        await this.verifyCandidateApp(destination, input.expectedVersion, team, '暂存候选')
      }
    } catch (error) {
      verificationError = verificationFailure(step, error)
    }

    try {
      await this.detachAll(mounted)
    } catch (_error) {
      if (!verificationError) {
        throw new UpdateAssetVerificationError(
          'install_failed',
          '安装包检查完成，但 macOS 无法安全卸载检查用磁盘映像',
        )
      }
    }
    if (verificationError) throw verificationError
  }

  private async readCurrentIdentity(
    scope: 'identity' | 'full',
  ): Promise<CodeSignatureIdentity | null> {
    const path = this.options.currentAppBundlePath
    try {
      const identity = await this.readCodeSignature(path)
      if (identity.adHoc) return null
      if (
        !identity.identifier ||
        !/^[A-Z0-9]{10}$/.test(identity.teamIdentifier) ||
        !identity.developerIdAuthority
      ) {
        throw new Error('Incomplete signing identity')
      }
      await this.runCommand('/usr/bin/codesign', [
        '--verify',
        // Startup checks publisher identity only. Staging must also verify every sealed resource.
        scope === 'full' ? '--deep' : '--ignore-resources',
        '--strict',
        '-R',
        `=anchor apple generic and certificate leaf[subject.OU] = "${identity.teamIdentifier}"`,
        path,
      ])
      return identity
    } catch (error) {
      if (/code object is not signed at all/.test(String((error as { stderr?: string })?.stderr)))
        return null
      throw verificationFailure('当前应用身份读取', error)
    }
  }

  private async checkCandidate(
    step: string,
    executable: '/usr/bin/codesign' | '/usr/sbin/spctl',
    args: string[],
  ): Promise<void> {
    const signature = executable === '/usr/bin/codesign'
    try {
      await this.runCommand(executable, [signature ? '--verify' : '--assess', ...args])
    } catch (error) {
      throw verificationFailure(
        step,
        error,
        'verification_failed',
        signature ? 'codesign --verify' : 'spctl --assess',
      )
    }
  }

  private async assess(step: string, path: string, type: 'open' | 'execute'): Promise<void> {
    await this.checkCandidate(step, '/usr/sbin/spctl', [
      '--type',
      type,
      ...(type === 'open' ? ['--context', 'context:primary-signature'] : []),
      '--verbose=4',
      path,
    ])
    await this.checkCandidate(step, '/usr/bin/codesign', [
      '--strict',
      '--check-notarization',
      '-R',
      '=notarized',
      path,
    ])
  }

  private async verifyDiskImageSignature(dmgPath: string, expectedTeamId: string): Promise<void> {
    await this.checkCandidate('DMG签名检查', '/usr/bin/codesign', [
      '--strict',
      '--verbose=2',
      dmgPath,
    ])
    await this.assess('DMG安全评估', dmgPath, 'open')
    try {
      const identity = await this.readCodeSignature(dmgPath)
      if (identity.teamIdentifier !== expectedTeamId || !identity.developerIdAuthority) {
        throw new UpdateAssetVerificationError(
          expectedTeamId === OFFICIAL_TEAM ? 'publisher_mismatch' : 'current_publisher_mismatch',
          '更新安装包的 Apple 签名或发布者身份不匹配',
        )
      }
    } catch (error) {
      throw verificationFailure('DMG身份读取', error)
    }
  }

  private async attachReadOnly(dmgPath: string): Promise<MountedImage> {
    const temporaryDirectory = await fs.mkdtemp(join(tmpdir(), 'cclink-update-dmg-'))
    const mountPoint = join(temporaryDirectory, 'volume')
    await fs.mkdir(mountPoint, { mode: 0o700 })
    try {
      await this.runCommand('/usr/bin/hdiutil', [
        'attach',
        '-readonly',
        '-nobrowse',
        '-noautoopen',
        '-mountpoint',
        mountPoint,
        dmgPath,
      ])
      return { mountPoints: [mountPoint], cleanupRoot: temporaryDirectory }
    } catch (error) {
      await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
      throw verificationFailure('DMG只读挂载', error)
    }
  }

  private async findCandidateApp(mountPoints: string[]): Promise<string> {
    const candidates: string[] = []
    for (const mountPoint of mountPoints) {
      const entries = await fs.readdir(mountPoint, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.name.endsWith('.app') || !entry.isDirectory() || entry.isSymbolicLink()) continue
        const candidate = join(mountPoint, entry.name)
        const canonicalMount = await fs.realpath(mountPoint)
        const canonicalCandidate = await fs.realpath(candidate)
        if (!isDescendant(canonicalMount, canonicalCandidate)) continue
        candidates.push(candidate)
      }
    }
    if (candidates.length !== 1) {
      throw new UpdateAssetVerificationError(
        'release_invalid',
        '更新安装包中没有唯一、有效的 CCLink Studio 应用',
      )
    }
    return candidates[0]
  }

  private async verifyCandidateApp(
    appPath: string,
    expectedVersion: string,
    expectedTeamId: string,
    target: '挂载候选' | '暂存候选',
  ): Promise<void> {
    await this.checkCandidate(`${target}：应用签名检查`, '/usr/bin/codesign', [
      '--deep',
      '--strict',
      '--verbose=2',
      appPath,
    ])
    await this.assess(`${target}：应用安全评估`, appPath, 'execute')
    let step = `${target}：应用身份读取`
    try {
      const identity = await this.readCodeSignature(appPath)
      if (identity.identifier !== EXPECTED_BUNDLE_ID)
        throw new UpdateAssetVerificationError('release_invalid', '更新应用的产品标识不匹配')
      if (identity.teamIdentifier !== expectedTeamId || !identity.developerIdAuthority) {
        throw new UpdateAssetVerificationError(
          expectedTeamId === OFFICIAL_TEAM ? 'publisher_mismatch' : 'current_publisher_mismatch',
          '更新应用的 Bundle ID 或发布者身份不匹配',
        )
      }

      step = `${target}：应用声明读取`
      const infoPlist = join(appPath, 'Contents', 'Info.plist')
      const [bundleId, version, executableName] = await Promise.all([
        this.readPlistString(infoPlist, 'CFBundleIdentifier'),
        this.readPlistString(infoPlist, 'CFBundleShortVersionString'),
        this.readPlistString(infoPlist, 'CFBundleExecutable'),
      ])
      if (bundleId !== EXPECTED_BUNDLE_ID || version !== expectedVersion) {
        throw new UpdateAssetVerificationError(
          'release_invalid',
          '更新应用的产品标识或版本与更新清单不一致',
        )
      }
      if (basename(executableName) !== executableName || /[\0\r\n]/.test(executableName)) {
        throw new UpdateAssetVerificationError('release_invalid', '更新应用的可执行文件声明无效')
      }
      const executablePath = join(appPath, 'Contents', 'MacOS', executableName)
      step = `${target}：可执行文件检查`
      const executableStat = await fs.lstat(executablePath)
      if (!executableStat.isFile() || executableStat.isSymbolicLink()) {
        throw new UpdateAssetVerificationError('release_invalid', '更新应用的可执行文件无效')
      }
      step = `${target}：应用架构读取`
      await verifyPureArm64Executable(executablePath, step)
    } catch (error) {
      throw verificationFailure(step, error)
    }
  }

  private async readCodeSignature(path: string): Promise<CodeSignatureIdentity> {
    const result = await this.runCommand('/usr/bin/codesign', ['--display', '--verbose=4', path])
    const details = `${result.stdout}\n${result.stderr}`
    return {
      adHoc: /^Signature=adhoc$/m.test(details),
      identifier: readSignatureValue(details, 'Identifier'),
      teamIdentifier: readSignatureValue(details, 'TeamIdentifier'),
      developerIdAuthority:
        details.match(/^Authority=(Developer ID Application:[^\r\n]+)$/m)?.[1] ?? '',
    }
  }

  private async readPlistString(plistPath: string, key: string): Promise<string> {
    const { stdout } = await this.runCommand('/usr/bin/plutil', [
      '-extract',
      key,
      'raw',
      '-o',
      '-',
      plistPath,
    ])
    const value = stdout.trim()
    if (!value || /[\0\r\n]/.test(value)) {
      throw new UpdateAssetVerificationError('release_invalid', '更新应用的声明字段无效')
    }
    return value
  }

  private async detachAll(mounted: MountedImage): Promise<void> {
    let firstError: unknown = null
    for (const mountPoint of [...mounted.mountPoints].reverse()) {
      try {
        await this.runCommand('/usr/bin/hdiutil', ['detach', mountPoint])
      } catch (error) {
        try {
          await this.runCommand('/usr/bin/hdiutil', ['detach', '-force', mountPoint])
        } catch {
          firstError ??= error
        }
      }
    }
    if (!firstError) {
      await fs.rm(mounted.cleanupRoot, { recursive: true, force: true }).catch(() => undefined)
    }
    if (firstError) throw firstError
  }
}

async function runSystemCommand(executable: string, args: string[]): Promise<CommandResult> {
  const result = await execFileAsync(executable, args, {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return {
    stdout: String(result.stdout),
    stderr: String(result.stderr),
  }
}

function readSignatureValue(details: string, key: string): string {
  return details.match(new RegExp(`^${key}=([^\\r\\n]+)$`, 'm'))?.[1]?.trim() ?? ''
}

function isDescendant(parent: string, child: string): boolean {
  const childPath = relative(resolve(parent), resolve(child))
  return Boolean(childPath) && !childPath.startsWith('..') && !childPath.startsWith('/')
}

function isOfficial(identity: CodeSignatureIdentity): boolean {
  return identity.identifier === EXPECTED_BUNDLE_ID && identity.teamIdentifier === OFFICIAL_TEAM
}
