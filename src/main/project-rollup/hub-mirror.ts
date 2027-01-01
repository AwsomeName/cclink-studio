import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hubRegistry, hubRepo } from '../../shared/project-hub'
import type { ArchiveState, RollupBranch } from '../../shared/project-rollup'
import { GitExecutor, type GitAuthentication } from '../git-backup/git-executor'
import { GitBackupError } from '../git-backup/git-backup-error'
import { installedGh } from '../workspace/project-hub-cli'
import { MAX_FILE, MAX_IMAGE, REGISTRY } from '../workspace/project-hub'
import { writeAtomic } from '../workspace/hub-journal-markdown'
import { profilePath } from './rollup-synthesis'
import { privateDir } from './rollup-store'

export interface ReportFile {
  path: string
  blob: string
  read: () => Promise<Buffer>
}
export interface Snapshot {
  profiles?: ReportFile[]
  revision?: string
  files: ReportFile[]
  branches: RollupBranch[]
  archive: ArchiveState
  snapshotAt: number
  fetchWarning?: string
  archiveWarning?: string
}
export interface MirrorAuth {
  authentication: (url: string) => Promise<GitAuthentication | null>
  token: () => string | null
}
export function syncFailure(error: unknown) {
  const failure = error instanceof GitBackupError ? error : undefined
  const detail =
    String(failure?.details?.stderr ?? '') + ' ' + (error instanceof Error ? error.message : '')
  if (/未找到 GitHub CLI|gh:.*not found|spawn gh ENOENT/i.test(detail))
    return '未安装 GitHub CLI (gh)，请安装并登录或在 Studio 配置 GitHub 连接'
  if (
    /couldn't find remote ref (?:refs\/heads\/)?main|remote branch main not found|missing main/i.test(
      detail,
    )
  )
    return '汇总仓库缺少 main 分支，请先创建 main'
  if (/proxy|代理|407/i.test(detail)) return 'GitHub 代理连接失败，请检查网络与代理配置'
  if (
    failure?.code === 'AUTHENTICATION_FAILED' ||
    /authentication|401|403|permission denied|repository not found|登录/i.test(detail)
  )
    return 'GitHub 认证失败，请检查账号登录与汇总仓库权限'
  if (
    failure?.code === 'NETWORK_ERROR' ||
    /network|connect|resolve host|offline|timeout|timed out|超时/i.test(detail)
  )
    return 'GitHub 网络连接失败，请检查网络与代理配置'
  return '汇总仓库同步失败，请检查 GitHub 仓库地址和访问权限'
}
const main = 'refs/hub/main'
const prefix = 'refs/hub/report/'
const queues = new Map<string, Promise<Snapshot>>()
interface Entry {
  path: string
  blob: string
  mode: string
  size: number
}
function entries(raw: string): Entry[] {
  return raw
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [mode, , blob, size] = line.slice(0, line.indexOf('\t')).split(/ +/)
      return { mode, blob, size: Number(size), path: line.slice(line.indexOf('\t') + 1) }
    })
}
export class HubMirror {
  constructor(
    private root: string,
    private auth: MirrorAuth,
  ) {}
  sync(repo: string, signal: AbortSignal, archive: boolean, archiving?: () => Promise<void>) {
    const key = createHash('sha256')
      .update(hubRepo.parse(repo).toLowerCase())
      .digest('hex')
      .slice(0, 16)
    if (signal.aborted) return Promise.reject(signal.reason)
    const previous = queues.get(key)
    const task = (previous ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        signal.throwIfAborted()
        const dir = await privateDir(this.root, 'hub-sync', key + '.git')
        return this.collect(dir, 'https://github.com/' + repo + '.git', signal, archive, archiving)
      })
    queues.set(key, task)
    const done = () => {
      if (queues.get(key) === task) queues.delete(key)
    }
    void task.then(done, done)
    if (!previous) return task
    // Only the caller may leave early. The queue keeps its original tail until
    // the predecessor finishes and throwIfAborted skips the cancelled node.
    return new Promise<Snapshot>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      const detach = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
      void previous.then(detach, detach)
      void task.then(resolve, reject)
    })
  }
  private async collect(
    dir: string,
    url: string,
    signal: AbortSignal,
    archive: boolean,
    archiving?: () => Promise<void>,
    retry = true,
  ): Promise<Snapshot> {
    const config = { isolatedConfig: true, signal, askPassDirectory: join(this.root, 'hub-sync') }
    const git = new GitExecutor(config)
    const run = async (...args: string[]) => (await git.run(dir, args)).stdout
    await run('init', '--bare', '--quiet')
    // A failed fetch can still truncate FETCH_HEAD. Track only successful snapshots.
    const stamp = join(dir, 'studio-snapshot')
    const initialized = await stat(stamp).then(
      (s) => s.isFile(),
      () => false,
    )
    let network: GitExecutor | undefined,
      auth: GitAuthentication | undefined,
      fetchWarning: string | undefined
    try {
      auth = (await this.auth.authentication(url)) ?? undefined
      const token = this.auth.token()
      if (!auth && token)
        auth = {
          username: 'x-access-token',
          token,
          githubUrl: url,
          assertCurrent: () => {
            if (this.auth.token() !== token) throw Error('账号已变化')
          },
        }
      network = new GitExecutor({
        ...config,
        useGlobalProxy: true,
        ghHelper: auth ? undefined : await installedGh(),
      })
      await network.run(
        dir,
        [
          'fetch',
          '--atomic',
          '--no-tags',
          '--prune',
          url,
          '+refs/heads/main:' + main,
          '+refs/heads/report/*:' + prefix + '*',
        ],
        auth,
        initialized ? 120_000 : 300_000,
      )
      await writeAtomic(stamp, 'ok', () => signal.throwIfAborted())
    } catch (error) {
      signal.throwIfAborted()
      fetchWarning = syncFailure(error)
    }
    const snapshotAt = await stat(stamp).then(
      (s) => s.mtimeMs,
      () => 0,
    )
    const result: Snapshot = {
      files: [],
      branches: [],
      archive: 'pending',
      snapshotAt,
      fetchWarning,
    }
    if (fetchWarning && !snapshotAt) return result
    const base = (
      await run('rev-parse', '--verify', main).catch(() => {
        throw Error(fetchWarning ?? '缺少汇总仓快照')
      })
    ).trim()
    if (!/^[0-9a-f]{40}$/.test(base)) throw Error('缺少汇总仓快照')
    const list = async (ref: string, ...paths: string[]) =>
      entries(await run('ls-tree', '-r', '-l', '-z', ref, '--', ...paths))
    const [registry] = await list(base, REGISTRY)
    if (!registry || registry.mode !== '100644' || registry.size > MAX_FILE)
      throw Error('汇总仓项目登记无效')
    const { projects } = hubRegistry.parse(JSON.parse(await git.readPolicyBlob(dir, registry.blob)))
    const registered = new Set(projects.map((p) => p.id))
    const overlay: Entry[] = []
    result.revision = base
    result.profiles = (await list(base, 'products', 'projects'))
      .filter((e) => profilePath(e.path))
      .map((e) => ({
        ...e,
        read: async () => {
          if (e.mode !== '100644' || e.size > MAX_FILE) throw Error('Hub 档案不可安全读取')
          return git.readPolicyBytes(dir, e.blob)
        },
      }))
    const archived = await list(base, 'reports')
    const current = new Map(archived.map((e) => [e.path, e.blob]))
    const refs = await run('for-each-ref', '--format=%(objectname) %(refname)', prefix)
    for (const line of refs.split('\n').filter(Boolean)) {
      const [head, ref] = line.split(' ')
      const projectId = ref.slice(prefix.length)
      const root = 'reports/' + projectId + '/'
      let reason = '分支校验失败'
      try {
        if (!registered.has(projectId)) {
          reason = '项目未登记'
          throw Error()
        }
        const common = await run('merge-base', base, head).catch((e) => {
          if (e instanceof GitBackupError && e.details?.exitCode === 1) return ''
          throw e
        })
        let changed: Set<string> | undefined
        reason = '越界修改或包含非普通文件'
        if (common) {
          const diff = (
            await run('diff', '--raw', '-z', '--no-renames', common.trim(), head)
          ).split('\0')
          changed = new Set()
          for (let i = 0; i < diff.length - 1; i += 2) {
            const path = diff[i + 1]
            if (!path.startsWith(root) || !/^:\d+ (100644|000000) /.test(diff[i])) throw Error()
            changed.add(path)
          }
        }
        const tree = await list(head, ...(common ? [root] : []))
        for (const item of tree) {
          const { path, mode, size } = item
          if (
            !path.startsWith(root) ||
            mode !== '100644' ||
            /[\\\x00-\x1f\ufffd]/.test(path) ||
            path.split('/').some((x) => !x || x.startsWith('.'))
          )
            throw Error()
          if (
            !Number.isFinite(size) ||
            size > (/\.(jpg|png)$/i.test(path) ? MAX_IMAGE : MAX_FILE)
          ) {
            reason = '文件超限'
            throw Error()
          }
        }
        for (const item of tree) {
          if ((!changed || changed.has(item.path)) && current.get(item.path) !== item.blob)
            overlay.push(item)
          if (!changed || changed.has(item.path) || !current.has(item.path))
            result.files.push({ ...item, read: () => git.readPolicyBytes(dir, item.blob) })
        }
        result.branches.push({ projectId, result: 'accepted' })
      } catch {
        signal.throwIfAborted()
        result.branches.push({ projectId, result: 'rejected', reason })
      }
    }
    // A rebuilt or missing branch must not erase the last valid report in main.
    const paths = new Set(result.files.map((f) => f.path))
    for (const item of archived) {
      const [, projectId, name] = /^reports\/([^/]+)\/(.+)$/.exec(item.path) ?? []
      if (
        !registered.has(projectId) ||
        paths.has(item.path) ||
        item.mode !== '100644' ||
        item.size > (name.startsWith('assets/') ? MAX_IMAGE : MAX_FILE)
      )
        continue
      const branch = result.branches.find((b) => b.projectId === projectId)
      if (branch?.result === 'rejected') continue
      if (!branch) result.branches.push({ projectId, result: 'accepted' })
      result.files.push({ ...item, read: () => git.readPolicyBytes(dir, item.blob) })
    }
    if (!archive || fetchWarning || !network) return result
    await archiving?.()
    try {
      if (overlay.length) {
        await run('read-tree', base)
        for (const file of overlay)
          await run('update-index', '--add', '--cacheinfo', '100644', file.blob, file.path)
        const tree = (await run('write-tree')).trim()
        if (tree !== (await run('rev-parse', base + '^{tree}')).trim()) {
          const commit = (
            await run(
              '-c',
              'user.name=CCLink Studio',
              '-c',
              'user.email=studio@localhost',
              'commit-tree',
              tree,
              '-p',
              base,
              '-m',
              'Archive project reports',
            )
          ).trim()
          await network.run(dir, ['push', url, commit + ':refs/heads/main'], auth)
        }
      }
      result.archive = 'archived'
    } catch (e) {
      signal.throwIfAborted()
      if (retry && e instanceof GitBackupError && e.code === 'REMOTE_CONFLICT') {
        try {
          return await this.collect(dir, url, signal, archive, archiving, false)
        } catch {
          signal.throwIfAborted()
        }
      }
      result.archiveWarning = 'main 归档未成功，请核对写权限或分支保护后重试'
    }
    return result
  }
}
