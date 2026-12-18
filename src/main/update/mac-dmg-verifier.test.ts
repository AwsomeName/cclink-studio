import { promises as fs } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MacDmgVerifier, UpdateAssetVerificationError } from './mac-dmg-verifier'

const cleanupPaths: string[] = []

afterEach(async () => {
  await Promise.all(
    cleanupPaths.splice(0).map((path) => fs.rm(path, { recursive: true, force: true })),
  )
})

interface FixtureOptions {
  currentTeam?: string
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
  const currentTeam = options.currentTeam ?? 'TEAM123456'
  const candidateTeam = options.candidateTeam ?? currentTeam
  const version = options.version ?? '1.2.3'
  const architecture = options.architecture ?? 'arm64'
  const bundleId = options.bundleId ?? 'com.cclink.studio'
  const candidateCount = options.candidateCount ?? 1

  const runCommand = vi.fn(async (executable: string, args: string[]) => {
    calls.push({ executable, args })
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
        path === currentAppBundlePath || path.endsWith('.dmg') ? currentTeam : candidateTeam
      const identifier = path.endsWith('.dmg') ? 'studio-arm64' : bundleId
      const authority = team ? 'Authority=Developer ID Application: Example Publisher' : ''
      return {
        stdout: '',
        stderr: `Identifier=${identifier}\nTeamIdentifier=${team}\n${authority}\n`,
      }
    }
    if (executable === '/usr/bin/plutil') {
      const key = args[args.indexOf('-extract') + 1]
      const values: Record<string, string> = {
        CFBundleIdentifier: bundleId,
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
      const root = await fs.mkdtemp('/private/tmp/cclink-verifier-stage-')
      cleanupPaths.push(root)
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
    const root = await fs.mkdtemp('/private/tmp/cclink-verifier-stage-')
    cleanupPaths.push(root)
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
    const root = await fs.mkdtemp('/private/tmp/cclink-verifier-stage-')
    cleanupPaths.push(root)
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
    const stage = await fs.mkdtemp('/private/tmp/cclink-verifier-stage-')
    cleanupPaths.push(stage)
    const destination = `${stage}/candidate.app`
    expect(await fixture.verifier.stage(fixture.input, destination)).toBe('TEAM123456')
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
    const fixture = createFixture({ currentTeam: '' })

    const failure = await fixture.verifier.verify(fixture.input).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(UpdateAssetVerificationError)
    expect(failure).toMatchObject({
      code: 'install_blocked',
      diagnostic: { step: '当前应用身份读取' },
    })
    expect(fixture.runCommand).not.toHaveBeenCalledWith(
      '/usr/bin/hdiutil',
      expect.arrayContaining(['attach']),
    )
  })
})
