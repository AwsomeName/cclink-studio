import { GitBackupError } from './git-backup-error'
import { normalizeGitHubUsername } from './git-backup-validation'

interface GitHubUserResponse {
  id?: number
  login?: string
}

interface GitHubRepositoryResponse {
  id?: number
  default_branch?: unknown
  visibility?: string
  name?: string
  full_name?: string
  clone_url?: string
  private?: boolean
  permissions?: { push?: boolean }
  updated_at?: string
  pushed_at?: string
  description?: string | null
}

function isPrivate(repository: GitHubRepositoryResponse) {
  return (
    repository.private === true &&
    (repository.visibility === undefined || repository.visibility === 'private')
  )
}

interface GitHubResponse<T> {
  ok: boolean
  status: number
  json(): Promise<T>
  text(): Promise<string>
}

type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<GitHubResponse<unknown>>

export interface GitHubRepository {
  id?: number
  created?: boolean
  name: string
  fullName: string
  cloneUrl: string
  private: boolean
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: FetchLike = fetch as FetchLike,
    private readonly apiBaseUrl = 'https://api.github.com',
  ) {}

  async verifyAccount(expectedUsername: string) {
    return (await this.verifyIdentity(expectedUsername)).login
  }

  async verifyIdentity(expectedUsername: string) {
    const username = normalizeGitHubUsername(expectedUsername)
    const response = await this.request<GitHubUserResponse>('/user')
    if (!response.login) throw new GitBackupError('AUTHENTICATION_FAILED', 'GitHub 未返回账号信息')
    const login = normalizeGitHubUsername(response.login)
    if (login.toLowerCase() !== username.toLowerCase()) {
      throw new GitBackupError(
        'AUTHENTICATION_FAILED',
        `Token 属于 GitHub 账号 ${login}，与填写的 ${username} 不一致`,
      )
    }
    return { login, id: response.id }
  }

  async getOrCreatePrivateRepository(
    username: string,
    repositoryName: string,
    exclusive = false,
    beforeCreate?: () => void | Promise<void>,
  ): Promise<GitHubRepository> {
    const owner = normalizeGitHubUsername(username)
    const existing = await this.requestOptional<GitHubRepositoryResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repositoryName)}`,
    )
    if (existing) {
      if (exclusive)
        throw new GitBackupError(
          'REMOTE_CONFLICT',
          '同名仓库已存在，请更换仓库名或明确使用已有私有仓库',
        )
      if (!isPrivate(existing)) {
        throw new GitBackupError(
          'REMOTE_CONFLICT',
          '同名 GitHub 仓库不是私有仓库，请填写其他项目名或完整仓库地址',
        )
      }
      if (
        existing.permissions?.push !== true ||
        !existing.clone_url ||
        !existing.full_name ||
        !existing.name
      ) {
        throw new GitBackupError(
          'AUTHENTICATION_FAILED',
          '同名 GitHub 仓库存在，但当前 Token 没有写入权限',
        )
      }
      return {
        id: existing.id,
        name: existing.name,
        fullName: existing.full_name,
        cloneUrl: existing.clone_url,
        private: true,
      }
    }

    // Keep a synchronous account check and dispatch in the same turn.
    const check = beforeCreate?.()
    if (check) await check
    const created = await this.request<GitHubRepositoryResponse>('/user/repos', {
      method: 'POST',
      body: JSON.stringify({ name: repositoryName, private: true, auto_init: false }),
    })
    if (!isPrivate(created))
      throw new GitBackupError(
        'REPOSITORY_NOT_PRIVATE',
        '已发送建仓请求，但无法确认新仓库为私有，请在 GitHub 核对',
      )
    if (!created.clone_url || !created.full_name || !created.name) {
      throw new GitBackupError('NETWORK_ERROR', 'GitHub 创建仓库成功，但返回信息不完整')
    }
    return {
      id: created.id,
      created: true,
      name: created.name,
      fullName: created.full_name,
      cloneUrl: created.clone_url,
      private: true,
    }
  }

  /** Exact visibility of one repository; `null` when it does not exist or is not visible. */
  async getRepositoryVisibility(
    owner: string,
    repositoryName: string,
  ): Promise<{
    id?: number
    defaultBranch?: string
    fullName: string
    private: boolean
    push: boolean
  } | null> {
    const repository = await this.requestOptional<GitHubRepositoryResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repositoryName)}`,
    )
    if (typeof repository?.full_name !== 'string' || !repository.full_name) return null
    const branch = repository.default_branch
    return {
      id: repository.id,
      defaultBranch:
        typeof branch === 'string' && branch && !/[\s\p{Cc}]/u.test(branch) ? branch : undefined,
      fullName: repository.full_name,
      private: isPrivate(repository),
      push: repository.permissions?.push === true,
    }
  }

  async getHashAlgorithm(owner: string, name: string) {
    try {
      const result = await this.request<{ hash_algorithm?: string }>(
        '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) + '/hash-algorithm',
        { apiVersion: '2026-03-10' },
      )
      if (result.hash_algorithm === 'sha1' || result.hash_algorithm === 'sha256')
        return result.hash_algorithm
      throw new GitBackupError('INVALID_REPOSITORY', '无法识别 GitHub 仓库的哈希算法')
    } catch (error) {
      // Older servers do not implement this endpoint. Keep Git's existing SHA fallback.
      if (
        error instanceof GitBackupError &&
        [404, 405, 501].includes(Number(error.details?.status))
      )
        return undefined
      throw error
    }
  }

  async hasBranchesOrTags(owner: string, name: string, check?: () => void): Promise<boolean> {
    const base = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name)
    for (const kind of ['branches', 'tags']) {
      check?.()
      const refs = await this.request<unknown>(base + '/' + kind + '?per_page=1')
      if (!Array.isArray(refs) || refs.length) return true
    }
    return false
  }

  /** Private repositories the account owns or can write to, most recently pushed first. */
  async listPrivateRepositories(): Promise<
    Array<{
      repositoryId: number
      name: string
      fullName: string
      cloneUrl: string
      updatedAt: string | null
      description: string | null
    }>
  > {
    const items = await this.request<GitHubRepositoryResponse[]>(
      '/user/repos?visibility=private&sort=pushed&per_page=100',
    )
    if (!Array.isArray(items)) return []
    return items
      .filter(
        (item) =>
          isPrivate(item) &&
          Number.isSafeInteger(item.id) &&
          Number(item.id) > 0 &&
          item.permissions?.push === true &&
          item.name &&
          item.full_name &&
          item.clone_url,
      )
      .map((item) => ({
        repositoryId: item.id!,
        name: item.name!,
        fullName: item.full_name!,
        cloneUrl: item.clone_url!,
        updatedAt: item.pushed_at ?? item.updated_at ?? null,
        description: item.description?.slice(0, 200) ?? null,
      }))
  }

  private async request<T>(
    path: string,
    options: { method?: string; body?: string; apiVersion?: string } = {},
  ): Promise<T> {
    let response: GitHubResponse<unknown>
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method: options.method ?? 'GET',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': options.apiVersion ?? '2022-11-28',
          'User-Agent': 'CCLink-Studio',
        },
        body: options.body,
      })
    } catch {
      throw new GitBackupError(
        'NETWORK_ERROR',
        options.method === 'POST'
          ? '建仓请求结果未知，请在 GitHub 核对。若已创建，请选择绑定已有私有仓库。'
          : '无法连接 GitHub，请检查网络后重试',
      )
    }
    if (!response.ok) {
      // A proxy or an upstream error can echo the authorization header.
      await response.text().catch(() => {})
      if (response.status === 401 || response.status === 403) {
        throw new GitBackupError('AUTHENTICATION_FAILED', 'GitHub Token 无效或权限不足')
      }
      throw new GitBackupError('NETWORK_ERROR', `GitHub 请求失败（${response.status}）`, {
        status: response.status,
      })
    }
    try {
      const data = await response.json()
      // Even a successful proxy response can reflect the bearer token in an account or repo field.
      if (this.token && JSON.stringify(data).includes(this.token)) throw Error()
      return data as T
    } catch {
      throw new GitBackupError(
        'NETWORK_ERROR',
        options.method === 'POST'
          ? '建仓响应不完整，请在 GitHub 核对。若已创建，请选择绑定已有私有仓库。'
          : 'GitHub 响应不完整，请稍后重试',
      )
    }
  }

  private async requestOptional<T>(path: string): Promise<T | null> {
    try {
      return await this.request<T>(path)
    } catch (error: unknown) {
      if (
        error instanceof GitBackupError &&
        error.code === 'NETWORK_ERROR' &&
        error.details?.status === 404
      ) {
        return null
      }
      throw error
    }
  }
}
