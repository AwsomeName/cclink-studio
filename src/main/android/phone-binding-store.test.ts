import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PhoneBindingStore } from './phone-binding-store'

const draft = {
  serial: 'USB-1',
  packageName: 'com.zhihu.android',
  platform: 'zhihu',
  accountId: 'acc-1',
} as const

describe('PhoneBindingStore', () => {
  let directory = ''
  let file = ''

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'phone-bindings-'))
    file = join(directory, 'nested', 'android-phone-bindings.json')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('persists per workspace and replaces the account of the same phone App', async () => {
    const store = new PhoneBindingStore(file)
    await store.upsert('ws-1', draft)
    await store.upsert('ws-1', { ...draft, accountId: 'acc-2' })
    await store.upsert('ws-2', { ...draft, serial: 'USB-2' })

    const reloaded = new PhoneBindingStore(file)
    expect((await reloaded.list('ws-1')).bindings).toMatchObject([{ accountId: 'acc-2' }])
    expect((await reloaded.list('ws-2')).bindings).toMatchObject([{ serial: 'USB-2' }])
    expect((await reloaded.list('ws-3')).bindings).toEqual([])
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    // 原子写入：不留下临时文件。
    expect(await readdir(join(directory, 'nested'))).toEqual(['android-phone-bindings.json'])

    await reloaded.remove('ws-1', draft.serial, draft.packageName)
    expect((await new PhoneBindingStore(file).list('ws-1')).bindings).toEqual([])
  })

  it('serializes concurrent writes without losing bindings', async () => {
    const store = new PhoneBindingStore(file)
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        store.upsert('ws-1', { ...draft, serial: `USB-${index}` }),
      ),
    )
    expect((await new PhoneBindingStore(file).list('ws-1')).bindings).toHaveLength(10)
  })

  it('rejects an App that does not match its platform', async () => {
    const store = new PhoneBindingStore(file)
    await expect(store.upsert('ws-1', { ...draft, platform: 'csdn' })).rejects.toThrow()
    expect((await store.list('ws-1')).bindings).toEqual([])
  })

  it('keeps an unreadable file aside and tells the user instead of silently dropping it', async () => {
    await new PhoneBindingStore(file).upsert('ws-1', draft)
    await writeFile(file, '{"version":1,"workspaces":{"ws-1":[{"serial":1}]}}')
    const store = new PhoneBindingStore(file, () => new Date(1_000))
    const result = await store.list('ws-1')
    expect(result.bindings).toEqual([])
    expect(result.notice).toContain('android-phone-bindings.json.invalid-1000')
    expect(await readFile(`${file}.invalid-1000`, 'utf8')).toContain('"serial":1')
  })

  it('imports legacy bindings without overwriting an existing App binding', async () => {
    const store = new PhoneBindingStore(file)
    await store.upsert('ws-1', draft)
    const other = { ...draft, accountId: 'acc-9' }
    const csdn = { ...draft, packageName: 'net.csdn.csdnplus', platform: 'csdn' } as const
    const result = await store.importMigratedBindings('ws-1', [draft, other, csdn])
    expect(result.imported).toEqual([draft, csdn])
    expect(result.bindings.map((item) => item.accountId)).toEqual(['acc-1', 'acc-1'])
  })
})
