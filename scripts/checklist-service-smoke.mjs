// CHECKLIST_URL=https://github.com/owner/repo[.git] uses the real private remote.
// CHECKLIST_FIXTURE=/reviewed/checkout uses temporary Git and simulated GitHub responses only.
import { chmod, readdir } from 'node:fs/promises'
import { once } from 'node:events'
import { cp, symlink, mkdtemp, mkdir, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { makeHome } from './diary-acceptance-lib.mjs'
import assert from 'node:assert/strict'
process.env.DIARY_BUILD ??= 'out'
const fixture = process.env.CHECKLIST_FIXTURE
assert(!(fixture && process.env.CHECKLIST_URL), 'Choose only one distribution source')
const signed = fixture
  ? JSON.parse(JSON.parse(await readFile(join(fixture, 'studio.space.lock.json'), 'utf8')).manifest)
  : undefined
const address = fixture
  ? 'https://github.com/' + signed.declaration.services[0].publisher + '.git'
  : process.env.CHECKLIST_URL
assert(/^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(address))
const root = await realpath(await mkdtemp(join(tmpdir(), 'checklist-studio-')))

console.log('isolated', root)
let s, page
const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
const guest = (code) =>
  s.app.evaluate(async ({ BrowserWindow }, code) => {
    const v = BrowserWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .find((c) => c.webContents?.getURL().startsWith('studio-personal://'))
    return v ? v.webContents.executeJavaScript(code) : null
  }, code)
async function until(code, expected) {
  for (let i = 0; i < 65; i++) {
    const value = await guest(code).catch(() => null)
    if (value?.includes(expected)) return
    await page.waitForTimeout(150)
  }
  throw Error('未显示 ' + expected)
}
const body = 'document.body.innerText'
// Electron's workbench and the isolated page have independent native surfaces.
async function capture(path) {
  await page.waitForTimeout(500)
  const png = await s.app.evaluate(async ({ BrowserWindow, nativeImage }) => {
    const w = BrowserWindow.getAllWindows().find((w) =>
      w.contentView.children.some((v) => v.webContents?.getURL().startsWith('studio-personal://')),
    )
    const view = w.contentView.children.find((v) =>
      v.webContents?.getURL().startsWith('studio-personal://'),
    )
    const [host, guest] = await Promise.all([
      w.webContents.capturePage(),
      view.webContents.capturePage(),
    ])
    const { width, height } = w.getContentBounds(),
      box = view.getBounds()
    const pixels = (image, width, height) =>
      nativeImage.createFromBuffer(image.toPNG()).resize({ width, height }).toBitmap()
    const frame = pixels(host, width, height),
      slot = pixels(guest, box.width, box.height)
    if (frame.length !== 4 * width * height || slot.length !== 4 * box.width * box.height)
      throw Error('unexpected capture scale')
    for (let y = 0; y < box.height; y++)
      slot.copy(
        frame,
        4 * ((box.y + y) * width + box.x),
        4 * y * box.width,
        4 * (y + 1) * box.width,
      )
    return nativeImage.createFromBitmap(frame, { width, height }).toPNG().toString('base64')
  })
  await writeFile(path, Buffer.from(png, 'base64'))
}
const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim()
async function launch() {
  // Route only the fixture host to real, temporary repositories. No external Git operations.
  const bin = join(root, 'bin')
  if (fixture) {
    await mkdir(bin, { recursive: true })
    await writeFile(
      join(bin, 'git'),
      '#!/bin/sh\nexec /usr/bin/git -c "url.' +
        root +
        '/fixtures/checklist.git.insteadOf=' +
        address +
        '" "$@"\n',
      { mode: 0o755 },
    )
  }
  page = await s.launch({
    PATH: (fixture ? bin + ':' : '') + '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
  })
  if (fixture)
    await s.app.evaluate(
      (_, { signed, archive, cancel }) => {
        const original = globalThis.fetch
        const full_name = signed.declaration.services[0].publisher
        const base = 'https://api.github.com/repos/' + full_name
        const tag_name = signed.declaration.services[0].release
        globalThis.fetch = async (url, init) => {
          if (url === base) return Response.json({ full_name, id: signed.repositoryId })
          if (url === base + '/releases/tags/' + tag_name)
            return Response.json({
              tag_name,
              draft: false,
              assets: [{ id: 1, name: 'checklist-darwin-arm64.gz', size: signed.bytes }],
            })
          if (url === base + '/releases/assets/1')
            return new Response(null, {
              status: 302,
              headers: { location: 'https://release-assets.githubusercontent.com/test' },
            })
          if (String(url) === 'https://release-assets.githubusercontent.com/test') {
            if (new Headers(init.headers).has('authorization'))
              throw Error('unexpected CDN credentials')
            if (cancel && !globalThis.cancelTested) {
              globalThis.cancelTested = true
              return new Promise((_, reject) =>
                init.signal.addEventListener('abort', () => reject(Error('cancelled'))),
              )
            }
            globalThis.assetReads = (globalThis.assetReads || 0) + 1
            return new Response(process.getBuiltinModule('fs').readFileSync(archive))
          }
          return original(url, init)
        }
      },
      {
        signed,
        archive: join(fixture, '.local-space-build/checklist-darwin-arm64.gz'),
        cancel: process.argv.includes('--cancel'),
      },
    )
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => console.log('renderer', e.message.slice(0, 160)))
  await page.waitForSelector('.project-strip')
  await page.locator('.fixed-space-overlay button').first().click()
}
try {
  const build = join(root, 'out')
  await cp(process.env.DIARY_BUILD, build, { recursive: true })
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
  process.env.DIARY_BUILD = build
  if (fixture) {
    const repo = join(root, 'fixtures', 'checklist.git')
    await mkdir(repo, { recursive: true })
    for (const file of ['应用', 'studio.space.json', 'studio.space.lock.json'])
      await cp(join(fixture, file), join(repo, file), { recursive: true })
    git(repo, 'init', '--initial-branch=main')
    git(repo, 'add', '应用', 'studio.space.json', 'studio.space.lock.json')
    git(repo, 'commit', '-m', 'Demo space')
  }
  s = await makeHome(root, 'test')
  await launch()
  const download = async (name) => {
    await click('新建或打开项目')
    await page.locator('.wo-panel').getByRole('button', { name: '更多方式' }).click()
    await click('新建自定义空间')
    await click('导入 Git 地址')
    const modal = page.locator('.custom-new')
    await modal.getByLabel('Git 仓库地址').fill(address)
    if (!fixture) {
      const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8',
      }).trim()
      await modal.locator('summary').click()
      await modal
        .getByLabel('本次访问令牌')
        .fill(token)
        .catch(() => {
          throw Error('认证输入失败')
        })
    }
    await modal.getByLabel('空间名称').fill(name)
    await click('下载并检查')
    await modal.waitFor({ state: 'hidden', timeout: 90000 })
    if (process.argv.includes('--baseline')) {
      await page.getByText('添加空白页面模板', { exact: true }).first().waitFor()
      console.log('PASS remote clone, no application template in this version')
      return
    }
    await until(body, '示例预览')
  }
  const snapshots = process.env.CHECKLIST_SHOT
  const shot = async (name) => {
    if (snapshots) await capture(snapshots + '-' + name + '.png')
  }
  const dbs = async () => (await readdir(s.profile)).filter((x) => x.startsWith('checklist-'))
  const request = (op) =>
    guest(
      "fetch('/api-read',{method:'POST',body:JSON.stringify(" +
        JSON.stringify(op) +
        ')}).then(r=>r.status)',
    )
  const start = async () => {
    await click('启用空间并启动')
    let last = ''
    const watch = setInterval(async () => {
      const status = await page
        .locator('[role="status"]')
        .allTextContents()
        .catch(() => [])
      const line = status.find((x) => x.includes('正在下载运行包'))
      if (line && last !== line) {
        console.log(line)
        last = line
      }
    }, 5000)
    try {
      const ready = page.getByText('允许读取本地清单', { exact: true }).first()
      await ready.or(page.locator('[role="alert"]').first()).first().waitFor({ timeout: 740000 })
      assert(await ready.isVisible(), 'Service failed to start')
    } finally {
      clearInterval(watch)
    }
    await until(body, '示例预览')
    assert(!(await guest(body)).includes('本地数据库 ·'))
    assert.equal(await request('checks.list'), 403)
    assert.equal(await guest("fetch('/data').then(r=>r.json()).then(v=>!!v.checklist)"), false)
  }
  await download('发版测试')
  const first = join(s.home, 'CCLink Studio', '自定义空间', '发版测试')
  if (!fixture) {
    const origin = git(first, 'config', '--local', '--get', 'remote.origin.url')
    assert(origin.replace(/\.git$/, '') === address.replace(/\.git$/, ''))
    const head = git(first, 'rev-parse', 'HEAD')
    if (process.env.CHECKLIST_EXPECT_HEAD) assert.equal(head, process.env.CHECKLIST_EXPECT_HEAD)
    console.log('PASS real origin and HEAD', head)
  }
  assert(!(await readdir(s.profile)).includes('space-service-packages'))
  if (!process.argv.includes('--baseline')) await shot('preview')
  assert.equal((await dbs()).length, 0)
  if (process.argv.includes('--baseline')) {
    assert.equal(await page.getByText('启用空间并启动', { exact: true }).count(), 0)
  } else if (process.argv.includes('--interactive')) {
    console.log('手动试用中，退出此 Studio 窗口结束')
    await once(s.app, 'close')
    s = null
  } else {
    if (fixture && process.argv.includes('--cancel')) {
      await click('启用空间并启动')
      await click('取消启动')
      await page.getByText('已取消启动', { exact: false }).first().waitFor()
      assert.equal((await dbs()).length, 0)
      await click('启动服务')
      await page.getByText('允许读取本地清单', { exact: true }).first().waitFor()
      assert.equal(await request('checks.list'), 403)
      console.log('PASS cancellation, retry and unprivileged startup')
    } else await start()
    await shot('ready')
    const lock = JSON.parse(await readFile(join(first, 'studio.space.lock.json'), 'utf8'))
    const manifest = JSON.parse(lock.manifest)
    assert.deepEqual(await readdir(join(s.profile, 'space-service-packages')), [manifest.sha256])
    console.log('PASS cold install', manifest.sha256)
    const dirs = await dbs()
    assert.equal(dirs.length, 1)
    const sqlite = join(s.profile, dirs[0], 'checklist.sqlite')
    assert.equal((await readFile(sqlite)).subarray(0, 15).toString(), 'SQLite format 3')
    await click('允许读取本地清单')
    await until(body, '本地数据库 ·')
    const count = await guest("document.querySelectorAll('tbody tr').length")
    assert(count > 0 && count <= 100)
    console.log('PASS fresh Git import, real SQLite and approved read', count)
    await shot('data')
    assert.equal(await request('checks.delete'), 403)
    assert.equal(await request({ op: 'checks.list', fields: ['private'] }), 403)
    console.log('PASS denied undeclared API and invalid arguments')
    await click('撤销页面访问')
    await until(body, '示例预览')
    assert.equal(await guest("fetch('/data').then(r=>r.json()).then(v=>!!v.checklist)"), false)
    await click('个性化设置')
    await click('停止服务')
    await page.getByText('启动服务', { exact: true }).first().waitFor()
    const saved = await readFile(sqlite)
    await click('启动服务')
    await click('允许读取本地清单')
    await until(body, '本地数据库 ·')
    assert.deepEqual(await readFile(sqlite), saved)
    console.log('PASS revocation, stop and restart with the same private database')
    const edit = async (file, before, after) => {
      const filePath = join(s.home, 'CCLink Studio', '自定义空间', '发版测试', '应用', file)
      const status = await page.evaluate(
        async ({ filePath, before, after }) => {
          const fs = window.cclinkStudio.fs
          const previous = await fs.readTextDocument(filePath)
          if (!previous.content.includes(before)) throw Error('Unexpected source')
          return (
            await fs.saveTextDocument({
              filePath,
              expectedHash: previous.hash,
              content: previous.content.replace(before, after),
            })
          ).status
        },
        { filePath, before, after },
      )
      assert.equal(status, 'saved')
    }
    await edit('展示.ts', '"left"', '"center"')
    await until("getComputedStyle(document.querySelector('h1')).textAlign", 'center')
    await until(body, '本地数据库 ·')
    await edit('App.tsx', '<h1>发版测试清单</h1>', '<h1>更新后的测试清单</h1>')
    await until(body, '更新后的测试清单')
    await until(body, '示例预览')
    assert.equal(await request('checks.list'), 403)
    await click('允许读取本地清单')
    await until(body, '本地数据库 ·')
    console.log('PASS presentation retained access, React edit required reauthorization')
    await download('第二空间')
    await start()
    assert.equal((await dbs()).length, 2)
    await click('允许读取本地清单')
    await until(body, '本地数据库 ·')
    await click('个性化设置')
    await click('停止服务')
    await page.getByText('启动服务', { exact: true }).first().waitFor()
    console.log('PASS isolated second database, fresh consent and stop')
    if (fixture) assert.equal(await s.app.evaluate(() => globalThis.assetReads), 1)
    const packages = join(s.profile, 'space-service-packages')
    const seed = join(packages, (await readdir(packages))[0], 'seed.json')
    await chmod(seed, 0o600)
    await writeFile(seed, '[]')
    await chmod(seed, 0o400)
    await click('启动服务')
    await page.getByText('已阻止启动', { exact: false }).first().waitFor()
    console.log('PASS tampered bundle blocked')
    if (fixture) {
      await click('启动服务')
      await page.getByText('允许读取本地清单', { exact: true }).first().waitFor()
      assert.equal(await s.app.evaluate(() => globalThis.assetReads), 2)
      console.log('PASS fresh download after quarantine')
    }
  }
} catch (e) {
  console.error(
    (
      await page
        ?.locator('[role="alert"]')
        .allTextContents()
        .catch(() => [])
    )?.slice(-2),
  )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    console.log('cleaned', root)
  }
}
