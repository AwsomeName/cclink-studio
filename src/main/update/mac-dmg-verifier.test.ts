import { promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installationLocation,
  MacDmgVerifier,
  UpdateAssetVerificationError,
} from './mac-dmg-verifier'

const cleanupPaths: string[] = []

async function createStage() {
  const stage = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'cclink-verifier-stage-'))
  cleanupPaths.push(stage)
  return stage
}

afterEach(async () => {
  await Promise.all(
    cleanupPaths.splice(0).map((path) => fs.rm(path, { recursive: true, force: true })),
  )
})

interface FixtureOptions {
  currentTeam?: string
  dmgTeam?: string
  current?: 'unsigned' | 'adhoc' | 'timeout'
  helperFailure?: boolean
  gatekeeper?: 'open' | 'execute'
  candidateId?: string
  candidateTeam?: string
  version?: string
  architecture?: string
  bundleId?: string
  candidateCount?: number
  binary?: Buffer
}

function createFixture(options: FixtureOptions = {}) {
  const calls: Array<{ executable: string; args: string[] }> = []
  const currentAppBundlePath = '/Applications/CCLink Studio 开源版.app'
  const dmgPath = '/private/update/studio-arm64.dmg'
  const currentTeam = options.currentTeam ?? 'H4NAWHF52C'
  const candidateTeam = options.candidateTeam ?? currentTeam
  const version = options.version ?? '1.2.3'
  const architecture = options.architecture ?? 'arm64'
  const bundleId = options.bundleId ?? 'com.cclink.studio'
  const candidateCount = options.candidateCount ?? 1

  const runCommand = vi.fn(async (executable: string, args: string[]) => {
    calls.push({ executable, args })
    if (args.at(-1) === currentAppBundlePath && options.current) {
      if (options.current === 'adhoc')
        return { stdout: '', stderr: 'Signature=adhoc\nTeamIdentifier=not set' }
      if (options.current === 'unsigned')
        throw Object.assign(Error(), { code: 1, stderr: 'code object is not signed at all' })
      throw Object.assign(Error(), { code: 'ETIMEDOUT' })
    }
    if (options.helperFailure && args.at(-1) === '/helper') throw Error('invalid helper')
    if (executable === '/usr/sbin/spctl' && options.gatekeeper && args.includes(options.gatekeeper))
      throw Object.assign(Error('rejected'), { code: 3, stderr: 'source=Unnotarized Developer ID' })
    if (executable === '/usr/bin/hdiutil' && args[0] === 'attach') {
      const mountPoint = args[args.indexOf('-mountpoint') + 1]
      cleanupPaths.push(mountPoint.split('/volume')[0])
      for (let index = 0; index < candidateCount; index += 1) {
        const appPath = `${mountPoint}/CCLink Studio ${index}.app`
        await fs.mkdir(`${appPath}/Contents/MacOS`, { recursive: true })
        await fs.writeFile(`${appPath}/Contents/Info.plist`, 'fixture')
        const header = Buffer.alloc(32)
        header.writeUInt32LE(0xfeedfacf, 0)
        header.writeUInt32LE(0x0100000c, 4)
        if (architecture !== 'arm64') {
          header.writeUInt32BE(0xcafebabe, 0)
          header.writeUInt32BE(2, 4)
        }
        await fs.writeFile(`${appPath}/Contents/MacOS/CCLink Studio`, options.binary ?? header)
      }
      return { stdout: '', stderr: '' }
    }
    if (executable === '/usr/bin/codesign' && args[0] === '--display') {
      const path = args.at(-1) ?? ''
      const team =
        path === currentAppBundlePath
          ? currentTeam
          : path.endsWith('.dmg')
            ? (options.dmgTeam ?? currentTeam)
            : candidateTeam
      const identifier = path.endsWith('.dmg') ? 'studio-arm64' : bundleId
      const authority = team ? 'Authority=Developer ID Application: Example Publisher' : ''
      return {
        stdout: '',
        stderr: `Identifier=${identifier}\nTeamIdentifier=${team}\n${authority}\n`,
      }
    }
    if (executable === '/usr/sbin/spctl')
      return { stdout: '', stderr: 'source=Notarized Developer ID' }
    if (executable === '/usr/bin/plutil') {
      const key = args[args.indexOf('-extract') + 1]
      const values: Record<string, string> = {
        CFBundleIdentifier: options.candidateId ?? bundleId,
        CFBundleShortVersionString: version,
        CFBundleExecutable: 'CCLink Studio',
      }
      return { stdout: `${values[key] ?? ''}\n`, stderr: '' }
    }
    if (['lipo', 'xcrun', 'xcodebuild'].some((name) => executable.endsWith(`/${name}`))) {
      throw new Error('You have not agreed to the Xcode and Apple SDKs license.')
    }
    if (executable === '/usr/bin/ditto') {
      await fs.cp(args[0], args[1], { recursive: true })
      return { stdout: '', stderr: '' }
    }
    return { stdout: '', stderr: '' }
  })

  return {
    verifier: new MacDmgVerifier({ currentAppBundlePath, runCommand }),
    runCommand,
    calls,
    input: { dmgPath, expectedVersion: '1.2.3' },
  }
}

describe('MacDmgVerifier', () => {
  it.each(['current', 'dmg', 'mounted', 'staged'] as const)(
    'does not misreport incomplete %s checks as a publisher mismatch',
    async (target) => {
      const fixture = createFixture()
      const original = fixture.runCommand.getMockImplementation()!
      fixture.runCommand.mockImplementation(async (executable, args) => {
        const path = args.at(-1) ?? ''
        const match =
          target === 'current'
            ? path === '/Applications/CCLink Studio 开源版.app'
            : target === 'dmg'
              ? path.endsWith('.dmg')
              : target === 'staged'
                ? path.endsWith('/candidate.app')
                : path.includes('/volume/')
        if (match && executable === '/usr/bin/codesign') {
          throw Object.assign(new Error('command failed'), {
            code: 'ETIMEDOUT',
            stderr: 'assessment incomplete',
          })
        }
        return original(executable, args)
      })
      const root = await createStage()
      await expect(
        fixture.verifier.stage(fixture.input, `${root}/candidate.app`),
      ).rejects.toMatchObject({
        code: 'verification_failed',
        diagnostic: { systemCode: 'ETIMEDOUT', timedOut: true },
      })
      if (target === 'mounted' || target === 'staged') {
        expect(fixture.calls.some((call) => call.args[0] === 'detach')).toBe(true)
      }
    },
  )

  it('reports copy and verification at the actual ditto boundary', async () => {
    const fixture = createFixture()
    const root = await createStage()
    const onStage = vi.fn()
    await fixture.verifier.stage({ ...fixture.input, onStage }, `${root}/candidate.app`)
    expect(onStage.mock.calls).toEqual([['copyingUpdate'], ['verifyingUpdate']])
    const copy = fixture.calls.findIndex((call) => call.executable === '/usr/bin/ditto')
    expect(onStage.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.runCommand.mock.invocationCallOrder[copy],
    )
    expect(onStage.mock.invocationCallOrder[1]).toBeGreaterThan(
      fixture.runCommand.mock.invocationCallOrder[copy],
    )
  })

  it('rechecks the actual copied executable instead of trusting the mounted header', async () => {
    const fixture = createFixture()
    const original = fixture.runCommand.getMockImplementation()!
    fixture.runCommand.mockImplementation(async (executable, args) => {
      const result = await original(executable, args)
      if (executable === '/usr/bin/ditto') {
        await fs.writeFile(`${args[1]}/Contents/MacOS/CCLink Studio`, Buffer.alloc(32))
      }
      return result
    })
    const root = await createStage()
    await expect(
      fixture.verifier.stage(fixture.input, `${root}/candidate.app`),
    ).rejects.toMatchObject({
      code: 'release_invalid',
      diagnostic: { step: '暂存候选：应用架构读取' },
    })
    expect(fixture.calls.some((call) => call.args[0] === 'detach')).toBe(true)
  })

  it('copies the verified mounted app and verifies the copied signature, version and architecture before detaching', async () => {
    const fixture = createFixture()
    const stage = await createStage()
    const destination = `${stage}/candidate.app`
    expect(await fixture.verifier.stage(fixture.input, destination)).toBe('H4NAWHF52C')
    expect(fixture.calls).toContainEqual({
      executable: '/usr/bin/codesign',
      args: ['--verify', '--deep', '--strict', '--verbose=2', destination],
    })
    expect(fixture.calls.findIndex((call) => call.executable === '/usr/bin/ditto')).toBeLessThan(
      fixture.calls.findIndex((call) => call.args[0] === 'detach'),
    )
    expect((await fs.stat(`${destination}/Contents/MacOS/CCLink Studio`)).isFile()).toBe(true)
    expect(fixture.calls.some((call) => /lipo|xcrun|xcodebuild/.test(call.executable))).toBe(false)
  })
  it('accepts one notarized arm64 app from the same Developer ID team', async () => {
    const fixture = createFixture()

    await expect(fixture.verifier.verify(fixture.input)).resolves.toBeUndefined()

    expect(fixture.calls).toContainEqual({
      executable: '/usr/bin/hdiutil',
      args: expect.arrayContaining(['attach', '-readonly', '-nobrowse', '-noautoopen']),
    })
    expect(fixture.calls.some((call) => call.args[0] === 'detach')).toBe(true)
    expect(
      fixture.calls.some(
        (call) =>
          call.executable === '/usr/sbin/spctl' &&
          call.args.includes('open') &&
          call.args.includes('context:primary-signature'),
      ),
    ).toBe(true)
  })

  it('rejects a candidate app signed by a different team and still detaches the image', async () => {
    const fixture = createFixture({ candidateTeam: 'OTHERTEAM1' })

    await expect(fixture.verifier.verify(fixture.input)).rejects.toMatchObject({
      code: 'publisher_mismatch',
    })
    expect(fixture.calls.some((call) => call.args[0] === 'detach')).toBe(true)
  })

  it('rejects a version that differs from the signed manifest', async () => {
    const fixture = createFixture({ version: '1.2.4' })

    await expect(fixture.verifier.verify(fixture.input)).rejects.toMatchObject({
      code: 'release_invalid',
    })
  })

  it('rejects a non-arm64 or universal candidate', async () => {
    const fixture = createFixture({ architecture: 'x86_64 arm64' })

    await expect(fixture.verifier.verify(fixture.input)).rejects.toMatchObject({
      code: 'unsupported_arch',
    })
  })

  it('rejects a disk image without exactly one application bundle', async () => {
    const fixture = createFixture({ candidateCount: 2 })

    await expect(fixture.verifier.verify(fixture.input)).rejects.toMatchObject({
      code: 'release_invalid',
    })
  })

  it('does not trust an ad-hoc current build as the publisher identity source', async () => {
    const fixture = createFixture({ current: 'adhoc', dmgTeam: '' })

    const failure = await fixture.verifier.verify(fixture.input).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(UpdateAssetVerificationError)
    expect(failure).toMatchObject({
      code: 'publisher_mismatch',
      diagnostic: { step: 'DMG身份读取' },
    })
    expect(fixture.runCommand).not.toHaveBeenCalledWith(
      '/usr/bin/hdiutil',
      expect.arrayContaining(['attach']),
    )
  })
})

describe('manual publisher boundary', () => {
  it.each([
    [{}, 'official'],
    [{ current: 'adhoc' }, 'unofficial'],
    [{ current: 'unsigned' }, 'unofficial'],
    [{ current: 'timeout' }, 'unknown'],
    [{ helperFailure: true }, 'unknown'],
    [{ currentTeam: 'TEAM123456' }, 'unofficial'],
  ] as const)('classifies %j and verifies a matching notarized package', async (options, trust) => {
    const { verifier, input, calls } = createFixture(options)
    expect(await verifier.inspectInstallation('/helper')).toBe(trust)
    await verifier.verify(input)
    expect(calls.filter((c) => c.executable.endsWith('spctl'))).toHaveLength(2)
    if (trust !== 'official') {
      await expect(
        verifier.stage(input, join(await createStage(), 'candidate.app')),
      ).rejects.toMatchObject({
        code:
          'current' in options && options.current === 'timeout'
            ? 'verification_failed'
            : 'install_blocked',
      })
      expect(calls.some((c) => c.executable.endsWith('ditto'))).toBe(false)
    }
  })
  it.each([
    [{ current: 'adhoc', dmgTeam: 'TEAM123456' }, 'publisher_mismatch'],
    [{ current: 'timeout', candidateTeam: 'TEAM123456' }, 'publisher_mismatch'],
    [{ currentTeam: 'TEAM123456', dmgTeam: 'H4NAWHF52C' }, 'current_publisher_mismatch'],
    [{ current: 'unsigned', candidateId: 'other.app' }, 'release_invalid'],
    [{ current: 'adhoc', bundleId: 'other.app' }, 'release_invalid'],
    [{ current: 'adhoc', version: '1.2.4' }, 'release_invalid'],
    [{ current: 'timeout', architecture: 'x86_64' }, 'unsupported_arch'],
    [{ current: 'adhoc', gatekeeper: 'open' }, 'verification_failed'],
    [{ current: 'unsigned', gatekeeper: 'execute' }, 'verification_failed'],
  ] as const)('rejects %j', async (options, code) => {
    const { verifier, input } = createFixture(options)
    await verifier.inspectInstallation('/helper')
    await expect(verifier.verify(input)).rejects.toMatchObject({ code })
  })
  it('accepts successful Gatekeeper assessments without relying on the source text', async () => {
    const { verifier, input, runCommand, calls } = createFixture()
    const original = runCommand.getMockImplementation()!
    runCommand.mockImplementation(async (command, args) => {
      const result = await original(command, args)
      return command.endsWith('spctl') ? { stdout: '', stderr: 'source=Developer ID' } : result
    })
    const destination = join(await createStage(), 'candidate.app')
    await expect(verifier.stage(input, destination)).resolves.toBe('H4NAWHF52C')
    const assessed = calls.filter((c) => c.executable.endsWith('spctl')).map((c) => c.args.at(-1))
    expect(assessed).toEqual([input.dmgPath, expect.stringContaining('/volume/'), destination])
    expect(calls.filter((c) => c.args.includes('--check-notarization'))).toEqual(
      assessed.map((path) => ({
        executable: '/usr/bin/codesign',
        args: ['--verify', '--strict', '--check-notarization', '-R', '=notarized', path],
      })),
    )
  })

  it.each(['dmg', 'app'])(
    'rejects an unnotarized %s even if Gatekeeper succeeds',
    async (target) => {
      const { verifier, input, runCommand, calls } = createFixture({ current: 'adhoc' })
      const original = runCommand.getMockImplementation()!
      runCommand.mockImplementation(async (command, args) => {
        if (args.includes('=notarized') && args.at(-1)?.endsWith('.' + target))
          throw Object.assign(Error('requirement failed'), { code: 3 })
        return original(command, args)
      })
      await expect(verifier.verify(input)).rejects.toMatchObject({
        code: 'verification_failed',
        diagnostic: { rejected: true, systemCode: 3 },
      })
      expect(calls.some((c) => c.args[0] === 'attach')).toBe(target === 'app')
      expect(calls.some((c) => c.args[0] === 'detach')).toBe(target === 'app')
    },
  )

  it('checks identity at startup and blocks staging on a failed full current App check', async () => {
    const { verifier, input, runCommand, calls } = createFixture()
    expect(await verifier.inspectInstallation('/helper')).toBe('official')
    expect(calls.some((c) => c.args.includes('--deep'))).toBe(false)
    expect(calls.some((c) => c.args.includes('--ignore-resources'))).toBe(true)
    const original = runCommand.getMockImplementation()!
    runCommand.mockImplementation(async (command, args) => {
      if (args.includes('--deep')) throw Object.assign(Error('invalid resource'), { code: 1 })
      return original(command, args)
    })
    await expect(
      verifier.stage(input, join(await createStage(), 'candidate.app')),
    ).rejects.toMatchObject({
      code: 'verification_failed',
      diagnostic: { step: '当前应用身份读取', systemCode: 1 },
    })
    expect(runCommand).toHaveBeenLastCalledWith('/usr/bin/codesign', [
      '--verify',
      '--deep',
      '--strict',
      '-R',
      expect.stringContaining('H4NAWHF52C'),
      '/Applications/CCLink Studio 开源版.app',
    ])
    expect(
      calls.some((c) => c.args.includes(input.dmgPath) || c.executable.endsWith('ditto')),
    ).toBe(false)
  })

  it.each(['plutil', 'ditto'])('treats %s exit 1 as incomplete', async (tool) => {
    const { verifier, input, runCommand } = createFixture()
    const original = runCommand.getMockImplementation()!
    runCommand.mockImplementation(async (command, args) => {
      if (command.endsWith('/' + tool)) throw Object.assign(Error('unavailable'), { code: 1 })
      return original(command, args)
    })
    const failure = await verifier
      .stage(input, join(await createStage(), 'candidate.app'))
      .catch((error: UpdateAssetVerificationError) => error)
    expect(failure).toMatchObject({ code: 'verification_failed', diagnostic: { systemCode: 1 } })
    expect(failure).not.toHaveProperty('diagnostic.rejected', true)
  })

  it.each([
    ['/Applications', true, null],
    [join(homedir(), 'Applications'), true, null],
    [join(homedir(), 'Downloads'), false, '下载'],
    [join(homedir(), 'Desktop'), false, '桌面'],
    ['/Volumes/test', false, '挂载卷'],
    ['/private/tmp/AppTranslocation/private', false, '当前所在文件夹'],
    ['/Applications-old', false, '当前所在文件夹'],
  ])('only reports the category for %s', (folder, inside, label) => {
    expect(installationLocation(join(folder, 'Studio.app'))).toEqual({
      installedInApplications: inside,
      currentAppFolderLabel: label,
    })
  })
})
