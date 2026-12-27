import { useEffect, useState } from 'react'
import type { GitHubPrivateRepositorySummary } from '@shared/ipc/git-backup'
import { sameRepository, type GithubPreview, type MemoryRequest } from '@shared/personal-memory'

type Result = { preview?: GithubPreview; error?: string }
async function verify(input: Extract<MemoryRequest, { op: 'githubPreview' }>): Promise<Result> {
  try {
    const reply = await window.cclinkStudio.personalApp.memory(input)
    if ('githubPreview' in reply) return { preview: reply.githubPreview }
    if ('error' in reply) return { error: reply.error }
  } catch {
    // A failed preview never enables the write button.
  }
  return { error: '暂时无法核实 GitHub 身份，请重试' }
}

export function useRepositoryPreview(
  account: string | undefined,
  revision: number,
  create: boolean,
  name: string | undefined,
  generation?: string,
) {
  const [attempt, retry] = useState(0)
  const scope = JSON.stringify([account, revision, attempt])
  const [identity, setIdentity] = useState<Result & { scope: string }>()
  const [list, setList] = useState<{ parentId: string; repos?: GitHubPrivateRepositorySummary[] }>()
  const [target, setTarget] = useState<Result & { name: string; parentId: string }>()
  const current = identity?.scope === scope ? identity : undefined
  const stale = generation && current?.preview && generation !== current.preview.generation
  const parent = stale ? undefined : current?.preview
  const loaded = parent && list?.parentId === parent.id ? list : undefined
  const repos = loaded?.repos ?? []
  useEffect(() => {
    let live = true
    setIdentity(undefined)
    if (account)
      void verify({ op: 'githubPreview', revision, account }).then((result) => {
        if (live) setIdentity({ ...result, scope })
      })
    return () => {
      live = false
    }
  }, [account, revision, scope])
  useEffect(() => {
    setList(undefined)
    if (!account || !parent || create) return
    let live = true
    void window.cclinkStudio.gitBackup
      .listPrivateRepositories()
      .then((result) => {
        if (!live) return
        if (!result.success) return setList({ parentId: parent.id })
        if (
          result.username?.toLowerCase() !== account.toLowerCase() ||
          result.accountId !== parent.accountId ||
          result.generation !== parent.generation
        ) {
          setIdentity({ scope, error: 'GitHub 账号已变化，请重新预览' })
          return
        }
        setList({ parentId: parent.id, repos: result.repositories ?? [] })
      })
      .catch(() => {
        if (live) setList({ parentId: parent.id })
      })
    return () => {
      live = false
    }
  }, [account, create, parent, scope])
  const candidate = repos.find((r) => sameRepository(name, r.fullName))
  useEffect(() => {
    setTarget(undefined)
    if (!account || !parent || create || !name) return
    let live = true
    const lookup = async () => {
      const result = await verify({
        op: 'githubPreview',
        revision,
        account,
        parentId: parent.id,
        repository: name,
        repositoryId: candidate?.repositoryId,
      })
      if (!live) return
      const verified = result.preview
      if (
        verified &&
        (!verified.repositoryId ||
          verified.accountId !== parent.accountId ||
          verified.generation !== parent.generation ||
          (candidate && verified.repositoryId !== candidate.repositoryId))
      ) {
        setTarget({ name, parentId: parent.id, error: 'GitHub 账号或仓库已变化，请重新预览' })
        return
      }
      setTarget({ name, parentId: parent.id, ...result })
    }
    // Do not send every prefix of a manually typed repository to GitHub.
    const timer = candidate ? undefined : setTimeout(() => void lookup(), 350)
    if (candidate) void lookup()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [account, revision, create, name, parent, candidate])
  const selected =
    target && target.name === name && target.parentId === parent?.id ? target : undefined
  return {
    repos,
    listState: !loaded ? 'loading' : loaded.repos ? 'loaded' : 'failed',
    verified: create ? parent : selected?.preview,
    error: stale
      ? 'GitHub 账号已变化，请重新预览'
      : (current?.error ?? (create ? undefined : selected?.error)),
    refresh: () => retry((value) => value + 1),
  }
}
