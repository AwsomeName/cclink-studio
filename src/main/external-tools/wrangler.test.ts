import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { createExternalToolProbes } from './external-tool-probes'
import { ExternalToolService } from './external-tool-service'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import { userAppRelease } from './user-app-catalog'

describe('Wrangler external tool', () => {
  let dir: string
  let root: string
  let bin: string
  let launcher: string
  let service: ExternalToolService
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'wrangler-test-')))
    root = join(dir, 'workspace')
    bin = join(root, 'node_modules/.bin')
    launcher = join(bin, 'wrangler')
    await mkdir(bin, { recursive: true })
    vi.stubEnv('PATH', '')
    service = new ExternalToolService({
      probes: createExternalToolProbes({
        workspace: () => ({ workspacePath: root, generation: 1 }),
        files: new FileService({ getActiveWorkspace: () => root }),
        freecadPath: () => undefined,
        mediaRender: () => null,
        adbBridge: () => {
          throw Error('unexpected adb')
        },
      }),
      openWebsite: async () => undefined,
    })
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })
  const check = () => service.check('wrangler')

  async function install(base: string, version: string) {
    const pkg = join(base, 'node_modules/wrangler')
    const entry = join(pkg, 'bin/wrangler.js')
    await mkdir(join(pkg, 'bin'), { recursive: true })
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ name: 'wrangler', version, bin: { wrangler: './bin/wrangler.js' } }),
    )
    await writeFile(entry, '#!/bin/sh\n/usr/bin/touch "' + join(dir, 'executed') + '"\n', {
      mode: 0o755,
    })
    return entry
  }
  async function globalInstall(...before: string[]) {
    const path = join(dir, 'wrangler')
    await symlink(await install(dir, '4.175.0'), path)
    vi.stubEnv('PATH', [...before, dir].join(delimiter))
    return path
  }

  it('detects only a matching launcher, never runs it or falls back on a damaged install', async () => {
    expect((await check()).state).toBe('missing')
    expect(userAppRelease('wrangler')).toBeNull()
    const entry = await install(root, '4.177.0')
    await globalInstall()
    expect((await check()).state).toBe('unusable')
    await symlink(entry, launcher)
    expect(await check()).toMatchObject({ state: 'ready', version: '4.177.0', path: launcher })
    await unlink(launcher)
    await symlink(await install(join(root, 'other'), '4.120.0'), launcher)
    expect(await check()).toMatchObject({ state: 'unusable', version: null })
    await unlink(launcher)
    await symlink(entry, launcher)
    await writeFile(join(root, 'node_modules/wrangler/package.json'), '{"name":"other"}')
    expect((await check()).state).toBe('unusable')
    await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('accepts a pnpm shim for this package only and rejects broken or mixed targets', async () => {
    await install(root, '4.177.0')
    const invoke = 'exec node "$basedir/../wrangler/bin/wrangler.js" "$@"'
    for (const [script, state] of [
      ['exit 1', 'unusable'],
      [invoke + '\nexec node "$basedir/../other/bin/wrangler.js" "$@"', 'unusable'],
      [invoke, 'ready'],
    ]) {
      await writeFile(launcher, '#!/bin/sh\n' + script + '\n', { mode: 0o755 })
      expect((await check()).state).toBe(state)
    }
  })

  it('resolves both pnpm launch branches to the linked workspace package', async () => {
    const pkg = join(root, 'linked/node_modules/wrangler')
    await install(join(root, 'linked'), '4.120.0')
    await symlink(pkg, join(root, 'node_modules/wrangler'), 'dir')
    const target = '"$basedir/../../linked/node_modules/wrangler/bin/wrangler.js" "$@"'
    await writeFile(
      launcher,
      [
        '#!/bin/sh',
        'if [ -x "$basedir/node" ]; then',
        '  exec "$basedir/node"  ' + target,
        'else',
        '  exec node  ' + target,
        'fi',
      ].join('\n'),
      { mode: 0o755 },
    )
    expect(await check()).toMatchObject({ state: 'ready', version: '4.120.0' })
  })

  it.each(['package', 'launcher', 'outside'])(
    'never masks a broken %s link with a global copy',
    async (kind) => {
      await globalInstall()
      if (kind === 'launcher') await symlink('../wrangler/bin/wrangler.js', launcher)
      else
        await symlink(
          join(dir, kind === 'outside' ? 'node_modules/wrangler' : 'missing'),
          join(root, 'node_modules/wrangler'),
          'dir',
        )
      expect(await check()).toMatchObject({ state: 'unusable', version: null })
    },
  )

  it('skips foreign .bin entries and unknown wrappers before a valid npm PATH install', async () => {
    const foreign = join(dir, 'other/node_modules/.bin')
    const wrapper = join(dir, 'shims')
    await mkdir(foreign, { recursive: true })
    await mkdir(wrapper)
    await writeFile(join(wrapper, 'wrangler'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await symlink(await install(join(dir, 'other'), '4.130.0'), join(foreign, 'wrangler'))
    vi.stubEnv('PATH', foreign)
    expect((await check()).state).toBe('missing')
    const path = await globalInstall(foreign, wrapper)
    expect(await check()).toMatchObject({ state: 'ready', path, version: '4.175.0' })
    vi.stubEnv('PATH', wrapper)
    expect((await check()).state).toBe('unusable')
  })

  it.each([
    ['pnpm@11.5.0', 'pnpm-lock.yaml', 'pnpm install --frozen-lockfile'],
    ['', 'package-lock.json', 'npm ci'],
    ['yarn@4.5.0', 'yarn.lock', 'yarn install --immutable'],
    ['yarn@1.22.0', 'yarn.lock', 'yarn install --frozen-lockfile'],
    ['', 'bun.lock', 'bun install --frozen-lockfile'],
    ['pnpm@11.5.0', '', 'pnpm install'],
  ])(
    'restores declared dependencies with %s %s without changing the requested version',
    async (manager, lock, command) => {
      await globalInstall()
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({
          packageManager: manager || undefined,
          devDependencies: { wrangler: '4.110.0' },
        }),
      )
      if (lock) await writeFile(join(root, lock), '')
      expect(await check()).toMatchObject({ state: 'missing', installCommand: command })
      await symlink(await install(root, '4.110.0'), launcher)
      expect(await check()).toMatchObject({ state: 'ready', installCommand: command })
    },
  )

  it('selects a fixed add command and suppresses ambiguous or untrusted guidance', async () => {
    expect(EXTERNAL_TOOLS.wrangler.installCommand).toBeUndefined()
    expect((await check()).installCommand).toBe('npm install --save-dev wrangler')
    await writeFile(join(root, 'pnpm-lock.yaml'), '')
    expect((await check()).installCommand).toBe('pnpm add -D wrangler')
    await writeFile(join(root, 'yarn.lock'), '')
    expect((await check()).installCommand).toBeUndefined()
    await unlink(join(root, 'yarn.lock'))
    for (const text of [
      '{',
      '{"packageManager":"pnpm; echo wrong"}',
      '{"packageManager":"npm@10.0.0"}',
    ]) {
      await writeFile(join(root, 'package.json'), text)
      expect((await check()).installCommand).toBeUndefined()
    }
  })
})
