import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../fs/file-service'
import { probeWrangler } from './wrangler'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import { userAppRelease } from './user-app-catalog'

describe('Wrangler external tool', () => {
  let dir: string
  let root: string
  const files = new FileService({ getActiveWorkspace: () => root })
  const missing = async () => null
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'wrangler-test-')))
    root = join(dir, 'workspace')
    await mkdir(root)
  })
  afterEach(async () => rm(dir, { recursive: true, force: true }))

  async function install(base: string, version: string) {
    const pkg = join(base, 'node_modules/wrangler')
    const entry = join(pkg, 'bin/wrangler.js')
    await mkdir(join(pkg, 'bin'), { recursive: true })
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ name: 'wrangler', version, bin: { wrangler: './bin/wrangler.js' } }),
    )
    await writeFile(entry, '#!/bin/sh\ntouch "' + join(dir, 'executed') + '"\n', { mode: 0o755 })
    return entry
  }

  it('detects a local installation without launching project code or accepting a damaged copy', async () => {
    expect((await probeWrangler(root, files, missing)).state).toBe('missing')
    expect(EXTERNAL_TOOLS.wrangler.installCommand).toBe('npm install --save-dev wrangler@latest')
    expect(userAppRelease('wrangler')).toBeNull()
    const entry = await install(root, '4.177.0')
    const global = vi.fn(async () => join(dir, 'wrangler'))
    expect((await probeWrangler(root, files, global)).state).toBe('unusable')
    const bin = join(root, 'node_modules/.bin')
    await mkdir(bin)
    const path = join(bin, process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
    await symlink(entry, path)
    expect(await probeWrangler(root, files, global)).toMatchObject({
      state: 'ready',
      version: '4.177.0',
      path,
    })
    await writeFile(join(root, 'node_modules/wrangler/package.json'), '{"name":"other"}')
    expect((await probeWrangler(root, files, global)).state).toBe('unusable')
    expect(global).not.toHaveBeenCalled()
    await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('identifies a global npm install separately and rejects workspace links outside the root', async () => {
    const entry = await install(dir, '4.175.0')
    const path = join(dir, 'wrangler')
    await symlink(entry, path)
    const global = async () => path
    expect(await probeWrangler(null, files, global)).toMatchObject({
      state: 'ready',
      version: '4.175.0',
      path,
    })
    await mkdir(join(root, 'node_modules'))
    await symlink(join(dir, 'node_modules/wrangler'), join(root, 'node_modules/wrangler'), 'dir')
    expect((await probeWrangler(root, files, global)).state).toBe('unusable')
    expect(
      (await probeWrangler(null, files, async () => join(root, 'node_modules/.bin/wrangler')))
        .state,
    ).toBe('missing')
    await expect(realpath(join(dir, 'executed'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
