import { isMarkdownDocumentPath } from '../../shared/markdown-document'
import { lstatSync, watch, type FSWatcher } from 'node:fs'
import { LocalProjectFiles } from '../fs/local-project-files'
import { dirname, join, posix } from 'node:path'
import {
  CAPABILITY_LIMITS as limits,
  matchesDataRule,
  type DataRule,
} from '../../shared/custom-capability/capability-schema'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import { findSensitiveFiles } from '../git-backup/git-backup-validation'
import type { FileService } from '../fs/file-service'
import { fence, missing, sha256, utf8 } from './capability-definition'
import type { ProjectRef } from './capability-local-store'

export function changedPaths(before: Map<string, string>, after: Map<string, string>) {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  )
}

export class DataScope {
  constructor(protected rules: DataRule[]) {}
  allows(path: string, write = false) {
    return (
      this.rules.some(
        (rule) => (!write || rule.access === 'readwrite') && matchesDataRule(rule.path, path),
      ) && !findSensitiveFiles([path]).length
    )
  }

  requested(pattern?: string) {
    const rules =
      pattern && this.allows(pattern)
        ? [{ path: pattern }]
        : this.rules.filter((rule) => pattern === undefined || rule.path === pattern)
    if (pattern && !rules.length) throw new CapabilityError('denied')
    return rules
  }
}
export class CapabilityDataAccess extends DataScope {
  constructor(
    private project: ProjectRef,
    rules: DataRule[],
    private files: FileService,
    private current = project.assertCurrent,
    private source = new LocalProjectFiles(project, files),
    private signal = new AbortController().signal,
  ) {
    super(rules)
  }

  private async target(path: string, write = false) {
    if (!this.allows(path, write)) throw new CapabilityError('denied')
    this.current()
    const full = join(this.project.root, path)
    await fence(full)
    this.project.assertCurrent()
    return full
  }

  async read(path: string) {
    await this.target(path)
    try {
      const bytes = await this.source.readBytes(path, limits.dataFileBytes, this.signal)
      this.current()
      this.project.assertCurrent()
      if (bytes.includes(0)) throw new CapabilityError('invalid')
      return { path, content: utf8(bytes), hash: sha256(bytes) }
    } catch (error) {
      if (missing(error)) throw new CapabilityError('not-found')
      throw error
    }
  }

  async write(path: string, content: string, expectedHash: string | null) {
    if (Buffer.byteLength(content) > limits.dataFileBytes) throw new CapabilityError('too-large')
    if (content.includes('\0') || (typeof expectedHash !== 'string' && expectedHash !== null))
      throw new CapabilityError('invalid')
    const filePath = await this.target(path, true)
    // FileService calls this inside its CAS queue too. Check every ancestor again
    // so that a link switched to another file *inside* the project cannot pass.
    const assertCurrent = () => {
      this.current()
      this.project.assertCurrent()
      let item = this.project.root
      for (const part of path.split('/')) {
        item = join(item, part)
        const stat = lstatSync(item, { throwIfNoEntry: false })
        if (!stat) break
        if (item === filePath) {
          if (!stat.isFile() || stat.nlink !== 1) throw new CapabilityError('denied')
          if (stat.size > limits.dataFileBytes) throw new CapabilityError('too-large')
        } else if (!stat.isDirectory()) throw new CapabilityError('denied')
      }
    }
    assertCurrent()
    const result = await this.files.withAccess(
      { trustedWorkspace: { kind: 'local', rootPath: this.project.root }, assertCurrent },
      () => {
        // Use the existing verbatim variant for Markdown: no asset manifests or metadata.
        return isMarkdownDocumentPath(path)
          ? this.files.saveTaskMarkdown(filePath, content, expectedHash)
          : this.files.saveTextDocument({ filePath, content, expectedHash })
      },
    )
    if (result.status !== 'saved') throw new CapabilityError('conflict')
    assertCurrent()
    return { path, hash: result.snapshot.hash }
  }

  async list(pattern?: string) {
    this.current()
    const rules = this.requested(pattern)
    const files: { path: string; size: number; modifiedAt: string }[] = []
    const seen = new Set<string>()
    const add = async (path: string) => {
      if (seen.has(path) || !this.allows(path)) return
      try {
        await this.target(path)
        const stat = await this.source.stat(path, this.signal)
        if (!stat || stat.size > limits.dataFileBytes) return
        seen.add(path)
        files.push({ path, size: stat.size, modifiedAt: new Date(stat.lastModified).toISOString() })
      } catch (e) {
        if (!missing(e) && !(e instanceof CapabilityError && e.code === 'denied')) throw e
      }
    }
    for (const rule of rules) {
      if (rule.path.includes('*')) {
        const dir = posix.dirname(rule.path)
        try {
          for (const entry of await this.source.list(dir, this.signal)) {
            const path = dir + '/' + entry.name
            if (entry.type === 'file' && !entry.linked && matchesDataRule(rule.path, path))
              await add(path)
            if (files.length > limits.dataListEntries) break
          }
        } catch (e) {
          if (!missing(e)) throw e
        }
      } else await add(rule.path)
      if (files.length > limits.dataListEntries) break
    }
    this.project.assertCurrent()
    return {
      files: files.slice(0, limits.dataListEntries),
      truncated: files.length > limits.dataListEntries,
    }
  }

  async hashes() {
    const result = new Map<string, string>()
    for (const { path } of (await this.list()).files) {
      try {
        result.set(path, (await this.read(path)).hash)
      } catch {
        /* Deleted or no longer accessible. */
      }
    }
    return result
  }

  watch(notify: (paths: string[]) => void) {
    const watchers = new Map<string, FSWatcher>()
    let timer: NodeJS.Timeout | undefined
    let stopped = false
    let baseline: Map<string, string> | undefined
    let running = Promise.resolve()
    const schedule = () => {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(refresh, 200)
    }
    const scan = async () => {
      if (stopped) return
      this.current()
      const parents = new Set<string>()
      for (const rule of this.rules) {
        let parent = dirname(join(this.project.root, rule.path))
        while (parent !== this.project.root && !lstatSync(parent, { throwIfNoEntry: false }))
          parent = dirname(parent)
        await fence(parent)
        if (stopped) return
        parents.add(parent)
        if (!watchers.has(parent)) {
          const watcher = watch(parent, { persistent: false }, (event) => {
            if (event === 'rename') {
              watcher.close()
              watchers.delete(parent)
            }
            schedule()
          })
          watcher.on('error', () => {
            watcher.close()
            watchers.delete(parent)
            schedule()
          })
          watchers.set(parent, watcher)
        }
      }
      for (const [path, w] of watchers)
        if (!parents.has(path)) {
          w.close()
          watchers.delete(path)
        }
      const next = await this.hashes()
      const paths = baseline ? changedPaths(baseline, next) : []
      baseline = next
      if (!stopped && paths.length) notify(paths)
    }
    const refresh = () =>
      (running = running.then(scan).catch(() => {
        if (!stopped) {
          clearTimeout(timer)
          timer = setTimeout(refresh, 2000)
        }
      }))
    void refresh()
    return {
      refresh,
      stop() {
        stopped = true
        clearTimeout(timer)
        for (const w of watchers.values()) w.close()
        watchers.clear()
      },
    }
  }
}
