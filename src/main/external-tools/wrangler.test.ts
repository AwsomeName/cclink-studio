import { execFileSync } from 'node:child_process'
import {
  access,
  chmod,
  constants,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { createExternalToolProbes } from './external-tool-probes'
import { ExternalToolService } from './external-tool-service'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import { userAppRelease } from './user-app-catalog'
import { shimTargets } from './wrangler-shim'

describe('Wrangler external tool', () => {
  let dir: string
  let root: string
  let bin: string
  let launcher: string
  let runtime: string
  let service: ExternalToolService
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'wrangler-test-')))
    root = join(dir, 'workspace')
    bin = join(root, 'node_modules/.bin')
    launcher = join(bin, 'wrangler')
    await mkdir(bin, { recursive: true })
    runtime = join(dir, 'runtime')
    await mkdir(runtime)
    await symlink(process.execPath, join(runtime, 'node'))
    vi.stubEnv('PATH', runtime)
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
    await writeFile(
      entry,
      '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(' +
        JSON.stringify(join(dir, 'executed')) +
        ', "")\n',
      {
        mode: 0o755,
      },
    )
    return entry
  }
  async function globalInstall(...before: string[]) {
    const path = join(dir, 'wrangler')
    await symlink(await install(dir, '4.175.0'), path)
    vi.stubEnv('PATH', [...before, dir, runtime].join(delimiter))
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

  it('reports an incompatible project version even with a working global install', async () => {
    await globalInstall()
    await symlink(await install(root, '4.120.0'), launcher)
    const devDependencies = { wrangler: '4.110.0' }
    await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies }))
    await writeFile(
      join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': { devDependencies }, 'node_modules/wrangler': { version: '4.110.0' } },
      }),
    )
    expect(await check()).toMatchObject({
      state: 'unusable',
      path: launcher,
      version: '4.120.0',
      detail: expect.stringContaining('项目声明'),
      installCommand: 'npm ci',
    })
    await writeFile(join(root, 'yarn.lock'), '')
    expect(await check()).toMatchObject({ state: 'unusable' })
    expect((await check()).installCommand).toBeUndefined()
  })

  it.each([
    ['dependencies', '^4.110.0', 'ready'],
    ['optionalDependencies', '~4.110.0', 'unusable'],
    ['peerDependencies', '>=4.119 <5 || ^6', 'ready'],
    ['devDependencies', 'npm:wrangler@^3', 'unusable'],
    ['dependencies', 'latest', 'unusable'],
    ['dependencies', null, 'unusable'],
  ])('checks %s version %s against the installed version', async (field, spec, state) => {
    await symlink(await install(root, '4.120.0'), launcher)
    await writeFile(join(root, 'package.json'), JSON.stringify({ [field]: { wrangler: spec } }))
    expect((await check()).state).toBe(state)
  })

  const basedir = 'basedir=$(dirname "$0")'
  const invoke = 'exec node "$basedir/../wrangler/bin/wrangler.js" "$@"'
  const localNodeShim = [
    '#!/bin/sh',
    basedir,
    'if [ -x "$basedir/node" ]; then',
    invoke.replace('node ', '"$basedir/node" '),
    'else',
    invoke,
    'fi',
  ].join('\n')

  async function installLauncher(kind: string) {
    const global = await globalInstall()
    if (kind === 'PATH') return realpath(global)
    const entry = await install(root, '4.120.0')
    if (kind === 'pnpm')
      await writeFile(launcher, ['#!/bin/sh', basedir, invoke].join('\n'), { mode: 0o755 })
    else await symlink(entry, launcher)
    return entry
  }

  it.each(['project', 'PATH'])(
    'checks the CLI loaded by the official %s launcher and recovers',
    async (kind) => {
      const entry = await installLauncher(kind)
      await writeFile(entry, '#!/usr/bin/env node\nrequire("../wrangler-dist/cli.js")\n')
      const cli = join(dirname(entry), '../wrangler-dist/cli.js')
      expect((await check()).state).toBe('unusable')
      await mkdir(dirname(cli))
      await writeFile(cli, '')
      expect((await check()).state).toBe('unusable')
      await writeFile(cli, 'console.log("ok")')
      expect((await check()).state).toBe('ready')
      await unlink(cli)
      await symlink(entry, cli)
      expect((await check()).state).toBe('unusable')
    },
  )

  it.each(['npm', 'pnpm', 'PATH'])(
    'requires a usable Node for the selected %s launcher',
    async (kind) => {
      const entry = await installLauncher(kind)
      vi.stubEnv('PATH', dir)
      expect(await check()).toMatchObject({
        state: 'unusable',
        detail: expect.stringContaining('Node'),
      })
      const node = join(dir, 'node')
      await writeFile(node, 'damaged node\n', { mode: 0o755 })
      expect((await check()).state).toBe('unusable')
      await unlink(node)
      await symlink(process.execPath, node)
      expect((await check()).state).toBe('ready')
      await writeFile(entry, '#!' + join(dir, 'missing/node') + '\nconsole.log(1)')
      // A shim calls node explicitly, so the JS file's shebang does not choose its runtime.
      expect((await check()).state).toBe(kind === 'pnpm' ? 'ready' : 'unusable')
    },
  )

  it.each(['npm', 'pnpm', 'PATH'])(
    'rejects a native non-Node executable selected by %s and detects recovery',
    async (kind) => {
      await installLauncher(kind)
      const node = join(kind === 'pnpm' ? bin : dir, 'node')
      if (kind === 'pnpm') await writeFile(launcher, localNodeShim)
      await writeFile(node, await readFile('/usr/bin/false'), { flag: 'wx', mode: 0o755 })
      await access(node, constants.X_OK)
      expect(await check()).toMatchObject({
        state: 'unusable',
        detail: expect.stringContaining('Node'),
      })
      await unlink(node)
      expect((await check()).state).toBe('ready')
      await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('keeps npm precedence across conflicting locks and suppresses ambiguous commands', async () => {
    await symlink(await install(root, '4.120.0'), launcher)
    const pkg = {
      packageManager: 'npm@10.9.7',
      dependencies: { wrangler: '^4' },
      devDependencies: { wrangler: '^3' },
    }
    await writeFile(join(root, 'package.json'), JSON.stringify(pkg))
    await writeFile(
      join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': pkg, 'node_modules/wrangler': { version: '3.1.0' } },
      }),
    )
    expect(await check()).toMatchObject({ state: 'unusable', installCommand: 'npm ci' })
    await writeFile(join(root, 'yarn.lock'), '')
    const conflict = await check()
    expect(conflict.state).toBe('unusable')
    expect(conflict.installCommand).toBeUndefined()
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ ...pkg, packageManager: undefined }),
    )
    expect((await check()).state).toBe('unusable')
    await unlink(join(root, 'yarn.lock'))
    expect(await check()).toMatchObject({ state: 'unusable', installCommand: 'npm ci' })
  })

  it.each(['package-lock.json', 'npm-shrinkwrap.json'])(
    'reserves npm ci for a matching %s',
    async (lock) => {
      const pkg = { devDependencies: { wrangler: '^4.110.0' } }
      await writeFile(join(root, 'package.json'), JSON.stringify(pkg))
      const writeLock = (packages: object) =>
        writeFile(join(root, lock), JSON.stringify({ lockfileVersion: 3, packages }))
      for (const packages of [
        { '': {} },
        { '': pkg },
        { '': pkg, 'node_modules/wrangler': { version: '3.0.0' } },
        {
          '': { devDependencies: { wrangler: '^3' } },
          'node_modules/wrangler': { version: '4.120.0' },
        },
      ]) {
        await writeLock(packages)
        expect(await check()).toMatchObject({
          state: 'missing',
          installCommand: 'npm install',
          detail: expect.stringContaining('锁文件'),
        })
      }
      await writeLock({ '': pkg, 'node_modules/wrangler': { version: '4.120.0' } })
      expect((await check()).installCommand).toBe('npm ci')
      await writeFile(join(root, lock), '{')
      expect((await check()).installCommand).toBeUndefined()
    },
  )

  function pnpmLock(specifier: string, version: string) {
    return [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    devDependencies:',
      '      wrangler:',
      '        specifier: ' + specifier,
      '        version: ' + version,
    ].join('\n')
  }

  it('checks the pnpm root importer before suggesting a frozen install', async () => {
    const lock = join(root, 'pnpm-lock.yaml')
    const manifest = join(root, 'package.json')
    const pkg = { devDependencies: { wrangler: '^4' } }
    await writeFile(manifest, JSON.stringify(pkg))
    const synced = pnpmLock('^4', '4.120.0(typescript@5.9.3)')
    for (const text of [
      "lockfileVersion: '9.0'\nimporters:\n  .: {}",
      pnpmLock('^3', '3.1.0'),
      pnpmLock('^4', '3.1.0'),
      synced.replace('devDependencies:', 'dependencies:'),
      synced + '\n      extra: {specifier: ^1, version: 1.0.0}',
    ]) {
      await writeFile(lock, text)
      expect(await check()).toMatchObject({
        state: 'missing',
        installCommand: 'pnpm install --no-frozen-lockfile',
        detail: expect.stringContaining('可能更新锁文件'),
      })
    }
    await writeFile(lock, synced + '\n  packages/app: {}')
    expect((await check()).installCommand).toBe('pnpm install --frozen-lockfile')
    await writeFile(manifest, JSON.stringify({ ...pkg, dependencies: { extra: '^1' } }))
    expect((await check()).installCommand).toBe('pnpm install --no-frozen-lockfile')
    await writeFile(manifest, JSON.stringify(pkg))
    expect((await check()).installCommand).toBe('pnpm install --frozen-lockfile')
  })

  it('recognizes a standalone pnpm 6.0 lock and rechecks local paths', async () => {
    const spec = 'file:./source'
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        devDependencies: { wrangler: spec },
        peerDependencies: { wrangler: '^4' },
      }),
    )
    const writeLock = (target: string) =>
      writeFile(
        join(root, 'pnpm-lock.yaml'),
        [
          "lockfileVersion: '6.0'",
          'devDependencies:',
          '  wrangler:',
          '    specifier: ' + spec,
          '    version: file:' + target,
          'packages: {}',
        ].join('\n'),
      )
    await writeLock('other')
    expect((await check()).installCommand).toBe('pnpm install --no-frozen-lockfile')
    await writeLock('source')
    expect((await check()).installCommand).toBe('pnpm install --frozen-lockfile')
  })

  it('withholds pnpm commands for unreadable locks without hiding the installed version', async () => {
    await symlink(await install(root, '4.120.0'), launcher)
    await writeFile(join(root, 'package.json'), '{"devDependencies":{"wrangler":"^4"}}')
    for (const text of ['', 'importers: [', pnpmLock('^4', '4.120.0').replace('9.0', '99.0')]) {
      await writeFile(join(root, 'pnpm-lock.yaml'), text)
      const result = await check()
      expect(result).toMatchObject({ state: 'ready', version: '4.120.0' })
      expect(result.installCommand).toBeUndefined()
    }
  })

  it('checks the npm file: lock link before suggesting a clean install', async () => {
    const pkg = { devDependencies: { wrangler: 'file:./source' } }
    await writeFile(join(root, 'package.json'), JSON.stringify(pkg))
    const writeLock = (resolved: string) =>
      writeFile(
        join(root, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            '': pkg,
            source: { name: 'wrangler', version: '4.120.0' },
            'node_modules/wrangler': { link: true, resolved },
          },
        }),
      )
    await writeLock('other')
    expect((await check()).installCommand).toBe('npm install')
    await writeLock('source')
    expect((await check()).installCommand).toBe('npm ci')
  })

  it('uses shrinkwrap first and rechecks the legacy lock when it is removed', async () => {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ devDependencies: { wrangler: '^4' } }),
    )
    const legacy = (version: string) =>
      JSON.stringify({ lockfileVersion: 1, dependencies: { wrangler: { version } } })
    const shrinkwrap = join(root, 'npm-shrinkwrap.json')
    await writeFile(join(root, 'package-lock.json'), legacy('4.120.0'))
    await writeFile(shrinkwrap, legacy('3.0.0'))
    expect((await check()).installCommand).toBe('npm install')
    await unlink(shrinkwrap)
    expect((await check()).installCommand).toBe('npm ci')
  })

  it.each(['npm', 'pnpm', 'PATH'])(
    'rejects a damaged %s entry without executing it',
    async (kind) => {
      const entry = await installLauncher(kind)
      expect((await check()).state).toBe('ready')
      for (const body of [
        '',
        '#!/usr/bin/env node\n  ',
        '#!/missing-node\nconsole.log(1)',
        '#!/usr/bin/env node\n\0',
      ]) {
        await writeFile(entry, body)
        expect(await check()).toMatchObject({ state: 'unusable', version: null })
      }
      await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('validates the local Node branch only when the shim selects it', async () => {
    await install(root, '4.120.0')
    await globalInstall()
    const node = join(bin, 'node')
    await writeFile(launcher, localNodeShim, { mode: 0o755 })
    await mkdir(node)
    expect((await check()).state).toBe('unusable')
    await rm(node, { recursive: true })
    await writeFile(node, '', { mode: 0o755 })
    expect((await check()).state).toBe('unusable')
    await writeFile(node, 'not executable format\n')
    expect((await check()).state).toBe('unusable')
    await writeFile(node, '#!/bin/sh\nexit 1\n')
    expect((await check()).state).toBe('unusable')
    await chmod(node, 0o644)
    expect((await check()).state).toBe('ready')
    await writeFile(node, '#!/bin/sh\nexec node "$@"\n')
    await chmod(node, 0o755)
    expect((await check()).state).toBe('ready')
    await rm(node)
    await mkdir(node)
    await writeFile(launcher, ['#!/bin/sh', basedir, invoke].join('\n'))
    expect((await check()).state).toBe('ready')
  })

  it('matches file: directory copies by package and entry, while link: requires the same target', async () => {
    const source = dirname(dirname(await install(join(root, 'local'), '4.120.0')))
    const copy = join(root, 'node_modules/.pnpm/wrangler@file+local/node_modules/wrangler')
    await cp(source, copy, { recursive: true })
    await symlink(copy, join(root, 'node_modules/wrangler'), 'dir')
    await writeFile(launcher, ['#!/bin/sh', basedir, invoke].join('\n'), { mode: 0o755 })
    await writeFile(
      join(root, 'pnpm-lock.yaml'),
      pnpmLock('file:./local/node_modules/wrangler', 'file:local/node_modules/wrangler'),
    )
    const declare = (protocol: string) =>
      writeFile(
        join(root, 'package.json'),
        JSON.stringify({
          devDependencies: { wrangler: protocol + './local/node_modules/wrangler' },
        }),
      )
    await declare('file:')
    expect(await check()).toMatchObject({
      state: 'ready',
      version: '4.120.0',
      installCommand: 'pnpm install --frozen-lockfile',
    })
    await declare('link:')
    expect((await check()).state).toBe('unusable')
    await declare('file:')
    await install(join(root, 'local'), '4.121.0')
    expect((await check()).state).toBe('unusable')
    await install(join(root, 'local'), '4.120.0')
    await writeFile(
      join(source, 'bin/wrangler.js'),
      '#!/usr/bin/env node\nconsole.log("different")\n',
    )
    expect((await check()).state).toBe('unusable')
  })

  it.each([
    ['npm', { devDependencies: '4.120.0', peerDependencies: '^3' }, 'ready'],
    ['npm', { devDependencies: '^3', peerDependencies: '^4' }, 'unusable'],
    ['pnpm', { dependencies: '^4', peerDependencies: '^3' }, 'ready'],
    ['npm', { optionalDependencies: '^4', dependencies: '^3' }, 'ready'],
    ['npm', { devDependencies: '^4', dependencies: '^3' }, 'ready'],
    ['pnpm', { devDependencies: '^4', dependencies: '^3' }, 'unusable'],
    ['pnpm', { peerDependencies: '^3' }, 'unusable'],
  ] as const)(
    'uses the effective %s dependency in %j',
    async (packageManager, declarations, state) => {
      await symlink(await install(root, '4.120.0'), launcher)
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({
          packageManager,
          ...Object.fromEntries(
            Object.entries(declarations).map(([key, wrangler]) => [key, { wrangler }]),
          ),
        }),
      )
      expect(await check()).toMatchObject({ state, installCommand: packageManager + ' install' })
    },
  )

  it.each([
    ['missing basedir', [invoke]],
    ['early exit', [basedir, 'exit 1', invoke]],
    ['wrong base', ['basedir=/tmp', invoke]],
    ['reassigned base', [basedir, 'basedir=/tmp', invoke]],
    ['wrong interpreter', [basedir, invoke], '#!/bin/false'],
    ['two calls', [basedir, invoke, invoke]],
    ['unfinished branch', [basedir, 'if [ -x "$basedir/node" ]; then', invoke]],
    [
      'mixed targets',
      [
        basedir,
        'if [ -x "$basedir/node" ]; then',
        invoke.replace('node ', '"$basedir/node" ').replace('wrangler/', 'other/'),
        'else',
        invoke,
        'fi',
      ],
    ],
  ] as const)(
    'rejects a broken launcher with %s',
    async (_, lines, header: string = '#!/bin/sh') => {
      await install(root, '4.177.0')
      await globalInstall()
      await writeFile(launcher, [header, ...lines].join('\n') + '\n', { mode: 0o755 })
      expect((await check()).state).toBe('unusable')
      await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('accepts a runnable shim without executing it during detection', async () => {
    await install(root, '4.177.0')
    await writeFile(launcher, ['#!/bin/sh', basedir, invoke].join('\n') + '\n', { mode: 0o755 })
    expect((await check()).state).toBe('ready')
    const marker = join(dir, 'executed')
    await expect(realpath(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    // Run only our temporary fixture to prove the positive example actually starts.
    execFileSync(launcher, {
      env: { PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) },
      timeout: 5000,
    })
    expect(await realpath(marker)).toBe(marker)
  })

  it('checks complete npm and pnpm Windows launchers including the base and both branches', () => {
    const target = '..\\wrangler\\bin\\wrangler.js'
    const npm = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\' +
        target +
        '" %*',
    ].join('\r\n')
    const pnpm = [
      '@SETLOCAL',
      '@IF NOT DEFINED NODE_PATH (',
      '  @SET "NODE_PATH=C:\\example"',
      ') ELSE (',
      '  @SET "NODE_PATH=C:\\example;%NODE_PATH%"',
      ')',
      '@IF EXIST "%~dp0\\node.exe" (',
      '  "%~dp0\\node.exe"  "%~dp0\\' + target + '" %*',
      ') ELSE (',
      '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
      '  node  "%~dp0\\' + target + '" %*',
      ')',
    ].join('\r\n')
    expect(shimTargets(npm, true)).toEqual({ targets: [target], localNode: 'node.exe' })
    expect(shimTargets(pnpm, true)).toEqual({ targets: [target, target], localNode: 'node.exe' })
    expect(() => shimTargets(npm.replace('CALL :find_dp0', 'EXIT 1'), true)).toThrow()
    expect(() => shimTargets(pnpm.replace('  node ', '  echo '), true)).toThrow()
  })

  it('resolves both pnpm launch branches to the linked workspace package', async () => {
    const pkg = join(root, 'linked/node_modules/wrangler')
    await install(join(root, 'linked'), '4.120.0')
    await symlink(pkg, join(root, 'node_modules/wrangler'), 'dir')
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        devDependencies: { wrangler: 'link:./linked/node_modules/wrangler' },
      }),
    )
    const target = '"$basedir/../../linked/node_modules/wrangler/bin/wrangler.js" "$@"'
    await writeFile(
      launcher,
      [
        '#!/bin/sh',
        'basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")',
        'case `uname` in',
        '    *CYGWIN*|*MINGW*|*MSYS*)',
        '        if command -v cygpath > /dev/null 2>&1; then',
        '            basedir=`cygpath -w "$basedir"`',
        '        fi',
        '    ;;',
        'esac',
        'if [ -z "$NODE_PATH" ]; then',
        '  export NODE_PATH="/example/node_modules"',
        'else',
        '  export NODE_PATH="/example/node_modules:$NODE_PATH"',
        'fi',
        'if [ -x "$basedir/node" ]; then',
        '  exec "$basedir/node"  ' + target,
        'else',
        '  exec node  ' + target,
        'fi',
        '# cmd-shim-target=' + join(pkg, 'bin/wrangler.js'),
      ].join('\n'),
      { mode: 0o755 },
    )
    expect(await check()).toMatchObject({ state: 'ready', version: '4.120.0' })
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        devDependencies: { wrangler: 'link:./another' },
      }),
    )
    expect((await check()).state).toBe('unusable')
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

  it.each(['directory', 'executable'])(
    'skips a PATH %s symlink through another project’s .bin',
    async (kind) => {
      const other = join(dir, 'other')
      const foreign = join(other, 'node_modules/.bin')
      const alias = join(dir, 'alias')
      await mkdir(foreign, { recursive: true })
      await symlink(await install(other, '4.130.0'), join(foreign, 'wrangler'))
      if (kind === 'directory') await symlink(foreign, alias, 'dir')
      else {
        await mkdir(alias)
        await symlink('../other/node_modules/.bin/wrangler', join(alias, 'wrangler'))
      }
      vi.stubEnv('PATH', alias)
      expect((await check()).state).toBe('missing')
      const path = await globalInstall(alias)
      expect(await check()).toMatchObject({ state: 'ready', path, version: '4.175.0' })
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
      if (lock)
        await writeFile(
          join(root, lock),
          lock === 'package-lock.json'
            ? JSON.stringify({
                lockfileVersion: 3,
                packages: {
                  '': { devDependencies: { wrangler: '4.110.0' } },
                  'node_modules/wrangler': { version: '4.110.0' },
                },
              })
            : lock === 'pnpm-lock.yaml'
              ? pnpmLock('4.110.0', '4.110.0')
              : '',
        )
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
