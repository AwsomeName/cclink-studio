import { withHomeReceipts } from './project-hub'
import { open, rename, rm, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  hubCatalog,
  hubChange,
  hubRegistry,
  hubRepo,
  type HubOverview,
} from '../../shared/project-hub'
const hash = z.string().regex(/^[a-f0-9]{40}$/)
const history = z.object({
  repo: hubRepo,
  checkedAt: z.number(),
  release: z.object({ tag: z.string(), date: z.iso.datetime({ offset: true }) }).optional(),
  branch: z.string(),
  commits: z
    .array(z.object({ sha: hash, date: z.iso.datetime({ offset: true }), title: z.string() }))
    .max(12),
})
const snapshot = hubRegistry.extend({
  readerVersion: z.number().optional(),
  repository: hubRepo,
  revision: hash,
  directory: z.literal(''),
  catalog: hubCatalog.optional(),
  readAt: z.number(),
  changes: z.array(hubChange),
  issues: z.array(z.string()),
  files: z.array(z.string()),
  documents: z.record(z.string(), z.string()),
  posts: z.array(
    z.object({
      article: z.string(),
      platform: z.string(),
      result: z.string(),
      time: z.string(),
      path: z.string(),
      link: z.string().optional(),
    }),
  ),
  hubHistory: history.optional(),
})
const limit = 96 * 1024 * 1024
const filename = 'project-board-cache.json'
export async function readHubCache(root: string, repo: string): Promise<HubOverview | undefined> {
  const path = join(root, filename)
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > limit) return
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const data = snapshot.parse(JSON.parse(await file.readFile('utf8')))
      if (data.repository !== repo) return
      // v2 mixed per-machine card overrides with Hub files. Keep the original
      // documents for offline use, but never project those overrides or old repo histories.
      if (data.readerVersion !== 3 && data.readerVersion !== 4 && data.readerVersion !== 5)
        return { ...data, catalog: undefined, hubHistory: undefined }
      const head = data.hubHistory
      // Do not mix another branch or a previous refresh's history with this snapshot.
      if (
        head &&
        (head.repo !== repo || head.branch !== 'main' || head.commits[0]?.sha !== data.revision)
      )
        return
      return withHomeReceipts(data)
    } finally {
      await file.close()
    }
  } catch {
    return
  }
}
export async function writeHubCache(root: string, data: HubOverview): Promise<void> {
  const path = join(root, filename),
    tmp = path + '.' + randomUUID()
  const body = JSON.stringify(data)
  if (Buffer.byteLength(body) > limit) throw Error('超出缓存限制')
  const file = await open(tmp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(body)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}
