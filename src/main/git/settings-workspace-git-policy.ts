import { realpath } from 'node:fs/promises'
import { basename, resolve, sep } from 'node:path'
import type { GitAuthentication } from '../git-backup/git-executor'
import { scanDeclarativeSettingsSecrets } from '../settings/settings-security-guards'
import { containsBriefSecretText, containsObviousSecretText } from './cclink-studio-path-policy'

const MAX_INSPECTED_SETTINGS_FILES = 500
const MAX_INSPECTED_SETTINGS_COMMITS = 500
const MAX_SETTINGS_BLOB_BYTES = 1024 * 1024

export interface SettingsGitPolicyRunner {
  readPolicyBlob?(cwd: string, spec: string): Promise<string>
  run(
    cwd: string,
    args: string[],
    authentication?: GitAuthentication,
  ): Promise<{ stdout: string; stderr: string }>
}

async function readPolicyBlob(
  runner: SettingsGitPolicyRunner,
  root: string,
  spec: string,
): Promise<string> {
  if (runner.readPolicyBlob) return runner.readPolicyBlob(root, spec)
  return (await runner.run(root, ['--no-replace-objects', 'cat-file', 'blob', spec])).stdout
}

function splitNullPaths(output: string): string[] {
  return output.split('\0').filter(Boolean)
}

function normalizeGitPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '')
}

/**
 * 判断目标 Git 仓库是否为 `~/CCLink Studio/设置` 固定设置空间（或包含该空间的父级仓库）。
 */
export async function isSettingsFixedWorkspaceRepository(
  repositoryRoot: string,
  settingsWorkspacePath: string | null | undefined,
): Promise<boolean> {
  if (!settingsWorkspacePath) return false
  const [repoReal, settingsReal] = await Promise.all([
    realpath(repositoryRoot).catch(() => resolve(repositoryRoot)),
    realpath(settingsWorkspacePath).catch(() => resolve(settingsWorkspacePath)),
  ])
  return repoReal === settingsReal || settingsReal.startsWith(repoReal + sep)
}

/**
 * 对设置空间内的单个文件执行与热同步一致的密钥/敏感凭证扫描。
 * 绝不回显匹配到的敏感原文，仅返回布尔判定。
 */
export function hasSettingsWorkspaceFileSecret(relativePath: string, contents: string): boolean {
  const normalizedPath = normalizeGitPath(relativePath)
  if (!contents || contents.includes('\0')) return false
  if (Buffer.byteLength(contents, 'utf8') > MAX_SETTINGS_BLOB_BYTES) {
    // 超过 1 MiB 的异常 JSON/文本文件在设置目录中按风险阻断处理
    return normalizedPath.toLowerCase().endsWith('.json')
  }

  if (normalizedPath.toLowerCase().endsWith('.json')) {
    try {
      const parsed = JSON.parse(contents)
      if (scanDeclarativeSettingsSecrets(parsed, basename(normalizedPath)).length > 0) {
        return true
      }
    } catch {
      // 畸形 JSON 继续走下方全文密钥特征扫描，避免语法错误绕过 Git 防泄密门禁
    }
  }

  return containsBriefSecretText(contents) || containsObviousSecretText(contents)
}

/**
 * 扫描设置空间 Git 暂存区（index）中的所有非内部文本/配置文件是否含有明文密钥或敏感凭证字段。
 * 返回命中的相对文件路径列表（脱敏，不含任何秘密原文）。
 */
export async function inspectSettingsWorkspaceIndexSecrets(
  runner: SettingsGitPolicyRunner,
  repositoryRoot: string,
): Promise<string[]> {
  const result = await runner.run(repositoryRoot, ['ls-files', '--cached', '-z'])
  const paths = splitNullPaths(result.stdout)
    .map(normalizeGitPath)
    .filter((path) => path !== '.cclink-studio' && !path.startsWith('.cclink-studio/'))

  if (paths.length > MAX_INSPECTED_SETTINGS_FILES) {
    return ['<too-many-files-in-settings-workspace>']
  }

  const sensitive: string[] = []
  for (const path of paths) {
    const blob = await readPolicyBlob(runner, repositoryRoot, `:${path}`).catch(() => null)
    if (blob !== null && hasSettingsWorkspaceFileSecret(path, blob)) {
      sensitive.push(path)
    }
  }
  return Array.from(new Set(sensitive)).slice(0, 20)
}

/**
 * 扫描设置空间待推送提交历史（`baseRef..head`）中的所有文件变更，拦截曾写入历史但尚未推送的明文密钥。
 */
export async function inspectSettingsWorkspaceOutgoingSecrets(
  runner: SettingsGitPolicyRunner,
  repositoryRoot: string,
  baseRef: string | null,
  head = 'HEAD',
): Promise<string[]> {
  const revisionRange = baseRef ? `${baseRef}..${head}` : head
  const commitsResult = await runner.run(repositoryRoot, [
    'rev-list',
    '--reverse',
    '--full-history',
    '--parents',
    revisionRange,
  ])
  const commits = commitsResult.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(' ', 1)[0])

  let inspectedCommits = 0
  const sensitive = new Set<string>()
  for (const commit of commits) {
    if (++inspectedCommits > MAX_INSPECTED_SETTINGS_COMMITS) {
      throw new Error('设置空间待推送提交超过 500 个，已停止推送以防遗漏密钥安全检查')
    }
    const pathsResult = await runner.run(repositoryRoot, [
      'diff-tree',
      '--no-renames',
      '--diff-filter=d',
      '-m',
      '--root',
      '--no-commit-id',
      '--name-only',
      '-r',
      '-z',
      commit,
    ])
    const paths = splitNullPaths(pathsResult.stdout)
      .map(normalizeGitPath)
      .filter((path) => path !== '.cclink-studio' && !path.startsWith('.cclink-studio/'))
    if (paths.length > MAX_INSPECTED_SETTINGS_FILES) {
      sensitive.add('<too-many-files-in-settings-workspace>')
      break
    }
    for (const path of paths) {
      const blob = await readPolicyBlob(runner, repositoryRoot, `${commit}:${path}`).catch(
        () => null,
      )
      if (blob !== null && hasSettingsWorkspaceFileSecret(path, blob)) {
        sensitive.add(path)
      }
    }
  }
  return [...sensitive].slice(0, 20)
}
