import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FileService } from '../../../fs/file-service'
import { MeshyService } from '../../../meshy/meshy-service'
import { MeshyToolModule } from '.'

const paths = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => paths.home } }))

it('checks the desk output before generation and confines each downloaded asset to the run workspace', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desk-meshy-')))
  paths.home = root
  try {
    const own = join(root, 'affair')
    await mkdir(own)
    const context = {
      trustedWorkspace: { kind: 'local' as const, rootPath: root, workspaceKey: root },
      ownerDeskFiles: { workspace: root, readRoots: [own], deniedRoots: [] },
    }
    const service = new MeshyService(() => ({ meshyApiKey: '', lastWorkspacePath: own }))
    const preview = vi.spyOn(service, 'createPreview')
    const module = new MeshyToolModule(service, new FileService({ getActiveWorkspace: () => own }))
    await expect(
      module.execute('meshy_generate_and_save', { outputDir: own, prompt: 'cube' }, context),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(preview).not.toHaveBeenCalled()
    vi.spyOn(service, 'getTask').mockResolvedValue({
      id: 'cube',
      status: 'SUCCEEDED',
      model_urls: { glb: 'stub:model' },
    })
    vi.stubGlobal('fetch', async () => new Response('model'))
    const output = join(root, 'assets', 'meshy')
    const target = join(own, 'existing.json')
    await mkdir(output, { recursive: true })
    await writeFile(target, 'original')
    await symlink(target, join(output, 'cube.meshy.json'))
    await expect(module.execute('meshy_save_asset', { taskId: 'cube' }, context)).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    expect(await readFile(target, 'utf8')).toBe('original')
    await expect(readFile(join(output, 'cube.glb'))).rejects.toMatchObject({ code: 'ENOENT' })
    await module.execute('meshy_save_asset', { taskId: 'cube', includeMetadata: false }, context)
    expect(await readFile(join(output, 'cube.glb'), 'utf8')).toBe('model')
  } finally {
    vi.unstubAllGlobals()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['switch', 'replace'])(
  'pins ordinary model output before generation on %s',
  async (fault) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'model-origin-')))
    paths.home = home
    try {
      const a = join(home, 'a'),
        b = join(home, 'b')
      await mkdir(a)
      await mkdir(b)
      let active = a
      const service = new MeshyService(() => ({ meshyApiKey: '', lastWorkspacePath: active }))
      const module = new MeshyToolModule(
        service,
        new FileService({ getActiveWorkspace: () => active }),
      )
      const task = { id: 'cube', status: 'SUCCEEDED' as const, model_urls: { glb: 'stub:model' } }
      vi.spyOn(service, 'createPreview').mockResolvedValue({ taskId: task.id })
      vi.spyOn(service, 'waitForTask').mockImplementation(async () => {
        active = b
        if (fault === 'replace') {
          await rename(a, a + '-old')
          await mkdir(a)
        }
        return task
      })
      vi.spyOn(service, 'getTask').mockResolvedValue(task)
      vi.stubGlobal('fetch', async () => new Response('bytes'))
      const params = { prompt: 'cube', refine: false }
      await expect(module.execute('meshy_generate_and_save', params)).rejects.toThrow('可信')
      const result = module.execute('meshy_generate_and_save', params, {
        trustedWorkspace: { kind: 'local', rootPath: a, workspaceKey: a },
      })
      const model = (root: string) => join(root, 'assets', 'meshy', 'cube.glb')
      if (fault === 'replace') {
        await expect(result).rejects.toThrow(
          /meshy_save_asset.*taskId=cube[\s\S]*OUTSIDE_WORKSPACE/,
        )
        expect(service.createPreview).toHaveBeenCalledOnce()
        await expect(readFile(model(a))).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        await result
        expect(await readFile(model(a), 'utf8')).toBe('bytes')
        expect(await readFile(join(a, 'assets', 'meshy', 'cube.meshy.json'), 'utf8')).toContain(
          model(a),
        )
      }
      await expect(readFile(model(b))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      vi.unstubAllGlobals()
      await rm(home, { recursive: true, force: true })
    }
  },
)
