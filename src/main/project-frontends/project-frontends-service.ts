import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, mkdir, rename, unlink, opendir, writeFile, link } from 'node:fs/promises'
import { join, relative, dirname } from 'node:path'
import { assertWorkspaceOutput, workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { SEARCH_IGNORED_DIRECTORIES } from '../fs/search-directories'
import {
  frontendManifest,
  frontendLimit as limit,
  type FrontendInput,
  type FrontendResult,
} from '../../shared/ipc/project-frontends'

import { check as checkSignal, deadline } from '../../shared/project-remote-read'
import type { ProjectRef } from '../../shared/workspace-ref'
import type { ProjectFiles } from '../fs/project-files'
import { parseManifest, readRemoteManifest, manifestCommand } from './remote-manifest'

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const changed = '项目或清单已变化，请刷新后重试'
const blank =
  '<!doctype html>\n<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>新页面</title>\n<body>'
export class ProjectFrontendsService {
  constructor(private projects?: ProjectFiles) {}
  private writes = Promise.resolve()
  private scanEpoch = 0
  async request(
    ref: ProjectRef,
    input: FrontendInput,
    current: () => boolean,
  ): Promise<FrontendResult> {
    try {
      return await this.execute(ref, input, current)
    } catch (e) {
      return { error: e instanceof Error ? e.message : '前端页面操作失败' }
    }
  }

  private async execute(
    ref: ProjectRef,
    input: FrontendInput,
    current: () => boolean,
  ): Promise<FrontendResult> {
    const root = ref.path
    const remote = ref.kind === 'remote' ? this.projects?.open(ref) : undefined
    if (ref.kind === 'remote' && !remote) throw Error('远程项目不可用')
    const signal = remote?.scope(deadline())
    const identity = remote ? undefined : workspaceDirectoryIdentity(root)
    const check = () => {
      if (signal) checkSignal(signal)
      remote?.project.assertCurrent()
      if ((!remote && !identity) || !current()) throw Error(changed)
    }
    const validate = async (path: string) => {
      check()
      if (!identity) throw Error(changed)
      await assertWorkspaceOutput(root, identity, path)
      check()
    }
    const dir = join(root, '.cclink-studio')
    const file = join(dir, 'frontends.json')
    async function read(): Promise<ReturnType<typeof parseManifest> & { writeReason?: string }> {
      if (remote && signal) return readRemoteManifest(remote, signal)
      await validate(file)
      try {
        const info = await lstat(file)
        if (!info.isFile() || info.size > limit) throw Error('清单必须是 512 KB 内的普通文件')
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const buf = Buffer.alloc(limit + 1)
          const { bytesRead } = await handle.read(buf)
          if (bytesRead !== info.size) throw Error(changed)
          return parseManifest(buf.subarray(0, bytesRead))
        } finally {
          await handle.close()
        }
      } catch (e) {
        if (missing(e)) return parseManifest(null)
        throw Error('frontends.json 无效或不可读，已保留原文件')
      }
    }
    async function exists(path: string) {
      if (remote && signal) return !!(await remote.stat(path, signal))
      const absolute = join(root, path)
      try {
        await validate(absolute)
        return (await lstat(absolute)).isFile()
      } catch {
        return false
      }
    }
    async function list() {
      const data = await read()
      const missing: string[] = []
      // Remote HTML is checked by the file viewer on open. Avoid a network walk per row.
      if (!remote) {
        for (const e of data.entries) {
          check()
          if (e.kind === 'html' && !(await exists(e.path))) missing.push(e.id)
        }
      }
      check()
      return {
        entries: data.entries,
        revision: data.revision,
        missing,
        ...(data.writeReason ? { writeReason: data.writeReason } : {}),
      }
    }
    const run = async (): Promise<FrontendResult> => {
      check()
      if (input.action === 'list') return list()
      if (remote && (input.action === 'scan' || input.action === 'create'))
        throw Error('远程项目请从文件树打开 HTML 后固定，或填写相对路径')
      if (input.action === 'scan') {
        const epoch = ++this.scanEpoch
        const dirs = [root],
          paths: string[] = []
        let count = 0
        while (dirs.length) {
          const directory = dirs.shift()!
          await validate(directory)
          const handle = await opendir(directory).catch(() => null)
          if (!handle) continue
          for await (const e of handle) {
            check()
            if (epoch !== this.scanEpoch) throw Error('扫描已取消')
            if (++count > 20000) return { paths, truncated: true }
            if (e.name.startsWith('.') || e.isSymbolicLink()) continue
            const path = join(directory, e.name)
            if (e.isDirectory() && !SEARCH_IGNORED_DIRECTORIES.has(e.name)) dirs.push(path)
            if (e.isFile() && /\.html?$/i.test(e.name)) {
              paths.push(relative(root, path))
            }
          }
        }
        return { paths, truncated: false }
      }
      const before = await read()
      check()
      if (before.writeReason) throw Error(before.writeReason)
      if (input.revision !== before.revision) throw Error(changed)
      const entries = before.entries.filter((e) => !('id' in input) || e.id !== input.id)
      if ('id' in input && entries.length === before.entries.length) throw Error(changed)
      if (input.action !== 'remove') {
        const additions =
          input.action === 'registerHtml'
            ? input.paths.map((path) => ({ kind: 'html' as const, path }))
            : input.action === 'create'
              ? [{ kind: 'html' as const, path: input.path }]
              : [input.entry]
        for (const item of additions) {
          if (item.kind === 'html' && input.action !== 'create' && !(await exists(item.path)))
            throw Error('请选择项目内真实存在的 HTML 文件：' + item.path)
          entries.push({ ...item, id: 'id' in input ? input.id : randomUUID() })
        }
      }
      const value = frontendManifest.safeParse({ version: 1, entries })
      if (!value.success) throw Error('页面已登记或清单已满')
      check()
      if (remote) {
        const command = manifestCommand(
          before,
          value.data.entries,
          'id' in input ? input.id : undefined,
        )
        if (Buffer.byteLength(command.text) > remote.messageByteLimit)
          throw Error('修改内容超出远端消息限制，请缩短后重试')
        return command
      }
      const text = JSON.stringify(value.data, null, 2) + '\n'
      if (Buffer.byteLength(text) > limit) throw Error('清单超过 512 KB')
      await validate(dir)
      await mkdir(dir, { recursive: true })
      await validate(file)
      const tmp = file + '.' + randomUUID() + '.tmp'
      await writeFile(tmp, text, { flag: 'wx', mode: 0o600 })
      let created = false
      try {
        if (input.action === 'create') {
          const path = join(root, input.path)
          await assertAgentTarget(path)
          await validate(path)
          await mkdir(dirname(path), { recursive: true })
          await validate(path)
          const content =
            blank +
            (input.template ? '<main><h1>新页面</h1><p>开始编辑 HTML</p></main>' : '') +
            '</body></html>\n'
          await writeFile(path, content, { flag: 'wx' }).catch(() => {
            throw Error('无法新建，请核对父目录和同名文件')
          })
          created = true
        }
        if ((await read()).revision !== input.revision) throw Error(changed)
        await validate(tmp)
        check()
        if (before.revision === null) await link(tmp, file)
        else await rename(tmp, file)
      } catch (e) {
        if (created) throw Error('HTML 已创建，登记失败，请刷新后登记已有文件')
        throw e
      } finally {
        await unlink(tmp).catch(() => {})
      }
      return list()
    }
    if (remote || input.action === 'list' || input.action === 'scan') return await run()
    const pending = this.writes.then(run)
    this.writes = pending.then(
      () => {},
      () => {},
    )
    return pending
  }
}
