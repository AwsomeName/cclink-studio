import { projectRemotePath, remoteReader, deadline } from './project-remote-read'
import type { RemoteProvider } from './remote-protocol'
import { workspaceRefKey, type RemoteWorkspaceRef } from './workspace-ref'
import { assetNameSchema, ASSET_METADATA } from './promotion-assets'

export const planPath = '宣发/选题与排期.json'
export const indexPath = '宣发/写稿.json'
export function remoteFiles(
  ref: RemoteWorkspaceRef,
  api: Pick<RemoteProvider, 'listFileTree' | 'readFile'>,
  check: () => void,
) {
  const reader = remoteReader(ref, api, check)
  function absolute(relative: string) {
    if (
      relative.split('/').some((s) => s !== ASSET_METADATA && !assetNameSchema.safeParse(s).success)
    )
      throw Error('远程路径无效或越界')
    return projectRemotePath(ref, relative)
  }
  function entries(dir: string) {
    if (dir) absolute(dir)
    return reader.list(dir, deadline())
  }
  async function list(dir = '') {
    const children = await entries(dir)
    check()
    return children
      .filter((e) => e.name === ASSET_METADATA || assetNameSchema.safeParse(e.name).success)
      .map((e) => ({ ...e, extension: e.type === 'file' ? e.name.split('.').pop() : undefined }))
  }
  function read(relative: string) {
    absolute(relative)
    return reader.text(relative, deadline())
  }
  async function optional(relative: string) {
    absolute(relative)
    const parts = relative.split('/')
    let dir = ''
    for (const name of parts) {
      const entry = (await list(dir)).find((e) => e.name === name)
      check()
      if (!entry) return null
      dir = dir ? dir + '/' + name : name
    }
    return read(relative)
  }
  return { entries, list, read, absolute, optional }
}

export function generationBase(plan: import('./promotion-topics').TopicPlan, feature?: string) {
  return {
    ...plan,
    summary: '',
    candidates: feature ? plan.candidates.filter((c) => c.feature !== feature) : [],
  }
}

// Preserve existing binding and legacy receipt keys byte for byte.
export function promotionBindingKey(
  ref: RemoteWorkspaceRef,
  scope: string,
  owner: string | null,
  account?: string,
) {
  return (
    'promotion:' +
    JSON.stringify([
      owner,
      ref.transport === 'cclink' ? account : null,
      workspaceRefKey(ref),
      ref.path,
      scope,
    ])
  )
}
