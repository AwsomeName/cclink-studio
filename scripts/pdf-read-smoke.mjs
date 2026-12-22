import { mkdtemp, realpath, rm, mkdir, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { manual } from './smoke-pdf-sample.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-pdf-read-')))
console.log('isolated directory', directory)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = '43921'
const studio = createDevelopmentSmoke(import.meta.url, { directory, scenario: 'pdf-read' })
try {
  const workspaceKey = join(studio.home, 'project'),
    path = join(workspaceKey, 'manual.pdf')
  await mkdir(workspaceKey, { recursive: true })
  await writeFile(path, manual())
  const { fixture } = await studio.launch()
  const call = (name, args = {}) =>
    fixture('scenario:call', { name, arguments: { ref: 'pdf1', ...args } })
  for (const board of [true, false]) {
    await fixture('scenario:start', { workspaceKey, board })
    assert.equal((await call('pdf_info')).isError, true)
    await fixture('scenario:start', { workspaceKey, board, path })
    const text = async (name, args) => {
      const out = await call(name, args)
      assert(!out.isError, out.content[0].text)
      return JSON.parse(out.content[0].text)
    }
    assert.equal((await text('pdf_info')).pages, 1)
    assert.match((await text('pdf_read', { page: 1 })).hits[0].text, /SDA/)
    assert.equal((await text('pdf_search', { query: 'SDA' })).hits[0].page, 1)
    const image = await call('pdf_render', { page: 1 })
    assert(image.png && image.bytes > 400, JSON.stringify(image))
    assert.equal((await call('pdf_read', { page: 1, filePath: path })).isError, true)
    await writeFile(path, manual() + '\n')
    assert.equal((await call('pdf_info')).isError, true)
    console.log('PASS PDF text, search, PNG and mount boundaries', board ? 'board' : 'ordinary')
  }
  await fixture('scenario:release')
} finally {
  try {
    await studio.stop()
  } finally {
    await rm(directory, { recursive: true, force: true })
    await assert.rejects(access(directory), { code: 'ENOENT' })
    console.log('removed', directory)
  }
}
