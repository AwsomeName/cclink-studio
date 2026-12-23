import { createHash, verify } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import { extractNpmArchive } from '../runtime-components/npm-archive'
import { compareStableVersions } from '../update/version'
import type { UserAppRelease } from './user-app-installer'

export const hostTarget = 'external-tools/codexhost'
export const hostVersion = EXTERNAL_TOOLS.codexhost.oneClickInstall!.version

// A Studio rollback can leave a newer managed tree on disk. Its digest will
// differ from this build's pin, but that does not make it a repair candidate.
export function hostMaintenance(version: string) {
  let order: number
  try {
    order = compareStableVersions(version, hostVersion)
  } catch {
    return { installAction: 'blocked', detail: '安装记录中的版本无效，已保留原文件。' } as const
  }
  if (order > 0)
    return {
      installAction: 'blocked',
      detail: '已安装的 CodexHost 版本更高，请先更新 Studio。',
    } as const
  if (order < 0) return { installAction: 'update', detail: `可更新至 ${hostVersion}` } as const
  return { installAction: 'repair' } as const
}

const platform = 'cli-darwin-arm64'
const registry = 'registry.npmjs.org'
// https://registry.npmjs.org/-/npm/v1/keys · SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U
const registryKey = Buffer.from(
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==',
  'base64',
)

// Pinned dist.signatures for both packages. Verify the actual bytes, never a digest supplied at runtime.
export const hostParts = [
  {
    name: 'cli',
    sizeBytes: 8323,
    sha256: 'a2a1c8f25307346438ada9fcb61e42c52294db2b357cd0e5fa674dbc42357cd6',
    signature:
      'MEYCIQC7PJ91+DgOH4pPXWAMelOLECmqlGeqWd8SX5khLOx8pAIhAPeaJtWggjykNZpyFxg3n7NVzdEiyNvEYPul0dLh0Xks',
  },
  {
    name: platform,
    sizeBytes: 39177922,
    sha256: 'bfcead799dbe75952dcd130a4525f82eb33c7b3a4b8e5a6167d689641ecd8f0a',
    signature:
      'MEQCIEpx3B7pqvc62fNk9X+Qt2Yow0G70Tbg0O+apjtdSqfCAiBjjNdVSVoJhlSMd8Yj8i5wTZAcroSG7p0V2Gctc+uL4Q==',
  },
].map((part) => ({
  ...part,
  url: `https://${registry}/@codexhost/${part.name}/-/${part.name}-${hostVersion}.tgz`,
  hosts: [registry],
}))

// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt. The stock CLI also requires npm-cli.js.
const nodePart = {
  name: 'node',
  url: 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-arm64.tar.gz',
  hosts: ['nodejs.org'],
  sizeBytes: 53188409,
  sha256: 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
}
export const bundleParts: Array<(typeof hostParts)[number] | typeof nodePart> = [
  ...hostParts,
  nodePart,
]
export const hostRelease: UserAppRelease = {
  ...nodePart,
  toolId: 'codexhost',
  version: hostVersion,
  sizeBytes: bundleParts.reduce((sum, p) => sum + p.sizeBytes, 0),
  installedBytes: 260_000_000,
  // Digest of the complete extracted tree. Also checked on discovery before allowing execution.
  sha256: 'a0ed4413ad300caee2af0f13c55a17e66516d7db9aeab8887ef1b27832422b56',
  layout: { kind: 'npm-bundle', source: '.', target: hostTarget, binaries: ['bin/node'] },
  teamId: 'HX7739G8FX',
  runCheck: { paths: ['bin/node'], args: ['--version'] },
}
export function verifyRegistryPackage(part: (typeof hostParts)[number], bytes: Buffer) {
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  const signed = Buffer.from(`@codexhost/${part.name}@${hostVersion}:${integrity}`)
  if (
    !verify(
      'sha256',
      signed,
      { key: registryKey, format: 'der', type: 'spki' },
      Buffer.from(part.signature, 'base64'),
    )
  )
    throw new Error(`@codexhost/${part.name} 的 npm 注册表签名校验失败`)
}
export async function unpackHost(archives: string[], root: string) {
  const budget = { files: 0, bytes: 0 }
  for (const [i, part] of bundleParts.entries()) {
    if ('signature' in part) {
      verifyRegistryPackage(part, await readFile(archives[i]))
      await extractNpmArchive(
        archives[i],
        join(root, 'lib/node_modules/@codexhost', part.name),
        budget,
      )
    } else {
      await extractNpmArchive(
        archives[i],
        root,
        budget,
        (path) =>
          path === 'bin/node' || path === 'LICENSE' || path.startsWith('lib/node_modules/npm/'),
      )
    }
  }
}
export async function verifyHostTree(root: string) {
  const files: string[] = []
  let bytes = 0,
    entries = 0
  const invalid = new Error('CodexHost 文件缺失或与官方安装包不一致，请在组件管理中修复')
  if ((await realpath(root)) !== root) throw invalid
  async function visit(dir: string) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      if (++entries > 8000) throw invalid
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (entry.isFile()) files.push(path)
      else throw invalid
    }
  }
  await visit('')
  if (files.length !== 3044) throw invalid
  const tree = createHash('sha256')
  files.sort()
  for (let i = 0; i < files.length; i += 32) {
    const lines = await Promise.all(
      files.slice(i, i + 32).map(async (path) => {
        const file = join(root, path)
        const stat = await lstat(file)
        bytes += stat.size
        if (!stat.isFile() || bytes > hostRelease.installedBytes || stat.mode & 0o022) throw invalid
        return (
          path +
          '\0' +
          createHash('sha256')
            .update(await readFile(file))
            .digest('hex') +
          '\n'
        )
      }),
    )
    tree.update(lines.join(''))
  }
  if (tree.digest('hex') !== hostRelease.sha256) throw invalid
}
