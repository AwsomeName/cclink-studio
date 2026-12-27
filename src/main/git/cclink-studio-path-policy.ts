import type { GitAuthentication } from '../git-backup/git-executor'
import {
  isWorkspaceBriefPath as isBriefPath,
  workspaceBriefMaxBytes,
  workspaceBriefPath,
  workspaceBriefSchema,
} from '../../shared/workspace-brief'
import { workspaceSettingsPath, workspaceSettingsSchema } from '../../shared/workspace-settings'
import { parseStoredScheduledTaskDefinition } from '../../shared/scheduled-task/scheduled-task-schema'
import { isJournalPath } from '../../shared/project-journal'

const SHARED_TASK_PATH_PATTERN =
  /^\.cclink-studio\/shared\/scheduled-tasks\/[0-9a-f]{8}-[0-9a-f-]{27,35}\.json$/i

export const CCLINK_STUDIO_EXCLUDE_START = '# BEGIN CCLink Studio managed excludes v2'
export const CCLINK_STUDIO_EXCLUDE_END = '# END CCLink Studio managed excludes v2'

export const CCLINK_STUDIO_EXCLUDE_RULES = [
  '/.cclink-studio/*',
  '/.cclink-studio/scheduled-tasks/',
  '/.cclink-studio/scheduled-task-results/',
  '/.cclink-studio/scheduled-task-migrations/',
  '!/.cclink-studio/shared/',
  '/.cclink-studio/shared/*',
  '!/.cclink-studio/shared/scheduled-tasks/',
  '/.cclink-studio/shared/scheduled-tasks/*',
  '!/.cclink-studio/shared/scheduled-tasks/*.json',
  // Instructions of tasks kept on this computer (docs/features/scheduled-tasks.md).
  '/定时任务/本机/',
  '/提醒/本机/',
  // Only Studio's output names. Existing tracked clips and unrelated assets stay untouched.
  '/录屏/????-??-??_??-??-??*.mp4',
  '/录屏/????-??-??_??-??-??*.studio-rec.jsonl',
  '/录屏/.studio-recording-*.part',
  // Project journal (docs/features/project-journal.md): one Markdown file per day.
  '!/.cclink-studio/shared/journal/',
  '/.cclink-studio/shared/journal/*',
  '!/.cclink-studio/shared/journal/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md',
  // Temporary atomic write files inside the Settings fixed workspace (ADR 0094).
  '/.settings-sync-*.tmp',
]

const briefPathspec = ':(glob)**/' + workspaceBriefPath
const briefCopyPathspec = briefPathspec + '.*'
const settingsSyncTempPathspec = ':(glob)**/.settings-sync-*.tmp'
const isBriefCopy = (path: string) =>
  /(?:^|\/)\.cclink-studio\/workspace-brief\.json\.[^/]+$/.test(path)
const isSettingsSyncTemp = (path: string) => /(?:^|\/)\.settings-sync-[^/]+\.tmp$/.test(path)

interface GitPathPolicyRunner {
  readPolicyBlob?(cwd: string, spec: string): Promise<string>
  run(
    cwd: string,
    args: string[],
    authentication?: GitAuthentication,
  ): Promise<{ stdout: string; stderr: string }>
}

async function readPolicyBlob(runner: GitPathPolicyRunner, root: string, spec: string) {
  if (runner.readPolicyBlob) return runner.readPolicyBlob(root, spec)
  return (await runner.run(root, ['--no-replace-objects', 'cat-file', 'blob', spec])).stdout
}

export function updateCclinkStudioExcludeBlock(current: string): string {
  const block = [
    CCLINK_STUDIO_EXCLUDE_START,
    ...CCLINK_STUDIO_EXCLUDE_RULES,
    CCLINK_STUDIO_EXCLUDE_END,
  ].join('\n')
  const migrated = removeLegacyStudioExcludeRules(current)
  const start = migrated.indexOf(CCLINK_STUDIO_EXCLUDE_START)
  const end = migrated.indexOf(CCLINK_STUDIO_EXCLUDE_END)
  if (start >= 0 && end >= start) {
    const after = end + CCLINK_STUDIO_EXCLUDE_END.length
    return `${migrated.slice(0, start)}${block}${migrated.slice(after)}`
  }
  const prefix = migrated && !migrated.endsWith('\n') ? `${migrated}\n` : migrated
  return `${prefix}${block}\n`
}

/** The company sync copy (ADR 0026): manifest, one JSON per record, originals by hash. */
const COMPANY_COPY_PATH_PATTERN =
  /^\.cclink-studio\/shared\/company\/(?:manifest\.json|records\/(?:company|accounts)\/[a-z_]+\/[A-Za-z0-9_-]{1,80}\.json|originals\/[0-9a-f]{64})$/
export const isCompanyCopyPath = (path: string): boolean => COMPANY_COPY_PATH_PATTERN.test(path)

export function findForbiddenCclinkStudioPaths(paths: string[]): string[] {
  return Array.from(
    new Set(
      paths
        .map(normalizeGitPath)
        .filter(
          (path) =>
            /(?:^|\/)提醒\/本机(?:\/|$)/u.test(path) ||
            path === '.cclink-studio' ||
            path.startsWith('.cclink-studio/') ||
            isBriefCopy(path) ||
            isSettingsSyncTemp(path),
        )
        .filter(
          (path) =>
            !SHARED_TASK_PATH_PATTERN.test(path) &&
            path !== workspaceBriefPath &&
            path !== workspaceSettingsPath &&
            !isCompanyCopyPath(path) &&
            !isJournalPath(path),
        ),
    ),
  ).slice(0, 20)
}

export async function inspectCclinkStudioIndex(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
): Promise<string[]> {
  const result = await runner.run(repositoryRoot, [
    'ls-files',
    '--cached',
    '-z',
    '--',
    '.cclink-studio',
    ':(glob)**/提醒/本机/**',
    briefCopyPathspec,
    settingsSyncTempPathspec,
  ])
  return findForbiddenCclinkStudioPaths(splitNullPaths(result.stdout))
}

export async function inspectSharedTaskIndexSecrets(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
): Promise<string[]> {
  const result = await runner.run(repositoryRoot, [
    'ls-files',
    '--cached',
    '-z',
    '--',
    '.cclink-studio/shared/scheduled-tasks',
    workspaceSettingsPath,
    briefPathspec,
  ])
  const paths = splitNullPaths(result.stdout).filter(
    (path) =>
      SHARED_TASK_PATH_PATTERN.test(path) || isBriefPath(path) || path === workspaceSettingsPath,
  )
  if (paths.length > 200) return ['.cclink-studio/shared/scheduled-tasks/<too-many-files>']
  const sensitive: string[] = []
  for (const path of paths.slice(0, 200)) {
    const blob = await readPolicyBlob(runner, repositoryRoot, `:${path}`)
    if (hasSharedSecret(path, blob)) sensitive.push(path)
  }
  return sensitive.slice(0, 20)
}

export async function inspectSharedTaskIndexDefinitions(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
): Promise<string[]> {
  const result = await runner.run(repositoryRoot, [
    'ls-files',
    '--stage',
    '-z',
    '--',
    '.cclink-studio/shared/scheduled-tasks',
    workspaceSettingsPath,
    briefPathspec,
  ])
  const invalid: string[] = []
  const entries = result.stdout.split('\0').filter(Boolean)
  if (entries.length > 200) return ['.cclink-studio/shared/scheduled-tasks/<too-many-files>']
  for (const entry of entries) {
    const match = /^(\d+) [0-9a-f]+ (\d+)\t([\s\S]+)$/.exec(entry)
    if (!match) continue
    const [, mode, stage, path] = match
    if (
      !(SHARED_TASK_PATH_PATTERN.test(path) || isBriefPath(path) || path === workspaceSettingsPath)
    )
      continue
    if ((mode !== '100644' && mode !== '100755') || stage !== '0') {
      invalid.push(path)
      continue
    }
    const blob = await readPolicyBlob(runner, repositoryRoot, `:${path}`)
    if (!isValidSharedTaskDefinition(path, blob)) invalid.push(path)
  }
  return invalid.slice(0, 20)
}

export async function inspectCclinkStudioOutgoingHistory(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
  baseRef: string | null,
  head = 'HEAD',
): Promise<string[]> {
  const revisionRange = baseRef ? `${baseRef}..${head}` : head
  const result = await runner.run(repositoryRoot, [
    'log',
    '--full-history',
    '-m',
    '--no-renames',
    '--format=',
    '--name-only',
    '-z',
    revisionRange,
    '--',
    '.cclink-studio',
    ':(glob)**/提醒/本机/**',
    briefCopyPathspec,
    settingsSyncTempPathspec,
  ])
  return findForbiddenCclinkStudioPaths(
    splitNullPaths(result.stdout).map((path) => path.replace(/^\n+/, '')),
  )
}

export async function inspectSharedTaskOutgoingContent(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
  baseRef: string | null,
  head = 'HEAD',
): Promise<{ invalid: string[]; sensitive: string[] }> {
  const revisionRange = baseRef ? `${baseRef}..${head}` : head
  const inspectedPaths = [
    '.cclink-studio/shared/scheduled-tasks',
    workspaceSettingsPath,
    briefPathspec,
  ]
  // Full history retains side branches even when a merge took the other parent's tree.
  const commitsResult = await runner.run(repositoryRoot, [
    'rev-list',
    '--reverse',
    '--full-history',
    '--parents',
    revisionRange,
    '--',
    ...inspectedPaths,
  ])
  const commits = commitsResult.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(' ', 1)[0])
  let inspectedCommits = 0
  const invalid = new Set<string>()
  const sensitive = new Set<string>()
  for (const commit of commits) {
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
      '--',
      ...inspectedPaths,
    ])
    const paths = splitNullPaths(pathsResult.stdout).filter(
      (candidate) =>
        SHARED_TASK_PATH_PATTERN.test(candidate) ||
        isBriefPath(candidate) ||
        candidate === workspaceSettingsPath,
    )
    if (!paths.length) continue
    if (++inspectedCommits > 500)
      throw Error('待上传历史中需检查共享文件内容的提交超过 500 个，已停止上传')
    for (const path of paths) {
      const blob = await readPolicyBlob(runner, repositoryRoot, `${commit}:${path}`).catch(
        () => null,
      )
      if (blob === null) {
        invalid.add(path)
        continue
      }
      if (!isValidSharedTaskDefinition(path, blob)) invalid.add(path)
      if (hasSharedSecret(path, blob)) sensitive.add(path)
    }
  }
  return { invalid: [...invalid].slice(0, 20), sensitive: [...sensitive].slice(0, 20) }
}

export async function assertGithubPushUrl(
  runner: GitPathPolicyRunner,
  root: string,
  remote: string,
  authentication?: GitAuthentication,
) {
  if (!authentication?.githubUrl) return
  const target = await runner.run(root, ['remote', 'get-url', '--push', '--all', '--', remote])
  if (target.stdout.trim() !== authentication.githubUrl)
    throw Error('推送地址与核实的 GitHub 仓库不一致')
}

export async function resolveKnownRemoteBaseRef(
  runner: GitPathPolicyRunner,
  repositoryRoot: string,
  remote: string,
  branch: string,
  authentication?: GitAuthentication,
  networkFlags: string[] = [],
): Promise<string | null> {
  const ref = 'refs/heads/' + branch
  try {
    const local = (
      await runner.run(repositoryRoot, [
        'rev-parse',
        '--verify',
        `refs/remotes/${remote}/${branch}`,
      ])
    ).stdout.trim()
    const fetchUrl = (
      await runner.run(repositoryRoot, ['remote', 'get-url', '--', remote])
    ).stdout.trim()
    const pushUrls = (
      await runner.run(repositoryRoot, ['remote', 'get-url', '--push', '--all', '--', remote])
    ).stdout.trim()
    if (!fetchUrl || fetchUrl !== pushUrls || fetchUrl.includes('[REDACTED]')) return null
    if (authentication?.githubUrl && authentication.githubUrl !== fetchUrl) return null
    // Tracking refs survive changes of remote address. Exclude history only when
    // the single push destination still advertises this exact branch and object.
    const advertised = await runner.run(
      repositoryRoot,
      [...networkFlags, 'ls-remote', '--refs', '--', remote, ref],
      authentication,
    )
    return advertised.stdout.trim() === local + '\t' + ref ? local : null
  } catch {
    return null
  }
}

function hasSharedSecret(path: string, contents: string): boolean {
  if (!isBriefPath(path)) return containsObviousSecretText(contents)
  if (containsBriefSecretText(contents)) return true
  try {
    const brief = workspaceBriefSchema.parse(JSON.parse(contents))
    const fields = [brief.summary, ...brief.facts.map(({ label, value }) => label + '=' + value)]
    return fields.some(
      (field) => containsBriefSecretText(field) || /[a-z][a-z0-9+.-]*:\/\/[^/\s?#]*@/i.test(field),
    )
  } catch {
    return false
  }
}

// Match credential words within qualified names (AWS_SECRET_ACCESS_KEY, apiKeyProd).
// Inspect only assigned values so prose mentioning a credential stays shareable.
const credentialName =
  /(?:api[ _-]*key|(?:secret|access|private|signing|encryption)[ _-]*key|pass(?:word|wd|phrase)|secret|token|密码|口令|密钥|令牌|秘钥)([\w-]{0,128}(?:[ \t]+(?:key|token|value|prod(?:uction)?|test|dev|staging|live|primary|secondary))?)["']?[ \t]*[=:：][ \t]*(?:\r?\n(?=[ \t]|["'])[ \t]*)?/gi

function hasCredentialAssignment(text: string): boolean {
  for (const match of text.matchAll(credentialName)) {
    // Plain word endings (tokenizer, passwordless) and descriptive fields are common in task JSON.
    const suffix = match[1]
    if (suffix && !/^[_ A-Z0-9-]/.test(suffix) && !/^(key|token|value)$/i.test(suffix)) continue
    if (
      /^(?:[ _-]*(?:count|length|file|path|url|name|type|description|hint|enabled))$/i.test(suffix)
    )
      continue
    const rest = text.slice(match.index! + match[0].length)
    const literal = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"',;]+))/.exec(rest)
    const value = literal?.[1] ?? literal?.[2] ?? literal?.[3]
    if (!value) continue
    if (
      /^(?:\$\{[\w.-]+\}|\$[A-Z_][\w]*|<[^<>]+>|\*+|x{3,}|(?:redacted|\[redacted\])|placeholder|replace[-_]me|changeme|your[-_](?:api[-_])?(?:key|token|password)|null)$/i.test(
        value,
      )
    )
      continue
    if (
      /^(?:见|参见|查看|保存在|在)\s*(?:\.env\b|1Password)/i.test(rest.replace(/^["']/, '')) ||
      /^(?:\.env|1Password)$/i.test(value)
    )
      continue
    return true
  }
  return false
}

export function containsObviousSecretText(value: string): boolean {
  return /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token)\s*[=:]\s*[^\s"']{6,}/i.test(
    value,
  )
}

function hasHttpUserCredential(text: string): boolean {
  for (const command of text.matchAll(
    /\b(?:curl|wget|http|https)(?=[ \t])(?:[^\r\n;&|"']|"[^"\r\n]*"|'[^'\r\n]*')*/g,
  )) {
    const options =
      /[ \t](?:-u[ \t]*|--user(?:=|[ \t]+))(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"'\\]+))/g
    for (const option of command[0].matchAll(options)) {
      const pair = option[1] ?? option[2] ?? option[3]
      const separator = pair.indexOf(':')
      if (separator < 1) continue
      const password = pair.slice(separator + 1)
      if (password && !/^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})$/.test(password)) return true
    }
  }
  return false
}

export function containsBriefSecretText(value: string): boolean {
  return (
    /\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?basic[ \t]+[A-Za-z0-9+/]/i.test(value) ||
    Array.from(value.matchAll(/\bBasic[ \t]+([A-Za-z0-9+/]+=*)/gi)).some(([, payload]) =>
      Buffer.from(payload, 'base64').includes(0x3a),
    ) ||
    /\bBearer[ \t]+[A-Za-z0-9._~+/-]+=*/i.test(value) ||
    /\b(?:github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,})|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(
      value,
    ) ||
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{35}|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bhf_[A-Za-z0-9]{16,}/.test(
      value,
    ) ||
    hasHttpUserCredential(value) ||
    hasCredentialAssignment(value)
  )
}

function splitNullPaths(output: string): string[] {
  return output.split('\0').filter(Boolean)
}

function normalizeGitPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '')
}

function isValidSharedTaskDefinition(path: string, contents: string): boolean {
  if (Buffer.byteLength(contents, 'utf8') > 128 * 1024 || contents.includes('\0')) return false
  try {
    if (isBriefPath(path))
      return (
        Buffer.byteLength(contents) <= workspaceBriefMaxBytes &&
        workspaceBriefSchema.safeParse(JSON.parse(contents)).success
      )
    if (path === workspaceSettingsPath)
      return (
        Buffer.byteLength(contents, 'utf8') <= 16384 &&
        workspaceSettingsSchema.safeParse(JSON.parse(contents)).success
      )
    const parsed = parseStoredScheduledTaskDefinition(JSON.parse(contents))
    const taskId = path.slice(path.lastIndexOf('/') + 1, -5)
    return parsed.schemaVersion === 2 && parsed.id === taskId
  } catch {
    return false
  }
}

function removeLegacyStudioExcludeRules(current: string): string {
  const lines = current.split(/\r?\n/)
  const result: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === '# CCLink Studio scheduled task data') {
      while (
        lines[index + 1] === '/.cclink-studio/scheduled-tasks/' ||
        lines[index + 1] === '/.cclink-studio/scheduled-task-results/'
      ) {
        index += 1
      }
      continue
    }
    if (line === '# CCLink Studio manual backup') {
      result.push(line)
      if (lines[index + 1] === '.cclink-studio/' || lines[index + 1] === '/.cclink-studio/') {
        index += 1
      }
      continue
    }
    result.push(line)
  }
  return result.join('\n')
}
