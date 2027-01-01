import { makeHome } from './diary-acceptance-lib.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
import { readFile, writeFile, mkdir, mkdtemp, rm, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { extract } from 'tar-stream'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { createHash } from 'node:crypto'

// Serialized only into the disposable launch.cjs, before the app is loaded.
// No endpoint option, renderer hook or credential is added to Studio.
function installFixtures(load, home) {
  const { shell } = load('electron')
  const { join } = load('node:path')
  const { existsSync, writeFileSync, readFileSync, renameSync } = load('node:fs')
  const check = load('node:assert/strict')
  const { createHash } = load('node:crypto')
  const zlib = load('node:zlib')
  check.equal(process.versions.node.split('.')[0], '24')
  check.equal(
    zlib.zstdDecompressSync(zlib.zstdCompressSync(Buffer.from('zstd'))).toString(),
    'zstd',
  )
  const digest = (b) => createHash('md5').update(b).digest('hex')
  const original = globalThis.fetch
  const faults = [403, 429, 503]
  globalThis.injected = []
  globalThis.media = 0
  globalThis.localTrash = 0
  globalThis.folderTrash = 0
  globalThis.patches = 0
  const live = join(home, 'fixture.json')
  const folder = 'application/vnd.google-apps.folder'
  const disk = { name: 'MyDrive', id: 'disk', mimeType: folder }
  const state = existsSync(live)
    ? JSON.parse(readFileSync(live, 'utf8'))
    : {
        counter: 0,
        sessions: {},
        all: [
          { name: 'exports', id: 'exports', mimeType: folder, parents: ['work'] },
          { id: 'studio', parents: ['disk'], name: 'CCLink Studio', mimeType: folder },
          { id: 'work', parents: ['studio'], name: 'Project-A', mimeType: folder },
          {
            id: 'video',
            parents: ['work'],
            name: 'launch.mp4',
            version: '5',
            size: '4194329',
            md5Checksum: digest(Buffer.alloc(4194329, 66)),
            capabilities: { canDownload: true, canTrash: true },
            mimeType: 'video/mp4',
          },
        ],
      }
  const save = () => writeFileSync(live, JSON.stringify(state))
  const { all, sessions } = state
  shell.trashItem = async (path) => {
    if (path === join(home, 'Project-A', 'raw-footage')) {
      check.equal(++globalThis.folderTrash, 1)
      renameSync(path, join(home, 'isolated-folder-trash'))
      return
    }
    check.equal(path, join(home, 'Project-A', 'disposable.txt'))
    check.equal(++globalThis.localTrash, 1)
    renameSync(path, join(home, 'isolated-trash'))
  }
  shell.openExternal = async (value) => {
    const url = new URL(value)
    check.equal(url.hostname, 'accounts.google.com')
    const params = url.searchParams
    check.equal(params.get('code_challenge_method'), 'S256')
    const callback = new URL(params.get('redirect_uri'))
    check.equal(callback.hostname, '127.0.0.1')
    callback.searchParams.set('state', params.get('state'))
    callback.searchParams.set('code', 'fake')
    check.ok((await original(callback)).ok)
  }
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url)
    if (u.hostname === 'oauth2.googleapis.com')
      return Response.json({
        access_token: 'temporary',
        refresh_token: 'refresh',
        scope: 'https://www.googleapis.com/auth/drive',
        expires_in: 3600,
      })
    if (u.hostname !== 'www.googleapis.com' || init.method === 'DELETE')
      throw Error('unexpected Drive operation')
    if (u.searchParams.get('alt') === 'media') {
      globalThis.media++
      const range = new Headers(init.headers).get('Range')
      const start = range === 'bytes=4194304-' ? 4194304 : 0
      return new Response(Buffer.alloc(start ? 25 : 4194304, 66), {
        status: 206,
        headers: { 'Content-Range': 'bytes ' + start + '-4194328/4194329' },
      })
    }
    if (u.pathname.endsWith('about'))
      return Response.json({
        user: { permissionId: 'me', emailAddress: 'studio@example.test' },
        storageQuota: { usage: '42', limit: '20000000000000' },
      })
    if (u.pathname.endsWith('generateIds'))
      return Response.json({ ids: ['item' + ++state.counter] })
    if (u.pathname.startsWith('/upload/')) {
      if (init.method !== 'PUT') {
        const item = JSON.parse(init.body)
        if (item.name === 'disposable.txt' && faults.length) {
          const status = faults.shift()
          globalThis.injected.push(status)
          return Response.json(
            {
              error: {
                errors: [{ reason: status === 403 ? 'uploadLimitExceeded' : 'backendError' }],
              },
            },
            { status, headers: { 'Retry-After': '1' } },
          )
        }
        sessions[item.id] = item
        save()
        return new Response(null, {
          headers: {
            location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=' + item.id,
          },
        })
      }
      const range = new Headers(init.headers).get('Content-Range')
      const item = sessions[u.searchParams.get('upload_id')]
      let hash = digest(init.body)
      if (item.name === 'sample.txt') {
        if (range.startsWith('bytes 0-')) {
          check.equal(hash, digest(Buffer.alloc(16777216, 97)))
          globalThis.partial = true
          return new Response(null, { status: 308, headers: { range: 'bytes=0-16777215' } })
        }
        if (globalThis.partial) throw Error('offline')
        if (range.startsWith('bytes */')) {
          globalThis.probed = true
          return new Response(null, { status: 308, headers: { range: 'bytes=0-16777215' } })
        }
        check.ok(globalThis.probed)
        check.equal(range, 'bytes 16777216-16777218/16777219')
        check.equal(hash, digest(Buffer.alloc(3, 97)))
        hash = digest(Buffer.alloc(16777219, 97))
      } else if (item.name.endsWith('.tar.zst') || item.name === '片段.txt') {
        if (!item.paused) {
          item.paused = true
          save()
          throw Error('offline')
        }
        if (range.startsWith('bytes */')) return new Response(null, { status: 308 })
        if (item.name.endsWith('.tar.zst')) writeFileSync(join(home, 'archive.tar.zst'), init.body)
      }
      const result = {
        ...item,
        mimeType: 'application/octet-stream',
        capabilities: { canEdit: true, canDownload: true, canTrash: true },
        version: '2',
        size: range.split('/')[1],
        md5Checksum: hash,
      }
      all.push(result)
      save()
      return Response.json(result)
    }
    if (u.pathname.endsWith('/root')) return Response.json(disk)
    if (u.pathname.endsWith('/files')) {
      if (init.method === 'POST') {
        const f = { ...JSON.parse(init.body), id: 'folder' + ++state.counter, version: '1' }
        all.push(f)
        save()
        return Response.json(f)
      }
      return Response.json({
        files: all.filter(
          (f) =>
            !f.trashed && u.searchParams.get('q').includes("'" + f.parents[0] + "' in parents"),
        ),
      })
    }
    const file = all.find((f) => u.pathname.endsWith('/' + f.id))
    if (!file) return Response.json({}, { status: 404 })
    if (init.method === 'PATCH') {
      check.deepEqual(JSON.parse(init.body), { trashed: true })
      check.equal(file.id, 'video')
      file.trashed = true
      globalThis.patches++
      save()
    }
    return Response.json(file)
  }
}
async function checkPackage(path) {
  const tar = extract(),
    items = new Map()
  tar.on('entry', (header, body, next) => {
    const h = createHash('sha256')
    body.on('data', (chunk) => h.update(chunk))
    body.on('end', () => {
      items.set(header.name, h.digest('hex'))
      next()
    })
  })
  await pipeline(createReadStream(path), createZstdDecompress(), tar)
  assert.equal(items.size, 6)
  assert(items.has('.cclink-manifest.jsonl') && items.has('raw-footage/nested/empty/'))
  for (const [input, expected] of [
    ['nested/片段.txt', 'frame'],
    ['.hidden', 'hidden'],
  ])
    assert.equal(
      items.get('raw-footage/' + input),
      createHash('sha256').update(expected).digest('hex'),
    )
}
const dir = await mkdtemp(resolve('.drive-ui-'))
console.log(dir)
let s, p, proc
try {
  process.env.DIARY_BUILD = join(dir, 'build')
  execFileSync(
    resolve('node_modules/.bin/electron-vite'),
    ['build', '--outDir', process.env.DIARY_BUILD],
    { stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 5000000 },
  )
  s = await makeHome(dir, 'test', { browserAutomationMode: 'legacy-cdp', background: true })
  const root = join(s.home, 'Project-A'),
    other = join(s.home, 'Project-B')
  for (const folder of [root, other, join(s.home, 'Downloads')]) await mkdir(folder)
  const launcher = join(s.home, 'launch.cjs')
  const source = join(root, 'sample.txt')
  await writeFile(source, Buffer.alloc(16777219, 97))
  await writeFile(join(root, 'disposable.txt'), 'discard')
  const raw = join(root, 'raw-footage')
  await mkdir(join(raw, 'nested', 'empty'), { recursive: true })
  await writeFile(join(raw, 'nested', '片段.txt'), 'frame')
  await writeFile(join(raw, '.hidden'), 'hidden')
  await writeFile(
    launcher,
    '(' +
      installFixtures.toString() +
      ')(require,__dirname)\n' +
      (await readFile(launcher, 'utf8')),
  )
  p = await s.launch({ HOME: s.home })
  proc = s.app.process()
  p.on('pageerror', (e) => console.log('page error', e.message.slice(0, 180)))
  const button = (name) => p.getByRole('button', { name, exact: true })
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  const inject = () =>
    s.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('index.html'))
        ?.setSize(1440, 930)
      globalThis.media ??= 0
    })
  await inject()
  async function open(folder) {
    await s.pickDirectory(folder)
    await button('新建或打开项目').click()
    await p.getByRole('button', { name: /打开已有项目/ }).click()
    await p.locator('.project-strip-item.active[data-project-path="' + folder + '"]').waitFor()
    await selectCapability(p, '云盘')
    await p.locator('.drive-page').waitFor()
  }
  await open(root)
  console.log('opened')
  await button('设置 Google Drive').click()
  const search = p.getByPlaceholder('搜索设置', { exact: true })
  for (const query of ['Google Drive', '云盘', '其他服务连接', '素材与云服务']) {
    await search.fill(query)
    const hit = p.locator('.settings-search-result').first()
    assert((await hit.innerText()).includes('Google Drive'))
    await hit.click()
    await p.getByLabel('Client ID', { exact: true }).waitFor()
  }
  await button('返回工作台').click()
  await selectCapability(p, '文件')
  await p
    .locator('.file-tree-item')
    .filter({ hasText: 'sample.txt' })
    .first()
    .click({ button: 'right' })
  await p
    .locator('.unified-context-menu button')
    .filter({ hasText: '上传并校验后移入废纸篓' })
    .click()
  await p.getByLabel('Client ID', { exact: true }).fill('desktop-test')
  await p.getByLabel('Client Secret', { exact: true }).fill('fixture')
  await button('连接 Google Drive').click()
  await p
    .getByText(/studio@example.test/)
    .first()
    .waitFor()
  console.log('connected')
  await button('返回工作台').click()
  await p.locator('.drive-dialog').waitFor({ timeout: 8000 })
  assert(await p.locator('.drive-dialog input[type=checkbox]').isChecked())
  assert((await p.locator('.drive-dialog').innerText()).includes('sample.txt'))
  await p.locator('.drive-dialog').getByText('取消', { exact: true }).click()
  assert.deepEqual(
    await p.evaluate(
      async () => (await window.cclinkStudio.cloudStorage.query({ action: 'transfers' })).transfers,
    ),
    [],
  )
  await selectCapability(p, '云盘')
  await button('全部 Studio').click()
  await button('绑定项目').first().click()
  await p.locator('.drive-page tbody tr').filter({ hasText: 'launch.mp4' }).waitFor()
  await p.getByText(/Colab 挂载路径/).waitFor()
  await selectCapability(p, '云盘')
  assert.equal(await p.locator('.drive-page').count(), 1)
  await button('我的云端硬盘').click()
  await p.getByLabel('文件或目录名称').fill('launch')
  await p.locator('.drive-page form button').first().click()
  await p.locator('.drive-page tbody tr').filter({ hasText: 'launch.mp4' }).waitFor()
  console.log('bound + found')
  await selectCapability(p, '文件')
  const row = p.locator('.file-tree-item').filter({ hasText: 'sample.txt' }).first()
  await row.hover({ timeout: 10000 })
  await row.getByRole('button', { name: 'sample.txt 更多操作' }).click({ timeout: 5000 })
  await p
    .locator('.unified-context-menu button')
    .filter({ hasText: '上传到 Google Drive' })
    .first()
    .waitFor({ timeout: 5000 })
  await p.keyboard.press('Escape')
  await row.focus()
  await row.press('Shift+F10')
  await p
    .locator('.unified-context-menu button')
    .filter({ hasText: '上传到 Google Drive' })
    .first()
    .waitFor({ timeout: 5000 })
  await p.keyboard.press('Escape')
  console.log('more and keyboard use unified menu')
  await row.click({ button: 'right', timeout: 6000 })
  await p
    .locator('.unified-context-menu button')
    .filter({ hasText: '上传到 Google Drive' })
    .first()
    .click({ timeout: 4000 })
  await button('选择项目子目录').click()
  await p.locator('.drive-dialog').getByText('▸ exports', { exact: true }).click()
  await p
    .locator('.drive-dialog')
    .getByText(/当前目录 · exports/)
    .waitFor()
  await button('开始上传').click({ timeout: 5000 })
  await p
    .locator('.drive-transfers')
    .getByText(/已暂停/)
    .first()
    .waitFor({ timeout: 8000 })
  const task = async () =>
    p.evaluate(
      async () =>
        (await window.cclinkStudio.cloudStorage.query({ action: 'transfers' })).transfers[0],
    )
  const first = await task()
  assert.equal(first.offset, '16777216')
  console.log('right click, 308 + offline OK')
  assert.equal(await s.app.evaluate(() => globalThis.media), 0)
  await button('下载到项目').first().click()
  await s.pickDirectory(root)
  await button('选择目录').click()
  await p.getByLabel('项目子目录').fill('weights')
  await button('开始下载').first().click()
  const queue = () =>
    p.evaluate(
      async () => (await window.cclinkStudio.cloudStorage.query({ action: 'transfers' })).transfers,
    )
  await p
    .locator('.drive-transfers article')
    .filter({ hasText: 'launch.mp4' })
    .filter({ hasText: '已暂停' })
    .waitFor({ timeout: 9000 })
  const second = (await queue()).find((t) => t.direction === 'download')
  assert.equal(second.offset, '4194304')
  assert.equal(existsSync(join(root, 'weights', 'launch.mp4')), false)
  console.log('download paused 4194304, no premature publication')
  async function rightClick(name, trash = false, mode) {
    await selectCapability(p, '文件')
    await p.locator('.file-tree-item').filter({ hasText: name }).first().click({ button: 'right' })
    await p
      .locator('.unified-context-menu button')
      .filter({ hasText: trash ? '上传并校验后移入废纸篓' : '上传到 Google Drive' })
      .first()
      .click()
    await button('开始上传').waitFor()
    assert.equal(await p.locator('.drive-dialog input[type=checkbox]').isChecked(), trash)
    if (mode) await p.getByLabel('目录上传方式').selectOption(mode)
    await button('开始上传').click()
  }
  const folderJobs = []
  for (const mode of ['archive', 'tree']) {
    await rightClick('raw-footage', mode === 'tree', mode)
    const name = mode === 'tree' ? /^↑ raw-footage(?!\.)/ : '↑ raw-footage.tar.zst'
    await p
      .locator('.drive-transfers article')
      .filter({ hasText: name })
      .filter({ hasText: '已暂停' })
      .first()
      .waitFor()
    const job = (await queue()).find((t) => t.folderMode === mode)
    assert.equal(job.state, 'paused')
    assert(existsSync(raw))
    folderJobs.push(job)
  }
  console.log(
    'folder modes paused',
    folderJobs.map((t) => t.taskId),
  )
  await open(other)
  await p.getByText(/当前项目未绑定/).waitFor()
  await button('创建并绑定 CCLink Studio/Project-B').click()
  await p.locator('.drive-colab').filter({ hasText: 'Project-B' }).waitFor()
  await p
    .locator('.project-strip-item[data-project-path="' + root + '"]')
    .first()
    .click()
  await p.getByRole('button', { name: '当前项目', exact: true }).click()
  await p.locator('.drive-page tbody tr').filter({ hasText: 'launch.mp4' }).waitFor()
  assert.equal(await s.app.evaluate(() => globalThis.media), 1)
  assert.deepEqual(await readdir(join(s.home, 'Downloads')), [])
  console.log('switched A to B to A')
  await s.close()
  assert.equal(proc.exitCode, 0)
  p = await s.launch({ HOME: s.home })
  proc = s.app.process()
  await inject()
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  await p
    .locator('.project-strip-item[data-project-path="' + root + '"]')
    .first()
    .click()
  await selectCapability(p, '云盘')
  console.log('restart opened')
  await p.locator('.drive-page nav button').first().click()
  await p.locator('.drive-page tbody tr').filter({ hasText: 'launch.mp4' }).waitFor()
  assert.equal(await s.app.evaluate(() => globalThis.media), 0)
  console.log('restart binding OK')
  await p
    .locator('.drive-transfers article')
    .filter({ hasText: 'sample.txt' })
    .getByText('断点续传')
    .click({ timeout: 8000 })
  await p
    .getByText(/摘要一致/)
    .first()
    .waitFor({ timeout: 8000 })
  const latest = (await queue()).find((t) => t.taskId === first.taskId)
  assert.equal(latest.taskId, first.taskId)
  assert.equal(latest.offset, '16777219')
  assert.equal(latest.verified, true)
  console.log('restart transfer verified same taskId, confirmed offset, full MD5')
  await p
    .locator('.drive-transfers article')
    .filter({ hasText: 'launch.mp4' })
    .getByText('断点续传')
    .click({ timeout: 8000 })
  await p
    .locator('.drive-transfers article')
    .filter({ hasText: 'launch.mp4' })
    .filter({ hasText: '摘要一致' })
    .waitFor({ timeout: 9000 })
  const final = (await queue()).find((t) => t.direction === 'download')
  assert.equal(final.taskId, second.taskId)
  assert.equal(final.verified, true)
  assert.deepEqual(await readdir(join(root, 'weights')), ['launch.mp4'])
  assert((await readFile(join(root, 'weights', 'launch.mp4'))).equals(Buffer.alloc(4194329, 66)))
  assert.equal(existsSync(join(other, 'weights')), false)
  assert.equal(await s.app.evaluate(() => globalThis.media), 1)
  await p.getByText('项目已有 · 已核验').first().waitFor({ timeout: 5000 })
  console.log('restart download 206 verified, same id, no .part, no spillover')
  for (const job of folderJobs) {
    const article = p.locator('.drive-transfers article').filter({ hasText: job.taskId })
    await article.getByText('断点续传').click()
    await article.filter({ hasText: '已完成' }).waitFor()
    const final = (await queue()).find((t) => t.taskId === job.taskId)
    assert.equal(final.verified, true)
    assert.equal(final.items.verified, 5)
    assert.equal(final.localTrash, job.folderMode === 'tree' ? 'moved' : 'retained')
    await article.getByText('查看目录清单').click()
    await article
      .locator('small')
      .filter({ hasText: 'nested/片段.txt' })
      .filter({ hasText: 'SHA-256' })
      .waitFor()
    await article.getByText('收起清单').click()
  }
  assert.equal(await s.app.evaluate(() => globalThis.folderTrash), 1)
  assert(!existsSync(raw))
  assert.equal(
    await readFile(join(s.home, 'isolated-folder-trash', 'nested', '片段.txt'), 'utf8'),
    'frame',
  )
  console.log('verified folder moved once after restart, nested content intact')
  await checkPackage(join(s.home, 'archive.tar.zst'))
  const files = JSON.parse(await readFile(join(s.home, 'fixture.json'), 'utf8')).all
  const tree = files.find((f) => f.name === 'raw-footage')
  const nested = files.find((f) => f.name === 'nested' && f.parents[0] === tree.id)
  assert(files.some((f) => f.name === 'empty' && f.parents[0] === nested.id))
  assert(files.some((f) => f.name === '片段.txt' && f.parents[0] === nested.id))
  assert.deepEqual(await readdir(join(s.profile, 'cloud-storage', 'staging')), [])
  console.log(
    'folder restore OK, tar SHA-256, Drive hierarchy, empty staging',
    await s.app.evaluate(() => ({
      node: process.versions.node,
      peakRSSKiB: process.resourceUsage().maxRSS,
    })),
  )
  await button('移入云端回收站').first().click()
  await button('确认移入云端回收站').click()
  await p
    .locator('.drive-page tbody tr')
    .filter({ hasText: 'launch.mp4' })
    .waitFor({ state: 'detached' })
  assert.equal(await s.app.evaluate(() => globalThis.patches), 1)
  assert(existsSync(join(root, 'weights', 'launch.mp4')))
  await rightClick('disposable.txt', true)
  const paused = p
    .locator('.drive-transfers article')
    .filter({ hasText: 'disposable.txt' })
    .filter({ hasText: '配额暂停' })
  await paused.waitFor()
  assert.equal(await s.app.evaluate(() => globalThis.localTrash), 0)
  assert(existsSync(join(root, 'disposable.txt')))
  await p.locator('.status-bar-item').filter({ hasText: '配额暂停' }).waitFor()
  await p.locator('.drive-page tbody').getByText('▸ exports', { exact: true }).click()
  await p.locator('.drive-page tbody tr').filter({ hasText: 'sample.txt' }).waitFor()
  await paused.getByText('断点续传').click()
  await p
    .locator('.drive-transfers article')
    .filter({ hasText: 'disposable.txt' })
    .filter({ hasText: '已移入本机废纸篓' })
    .waitFor()
  assert.deepEqual(await s.app.evaluate(() => globalThis.injected), [403, 429, 503])
  console.log('quota 403 paused and retained, 429/503 retried OK')
  await p
    .locator('.drive-page tbody tr')
    .filter({ hasText: 'disposable.txt' })
    .waitFor({ timeout: 6000 })
  assert.equal(await p.locator('.file-tree-item').filter({ hasText: 'disposable.txt' }).count(), 0)
  assert.equal(await s.app.evaluate(() => globalThis.localTrash), 1)
  assert.equal(await readFile(join(s.home, 'isolated-trash'), 'utf8'), 'discard')
  assert(!existsSync(join(root, 'disposable.txt')))
  assert(existsSync(source))
  console.log('trash OK, reversible cloud PATCH, isolated shell adapter once')
  await button('默认能力').click()
  await p.locator('.project-home-shell > main:only-child').waitFor({ timeout: 7000 })
  await p.getByTitle(/^打开 Google Drive 云盘/).click()
  await p.locator('.drive-page').waitFor()
  await button('连接设置').click()
  await button('重新核验').click()
  await button('断开本机连接').click()
  await p.getByText(/已断开本机连接/).waitFor()
  assert.equal(
    (await p.evaluate(() => window.cclinkStudio.cloudStorage.query({ action: 'list' }))).code,
    'not_connected',
  )
  console.log('disconnect OK')
  await s.close()
  assert.equal(proc.exitCode, 0)
  console.log('PASS settings/browse/upload/restore/download/trash/folder')
} catch (e) {
  console.log(String(e).slice(0, 900))
  if (p)
    console.log(
      await p.locator('.file-tree-item').count(),
      (await p.locator('body').innerText()).slice(-680),
    )
  if (p)
    console.log(
      await p.evaluate(() => window.cclinkStudio.cloudStorage.query({ action: 'status' })),
      (await p.locator('.drive-page,.connections-detail,.settings-page').allInnerTexts())
        .join(' ')
        .slice(-500),
    )
  process.exitCode = 1
} finally {
  proc = s?.app?.process() ?? proc
  try {
    await s?.close()
  } finally {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL')
      await new Promise((ok) => proc.once('exit', ok))
    }
    if (proc) assert(proc.exitCode !== null || proc.signalCode !== null)
    await rm(dir, { recursive: true, force: true })
    assert(!existsSync(dir))
    console.log('cleaned', !existsSync(dir), 'process', proc?.exitCode, proc?.signalCode)
  }
}
