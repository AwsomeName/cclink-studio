import { constants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { readAuthorizedFile } from '../fs/authorized-file'
import type { FileService } from '../fs/file-service'
import type { ExternalToolProbeResult } from './external-tool-service'

const manifestLimit = 128 * 1024

function packageVersion(text: string): string {
  const { name, version, bin } = JSON.parse(text)
  if (
    name !== 'wrangler' ||
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version) ||
    !['bin/wrangler.js', './bin/wrangler.js'].includes(bin?.wrangler)
  )
    throw Error('Invalid Wrangler package')
  return version
}

// Opening settings must never execute a project's CLI, load its .env, or let npx fetch a package.
export async function probeWrangler(
  root: string | null,
  files: Pick<FileService, 'readBoundedUtf8' | 'resolveLocalFile'>,
  findOnPath: () => Promise<string | null>,
): Promise<ExternalToolProbeResult> {
  if (root) {
    const modules = join(root, 'node_modules')
    const pkg = join(modules, 'wrangler')
    const path = join(modules, '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
    try {
      const version = packageVersion(
        await files.readBoundedUtf8(join(pkg, 'package.json'), manifestLimit),
      )
      await files.resolveLocalFile(join(pkg, 'bin/wrangler.js'))
      await access(await files.resolveLocalFile(path), constants.X_OK)
      return {
        state: 'ready',
        path,
        version,
        detail: '当前项目已安装。仅检查安装文件，未执行命令或验证登录。',
      }
    } catch (cause) {
      if (
        (cause as NodeJS.ErrnoException).code !== 'ENOENT' ||
        (await exists(pkg)) ||
        (await exists(path))
      )
        return {
          state: 'unusable',
          path: pkg,
          detail: '当前项目的 Wrangler 安装不完整或路径不可用，请在项目中重新安装。',
        }
    }
  }

  const path = await findOnPath()
  if (!path || !isAbsolute(path) || /[/\\]node_modules[/\\]\.bin[/\\]/.test(path))
    return { state: 'missing', detail: '未检测到 Wrangler。可在本地项目中安装后重新检测。' }

  // A global npm launcher is a symlink to the actual package. Never run unknown PATH wrappers.
  try {
    const entry = await realpath(path)
    const pkg = dirname(dirname(entry))
    if (!entry.endsWith(join('wrangler', 'bin', 'wrangler.js'))) throw Error()
    const manifest = join(pkg, 'package.json')
    const { buffer } = await readAuthorizedFile(
      async (target) => {
        if ((await realpath(target)) !== manifest) throw Error()
        return manifest
      },
      manifest,
      manifestLimit,
    )
    return {
      state: 'ready',
      path,
      version: packageVersion(buffer.toString('utf8')),
      detail: '本机 PATH 中的版本。项目依赖需单独安装。',
    }
  } catch {
    return {
      state: 'unusable',
      path,
      detail: '找到本机命令，但未能核实 Wrangler 安装包。请在项目中安装。',
    }
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}
