import { mkdtemp, mkdir, writeFile, stat, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import { planPhoneDelivery } from './phone-delivery'

async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'phone-delivery-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'img'))
  await writeFile(path.join(root, 'img', 'a.png'), 'png')
  await writeFile(
    path.join(root, 'post.md'),
    '# t\n![a](img/a.png)\n![x](https://x/y.png)\n![o](../out.png)',
  )
  return root
}

async function affairFor(root: string, extra: Partial<WebAffair> = {}): Promise<WebAffair> {
  const md = path.join(root, 'post.md')
  const info = await stat(md)
  return {
    id: 'aff-1',
    title: '手机投递 · 账号 · post.md',
    status: 'active',
    flow: { nodes: [{ status: 'ready' }] },
    materials: [
      {
        id: 'm',
        path: md,
        name: 'post.md',
        state: 'available',
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
        addedAt: '',
      },
    ],
    phoneDelivery: { serial: 'S1' },
    ...extra,
  } as unknown as WebAffair
}

describe('phone delivery planning', () => {
  it('plans fixed remote paths for the bound serial', async () => {
    const root = await setup()
    const files = await planPhoneDelivery({
      affair: await affairFor(root),
      serial: 'S1',
      workspacePath: root,
    })
    expect(files[0]!.remotePath).toBe('/sdcard/Download/CCLink/aff-1/00-post.md')
  })

  it('rejects other serials, non-phone affairs and changed files', async () => {
    const root = await setup()
    const affair = await affairFor(root)
    await expect(planPhoneDelivery({ affair, serial: 'S2', workspacePath: root })).rejects.toThrow()
    await expect(
      planPhoneDelivery({
        affair: { ...affair, phoneDelivery: undefined },
        serial: 'S1',
        workspacePath: root,
      }),
    ).rejects.toThrow()
    await writeFile(path.join(root, 'post.md'), 'changed content longer')
    await expect(planPhoneDelivery({ affair, serial: 'S1', workspacePath: root })).rejects.toThrow(
      '变更',
    )
  })

  it('rejects materials outside the workspace', async () => {
    const root = await setup()
    const affair = await affairFor(root)
    affair.materials[0]!.path = '/etc/hosts.md'
    await expect(planPhoneDelivery({ affair, serial: 'S1', workspacePath: root })).rejects.toThrow()
  })
})
