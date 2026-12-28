import { resolveRemoteWorkspaceFilePath } from './remote-file-path'
import type { RemoteProvider } from './remote-protocol'
import type { RemoteWorkspaceRef } from './workspace-ref'
import { assetNameSchema, ASSET_METADATA } from './promotion-assets'

export const planPath = '宣发/选题与排期.json'
export const indexPath = '宣发/写稿.json'
export function remoteFiles(
  ref: RemoteWorkspaceRef,
  api: Pick<RemoteProvider, 'listFileTree' | 'readFile'>,
  check: () => void,
) {
  function absolute(relative: string) {
    const path = resolveRemoteWorkspaceFilePath(ref, relative)
    if (
      !path ||
      relative.split('/').some((s) => s !== ASSET_METADATA && !assetNameSchema.safeParse(s).success)
    )
      throw Error('远程路径无效或越界')
    return path
  }
  async function list(dir = '') {
    check()
    const path = dir ? absolute(dir) : ref.path
    const result = await api.listFileTree({ ref, path, depth: 1 })
    check()
    const tree = result.tree
    if (
      !result.success ||
      !tree ||
      tree.type !== 'directory' ||
      tree.path !== path ||
      !tree.children
    )
      throw Error(result.remoteError?.message || result.error || '远程目录读取不完整：' + path)
    return tree.children
      .filter((e) => e.name === ASSET_METADATA || assetNameSchema.safeParse(e.name).success)
      .map((e) => {
        if (e.path !== absolute(dir ? dir + '/' + e.name : e.name)) throw Error('远程文件来源不符')
        return { ...e, extension: e.type === 'file' ? e.name.split('.').pop() : undefined }
      })
  }
  async function read(relative: string) {
    check()
    const path = absolute(relative)
    const res = await api.readFile({ ref, path })
    check()
    if (
      !res.success ||
      !res.file?.complete ||
      res.file.path !== path ||
      res.file.content.includes('\0')
    )
      throw Error(res.remoteError?.message || res.error || '远程文件未读完：' + relative)
    return res.file.content
  }
  async function optional(relative: string) {
    const parts = relative.split('/')
    let dir = ''
    for (const name of parts) {
      const entry = (await list(dir)).find((e) => e.name === name)
      if (!entry) return null
      dir = dir ? dir + '/' + name : name
    }
    return read(relative)
  }
  return { list, read, absolute, optional }
}
