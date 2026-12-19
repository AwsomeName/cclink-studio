import { describe, it, expect, vi } from 'vitest'
import { CodexHostClient } from './codexhost-client'

function host(response: Response) {
  const fetchImpl = vi.fn(async () => response)
  return {
    client: new CodexHostClient({ origin: 'http://127.0.0.1', token: '', fetchImpl }),
    fetchImpl,
  }
}
describe('CodexHost peer files', () => {
  it('decodes the metadata and binary attachment from readBytes', async () => {
    const form = new FormData()
    form.set(
      'metadata',
      JSON.stringify({ result: { ok: true, value: { absolutePath: '/project/p', bytes: 2 } } }),
    )
    form.set('bytes-0', new Blob([new Uint8Array([1, 2])]))
    const { client, fetchImpl } = host(new Response(form))
    const read = await client.readBytes('scope', 'p', 2)
    expect([...read.data]).toEqual([1, 2])
    expect(read.value.absolutePath).toBe('/project/p')
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('workspace-files/rpc'),
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        body: expect.stringContaining('"method":"workspaceFiles/readBytes"'),
      }),
    )
  })
  it('maps a missing remote converter without propagating its message', async () => {
    const { client } = host(
      Response.json({
        result: {
          ok: false,
          error: {
            code: 'document-render/failed',
            details: { reason: 'unavailable' },
            message: 'private',
          },
        },
      }),
    )
    await expect(client.renderOffice('scope', 'report.docx', 1024)).rejects.toThrow(
      /^对端 Office 转换服务不可用$/,
    )
  })
  it('bounds download bytes even without a content length', async () => {
    await expect(
      host(new Response(new Uint8Array(5))).client.downloadBytes('scope', 'a', 4),
    ).rejects.toThrow('大小限制')
  })
  it('encodes paths and returns only file search candidates', async () => {
    const { client, fetchImpl } = host(
      Response.json({
        items: [
          { kind: 'file', path: 'a' },
          { kind: 'directory', path: 'b' },
        ],
      }),
    )
    expect(await client.searchPaths('s', 'a&b')).toEqual(['a'])
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining('q=a%26b'), expect.anything())
  })
})

it('rejects a temporary thread rooted somewhere other than the requested folder', async () => {
  for (const cwd of ['/other', undefined]) {
    const { client } = host(Response.json({ result: { thread: { id: 'scope', cwd } } }))
    await expect(client.startScopeThread('/home')).rejects.toMatchObject({ code: 'protocol' })
  }
})
