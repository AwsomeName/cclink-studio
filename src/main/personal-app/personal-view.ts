import type { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { spaceSchema, type SpaceLayout } from '../../shared/personal-space'
import { editedComponents, type ComponentChanges } from './space-source'
import type { SpaceFolders } from './space-documents'
import type { SpaceApi } from './space-api'
import { maxData, ProjectProblem } from './personal-project'
import {
  disableGuestAPIs,
  IsolatedViewHost,
  IsolatedViewSession,
} from '../isolated-view/isolated-view-host'

export const resources = join(__dirname, 'personal-app')
const scheme = 'studio-personal'
type Files = Record<string, string>

export async function compile(files: Files, custom = false) {
  const worker = new Worker(join(resources, 'compiler.cjs'), {
    workerData: { files, edited: custom ? [] : editedComponents(files) },
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  })
  try {
    return await new Promise<{
      output: Files
      layout?: SpaceLayout
      overrides?: string[] | null
      components?: ComponentChanges
      actions?: string[]
    }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ProjectProblem('编译超时，请缩小源码')), 8000)
      worker.once('error', () => {
        clearTimeout(timer)
        reject(new ProjectProblem('离线编译器无法启动'))
      })
      worker.once('exit', () => {
        clearTimeout(timer)
        reject(new ProjectProblem('编译进程已退出'))
      })
      worker.once(
        'message',
        (message: {
          output: Files
          layout?: unknown
          overrides?: string[] | null
          components?: ComponentChanges
          actions?: string[]
          error?: string
        }) => {
          clearTimeout(timer)
          if (message.error) reject(new ProjectProblem('编译失败 · ' + message.error))
          else if (message.layout === undefined) resolve({ output: message.output })
          else {
            const parsed = spaceSchema.safeParse(message.layout)
            if (!parsed.success) {
              const issue = parsed.error.issues[0]
              reject(
                new ProjectProblem(
                  '请检查 App.tsx 中的 space 设置 · ' +
                    (issue.code === 'custom'
                      ? issue.message
                      : issue.path.join('.') || '页面格式不正确'),
                ),
              )
            } else
              resolve({
                output: message.output,
                layout: parsed.data,
                overrides: message.overrides,
                actions: message.actions,
                components: message.components,
              })
          }
        },
      )
    })
  } finally {
    await worker.terminate()
  }
}

interface ViewOptions {
  custom?: {
    page: string
    home: string
    align: string
    checklist?: () => Promise<unknown>
    summary?: () => Promise<unknown>
    documents: (body: unknown) => Promise<unknown>
  }
  preview: boolean
  dark: boolean
  digest: string
  data: unknown
  pages: string[]
  pageStyles: Record<string, string>
  parts: Record<string, string>
  records: boolean
  folders?: SpaceFolders
  api?: SpaceApi
  navigate: (page: string) => void
  valid: () => boolean
  save: (data: unknown) => Promise<void>
}

function html(styles: string[], dark: boolean) {
  const nonce = randomUUID()
  const policy =
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'; img-src data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'nonce-" +
    nonce +
    "'; worker-src 'none'; object-src 'none'; webrtc 'block'"
  const imports = JSON.stringify({
    imports: {
      react: './vendor.js',
      'react/jsx-runtime': './vendor.js',
      'markdown-it': './markdown.js',
      './space-host/ui': './vendor.js',
      './space-host/records': './vendor.js',
      './space-host/services': './vendor.js',
    },
  })
  const links = styles
    .map((name) => '<link rel="stylesheet" href="./' + encodeURIComponent(name) + '">')
    .join('')
  // No project code runs before the guest's external communication channels are disabled.
  const body =
    '<!doctype html><html data-theme="' +
    (dark ? 'dark' : 'light') +
    '"><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off">' +
    links +
    '<script nonce="' +
    nonce +
    '">' +
    disableGuestAPIs +
    '</script>' +
    '<script nonce="' +
    nonce +
    '" type="importmap">' +
    imports +
    '</script></head><body><div id="root"></div><script type="module" src="./boot.js"></script></body></html>'
  return { body, policy }
}

// One private partition. An unguessable, single-use origin binds every request to one view.
// Only built resources and the fixed data API are served. No file URLs or workspace paths.
export class PersonalViews extends IsolatedViewSession {
  constructor(isolated = false) {
    super(scheme, isolated ? 'project-view-' + randomUUID() : 'personal-app-v1', (error) =>
      Response.json(
        { error: error instanceof ProjectProblem ? error.message : '应用请求失败' },
        { status: 400 },
      ),
    )
  }
  async create(win: BrowserWindow, files: Files, options: ViewOptions) {
    const assets = new Map(Object.entries(files))
    for (const name of ['vendor.js', 'boot.js', 'markdown.js', 'space.css', 'base.css'])
      assets.set(name, await readFile(join(resources, name), 'utf8'))
    const client = new PersonalView(win, this, assets, options)
    try {
      await client.start(
        'index.html',
        new ProjectProblem('应用加载失败。请检查 App.tsx 的默认导出、依赖和渲染代码。'),
      )
      return client
    } catch (error) {
      client.close()
      throw error
    }
  }
}

export class PersonalView extends IsolatedViewHost {
  route: { page: string; date?: string; actionOnly?: boolean } = { page: '' }
  dirty = false
  saving = false
  private attempts = 0
  private since = Date.now()
  constructor(
    win: BrowserWindow,
    session: IsolatedViewSession,
    private assets: Map<string, string>,
    readonly options: ViewOptions,
  ) {
    super(win, session, () => options.valid())
  }
  async serve(req: Request) {
    const name = decodeURIComponent(new URL(req.url).pathname.slice(1))
    const deny = () => Response.json({ error: '当前应用无权执行此操作' }, { status: 403 })
    if (this.closed || !this.options.valid()) return deny()
    if (Date.now() - this.since > 1000) {
      this.since = Date.now()
      this.attempts = 0
    }
    if (++this.attempts > 480) return deny()
    if (req.method === 'GET') {
      if (name === 'index.html') {
        const page = html(
          [
            ...(this.options.records ? ['base.css'] : []),
            ...[...this.assets.keys()].filter(
              (n) => n.startsWith('space-views/') && n.endsWith('.css') && this.options.records,
            ),
            ...(this.options.records ? ['space.css'] : []),
            ...[...this.assets.keys()].filter(
              (n) =>
                n !== 'base.css' && !n.includes('/') && n !== 'space.css' && n.endsWith('.css'),
            ),
          ],
          this.options.dark,
        )
        return new Response(page.body, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': page.policy,
            'Referrer-Policy': 'no-referrer',
          },
        })
      }
      if (name === 'summary' && this.mounted && this.options.custom?.summary) {
        const data = await this.options.custom.summary()
        if (this.closed || !this.mounted || !this.options.valid()) return deny()
        return Response.json(data, { headers: { 'cache-control': 'no-store' } })
      }
      if (name === 'route' && this.options.custom)
        return Response.json({
          page: this.options.custom.page,
          align: this.options.custom.align,
          visible: this.mounted,
        })
      if (name === 'route') return Response.json(this.mounted ? this.route : { page: '' })
      if (name === 'data')
        return Response.json({
          custom: this.options.custom?.home,
          checklist: !this.options.preview && !!this.options.custom?.checklist,
          data: this.options.data,
          preview: this.options.preview,
          pages: this.options.pages,
          pageStyles: this.options.pageStyles,
          parts: this.options.parts,
          records: this.options.records,
          folders: this.options.folders,
        })
      if (name === 'ready') {
        this.ready?.(true)
        return Response.json(true)
      }
      if (name === 'failed') {
        this.fail()
        return Response.json(false)
      }
      const text =
        this.assets.get(name) ?? this.assets.get(name + '.ts') ?? this.assets.get(name + '.tsx')
      if (text !== undefined)
        return new Response(text, {
          headers: { 'Content-Type': name.endsWith('.css') ? 'text/css' : 'text/javascript' },
        })
    }
    if (
      req.method !== 'POST' ||
      !req.body ||
      !['save', 'dirty', 'records', 'navigate', 'files', 'api-read'].includes(name)
    )
      return deny()
    const reader = req.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxData) {
        await reader.cancel()
        throw new ProjectProblem('资料超过 1 MB')
      }
      chunks.push(Buffer.from(value))
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (this.closed || !this.options.valid()) return deny()
    if (name === 'api-read') {
      const read = this.options.custom?.checklist
      if (body !== 'checks.list' || !read || !this.mounted || this.options.preview) return deny()
      const items = await read()
      return !this.mounted || this.closed || !this.options.valid() ? deny() : Response.json(items)
    }
    if (name === 'files') {
      if (!this.options.custom || !this.mounted || this.options.preview || this.saving)
        return deny()
      this.saving = body?.op === 'write'
      try {
        const result = await this.options.custom.documents(body)
        return this.closed || !this.options.valid() ? deny() : Response.json(result)
      } finally {
        this.saving = false
      }
    }
    if (name === 'navigate') {
      if (!this.mounted || typeof body !== 'string' || !this.options.pages.includes(body))
        return deny()
      this.options.navigate(body)
      return Response.json(true)
    }
    if (name === 'records') {
      if (
        !this.mounted ||
        !this.options.api ||
        this.options.preview ||
        !this.route.page ||
        this.route.actionOnly
      )
        return deny()
      const writes = [
        'save',
        'prepare',
        'rename',
        'trash',
        'purchaseFile',
        'purchaseAdd',
        'purchaseUpdate',
        'purchaseRemove',
        'setupTasks',
        'taskRun',
        'taskCancel',
        'taskDelete',
        'reportGenerate',
        'reportStop',
        'recommend',
      ].includes(body?.op)
      if (writes && this.saving) throw new ProjectProblem('正在保存，请稍后再试')
      if (writes) this.saving = true
      try {
        const result = await this.options.api.run(body)
        if (this.closed || !this.options.valid()) return deny()
        return Response.json(result)
      } finally {
        if (writes) this.saving = false
      }
    }
    if (name === 'dirty' && typeof body === 'boolean') {
      this.dirty = body
      return Response.json(true)
    }
    if (name !== 'save' || !body || !Object.hasOwn(body, 'data')) return deny()
    if (this.saving) throw new ProjectProblem('正在保存，请稍后再试')
    this.saving = true
    try {
      if (!this.options.preview) {
        if (!this.mounted) return deny()
        await this.options.save(body.data)
      }
      this.options.data = body.data
      return Response.json(true)
    } finally {
      this.saving = false
    }
  }
}
