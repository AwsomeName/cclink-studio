import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { verifyPromotionAsset } from './promotion-assets'
import { ASSET_LIBRARY } from '../../shared/promotion-assets'
import {
  manuscriptPath,
  manuscriptRoot,
  initialOutline,
  mergeWritingTopics,
  writingFolder,
  writingFiles,
  writingIndexSchema,
  writingInputSchema,
  type Manuscript,
  type WritingIndex,
  type WritingInput,
  type WritingPacket,
  type WritingResult,
  type WritingTarget,
} from '../../shared/promotion-writing'
import type { FileService } from './file-service'
import { isEnoent, resolveSafeFile, resolveSafeSubdir, withFeatureLock } from './product-fs-guard'

const indexName = '写稿.json'
const scheduleName = '选题与排期.json'
const limit = 8 * 1024 * 1024
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const conflict = (name: string) =>
  Object.assign(Error(name + ' 已在其他位置修改，请刷新后核对。'), { code: 'CONFLICT' })
export async function runPromotionWriting(
  fs: FileService,
  input: WritingInput,
  assertCurrent: () => void,
): Promise<WritingResult> {
  const parsed = writingInputSchema.safeParse(input)
  if (!parsed.success)
    return { success: false, error: { code: 'INVALID_INPUT', message: '写稿参数或文件名无效' } }
  const { workspacePath, command } = parsed.data
  const current = () => {
    assertCurrent()
    if (fs.getCurrentAccessRoot() !== workspacePath) throw Error('请在当前本地项目中写稿')
  }
  try {
    current()
    const root = await realpath(workspacePath)
    async function directory(segments: string[]) {
      for (let i = 1; i <= segments.length; i++) {
        current()
        const parts = segments.slice(0, i)
        if (!(await resolveSafeSubdir(root, parts, false)))
          await fs.mkdir(join(workspacePath, ...parts), false)
      }
      if (!(await resolveSafeSubdir(root, segments, false))) throw Error('目录已移动')
    }
    async function file(segments: string[], name: string) {
      current()
      if (!(await resolveSafeFile(root, segments, name, false)))
        throw Error('目录已移动，请刷新后核对')
      return join(workspacePath, ...segments, name)
    }
    async function optional(name: string) {
      if (!(await resolveSafeSubdir(root, ['宣发'], false))) return
      try {
        return await fs.readTextDocument(await file(['宣发'], name), limit)
      } catch (error) {
        if (!isEnoent(error)) throw error
      }
    }
    async function write(segments: string[], name: string, content: string, hash: string | null) {
      const result = await fs.saveTaskMarkdown(await file(segments, name), content, hash)
      if (result.status !== 'saved') throw conflict(name)
      return result.snapshot
    }
    async function read(target: WritingTarget): Promise<WritingPacket> {
      const path = manuscriptPath(target)
      const parts = path.split('/')
      const document = async (name: string) => {
        const { content, hash } = await fs.readTextDocument(await file(parts, name), limit)
        return { content, hash }
      }
      const outline = await document(writingFiles.outline)
      const body = await document(writingFiles.body)
      const files = (await fs.readDir(join(workspacePath, ...parts)))
        .filter((e) => e.type === 'file' && !e.symbolicLink)
        .map((e) => e.name)
      return {
        outline,
        body,
        files,
        conversationId: 'writing-' + digest(JSON.stringify([workspacePath, path])),
      }
    }
    return await withFeatureLock(join(root, manuscriptRoot), async (): Promise<WritingResult> => {
      current()
      const snapshot = await optional(indexName)
      let index: WritingIndex = { version: 1, topics: [], drafts: [] }
      if (snapshot) {
        try {
          index = writingIndexSchema.parse(JSON.parse(snapshot.content))
        } catch {
          throw Error('宣发/写稿.json 损坏或版本不支持。已保留原文件，请检查后重试。')
        }
      }
      let plan: string | undefined
      let unreadable = false
      try {
        plan = (await optional(scheduleName))?.content
      } catch {
        unreadable = true
      }
      const { topics, warning, selected } = mergeWritingTopics(index, plan, unreadable)
      const persist = async () => {
        const saved = writingIndexSchema.parse({
          ...index,
          topics: [...topics.values()].filter(
            (t) => !t.scheduled || index.drafts.some((d) => d.topicId === t.id),
          ),
        })
        const content = JSON.stringify(saved, null, 2) + '\n'
        if (Buffer.byteLength(content) > limit) throw Error('写稿索引超过 8 MB，未保存。')
        await directory(['宣发'])
        await write(['宣发'], indexName, content, snapshot?.hash ?? null)
      }
      const ok = (
        extra: Partial<Extract<WritingResult, { success: true }>> = {},
      ): WritingResult => {
        current()
        return {
          success: true,
          index: { ...index, topics: [...topics.values()] },
          warning,
          ...extra,
        }
      }
      if (command.action === 'scan') {
        for (const entry of index.drafts) {
          if (!entry.final) continue
          try {
            if (!matchesFinal(entry, await read(entry))) delete entry.final
          } catch {
            delete entry.final
          }
        }
        return ok({ topicId: selected })
      }
      if (command.action === 'createTopic') {
        const id = 'local:' + randomUUID()
        topics.set(id, {
          id,
          title: command.title,
          featureFolder: command.featureFolder,
          scheduled: false,
        })
        await persist()
        return ok({ topicId: id })
      }
      if (command.action === 'create') {
        const topic = topics.get(command.topicId)
        if (!topic) throw Error('主题已变化，请刷新')
        const { platformId } = command
        const found = index.drafts.find(
          (d) => d.platformId === platformId && d.topicId === topic.id,
        )
        if (found)
          return ok({ target: { platformId, folder: found.folder }, packet: await read(found) })
        if (snapshot) await fs.assertReplaceable(await file(['宣发'], indexName))
        const folder = writingFolder(topic, randomUUID())
        const target = { folder, platformId }
        const parts = manuscriptPath(target).split('/')
        await directory(parts.slice(0, 2))
        current()
        await fs.mkdir(join(workspacePath, ...parts), false)
        await write(parts, writingFiles.outline, initialOutline(topic), null)
        await write(parts, writingFiles.body, '', null)
        index.drafts.push({ ...target, topicId: topic.id })
        await persist()
        return ok({ target, packet: await read(target) })
      }
      const { target } = command
      const draft = index.drafts.find((d) => manuscriptPath(d) === manuscriptPath(target))
      if (!draft) throw Error('该稿件不属于当前项目，请刷新')
      const packet = await read(target)
      const parts = manuscriptPath(target).split('/')
      let inserted: string | undefined
      if (draft.final && (command.action === 'save' || command.action === 'insert'))
        await fs.assertReplaceable(await file(['宣发'], indexName))
      if (command.action === 'save') {
        const { mode, content, expectedHash } = command
        if (packet[mode].hash !== expectedHash) throw conflict(writingFiles[mode])
        const saved = await write(parts, writingFiles[mode], content, expectedHash)
        packet[mode] = { hash: saved.hash, content: saved.content }
      }
      if (command.action === 'insert') {
        const { featureFolder, name, revision } = command
        const feature = topics.get(draft.topicId)?.featureFolder
        if (feature?.normalize('NFC') !== featureFolder.normalize('NFC'))
          throw Error('关联功能已变化，请刷新')
        const copy = await withFeatureLock(join(root, ASSET_LIBRARY), async () => {
          const sourcePath = await verifyPromotionAsset(
            fs,
            root,
            workspacePath,
            current,
            featureFolder,
            name,
            revision,
            command.outdated,
          )
          await file(parts, name)
          return fs.copyEntry(
            {
              sourceWorkspacePath: workspacePath,
              sourcePath,
              targetWorkspacePath: workspacePath,
              targetDirectory: join(workspacePath, ...parts),
            },
            current,
          )
        })
        inserted = basename(copy.destinationPath)
        packet.files.push(inserted)
      }
      if (command.action === 'finalize') {
        if (!packet.body.content.trim()) throw Error('请先填写正文')
        if (
          command.expected.body !== packet.body.hash ||
          command.expected.outline !== packet.outline.hash
        )
          throw conflict('稿件')
        draft.final = command.expected
        await persist()
      } else if (draft.final && (!matchesFinal(draft, packet) || inserted)) {
        delete draft.final
        if (command.action !== 'open') await persist()
      }
      return ok({ target, packet, inserted })
    })
  } catch (error) {
    return {
      success: false,
      error: {
        code: (error as NodeJS.ErrnoException)?.code ?? 'WRITING',
        message: error instanceof Error ? error.message : '写稿操作失败',
      },
    }
  }
}

function matchesFinal(draft: Manuscript, packet: WritingPacket) {
  return draft.final?.body === packet.body.hash && draft.final.outline === packet.outline.hash
}
