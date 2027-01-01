import { zipSync, strToU8 } from 'fflate'
import { mkdtemp, readFile, realpath, rm, mkdir, symlink, writeFile } from 'node:fs/promises'
import { serializeAltiumSchDocToBinary } from 'altiumts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FileService } from '../fs/file-service'
import { describe, expect, it, vi } from 'vitest'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  CodexHostError,
  type CodexHostClient,
  type CodexHostWorkspaceFileResult,
} from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'
import { CodexHostRemoteProvider } from './codexhost-remote-provider'

vi.mock('electron', () => ({ shell: {} }))
vi.mock('../altium/altium-preview', async () => {
  const { parseAltiumPreview } = await import('../altium/altium-preview-parser')
  return { renderAltiumPreview: parseAltiumPreview }
})

const MACHINE = '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11'
const connection: CodexHostConnection = {
  id: MACHINE,
  name: 'Mac',
  origin: 'http://127.0.0.1:4410',
  token: 'secret-token-never-returned-0000',
  addedAt: 1,
}
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: MACHINE,
  workspaceId: '/w/proj',
  path: '/w/proj',
  label: 'proj',
}

type Files = Record<
  string,
  Record<string, (args: Record<string, unknown>) => CodexHostWorkspaceFileResult>
>

function fakeClient(options: { threadIds?: string[]; files: Files; workspaceFiles?: boolean }) {
  const scopeThreads: string[] = []
  const client = {
    call: vi.fn(async (method: string) =>
      method === 'codexhost/harness/plugins/list' ? { plugins: [] } : { thread: { cwd: ref.path } },
    ),
    manifestDetails: vi.fn(async () => ({
      version: '0.37.1',
      officePreview: true,
      hostname: 'mac',
      platform: 'darwin',
      epoch: 'e1',
      workspaceFiles: options.workspaceFiles ?? true,
      projects: [{ id: 'p', name: 'proj', path: '/w/proj', threadIds: options.threadIds ?? [] }],
    })),
    workspaceFiles: vi.fn(
      async (method: string, scopeId: string, args: Record<string, unknown>) => {
        const handler = options.files[scopeId]?.[method]
        return handler
          ? handler(args)
          : ({ ok: false, code: 'gateway/lookup-not-found', message: 'unavailable' } as const)
      },
    ),
    startScopeThread: vi.fn(async () => {
      const id = `scope-${scopeThreads.length + 1}`
      scopeThreads.push(id)
      return id
    }),
  }
  return client
}

function provider(
  client: ReturnType<typeof fakeClient>,
  extra: Partial<ConstructorParameters<typeof CodexHostRemoteProvider>[0]> = {},
) {
  return new CodexHostRemoteProvider({
    ...extra,
    connections: {
      list: () => [
        { id: MACHINE, name: 'Mac', origin: connection.origin, originKind: 'loopback', addedAt: 1 },
      ],
      get: (id) => (id === MACHINE ? connection : null),
    },
    createClient: () => client as unknown as CodexHostClient,
  })
}

const rootListing = (): CodexHostWorkspaceFileResult => ({
  ok: true,
  value: {
    entries: [
      { name: 'in.txt', type: 'file' },
      { name: 'src', type: 'directory' },
      { name: 'dirlink', type: 'other' },
    ],
  },
})

describe('CodexHostRemoteProvider', () => {
  it('R04 stops project and directory probes when access changes during resolution', async () => {
    const client = fakeClient({ files: {}, threadIds: ['scope'] })
    const remote = provider(client)
    const withdrawn = () => {
      throw Error('withdrawn')
    }
    await expect(remote.listProjects(MACHINE, withdrawn)).rejects.toThrow('withdrawn')
    expect(client.call).not.toHaveBeenCalled()
    const result = await remote.prepareOpen(MACHINE, ref.path, undefined, false, () => {
      if (client.call.mock.calls.length) withdrawn()
    })
    expect(result.ok).toBe(false)
    expect(client.call).toHaveBeenCalledOnce()
    expect(client.workspaceFiles).not.toHaveBeenCalled()
    expect(client.startScopeThread).not.toHaveBeenCalled()
  })

  it('preserves a missing file as a distinct read error', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({ ok: true, value: { entries: [] } }),
          'workspaceFiles/stat': () => ({
            ok: false,
            code: 'workspace-file/not-found',
            message: 'absent',
          }),
        },
      },
    })
    const files = provider(client)
    await expect(files.readFile({ ref, path: '/w/proj/missing' })).resolves.toMatchObject({
      success: false,
      remoteError: { code: 'REMOTE_FILE_NOT_FOUND' },
    })
    await expect(files.stat(ref, '/w/proj/missing')).resolves.toBeNull()
    await expect(files.readDocumentAsset(ref, '/w/proj/missing', 1024)).resolves.toBeNull()
    client.workspaceFiles.mockRejectedValueOnce(new CodexHostError('timeout', 'timeout'))
    await expect(files.readDocumentAsset(ref, '/w/proj/missing', 1024)).rejects.toThrow('timeout')
  })

  it('does not create a file scope on disconnect and can borrow the same Thread after recovery', async () => {
    const path = '/w/proj/STUDIO_HOME.md'
    const client = fakeClient({
      threadIds: ['old', 'recent'],
      files: {
        recent: {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': ({ path }) => ({
            ok: true,
            value: { absolutePath: '/w/proj/' + path, bytes: 3 },
          }),
          'workspaceFiles/read': () => ({
            ok: true,
            value: { absolutePath: path, text: '# A', eof: true },
          }),
        },
      },
    })
    const files = provider(client)
    client.call.mockRejectedValueOnce(new CodexHostError('not-ready', 'CH is disconnected'))
    await expect(files.readFile({ ref, path })).resolves.toMatchObject({
      success: false,
      remoteError: { layer: 'transport' },
    })
    expect(client.call).toHaveBeenCalledTimes(1)
    await expect(files.readFile({ ref, path })).resolves.toMatchObject({
      success: true,
      file: { content: '# A' },
    })
    expect(client.startScopeThread).not.toHaveBeenCalled()
  })

  it('borrows a historical Thread whose root is the workspace and hides symlinks', async () => {
    const client = fakeClient({
      threadIds: ['old', 'recent'],
      files: {
        recent: {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/w/proj/in.txt', bytes: 3 },
          }),
        },
      },
    })
    const tree = await provider(client).listFileTree({ ref, path: '/w/proj', depth: 1 })
    expect(tree.success).toBe(true)
    expect(tree.tree?.children?.map((node) => node.path)).toEqual(['/w/proj/src', '/w/proj/in.txt'])
    expect(client.startScopeThread).not.toHaveBeenCalled()
  })

  it('confines remote files to the exact project path and refuses unverified directory browsing', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': () => ({ ok: true, value: { absolutePath: '/outside/in.txt' } }),
        },
      },
    })
    client.manifestDetails.mockImplementation(async () => ({
      version: '0.37.1',
      officePreview: false,
      hostname: 'peer',
      platform: 'linux',
      epoch: 'e1',
      workspaceFiles: true,
      homeDir: '/w',
      projects: [],
    }))
    const files = new CodexHostRemoteProvider({
      connections: {
        list: () => [],
        get: () => ({ ...connection, origin: 'https://machine.example' }),
      },
      createClient: () => client as unknown as CodexHostClient,
    })
    await expect(files.directories(MACHINE, '/w/proj')).rejects.toMatchObject({
      code: 'UNVERIFIED_PATH',
    })
    expect((await files.readFile({ ref, path: '/w/proj/in.txt' })).success).toBe(false)
    expect(client.workspaceFiles).not.toHaveBeenCalledWith(
      'workspaceFiles/read',
      expect.anything(),
      expect.anything(),
    )
  })

  it('creates a scope Thread when nothing can be borrowed', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': () => ({ ok: true, value: { absolutePath: '/w/proj/in.txt' } }),
        },
      },
    })
    const tree = await provider(client).listFileTree({ ref })
    expect(tree.success).toBe(true)
    expect(client.startScopeThread).toHaveBeenCalledWith('/w/proj')
  })

  it('refuses a file that resolves outside the workspace before reading it', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': (args) => ({
            ok: true,
            value: {
              absolutePath: args['path'] === 'in.txt' ? '/w/proj/in.txt' : '/w/outside/secret.txt',
              bytes: 7,
            },
          }),
          'workspaceFiles/read': () => ({
            ok: true,
            value: { absolutePath: '/w/outside/secret.txt', text: 'SECRET' },
          }),
        },
      },
    })
    const result = await provider(client).readFile({ ref, path: '/w/proj/dirlink/secret.txt' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('工作空间以内')
    expect(client.workspaceFiles).not.toHaveBeenCalledWith(
      'workspaceFiles/read',
      expect.anything(),
      expect.anything(),
    )
  })

  it('learns the real root of a workspace that was empty when opened (macOS /tmp alias)', async () => {
    let created = false
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({
            ok: true,
            value: { entries: created ? [{ name: 'new.txt', type: 'file' }] : [] },
          }),
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/private/w/proj/new.txt', bytes: 2 },
          }),
          'workspaceFiles/read': () => ({
            ok: true,
            value: { absolutePath: '/private/w/proj/new.txt', text: 'hi' },
          }),
        },
      },
    })
    const files = provider(client)
    expect((await files.listFileTree({ ref })).success).toBe(true)
    created = true
    const result = await files.readFile({ ref, path: '/w/proj/new.txt' })
    expect(result).toMatchObject({ success: true, file: { content: 'hi' } })
  })

  it('still refuses a symlink out of a workspace that was empty when opened', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({
            ok: true,
            value: { entries: [{ name: 'link', type: 'other' }] },
          }),
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/w/outside/secret.txt', bytes: 6 },
          }),
          'workspaceFiles/read': () => ({
            ok: true,
            value: { absolutePath: '/w/outside/secret.txt', text: 'SECRET' },
          }),
        },
      },
    })
    const result = await provider(client).readFile({ ref, path: '/w/proj/link' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('工作空间以内')
  })

  it('refuses paths outside the workspace without asking the Host', async () => {
    const client = fakeClient({ files: {} })
    const result = await provider(client).readFile({ ref, path: '/w/proj/../outside/secret.txt' })
    expect(result.success).toBe(false)
    expect(client.workspaceFiles).not.toHaveBeenCalled()
  })

  it('reads a text file inside the workspace', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': (args) => ({
            ok: true,
            value: { absolutePath: `/w/proj/${String(args['path'])}`, bytes: 6 },
          }),
          'workspaceFiles/read': () => ({
            ok: true,
            value: { absolutePath: '/w/proj/in.txt', text: 'a\nb', eof: true },
          }),
        },
      },
    })
    const result = await provider(client).readFile({ ref, path: '/w/proj/in.txt' })
    expect(result).toMatchObject({
      success: true,
      file: { content: 'a\nb', totalLines: 2, complete: true },
    })
  })

  it('makes a new scope Thread after the Host forgot the old one', async () => {
    let forgotten = false
    const scopeFiles = {
      'workspaceFiles/list': rootListing,
      'workspaceFiles/stat': () =>
        ({ ok: true, value: { absolutePath: '/w/proj/in.txt' } }) as const,
    }
    const client = fakeClient({ files: { 'scope-1': scopeFiles, 'scope-2': scopeFiles } })
    const original = client.workspaceFiles.getMockImplementation()!
    client.workspaceFiles.mockImplementation(async (method, scopeId, args) =>
      forgotten && scopeId === 'scope-1'
        ? { ok: false, code: 'gateway/lookup-not-found', message: 'unavailable' }
        : original(method, scopeId, args),
    )
    const instance = provider(client)
    expect((await instance.listFileTree({ ref })).success).toBe(true)
    forgotten = true
    expect((await instance.listFileTree({ ref })).success).toBe(true)
    expect(client.startScopeThread).toHaveBeenCalledTimes(2)
  })

  it('does not report online from a live manifest when Web has lost its Host', async () => {
    const client = fakeClient({ files: {} })
    const files = provider(client)
    const failure = new CodexHostError('not-ready', 'CH is disconnected')
    client.call.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    await expect(files.listProjects(MACHINE)).rejects.toBe(failure)
    expect(await files.getStatus(ref)).toMatchObject({
      state: 'offline',
      remoteError: { layer: 'transport' },
    })
    expect((await files.getStatus(ref)).state).toBe('online')
    expect(client.startScopeThread).not.toHaveBeenCalled()
  })

  it('probes the terminal without opening a draft and isolates an unavailable harness', async () => {
    const client = fakeClient({ files: {} })
    const manifest = await client.manifestDetails()
    client.manifestDetails.mockResolvedValue(Object.assign(manifest, { nodeId: 'node-a' }))
    const terminalRequest = vi.fn(async (method: string) => ({
      ok: true,
      value: method === 'terminal/list' ? [] : { groups: [{ id: 'codex', models: [{}] }] },
    }))
    const files = provider(Object.assign(client, { terminalRequest }))
    const status = await files.getStatus(ref)
    expect(status.capabilities.shell.pty).toBe(true)
    expect(JSON.stringify(status)).not.toContain(connection.token)
    expect(terminalRequest.mock.calls.map(([method]) => method)).toEqual([
      'terminal/list',
      'session/modelCatalog',
    ])
    terminalRequest
      .mockResolvedValueOnce({ ok: true, value: [] })
      .mockResolvedValueOnce({ ok: true, value: { groups: [] } })
    expect(await files.getStatus(ref)).toMatchObject({
      state: 'online',
      capabilities: {
        shell: { pty: false, unavailableReason: expect.stringContaining('会话环境') },
        file: { read: true },
      },
    })
    terminalRequest.mockRejectedValueOnce(new Error('connection lost'))
    expect(await files.getStatus(ref)).toMatchObject({
      state: 'online',
      capabilities: { shell: { pty: false } },
    })
    terminalRequest.mockClear()
    const wrong = { ...ref, workspaceId: '/other' }
    expect((await files.getStatus(wrong)).capabilities.shell.pty).toBe(false)
    await expect(files.terminalConnection(wrong)).rejects.toThrow('重新打开')
    expect(terminalRequest).not.toHaveBeenCalled()
  })

  it('reports read-only capabilities and never exposes the token', async () => {
    const client = fakeClient({ files: {} })
    const status = await provider(client).getStatus(ref)
    expect(status.state).toBe('online')
    expect(status.capabilities.file).toMatchObject({
      tree: true,
      read: true,
      write: false,
      delete: false,
    })
    expect(status.capabilities.shell.pty).toBe(false)
    expect(JSON.stringify(status)).not.toContain(connection.token)
    const projects = await provider(client).listProjects(MACHINE)
    expect(JSON.stringify(projects)).not.toContain(connection.token)
    expect(projects.projects).toEqual([{ name: 'proj', path: '/w/proj', threadCount: 0 }])
  })

  it('writes are refused as unsupported', async () => {
    const result = await provider(fakeClient({ files: {} })).writeFile()
    expect(result).toMatchObject({ success: false, unavailable: true })
  })
})

describe('P2 workspace files', () => {
  function setup(
    bytes: number,
    data = Buffer.from('one\ntwo'),
    resolved = '/w/proj/sample',
    extra: Parameters<typeof provider>[1] = {},
  ) {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({
            ok: true,
            value: { entries: [{ name: 'sample', type: 'file' }] },
          }),
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/w/proj/sample', bytes, version: 'v1' },
          }),
        },
      },
    })
    const extended = Object.assign(client, {
      searchPaths: vi.fn(async () => ['sample', '../bad']),
      readBytes: vi.fn(
        async (
          _thread: string,
          _path: string,
          _limit: number,
          range?: { offset: number; length: number },
        ) => ({
          data: range ? data.subarray(range.offset, range.offset + range.length) : data,
          value: {
            absolutePath: resolved,
            eof: !range || range.offset + range.length === bytes,
            version: 'v1',
            offset: range?.offset ?? 0,
            bytes,
          },
        }),
      ),
      renderOffice: vi.fn(async () => ({
        data,
        value: { absolutePath: resolved, version: 'v1', bytes: data.length, eof: true, offset: 0 },
      })),
      downloadBytes: vi.fn(async () => data),
    })
    return { service: provider(extended, extra), client: extended }
  }
  it('exposes only checked size and version without fetching bytes', async () => {
    const { service, client } = setup(7)
    expect(await service.stat(ref, '/w/proj/sample')).toEqual({ size: 7, version: 'v1' })
    expect(client.readBytes).not.toHaveBeenCalled()
    await expect(service.stat(ref, '/w/proj/../other')).rejects.toThrow()
    client.workspaceFiles.mockRejectedValueOnce(new CodexHostError('timeout', 'timeout'))
    await expect(service.stat(ref, '/w/proj/sample')).rejects.toThrow('timeout')
  })
  it.each([
    { name: 'wrong.jpg', bytes: Buffer.from('89504e470d0a1a0a', 'hex'), kind: 'image' },
    {
      name: 'drawing.svg',
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      kind: 'image',
    },
    { name: 'note.pdf', bytes: Buffer.from('%PDF-1.7\n'), kind: 'pdf' },
    {
      name: 'note.docx',
      bytes: Buffer.from(
        zipSync({
          'word/document.xml': strToU8(
            '<w:document><w:body><w:p><w:r><w:t>同一份正文</w:t></w:r></w:p></w:body></w:document>',
          ),
        }),
      ),
      kind: 'office-preview',
    },
    {
      name: 'slides.pptx',
      bytes: Buffer.from(zipSync({ 'ppt/slides/slide1.xml': strToU8('<p:sld/>') })),
      kind: 'presentation',
    },
    {
      name: 'board.PrjPcb',
      bytes: Buffer.from('[Design]\nVersion=1.0\n[Document1]\nDocumentPath=library.SchLib'),
      kind: 'altium-project',
    },
  ])('returns the same preview for local and remote $name', async ({ name, bytes, kind }) => {
    const root = await mkdtemp(join(tmpdir(), 'studio-preview-parity-'))
    try {
      const path = join(root, name)
      await writeFile(path, bytes)
      const local = await new FileService({ getActiveWorkspace: () => root }).renderFile(path)
      expect(local.kind).toBe(kind)
      const remotePath = ref.path + '/' + name
      const { service, client } = setup(bytes.length, bytes)
      expect(await service.preview(ref, remotePath)).toEqual({ ...local, path: remotePath })
      expect(client.renderOffice).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it.each(['sample.zip', 'sample.tar', 'sample.pages'])(
    'never reads %s as source text',
    async (name) => {
      const { service, client } = setup(7)
      expect(await service.preview(ref, ref.path + '/' + name)).toMatchObject({
        kind: 'unsupported',
        reason: expect.stringContaining('下载'),
      })
      expect(client.readBytes).not.toHaveBeenCalled()
    },
  )
  it('keeps non-native media out of the text path even if its prefix is valid UTF-8', async () => {
    const data = Buffer.from('fLaC')
    const { service, client } = setup(data.length, data)
    expect(await service.preview(ref, '/w/proj/voice.flac')).toMatchObject({
      kind: 'unsupported',
      reason: expect.stringContaining('媒体'),
    })
    expect(client.readBytes).not.toHaveBeenCalled()
  })
  it('resolves only verified, in-project Altium references', async () => {
    const data = Buffer.from(
      '[Design]\nVersion=1.0\n[Document1]\nDocumentPath=sub\\power.SchDoc\n[Document2]\nDocumentPath=../../outside.PcbDoc',
    )
    const { service } = setup(data.length, data)
    expect(await service.preview(ref, '/w/proj/demo.PrjPcb')).toMatchObject({
      kind: 'altium-project',
      documents: [{ status: 'ready', path: '/w/proj/sub/power.SchDoc' }, { status: 'unavailable' }],
    })
  })
  it('renders Word from the original remote bytes without conversion or a local path', async () => {
    const data = Buffer.from(
      zipSync({
        'word/document.xml': strToU8(
          '<w:document><w:body><w:p><w:r><w:t>远程正文</w:t></w:r></w:p></w:body></w:document>',
        ),
      }),
    )
    const { service, client } = setup(data.length, data)
    const actual = await service.preview(ref, '/w/proj/note.docx')
    expect(actual).toMatchObject({
      kind: 'office-preview',
      blocks: [{ text: '远程正文' }],
    })
    expect(client.renderOffice).not.toHaveBeenCalled()
  })
  it('sends remote 3D models whole and converts STEP to STL locally', async () => {
    const glb = Buffer.from('glTF\x02\x00\x00\x00binary')
    expect(await setup(glb.length, glb).service.preview(ref, '/w/proj/part.GLB')).toEqual({
      kind: 'model',
      content: glb.toString('base64'),
      extension: '.glb',
    })
    const step = Buffer.from('ISO-10303-21;')
    expect((await setup(step.length, step).service.preview(ref, '/w/proj/a.step')).kind).toBe(
      'unsupported',
    )
    const convertStep = vi.fn(async () => ({
      ok: true as const,
      stl: Buffer.from('solid'),
      cached: false,
    }))
    const ok = setup(step.length, step, '/w/proj/sample', { convertStep })
    expect(await ok.service.preview(ref, '/w/proj/frame.STEP')).toEqual({
      kind: 'model',
      content: Buffer.from('solid').toString('base64'),
      extension: '.stl',
    })
    expect(convertStep).toHaveBeenCalledWith(
      step,
      'frame.STEP',
      expect.objectContaining({ path: 'frame.STEP' }),
    )
    expect(await ok.service.readDocumentAsset(ref, '/w/proj/frame.STEP', 1024)).toEqual(step)
    expect(convertStep).toHaveBeenCalledTimes(1)
    const failing = vi.fn(async () => ({ ok: false as const, message: 'STEP/STP 预览未启用。' }))
    const bad = setup(step.length, step, '/w/proj/sample', { convertStep: failing })
    expect(await bad.service.preview(ref, '/w/proj/a.stp')).toMatchObject({
      kind: 'unsupported',
      reason: expect.stringContaining('STEP/STP 预览未启用。'),
    })
    const huge = setup(65 * 1024 * 1024)
    expect((await huge.service.preview(ref, '/w/proj/big.stl')).kind).toBe('unsupported')
    expect(huge.client.readBytes).not.toHaveBeenCalled()
  })
  it('keeps text with a few stray control bytes but refuses NUL and control-heavy data', async () => {
    const text = Buffer.concat([Buffer.alloc(5000, 'x'), Buffer.from([0x15, 0x18])])
    expect((await setup(text.length, text).service.preview(ref, '/w/proj/a.js')).kind).toBe('text')
    const controls = Buffer.alloc(100, 0x01)
    expect((await setup(100, controls).service.preview(ref, '/w/proj/b')).kind).toBe('unsupported')
    const nul = Buffer.from('abc\0def')
    expect((await setup(nul.length, nul).service.preview(ref, '/w/proj/c')).kind).toBe(
      'unsupported',
    )
  })
  it('binds Office PDF to the stat result and caps the input before conversion', async () => {
    const data = Buffer.from('%PDF-test')
    // The checked source read precedes conversion and has its own size and path.
    const source = Buffer.alloc(75)
    const { service, client } = setup(source.length, source)
    const pdf = {
      data,
      value: {
        absolutePath: '/w/proj/sample',
        version: 'v1',
        bytes: data.length,
        eof: true,
        offset: 0,
      },
    }
    client.renderOffice.mockResolvedValueOnce(pdf)
    expect(await service.preview(ref, '/w/proj/sample.docx')).toEqual({
      kind: 'pdf',
      encoding: 'binary',
      mimeType: 'application/pdf',
      path: '/w/proj/sample.docx',
      fileName: 'sample.docx',
      content: new Uint8Array(data),
    })
    client.renderOffice.mockResolvedValueOnce({
      ...pdf,
      value: { ...pdf.value, absolutePath: '/outside' },
    })
    expect((await service.preview(ref, '/w/proj/sample.xlsx')).kind).toBe('unsupported')
    expect(client.renderOffice).toHaveBeenCalledTimes(2)
    const truncated = setup(source.length, source.subarray(0, -1))
    await expect(truncated.service.preview(ref, '/w/proj/sample.docx')).rejects.toThrow(
      '文件已变化',
    )
    expect(truncated.client.renderOffice).not.toHaveBeenCalled()
    const large = setup(11 * 1024 * 1024)
    expect((await large.service.preview(ref, '/w/proj/sample.ppt')).kind).toBe('unsupported')
    expect(large.client.renderOffice).not.toHaveBeenCalled()
  })

  it('adapts checked Gerber and binary Altium bytes to the local drawing models', async () => {
    const layer = Buffer.from('%FSLAX24Y24*%%MOMM*%X000000Y000000D02*X010000Y020000D01*M02*')
    const gerber = await setup(layer.length, layer).service.preview(ref, '/w/proj/top.gtl')
    expect(gerber.kind === 'gerber' && gerber.geometry.segments.length).toBe(1)
    const sheet = Buffer.from(
      serializeAltiumSchDocToBinary(
        '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\n|RECORD=31|SHEETSTYLE=0\n|RECORD=27|LOCATIONCOUNT=2|X1=100|Y1=100|X2=200|Y2=100',
      ),
    )
    const result = await setup(sheet.length, sheet).service.preview(ref, '/w/proj/schematic.SchDoc')
    expect(result.kind === 'altium-drawing' && result.counts).toContainEqual({
      label: '导线',
      value: 1,
    })
  })
  it('reads only a complete UTF-8 prefix', async () => {
    const limit = 2 * 1024 * 1024
    const data = Buffer.concat([Buffer.alloc(limit - 1, 97), Buffer.from('图')])
    const { service, client } = setup(data.length, data)
    const result = await service.preview(ref, '/w/proj/big.txt')
    expect(result.kind === 'text' && result.prefix).toEqual({
      shown: limit - 1,
      total: data.length,
    })
    expect(client.readBytes).toHaveBeenCalledTimes(1)
  })
  it('checks version on each PDF chunk and rejects oversized drawings before reading', async () => {
    const size = 2 * 1024 * 1024 + 7
    const data = Buffer.alloc(size)
    data.write('%PDF-')
    const { service, client } = setup(size, data)
    expect((await service.preview(ref, '/w/proj/a.pdf')).kind).toBe('pdf')
    expect(client.readBytes).toHaveBeenCalledTimes(2)
    const normal = client.readBytes.getMockImplementation()!
    client.readBytes.mockImplementation(async (...args) => {
      const result = await normal(...args)
      if (args[3]?.offset) result.value.version = 'changed'
      return result
    })
    await expect(service.preview(ref, '/w/proj/a.pdf')).rejects.toThrow('文件已变化')
    const large = setup(33 * 1024 * 1024)
    expect((await large.service.preview(ref, '/w/proj/a.PcbDoc')).kind).toBe('unsupported')
    expect(large.client.readBytes).not.toHaveBeenCalled()
  })
  it('binds media reads to their opened path, version and connection', async () => {
    const { service, client } = setup(7)
    const media = await service.preview(ref, '/w/proj/clip.wav', undefined, 12)
    if (media.kind !== 'stream') throw new Error('expected media')
    expect(client.readBytes).not.toHaveBeenCalled()
    const range = () =>
      service.media.respond(new Request(media.url, { headers: { Range: 'bytes=2-5' } })).text()
    expect(await range()).toBe('e\ntw')
    const normal = client.readBytes.getMockImplementation()!
    client.readBytes.mockImplementationOnce(async (...args) => {
      const result = await normal(...args)
      result.value.absolutePath = '/outside/clip.wav'
      return result
    })
    await expect(range()).rejects.toThrow('工作空间以内')
    client.readBytes.mockImplementationOnce(async (...args) => {
      const result = await normal(...args)
      result.value.version = 'changed'
      return result
    })
    await expect(range()).rejects.toThrow('文件已变化')
    service.reset(ref.endpointId)
    expect(service.media.respond(new Request(media.url)).status).toBe(404)
  })
  it('exports diagnostic facts without credentials or conversation, command and file bodies', async () => {
    const { service, client } = setup(10)
    const injected = {
      token: 'credential-canary',
      message: 'message-canary',
      command: 'command-canary',
      contents: 'file-canary',
    }
    const manifest = await client.manifestDetails()
    client.manifestDetails.mockResolvedValue({
      ...manifest,
      ...injected,
      epoch: injected.token,
      hostname: injected.command,
      projects: [{ id: 'p', name: injected.message, path: injected.contents, threadIds: [] }],
    })
    await service.listProjects(MACHINE)
    const report = service
      .diagnosticLines(() => ({
        ...injected,
        state: 'reconnecting',
        retries: 3,
        resets: 1,
        lagResets: 138,
        lastDisconnect: 'stream-relay-backpressure',
      }))
      .join()
    expect(report).toContain(
      'state=reconnecting · version=0.37.1 · epoch=? · workspaceFiles=true · officePreview=true · reconnectAttempts=3 · resets=1 · lagResets=138 · disconnect=stream-relay-backpressure',
    )
    for (const value of Object.values(injected)) expect(report.includes(value)).toBe(false)
  })

  it('searches content and rejects outside candidates', async () => {
    expect((await setup(7).service.search(ref, 'two')).hits).toEqual([
      { path: '/w/proj/sample' },
      { path: '/w/proj/sample', line: 2 },
    ])
  })
  it('refuses an escaping readBytes result and a download outside the project', async () => {
    const { service } = setup(7, undefined, '/other/file')
    await expect(service.preview(ref, '/w/proj/sample')).rejects.toThrow('工作空间以内')
    await expect(service.download(ref, '/other/file', vi.fn())).rejects.toThrow('工作空间以内')
  })
  it('skips transfer on oversized previews and cancelled saves', async () => {
    const { service, client } = setup(65 * 1024 * 1024)
    expect((await service.preview(ref, '/w/proj/sample.mp4')).kind).toBe('unsupported')
    expect(client.readBytes).not.toHaveBeenCalled()
    const small = setup(7)
    expect(await small.service.download(ref, '/w/proj/sample', async () => undefined)).toBe(false)
    expect(small.client.downloadBytes).not.toHaveBeenCalled()
  })
  it('renders binary as a placeholder and images as image data', async () => {
    const { service } = setup(2, Buffer.from([0, 1]))
    expect((await service.preview(ref, '/w/proj/sample')).kind).toBe('unsupported')
    expect((await service.preview(ref, '/w/proj/sample.png')).kind).toBe('unsupported')
    const png = setup(8, Buffer.from('89504e470d0a1a0a', 'hex'))
    expect((await png.service.preview(ref, '/w/proj/sample.png')).kind).toBe('image')
  })
  it('saves only verified download bytes and preserves an existing destination on failure', async () => {
    const dir = await mkdtemp(join(process.cwd(), '.p2-download-test-'))
    const destination = join(dir, 'output')
    try {
      const { service, client } = setup(7)
      expect(await service.download(ref, '/w/proj/sample', async () => destination)).toBe(true)
      expect(await readFile(destination, 'utf8')).toBe('one\ntwo')
      client.downloadBytes.mockResolvedValueOnce(Buffer.from('changed'))
      await expect(
        service.download(ref, '/w/proj/sample', async () => destination),
      ).rejects.toThrow('文件已变化')
      expect(await readFile(destination, 'utf8')).toBe('one\ntwo')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('lists only immediate directories and rejects a symlink outside home before calling dirs', async () => {
    const home = await mkdtemp(join(process.cwd(), '.p2-dir-test-'))
    try {
      await mkdir(join(home, 'child'))
      await symlink(process.cwd(), join(home, 'outside'))
      const base = fakeClient({ files: {} })
      const baseManifest = await base.manifestDetails()
      const client = Object.assign(base, {
        manifestDetails: async () => ({ ...baseManifest, homeDir: home }),
        directories: vi.fn(async () => ({
          path: home,
          entries: [
            { name: 'child', kind: 'directory', path: join(home, 'child') },
            { name: 'a.txt', kind: 'file', path: join(home, 'a.txt') },
            { name: '../outside', kind: 'directory', path: process.cwd() },
          ],
        })),
      })
      const service = provider(client)
      expect(await service.directories(MACHINE, home)).toEqual({
        path: home,
        parent: null,
        children: ['child'],
      })
      await expect(service.directories(MACHINE, join(home, 'outside'))).rejects.toThrow('主目录外')
      expect(client.directories).toHaveBeenCalledTimes(1)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
  it('blocks directory requests outside home', async () => {
    await expect(setup(0).service.directories(MACHINE, '/outside')).rejects.toThrow('主目录')
  })
})

describe('CodexHostRemoteProvider.prepareOpen', () => {
  it('verifies an existing folder, expands ~ against homeDir, and reuses the cached scope', async () => {
    const base = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': ({ path }) => ({
            ok: true,
            value: {
              path: path === '.' ? '' : path,
              entries: [{ name: path === '.' ? 'work' : 'proj', type: 'directory' }],
            },
          }),
        },
        'scope-2': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/Users/alice/work/proj/in.txt', bytes: 3 },
          }),
        },
      },
    })
    const baseManifest = await base.manifestDetails()
    const client = Object.assign(base, {
      manifestDetails: async () => ({
        ...baseManifest,
        version: '0.41.0',
        officePreview: false,
        hostname: 'study-mac.local',
        homeDir: '/Users/alice',
        projects: [],
      }),
    })
    const remoteConn = { ...connection, name: '书房 Mac', origin: 'http://192.168.1.24:4400' }
    const service = new CodexHostRemoteProvider({
      connections: {
        list: () => [],
        get: (id) => (id === MACHINE ? remoteConn : null),
      },
      createClient: () => client as unknown as CodexHostClient,
    })

    const result = await service.prepareOpen(MACHINE, '~/work/proj/')
    expect(result).toEqual({
      ok: true,
      path: '/Users/alice/work/proj',
      machineName: '书房 Mac',
      filesAvailable: true,
    })
    expect(client.startScopeThread).toHaveBeenCalledTimes(2)
    expect(client.startScopeThread).toHaveBeenCalledWith('/Users/alice/work/proj')

    const tree = await service.listFileTree({
      ref: {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: MACHINE,
        workspaceId: '/Users/alice/work/proj',
        path: '/Users/alice/work/proj',
      },
    })
    expect(tree.success).toBe(true)
    expect(client.startScopeThread).toHaveBeenCalledTimes(2)
  })

  it('rejects non-POSIX, control-char, and .. paths before calling workspaceFiles', async () => {
    const client = fakeClient({ files: {} })
    const service = provider(client)

    for (const badPath of ['relative/dir', 'C:\\work\\proj', '/w/proj/../etc', '/w/proj\u0000']) {
      const res = await service.prepareOpen(MACHINE, badPath)
      expect(res).toMatchObject({ ok: false, code: 'INVALID_PATH' })
    }
    expect(client.startScopeThread).not.toHaveBeenCalled()
    expect(client.workspaceFiles).not.toHaveBeenCalled()
  })

  it('returns WORKSPACE_NOT_FOUND without echoing external paths and drops failed pending scope', async () => {
    const client = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': rootListing,
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: '/w/missing-repo/in.txt', bytes: 3 },
          }),
        },
      },
    })
    const hostErr = new CodexHostError(
      'remote-error',
      'ENOENT: no such file or directory, chdir /private/secret/real',
    )
    client.startScopeThread.mockRejectedValueOnce(hostErr)
    const service = provider(client)

    const failed = await service.prepareOpen(MACHINE, '/w/missing-repo')
    expect(failed).toMatchObject({ ok: false, code: 'WORKSPACE_NOT_FOUND' })
    expect(JSON.stringify(failed)).not.toContain('/private/secret/real')

    const retried = await service.prepareOpen(MACHINE, '/w/missing-repo')
    expect(retried).toMatchObject({ ok: true, path: '/w/missing-repo' })
  })

  it('returns NOT_A_DIRECTORY with parentDir from RPC error, list error, and local fs.stat', async () => {
    const clientFromRpc = fakeClient({ files: {} })
    clientFromRpc.startScopeThread.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'ENOTDIR: not a directory, /private/real/file.json'),
    )
    const first = await provider(clientFromRpc).prepareOpen(
      MACHINE,
      '/Users/alice/work/payment-service/package.json',
    )
    expect(first).toMatchObject({
      ok: false,
      code: 'NOT_A_DIRECTORY',
      parentDir: '/Users/alice/work/payment-service',
    })
    expect(JSON.stringify(first)).not.toContain('/private/real/file.json')

    const clientFromList = fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({
            ok: false,
            code: 'workspace-file/not-a-directory',
            message: 'ENOTDIR: not a directory, /private/real/README.md',
          }),
        },
      },
    })
    const second = await provider(clientFromList).prepareOpen(MACHINE, '/w/proj/README.md')
    expect(second).toMatchObject({
      ok: false,
      code: 'NOT_A_DIRECTORY',
      parentDir: '/w/proj',
    })
    expect(JSON.stringify(second)).not.toContain('/private/real/README.md')

    const dir = await mkdtemp(join(process.cwd(), '.p2-prepare-file-'))
    try {
      const localFile = join(dir, 'plain.txt')
      await writeFile(localFile, 'hello', 'utf8')
      const localClient = fakeClient({ files: {} })
      const third = await provider(localClient).prepareOpen(MACHINE, localFile)
      expect(third).toMatchObject({
        ok: false,
        code: 'NOT_A_DIRECTORY',
        parentDir: dir,
      })
      expect(localClient.startScopeThread).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('allows opening a project path symlinked outside home while keeping post-open reads fenced', async () => {
    const home = await mkdtemp(join(process.cwd(), '.p2-prepare-home-'))
    const external = await mkdtemp(join(process.cwd(), '.p2-prepare-vol-'))
    try {
      const realProj = join(external, 'linked-proj')
      await mkdir(realProj)
      const linkedProj = join(home, 'linked-proj')
      await symlink(realProj, linkedProj)

      const base = fakeClient({
        files: {
          'scope-1': {
            'workspaceFiles/list': () => ({
              ok: true,
              value: {
                entries: [
                  { name: 'in.txt', type: 'file' },
                  { name: 'escape', type: 'other' },
                ],
              },
            }),
            'workspaceFiles/stat': (args) => ({
              ok: true,
              value: {
                absolutePath:
                  args['path'] === 'in.txt' ? `${realProj}/in.txt` : '/Volumes/Other/secret.txt',
                bytes: 5,
              },
            }),
            'workspaceFiles/read': (args) => ({
              ok: true,
              value: {
                absolutePath:
                  args['path'] === 'in.txt' ? `${realProj}/in.txt` : '/Volumes/Other/secret.txt',
                text: 'hello',
                eof: true,
              },
            }),
          },
        },
      })
      const baseManifest = await base.manifestDetails()
      const client = Object.assign(base, {
        manifestDetails: async () => ({ ...baseManifest, homeDir: home }),
      })
      const service = provider(client)

      const prepared = await service.prepareOpen(MACHINE, linkedProj)
      expect(prepared).toEqual({
        ok: true,
        path: linkedProj,
        machineName: 'Mac',
        filesAvailable: true,
      })

      const linkedRef: RemoteWorkspaceRef = {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: MACHINE,
        workspaceId: linkedProj,
        path: linkedProj,
      }
      const allowed = await service.readFile({ ref: linkedRef, path: `${linkedProj}/in.txt` })
      expect(allowed).toMatchObject({ success: true, file: { content: 'hello' } })

      const blocked = await service.readFile({ ref: linkedRef, path: `${linkedProj}/escape` })
      expect(blocked.success).toBe(false)
      expect(blocked.error).toContain('工作空间以内')
      expect(client.workspaceFiles).not.toHaveBeenCalledWith(
        'workspaceFiles/read',
        expect.anything(),
        { path: 'escape' },
      )
      expect(client.startScopeThread).toHaveBeenCalledTimes(1)
    } finally {
      await rm(home, { recursive: true, force: true })
      await rm(external, { recursive: true, force: true })
    }
  })

  it('maps FILES_SERVICE_UNAVAILABLE and preserves connection/auth errors from manifest and scope', async () => {
    const noFilesClient = fakeClient({ files: {}, workspaceFiles: false })
    expect(await provider(noFilesClient).prepareOpen(MACHINE, '/w/proj')).toMatchObject({
      ok: false,
      code: 'FILES_SERVICE_UNAVAILABLE',
    })

    const authClient = fakeClient({ files: {} })
    authClient.manifestDetails.mockRejectedValueOnce(
      new CodexHostError('auth', '访问令牌无效或已被重新生成'),
    )
    expect(await provider(authClient).prepareOpen(MACHINE, '/w/proj')).toMatchObject({
      ok: false,
      code: 'AUTH_FAILED',
    })

    const scopeOfflineClient = fakeClient({ files: {} })
    scopeOfflineClient.startScopeThread.mockRejectedValueOnce(
      new CodexHostError('unreachable', '无法连接', { networkCode: 'ECONNREFUSED' }),
    )
    const offlineResult = await provider(scopeOfflineClient).prepareOpen(MACHINE, '/w/proj')
    expect(offlineResult).toMatchObject({
      ok: false,
      code: 'UNREACHABLE',
      networkCode: 'ECONNREFUSED',
    })
    expect(JSON.stringify(offlineResult)).not.toContain(connection.token)

    const reconnectingClient = fakeClient({ files: {} })
    reconnectingClient.startScopeThread.mockRejectedValueOnce(
      new CodexHostError('not-ready', 'CodexHost 正在重新连接，请稍后再试'),
    )
    expect(await provider(reconnectingClient).prepareOpen(MACHINE, '/w/proj')).toMatchObject({
      ok: false,
      code: 'NOT_READY',
    })

    const scopeAuthClient = fakeClient({ files: {} })
    scopeAuthClient.startScopeThread.mockRejectedValueOnce(
      new CodexHostError('auth', '访问令牌无效或已被重新生成'),
    )
    expect(await provider(scopeAuthClient).prepareOpen(MACHINE, '/w/proj')).toMatchObject({
      ok: false,
      code: 'AUTH_FAILED',
    })
  })
})

describe('CodexHostRemoteProvider.prepareClone', () => {
  const listed = (realRoot: string, entries: unknown[] = [{ name: 'in.txt', type: 'file' }]) =>
    fakeClient({
      files: {
        'scope-1': {
          'workspaceFiles/list': () => ({ ok: true, value: { entries } }),
          'workspaceFiles/stat': () => ({
            ok: true,
            value: { absolutePath: `${realRoot}/in.txt`, bytes: 3 },
          }),
        },
      },
    })

  it.each(['http://127.0.0.1:4410', 'https://remote.example'])(
    'refuses a parent known to be an alias on %s, which can still be opened',
    async (origin) => {
      const create = (realRoot: string) =>
        new CodexHostRemoteProvider({
          connections: { list: () => [], get: () => ({ ...connection, origin }) },
          createClient: () => listed(realRoot) as unknown as CodexHostClient,
        })
      const aliased = create('/private/w/proj')
      expect(await aliased.prepareOpen(MACHINE, '/w/proj')).toMatchObject({ ok: true })
      const refused = await aliased.prepareClone(MACHINE, '/w/proj')
      expect(refused).toMatchObject({ ok: false, code: 'INVALID_PATH' })
      expect(JSON.stringify(refused)).not.toContain('/private/w/proj')
      expect(await create('/w/proj').prepareClone(MACHINE, '/w/proj')).toMatchObject({
        ok: true,
        path: '/w/proj',
      })
    },
  )

  it('recognises an empty linked folder on this computer', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-clone-parent-')))
    try {
      const real = join(dir, 'real')
      const link = join(dir, 'link')
      await mkdir(real)
      await symlink(real, link)
      expect(await provider(listed(real, [])).prepareOpen(MACHINE, link)).toMatchObject({
        ok: true,
      })
      expect(await provider(listed(real, [])).prepareClone(MACHINE, link)).toMatchObject({
        ok: false,
        code: 'INVALID_PATH',
      })
      expect(await provider(listed(real, [])).prepareClone(MACHINE, real)).toMatchObject({
        ok: true,
        path: real,
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never reaches the executor with an aliased or unreachable parent', async () => {
    const run = vi.fn(async () => ({ kind: 'unavailable' as const }))
    const firstClone = { supports: () => true, connected: () => false, run }
    const input = {
      machineId: MACHINE,
      requestId: '5d0f2f3e-6d0c-4c55-8f0b-0f6f0f1f2a3b',
      parent: '/w/proj',
      name: 'web',
      url: 'https://github.com/org/web.git',
      auth: 'remote' as const,
    }
    expect(
      await provider(listed('/private/w/proj'), { firstClone }).firstClone.start(1, input),
    ).toMatchObject({ success: false, error: { code: 'INVALID_PATH' } })
    const offline = listed('/w/proj')
    offline.startScopeThread.mockRejectedValueOnce(
      new CodexHostError('unreachable', 'raw-detail', { networkCode: 'ECONNREFUSED' }),
    )
    const failure = await provider(offline, { firstClone }).firstClone.start(1, input)
    expect(failure).toMatchObject({
      success: false,
      error: { code: 'UNREACHABLE', networkCode: 'ECONNREFUSED' },
    })
    expect(JSON.stringify(failure)).not.toContain('raw-detail')
    expect(run).not.toHaveBeenCalled()
  })
})

describe('remote home folder picker', () => {
  function fixture() {
    const home = '/Users/example'
    const list = vi.fn(
      ({ path }: Record<string, unknown>): CodexHostWorkspaceFileResult => ({
        ok: true,
        value: {
          path: path === '.' ? '' : path,
          entries:
            path === '.'
              ? [
                  { type: 'directory', name: 'Desktop' },
                  { type: 'other', name: 'alias' },
                  { type: 'file', name: 'note' },
                  { type: 'directory', name: '../escape' },
                ]
              : [{ type: 'directory', name: 'new' }],
        },
      }),
    )
    const client = fakeClient({
      files: {
        'scope-1': { 'workspaceFiles/list': list },
        'scope-2': { 'workspaceFiles/list': list },
        'scope-3': { 'workspaceFiles/list': list },
      },
    })
    const manifest = client.manifestDetails.getMockImplementation()!
    client.manifestDetails.mockImplementation(async () => ({
      ...(await manifest()),
      homeDir: home,
    }))
    const service = new CodexHostRemoteProvider({
      connections: {
        list: () => [],
        get: () => ({ ...connection, origin: 'https://remote.example' }),
      },
      createClient: () => client as unknown as CodexHostClient,
    })
    return { client, service, home, list }
  }
  it('confines every hop to real directories, including typed paths, and drops the picker scope', async () => {
    const { client, service, home } = fixture()
    for (const path of [home + '/../etc', home + '2', '/etc'])
      await expect(service.directories(MACHINE, path, 1)).rejects.toMatchObject({
        code: 'INVALID_PATH',
      })
    expect(client.startScopeThread).not.toHaveBeenCalled()
    expect((await service.directories(MACHINE, home, 1)).children).toEqual(['Desktop'])
    expect((await service.directories(MACHINE, home + '/Desktop', 1)).children).toEqual(['new'])
    await expect(service.directories(MACHINE, home + '/alias/child', 1)).rejects.toMatchObject({
      code: 'UNVERIFIED_PATH',
    })
    expect(await service.prepareOpen(MACHINE, '~/alias', 1)).toMatchObject({
      ok: false,
      code: 'UNVERIFIED_PATH',
    })
    expect(await service.prepareOpen(MACHINE, '~/note', 1)).toMatchObject({
      ok: false,
      code: 'NOT_A_DIRECTORY',
      parentDir: home,
    })
    expect(client.startScopeThread).toHaveBeenCalledTimes(1)
    expect(
      client.workspaceFiles.mock.calls.every(
        ([method, , args]) =>
          method === 'workspaceFiles/list' && ['.', 'Desktop'].includes(String(args.path)),
      ),
    ).toBe(true)
    service.closeDirectories(1)
    await service.directories(MACHINE, home, 1)
    expect(client.startScopeThread).toHaveBeenCalledTimes(2)
  })
  it('rechecks cached targets and does not turn unclassified or denied failures into not found', async () => {
    const { service, list } = fixture()
    const open = () => service.prepareOpen(MACHINE, '/other/project', 1)
    expect(await open()).toMatchObject({ ok: true })
    for (const [code, expected] of [
      ['workspace-file/permission-denied', 'ACCESS_DENIED'],
      ['unknown', 'REMOTE_ERROR'],
      ['workspace-file/not-found', 'WORKSPACE_NOT_FOUND'],
    ]) {
      list.mockReturnValueOnce({ ok: false, code: code!, message: 'private-content' })
      const result = await open()
      expect(result).toMatchObject({ ok: false, code: expected })
      expect(JSON.stringify(result)).not.toContain('private-content')
    }
  })
  it('rejects mismatched lists, truncated negative results, and retries an expired home scope once', async () => {
    const { service, list, home, client } = fixture()
    list.mockReturnValueOnce({ ok: true, value: { path: 'mismatch', entries: [] } })
    await expect(service.directories(MACHINE, home, 3)).rejects.toMatchObject({
      code: 'UNVERIFIED_PATH',
    })
    list.mockReturnValueOnce({ ok: true, value: { path: '', entries: [], truncated: true } })
    expect(await service.prepareOpen(MACHINE, '~/missing', 3)).toMatchObject({
      code: 'UNVERIFIED_PATH',
    })
    list.mockReturnValueOnce({ ok: false, code: 'gateway/lookup-not-found', message: 'expired' })
    expect((await service.directories(MACHINE, home, 3)).children).toEqual(['Desktop'])
    expect(client.startScopeThread).toHaveBeenCalledTimes(2)
  })
})
