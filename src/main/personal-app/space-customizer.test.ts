import { mkdtemp, realpath, mkdir, rm, readFile, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { customizeSpace } from './space-customizer'
import { initGit } from './personal-project'
import { FileService } from '../fs/file-service'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))
let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'space-customize-')))
  await mkdir(join(root, '应用'))
  await writeFile(join(root, '应用/App.tsx'), 'original')
  await writeFile(join(root, 'personal.ts'), 'private')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const reply = (file = 'App.tsx', before = 'original') =>
  JSON.stringify({ reply: '改动待预览', edits: [{ file, before, after: 'edited' }] })
function fixture() {
  const files = new FileService({ getActiveWorkspace: () => root })
  return {
    root,
    request: '调整标题',
    history: [],
    signal: new AbortController().signal,
    bridge: { requestInternalText: vi.fn(async (_args: { prompt: string }) => reply()) },
    files,
    instructions: resolve('resources/personal-app/template/README.md'),
    clean: vi.fn(async () => true),
    verify: vi.fn(async () => {}),
    compile: vi.fn(async () => {}),
  }
}
it('requires Git before requesting text and never supplies personal data to the model', async () => {
  const f = fixture()
  await expect(customizeSpace(f)).rejects.toThrow('Git')
  expect(f.bridge.requestInternalText).not.toHaveBeenCalled()
  await initGit(root)
  const result = await customizeSpace(f)
  expect(result.paths).toEqual(['App.tsx'])
  expect(f.bridge.requestInternalText.mock.calls[0][0].prompt).not.toContain('personal.ts')
  expect(await readFile(join(root, '应用/App.tsx'), 'utf8')).toBe('edited')
  expect(await readFile(join(root, 'personal.ts'), 'utf8')).toBe('private')
  expect(f.compile).toHaveBeenCalledWith({ 'App.tsx': 'edited' })
})
it('rejects arbitrary paths, symlinks, dirty sessions, stale source and failed compilations', async () => {
  await initGit(root)
  const f = fixture()
  for (const name of [
    '../personal.ts',
    'space-views/../App.tsx',
    '/tmp/file.css',
    '个人资料.md',
    '.git/config',
  ]) {
    f.bridge.requestInternalText.mockResolvedValueOnce(reply(name, ''))
    await expect(customizeSpace(f)).rejects.toThrow()
  }
  f.clean.mockResolvedValueOnce(false)
  await expect(customizeSpace(f)).rejects.toThrow('未保存')
  f.compile.mockRejectedValueOnce(Error('编译失败'))
  await expect(customizeSpace(f)).rejects.toThrow('编译失败')
  expect(await readFile(join(root, '应用/App.tsx'), 'utf8')).toBe('original')
  f.compile.mockImplementationOnce(async () => {
    await writeFile(join(root, '应用/App.tsx'), 'changed')
  })
  await expect(customizeSpace(f)).rejects.toThrow('变化')
  expect(await readFile(join(root, '应用/App.tsx'), 'utf8')).toBe('changed')
  await symlink(join(root, 'personal.ts'), join(root, '应用/link.ts'))
  await expect(customizeSpace(f)).rejects.toThrow('链接')
  expect(await readFile(join(root, 'personal.ts'), 'utf8')).toBe('private')
})
