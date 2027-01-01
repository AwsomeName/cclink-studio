import { textDigest as digest } from '@shared/project-remote-read'
import { remoteStorageKey } from '../remote-session/project-session-bindings'
import { useCclinkStore } from '../../stores/cclink-store'
import {
  assetKind,
  assetMetadataSchema,
  libraryPath,
  ASSET_LIBRARY,
  ASSET_METADATA,
  scanPromotionAssets,
} from '@shared/promotion-assets'
import { remoteFiles, planPath, indexPath } from '@shared/promotion-remote'
import { emptyTopicPlan, topicPlanSchema } from '@shared/promotion-topics'
import {
  manuscriptPath,
  mergeWritingTopics,
  writingFiles,
  writingIndexSchema,
  type Manuscript,
  type WritingTarget,
  type WritingPacket,
  type WritingIndex,
} from '@shared/promotion-writing'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'

// Only the renderer's copy carries verification state. Never serialize it into the index.
export type DisplayDraft = Manuscript & { finalPending?: true }

function metadataRevision(entry: { size?: number; lastModified?: number }) {
  return 'meta:' + JSON.stringify([entry.size, entry.lastModified])
}
const markedHashes = new WeakMap<
  RemoteWorkspaceRef,
  Map<string, { revision: string; hash: string }>
>()
export function remoteSource(ref: RemoteWorkspaceRef) {
  const target = { ...captureActiveWorkspaceTarget(), ref }
  const identity = () => remoteStorageKey(ref, '', useCclinkStore.getState().session.user?.id)
  const initial = identity()
  const check = () => {
    if (initial !== identity() || !isWorkspaceTargetCurrent(target)) throw Error('远程项目已切换')
  }
  const files = remoteFiles(ref, window.cclinkStudio.remote, check)
  const document = async (content: string) => ({ content, hash: await digest(content) })
  async function assetVersion(folder: string, name: string, revision: string) {
    const dir = ASSET_LIBRARY + '/' + folder
    const entry = (await files.list(dir)).find((row) => row.name === name && row.type === 'file')
    if (!entry || (revision.startsWith('meta:') && revision !== metadataRevision(entry)))
      throw Error('素材已变化，请刷新')
    const info = await window.cclinkStudio.promotionTopics.assetHash(ref, dir + '/' + name)
    check()
    if (
      (!revision.startsWith('meta:') && revision !== info.hash) ||
      (entry.size !== undefined && info.size !== entry.size)
    )
      throw Error('素材已变化，请刷新')
    return info.hash
  }
  async function assets(selection?: { folder?: string; includeFiles?: boolean }) {
    const warnings: string[] = []
    const entries = new Map<string, Awaited<ReturnType<typeof files.list>>>()
    const path = (folder: string, name: string) => libraryPath({ folder, name })
    const scan = await scanPromotionAssets(
      {
        warnings,
        async folders() {
          if (!(await files.list()).some((e) => e.name === ASSET_LIBRARY && e.type === 'directory'))
            return null
          const root = await files.list(ASSET_LIBRARY)
          entries.set('', root)
          return root
        },
        async items(folder) {
          const items = await files.list(ASSET_LIBRARY + '/' + folder)
          entries.set(folder, items)
          return items
        },
        async metadata(folder, items) {
          if (!items.some((e) => e.name === ASSET_METADATA)) return { outdated: [] }
          return assetMetadataSchema.parse(
            JSON.parse(await files.read(path(folder, ASSET_METADATA))),
          )
        },
        async text(folder, name) {
          if (!entries.get(folder)?.some((e) => e.name === name)) return null
          return document(await files.read(path(folder, name)))
        },
        async inspect(folder, name, marked) {
          const entry = entries.get(folder)!.find((e) => e.name === name)!
          const relative = path(folder, name)
          const meta = metadataRevision(entry)
          let revision = meta
          if (marked) {
            // Only marked rows need a content comparison. Without a stable metadata pair
            // keep the mark visible and defer the byte check until the user acts.
            if (!folder || !assetKind(name)) {
              // The remote hash endpoint only accepts feature media. Keep legacy marks
              // visible without requesting unsupported paths or granting new access.
              revision = marked
              warnings.push(name + ' 无法在远端核对版本，暂按原标记显示。')
            } else if (entry.size !== undefined && entry.lastModified !== undefined) {
              const cache =
                markedHashes.get(ref) ?? new Map<string, { revision: string; hash: string }>()
              markedHashes.set(ref, cache)
              const cached = cache.get(relative)
              if (cached?.revision === meta) revision = cached.hash
              else {
                try {
                  const info = await window.cclinkStudio.promotionTopics.assetHash(ref, relative)
                  check()
                  if (info.size !== entry.size) throw Error('素材已变化，请刷新')
                  revision = info.hash
                  cache.set(relative, { revision: meta, hash: revision })
                } catch (error) {
                  check()
                  warnings.push(name + ' 暂按原标记显示：' + String(error))
                  revision = marked
                }
              }
            } else {
              revision = marked
              warnings.push(name + ' 缺少版本信息，暂按原过期标记显示。')
            }
          }
          return {
            name,
            path: files.absolute(relative),
            size: entry.size ?? -1,
            lastModified: entry.lastModified,
            revision,
          }
        },
      },
      selection,
    )
    check()
    return { ...scan, warnings }
  }
  async function topics() {
    const raw = await files.optional(planPath)
    const plan = raw === null ? emptyTopicPlan() : topicPlanSchema.parse(JSON.parse(raw))
    const now = new Date()
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10)
    if (plan.lastGeneratedDate !== today) plan.candidates = []
    const { summaries, warnings } = await assets()
    const features = summaries
      .map((s) => ({ ...s, count: s.available.image + s.available.gif + s.available.video }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
    return { raw, plan, today, features, assetNotice: warnings.join('；') || undefined }
  }
  async function packet(draft: WritingTarget): Promise<WritingPacket> {
    const dir = manuscriptPath(draft)
    const read = async (name: string) => document(await files.read(dir + '/' + name))
    return {
      outline: await read(writingFiles.outline),
      body: await read(writingFiles.body),
      files: (await files.list(dir)).filter((e) => e.type === 'file').map((e) => e.name),
      conversationId:
        'writing-' + (await digest(JSON.stringify([workspaceRefKey(ref), ref.path, dir]))),
    }
  }
  async function writing(open?: WritingTarget, allowPendingOpen = false) {
    const raw = await files.optional(indexPath)
    const stored: WritingIndex =
      raw === null
        ? { version: 1, topics: [], drafts: [] }
        : writingIndexSchema.parse(JSON.parse(raw))
    const { topics, selected, warning } = mergeWritingTopics(
      stored,
      (await files.optional(planPath)) ?? undefined,
    )
    const drafts: DisplayDraft[] = structuredClone(stored.drafts)
    const index: WritingIndex = {
      topics: [...topics.values()],
      version: 1,
      drafts,
    }
    const warnings = warning ? [warning] : []
    let opened: WritingPacket | undefined
    let pendingOpen = false
    for (const draft of drafts) {
      const match = open && manuscriptPath(draft) === manuscriptPath(open)
      if (!match && !draft.final) continue
      let content: WritingPacket
      try {
        content = await packet(draft)
      } catch (error) {
        check()
        if (match && (!allowPendingOpen || !draft.final)) throw error
        if (match) pendingOpen = true
        draft.finalPending = true
        warnings.push(manuscriptPath(draft) + ' 定稿待核对：' + String(error))
        continue
      }
      if (match) opened = content
      if (
        draft.final &&
        (draft.final.body !== content.body.hash || draft.final.outline !== content.outline.hash)
      )
        delete draft.final
    }
    if (open && !opened && !pendingOpen) throw Error('稿件未登记，请刷新写稿索引')
    check()
    return {
      stored,
      raw,
      index,
      topicId: selected,
      warning: warnings.join('；') || undefined,
      packet: opened,
    }
  }
  return { assets, assetVersion, topics, writing, files, check }
}
