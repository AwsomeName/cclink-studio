import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import {
  bundleParts,
  hostParts,
  hostRelease,
  verifyHostTree,
  verifyRegistryPackage,
} from './codexhost-bundle'
import { UserAppInstaller } from './user-app-installer'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'

it('pins the combined size and rejects altered npm archives before extraction', () => {
  expect(hostRelease.sizeBytes).toBe(EXTERNAL_TOOLS.codexhost.oneClickInstall?.sizeBytes)
  for (const part of hostParts)
    expect(() => verifyRegistryPackage(part, Buffer.from('invalid'))).toThrow('注册表签名')
})

it('rejects a receipt pointing outside the managed directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'host-receipt-'))
  try {
    await mkdir(join(root, 'receipts'))
    await writeFile(
      join(root, 'receipts/codexhost.json'),
      JSON.stringify({ toolId: 'codexhost', path: root }),
    )
    const installer = new UserAppInstaller({
      stateDir: root,
      studioDir: root,
      trash: async () => {
        throw Error('unexpected')
      },
    })
    await expect(installer.uninstall('codexhost')).rejects.toThrow('没有 Studio')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['uninstall', 'repair'])(
  'preserves a directory swapped during the %s idle check',
  async (action) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'host-ownership-')))
    try {
      const stateDir = join(root, 'external-tools')
      const path = join(stateDir, 'codexhost')
      await mkdir(path, { recursive: true })
      await mkdir(join(stateDir, 'receipts'))
      await writeFile(
        join(stateDir, 'receipts/codexhost.json'),
        JSON.stringify({
          path,
          toolId: 'codexhost',
          version: hostRelease.version,
          directoryId: (await lstat(path)).ino.toString(),
        }),
      )
      const trash = vi.fn(async () => {})
      const fetch = vi.fn(async () => {
        throw new Error('unexpected download')
      })
      const installer = new UserAppInstaller({
        stateDir,
        studioDir: root,
        trash,
        fetch,
        platform: { os: 'darwin', arch: 'arm64' },
        runCommand: async () => ({ stdout: '', stderr: '' }),
        beforeReplace: async () => {
          await rename(path, path + '.old')
          await mkdir(path)
        },
      })
      const result =
        action === 'uninstall'
          ? installer.uninstall('codexhost')
          : installer.install(hostRelease, new AbortController().signal, () => {})
      await expect(result).rejects.toThrow('安装目录已变化')
      expect(trash).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  },
)

const fixtures = process.env.CCLINK_HOST_PACKAGE_FIXTURES
it.runIf(!!fixtures)(
  'installs signed upstream packages with an isolated PATH and detects modifications',
  async () => {
    const root = await mkdtemp(join(fixtures!, 'profile-'))
    const trash = async (path: string) => {
      expect(path.startsWith(root + '/')).toBe(true)
      await rm(path, { recursive: true })
    }
    try {
      let inUse = false
      const installer = new UserAppInstaller({
        beforeReplace: async () => {
          if (inUse) throw Error('正在使用中')
        },
        stateDir: join(root, 'external-tools'),
        studioDir: root,
        trash,
        fetch: async (url) => {
          const part = bundleParts.find((p) => p.url === String(url))
          if (!part) throw Error('unexpected URL')
          return new Response(await readFile(join(fixtures!, part.name + '.tgz')))
        },
      })
      const receipt = await installer.install(hostRelease, new AbortController().signal, () => {})
      const node = join(receipt.path, 'bin/node')
      const cli = join(receipt.path, 'lib/node_modules/@codexhost/cli/bin/codexhost.js')
      const run = (args: string[]) =>
        promisify(execFile)(node, [cli, ...args], {
          cwd: root,
          env: { HOME: root, PATH: '/usr/bin:/bin' },
          timeout: 10000,
        })
      expect((await run(['--version'])).stdout.trim()).toBe(hostRelease.version)
      expect((await run(['autostart', 'status'])).stdout.trim()).toBe('off')
      await verifyHostTree(receipt.path)
      inUse = true
      await expect(installer.uninstall('codexhost')).rejects.toThrow('正在使用中')
      await expect(
        installer.install(hostRelease, new AbortController().signal, () => {}),
      ).rejects.toThrow('正在使用中')
      inUse = false
      await rename(receipt.path, receipt.path + '.old')
      await mkdir(receipt.path)
      await expect(installer.uninstall('codexhost')).rejects.toThrow('没有 Studio')
      await rm(receipt.path, { recursive: true })
      await rename(receipt.path + '.old', receipt.path)
      await writeFile(cli, 'damaged')
      await expect(verifyHostTree(receipt.path)).rejects.toThrow('文件缺失')
      await installer.install(hostRelease, new AbortController().signal, () => {})
      await verifyHostTree(receipt.path)
      await installer.uninstall('codexhost')
      expect(await installer.readReceipt('codexhost')).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  120000,
)
