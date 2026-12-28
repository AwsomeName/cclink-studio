import { z } from 'zod'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseSetCredentialInput } from '../../shared/ipc/credentials-schema'
import { RemoteDesktopDeviceStore } from './device-store'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cclink-remote-desktop-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('RemoteDesktopDeviceStore', () => {
  it('creates, reuses by host and port, and updates by id', async () => {
    let clock = 1
    const store = new RemoteDesktopDeviceStore(dir, () => clock++)
    const first = await store.save({ id: null, name: ' 美国 Mac ', host: 'Mac.Local', port: 5900 })
    expect(first).toMatchObject({ name: '美国 Mac', host: 'mac.local', port: 5900 })

    // A migrated legacy Tab with the same address reuses the device instead of duplicating it.
    const again = await store.save({ id: null, name: 'other', host: 'mac.local', port: 5900 })
    expect(again.id).toBe(first.id)

    const moved = await store.save({ id: first.id, name: '美国 Mac', host: '10.0.0.8', port: 5901 })
    expect(moved.id).toBe(first.id)
    expect(await store.list()).toHaveLength(1)

    // Persisted for the next launch, without any credential field, with owner-only permissions.
    const file = join(dir, 'devices.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    expect(raw.devices[0]).toEqual({
      id: first.id,
      name: '美国 Mac',
      host: '10.0.0.8',
      port: 5901,
      createdAt: first.createdAt,
      updatedAt: moved.updatedAt,
    })
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await new RemoteDesktopDeviceStore(dir).get(first.id)).toMatchObject({ port: 5901 })
  })

  it('treats a corrupt file as empty without overwriting it on read', async () => {
    const file = join(dir, 'devices.json')
    await writeFile(file, '{not json')
    const store = new RemoteDesktopDeviceStore(dir)
    expect(await store.list()).toEqual([])
    expect(await readFile(file, 'utf8')).toBe('{not json')
  })
})

describe('remote desktop credential ids', () => {
  const id = 'remote-desktop:0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'
  it('accepts per-device ids and keeps passwords exact', () => {
    const parsed = parseSetCredentialInput({
      id,
      kind: 'basic',
      fields: { username: 'apple', password: ' with spaces ' },
    })
    expect(parsed.fields.password).toBe(' with spaces ')
  })
  it('rejects ids that are not a device uuid', () => {
    expect(() =>
      parseSetCredentialInput({ id: 'remote-desktop:../x', kind: 'basic', fields: { a: 'b' } }),
    ).toThrow()
  })
})

describe('host bindings', () => {
  const key = 'codexhost:a'
  const input = { id: null, host: 'mac.local', name: 'Mac', port: 5900 }
  const legacy = z.object({
    version: z.literal(1),
    devices: z
      .array(
        z
          .object({
            id: z.uuid(),
            name: z.string().min(1).max(80),
            host: z.string().min(1).max(253),
            port: z.number().int().min(5900).max(5999),
            createdAt: z.number(),
            updatedAt: z.number(),
          })
          .strict(),
      )
      .max(64),
  })
  it('reads legacy, damaged and dangling bindings without losing devices', async () => {
    const device = await new RemoteDesktopDeviceStore(dir).save(input)
    for (const hostBindings of [
      undefined,
      42,
      { [key]: 'not a uuid' },
      { [key]: crypto.randomUUID() },
    ]) {
      await writeFile(
        join(dir, 'devices.json'),
        JSON.stringify({ version: 1, devices: [device], hostBindings }),
      )
      const store = new RemoteDesktopDeviceStore(dir)
      expect(await store.list()).toEqual([device])
      expect(await store.boundDevice(key)).toBeNull()
    }
  })
  it('persists across saves and instances, allows shared devices and rebinds independently', async () => {
    const store = new RemoteDesktopDeviceStore(dir)
    const first = await store.save(input)
    await Promise.all([store.bindHost(key, first.id), store.bindHost('cclink:b', first.id)])
    const second = await store.save({ ...input, port: 5901 })
    const reopened = new RemoteDesktopDeviceStore(dir)
    expect(await reopened.boundDevice(key)).toEqual(first)
    await reopened.bindHost(key, second.id)
    const again = new RemoteDesktopDeviceStore(dir)
    expect(await again.boundDevice(key)).toEqual(second)
    expect(await again.boundDevice('cclink:b')).toEqual(first)
    const json = JSON.parse(await readFile(join(dir, 'devices.json'), 'utf8'))
    expect(legacy.parse(json).devices).toEqual([first, second])
  })
  it('reads the first valid alias and replaces all aliases in one canonical binding', async () => {
    const store = new RemoteDesktopDeviceStore(dir)
    const one = await store.save(input)
    const two = await store.save({ ...input, port: 5901 })
    const keys = [key, 'cclink:b', 'ssh:c']
    await store.bindHost('ssh:c', one.id)
    expect(await new RemoteDesktopDeviceStore(dir).boundDevice(keys)).toEqual(one)
    await store.bindHost('cclink:b', two.id)
    expect(await store.boundDevice(keys)).toEqual(two)
    await store.bindHost(keys, one.id)
    expect(JSON.parse(await readFile(join(dir, 'devices.json'), 'utf8')).hostBindings).toEqual({
      [key]: one.id,
    })
  })
  it('evicts the oldest write above 256 even after restart', async () => {
    const store = new RemoteDesktopDeviceStore(dir)
    const device = await store.save(input)
    await Promise.all(
      Array.from({ length: 257 }, (_, i) => store.bindHost('cclink:' + i, device.id)),
    )
    const again = new RemoteDesktopDeviceStore(dir)
    expect(await again.boundDevice('cclink:0')).toBeNull()
    expect(await again.boundDevice('cclink:1')).toEqual(device)
    expect(await again.boundDevice('cclink:256')).toEqual(device)
  })
})
