import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverLocalCodexHost, readLocalCodexHostToken } from './codexhost-local-discovery'

const TOKEN = 'a'.repeat(40)
const roots: string[] = []
const uid = typeof process.getuid === 'function' ? process.getuid() : null
const alive = () => true

async function setup(body: Record<string, unknown>, mode = 0o600): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codexhost-discovery-'))
  roots.push(root)
  const directory = join(root, '.codexhost')
  await mkdir(directory, { mode: 0o700 })
  const file = join(directory, 'web-service-ready.json')
  await writeFile(file, JSON.stringify(body))
  await chmod(file, mode)
  return directory
}

const READY = {
  web_pid: 123,
  version: '0.35.1',
  address: 'http://127.0.0.1:4400/',
  loginUrl: `http://127.0.0.1:4400/?token=${TOKEN}`,
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('discoverLocalCodexHost', () => {
  it('只返回地址与版本，不带令牌', async () => {
    const directory = await setup(READY)
    const found = await discoverLocalCodexHost({ directory, isProcessAlive: alive, uid })
    expect(found).toEqual({ origin: 'http://127.0.0.1:4400', version: '0.35.1' })
    expect(JSON.stringify(found)).not.toContain(TOKEN)
  })

  it('没有就绪文件或进程已退出时返回 null', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexhost-discovery-'))
    roots.push(root)
    expect(await discoverLocalCodexHost({ directory: join(root, 'none'), uid })).toBeNull()
    const directory = await setup(READY)
    expect(await discoverLocalCodexHost({ directory, isProcessAlive: () => false, uid })).toBeNull()
  })

  it('拒绝非回环地址、地址与登录链接不一致', async () => {
    const lan = await setup({
      ...READY,
      address: 'http://192.168.1.2:4400/',
      loginUrl: `http://192.168.1.2:4400/?token=${TOKEN}`,
    })
    await expect(
      discoverLocalCodexHost({ directory: lan, isProcessAlive: alive, uid }),
    ).rejects.toMatchObject({ code: 'NOT_LOOPBACK' })
    const mismatch = await setup({ ...READY, loginUrl: `http://127.0.0.1:9999/?token=${TOKEN}` })
    await expect(
      discoverLocalCodexHost({ directory: mismatch, isProcessAlive: alive, uid }),
    ).rejects.toMatchObject({ code: 'INVALID' })
  })

  it.skipIf(uid === null)('拒绝软链接和权限过宽的文件', async () => {
    const wide = await setup(READY, 0o644)
    await expect(
      discoverLocalCodexHost({ directory: wide, isProcessAlive: alive, uid }),
    ).rejects.toMatchObject({ code: 'UNSAFE_FILE' })
    const real = await setup(READY)
    const root = await mkdtemp(join(tmpdir(), 'codexhost-discovery-'))
    roots.push(root)
    const linked = join(root, '.codexhost')
    await symlink(real, linked)
    await expect(
      discoverLocalCodexHost({ directory: linked, isProcessAlive: alive, uid }),
    ).rejects.toMatchObject({ code: 'UNSAFE_FILE' })
  })
})

describe('readLocalCodexHostToken', () => {
  it('确认后读取令牌，并要求地址与发现时一致', async () => {
    const directory = await setup(READY)
    const options = { directory, isProcessAlive: alive, uid }
    await expect(readLocalCodexHostToken('http://127.0.0.1:4400', options)).resolves.toMatchObject({
      token: TOKEN,
    })
    await expect(readLocalCodexHostToken('http://127.0.0.1:4401', options)).rejects.toMatchObject({
      code: 'INVALID',
    })
  })
})
