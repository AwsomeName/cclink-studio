import { z } from 'zod'
import { hubRepo, type HubOverview } from '../../shared/project-hub'
import { knownFile, localHubImage, MAX_IMAGE } from './project-hub'
import { githubTransport } from './project-hub-github'
import { hubCliTransport } from './project-hub-cli'

import { join } from 'node:path'
import { safeBuffer, MAX_FILE } from './project-hub'
const image = z.object({
  type: z.literal('file'),
  path: z.string(),
  encoding: z.literal('base64'),
  size: z.number().int().positive().max(Math.max(MAX_FILE, MAX_IMAGE)),
  content: z.string().max(2 * MAX_IMAGE),
})
type Source = Pick<
  HubOverview,
  'readAt' | 'directory' | 'repository' | 'revision' | 'cliLogin' | 'offline'
>
export function imageInventory(board: HubOverview) {
  const { readAt, directory, repository, revision, cliLogin, offline } = board
  return {
    readAt,
    directory,
    repository,
    revision,
    cliLogin,
    offline,
    paths: new Set(board.files.filter((x) => /\.(png|jpe?g|webp)$/i.test(x) && knownFile(x))),
  }
}
export async function readHubFile(
  source: Source,
  path: string,
  token: string | null,
  signal: AbortSignal,
  text = false,
) {
  if (!knownFile(path) || !(text ? /\.md$/i : /\.(png|jpe?g|webp)$/i).test(path)) return null
  let bytes: Buffer | null
  if (source.repository) {
    if (source.offline || !source.revision || !/^([a-f0-9]{40})$/.test(source.revision)) return null
    const repo = hubRepo.parse(source.repository)
    const cli = token ? undefined : await hubCliTransport(signal)
    if (cli?.login !== source.cliLogin) return null
    const api = cli?.api ?? githubTransport(token!, signal)
    const endpoint =
      'repos/' +
      repo +
      '/contents/' +
      path.split('/').map(encodeURIComponent).join('/') +
      '?ref=' +
      source.revision
    const response = image.parse(await api(endpoint))
    if (response.path !== path) return null
    bytes = Buffer.from(response.content, 'base64')
    if (bytes.length !== response.size) return null
  } else {
    if (!source.directory) return null
    bytes = text
      ? await safeBuffer(join(source.directory, path), MAX_FILE)
      : await localHubImage(source.directory, path)
  }
  if (!bytes || signal.aborted) return null
  if (text)
    return bytes.length <= MAX_FILE ? new TextDecoder('utf8', { fatal: true }).decode(bytes) : null
  const mime =
    bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      ? 'png'
      : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        ? 'jpeg'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          ? 'webp'
          : null
  return mime ? 'data:image/' + mime + ';base64,' + bytes.toString('base64') : null
}

export const readHubImage = readHubFile
