import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnownAndroidStore } from './known-android-store'

describe('KnownAndroidStore', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function createStore(now = () => new Date('2026-12-27T03:00:00.000Z')) {
    const dir = await mkdtemp(join(tmpdir(), 'known-android-'))
    dirs.push(dir)
    const filePath = join(dir, 'known-devices.json')
    return { dir, filePath, store: new KnownAndroidStore(filePath, now) }
  }

  it('persists known Wi-Fi devices, deduplicates by address, and preserves name when updating port by id', async () => {
    let ts = Date.parse('2026-12-27T03:00:00.000Z')
    const { filePath, store } = await createStore(() => new Date(ts))

    const first = await store.upsert({
      name: 'Pixel 8 · 测试主力',
      address: '192.168.31.104:41927',
      note: '回归测试',
      model: 'Pixel 8',
    })
    expect(first.devices).toHaveLength(1)

    // 同一地址更新备注不产生重复记录
    ts += 1000
    const deduped = await store.upsert({
      name: 'Pixel 8 · 主力',
      address: '192.168.31.104:41927',
      note: '无线联调',
    })
    expect(deduped.devices).toHaveLength(1)
    expect(deduped.device.id).toBe(first.device.id)
    expect(deduped.device.model).toBe('Pixel 8')

    // 按 id 更新动态端口（重连），保留原 id 和备注
    ts += 1000
    const reconnected = await store.upsert({
      id: first.device.id,
      name: 'Pixel 8 · 主力',
      address: '192.168.31.104:42999',
    })
    expect(reconnected.devices).toHaveLength(1)
    expect(reconnected.device.id).toBe(first.device.id)
    expect(reconnected.device.address).toBe('192.168.31.104:42999')
    expect(reconnected.device.note).toBe('无线联调')

    // 重载实例核对落盘结果
    const reloaded = new KnownAndroidStore(filePath)
    const listed = await reloaded.list()
    expect(listed.devices).toHaveLength(1)
    expect(listed.devices[0]?.address).toBe('192.168.31.104:42999')
  })

  it('removes known devices and backs up corrupt files cleanly', async () => {
    const { filePath, store } = await createStore()
    const created = await store.upsert({
      name: 'OnePlus 12',
      address: '192.168.31.156:38412',
    })
    const removed = await store.remove(created.device.id)
    expect(removed.devices).toHaveLength(0)

    await writeFile(filePath, '{not valid json', 'utf8')
    const corruptStore = new KnownAndroidStore(filePath, () => new Date('2026-12-27T04:00:00.000Z'))
    const result = await corruptStore.list()
    expect(result.devices).toEqual([])
    expect(result.notice).toContain('已备份')
    const rawBackup = await readFile(
      `${filePath}.corrupt-${Date.parse('2026-12-27T04:00:00.000Z')}`,
      'utf8',
    )
    expect(rawBackup).toBe('{not valid json')
  })

  it('throttles touchByAddress writes unless metadata changes', async () => {
    let ts = Date.parse('2026-12-27T03:00:00.000Z')
    const { store } = await createStore(() => new Date(ts))
    await store.upsert({ name: 'Pixel 8', address: '192.168.31.104:41927' })

    ts += 1000
    await store.touchByAddress('192.168.31.104:41927', { model: 'Pixel 8', androidVersion: '15' })
    const afterFirstTouch = (await store.list()).devices[0]!
    expect(afterFirstTouch.model).toBe('Pixel 8')
    expect(afterFirstTouch.androidVersion).toBe('15')
    const firstSeenAt = afterFirstTouch.lastSeenAt

    // 10 秒内元数据未变化，不重复改写时间戳
    ts += 10_000
    await store.touchByAddress('192.168.31.104:41927', { model: 'Pixel 8', androidVersion: '15' })
    expect((await store.list()).devices[0]!.lastSeenAt).toBe(firstSeenAt)

    // 超过 5 分钟后刷新 lastSeenAt
    ts += 6 * 60 * 1000
    await store.touchByAddress('192.168.31.104:41927', { model: 'Pixel 8', androidVersion: '15' })
    expect((await store.list()).devices[0]!.lastSeenAt).not.toBe(firstSeenAt)
  })
})
