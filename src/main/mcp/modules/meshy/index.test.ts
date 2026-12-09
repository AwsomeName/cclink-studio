import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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
