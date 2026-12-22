// node scripts/workbench-personalization-smoke.mjs <Studio.app> <photo> <artwork> [screenshot-dir]
// Finder opens a real alias to a temporary copy. All desktop writes stay inside the fixture.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, realpath, mkdtemp, rm, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, extname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { prepareFixtureCopy } from './packaged-fixture-copy.mjs'
const [appPath, photo, artwork, shots = resolve('.cache/personalization-smoke')] = process.argv
  .slice(2)
  .filter((a) => a !== '--offline')
  .map((p) => resolve(p))
assert(appPath && photo && artwork, 'Expected Studio.app, photo and artwork')
const appDigest = () =>
  execFileSync('/bin/sh', [
    '-c',
    'cd "$1" && find . -exec stat -f "%N %z %m" {} + | sort | shasum',
    'sh',
    appPath,
  ]).toString()
const digestBefore = appDigest()

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-personalization-')))
const copy = join(root, 'Studio.app')
const home = join(root, 'home')
const desktop = join(home, 'Desktop')
const profile = join(home, 'Library/Application Support/CCLink Studio')
const alias = () =>
  JSON.parse(readFileSync(join(profile, 'personalization/desktop-alias.json'), 'utf8')).path
const pids = () =>
  execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+) (.*)$/))
    .filter((m) => m?.[2].startsWith(copy + '/Contents/MacOS/') && !m[2].includes(' --type='))
    .map((m) => Number(m[1]))
async function run(n) {
  const receipt = join(root, 'passed-' + n)
  const failure = join(root, 'failure')
  assert.deepEqual(pids(), [])
  let child
  if (n === 2 || n === 5) {
    const path = alias()
    assert.equal(path, join(desktop, n === 2 ? '临时工作台乙' : 'CCLink Studio 开源版'))
    execFileSync('/usr/bin/open', [path])
  } else {
    child = spawn(join(copy, 'Contents/MacOS/CCLink Studio 开源版'), [], {
      cwd: root,
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: root,
        CFFIXED_USER_HOME: home,
      },
      stdio: 'inherit',
    })
  }
  const deadline = Date.now() + 180000
  while (!existsSync(receipt) || pids().length) {
    if (existsSync(failure)) throw Error(readFileSync(failure, 'utf8'))
    if (child?.exitCode != null || child?.signalCode || Date.now() > deadline)
      throw Error('Missing clean exit or receipt for phase ' + n)
    await sleep(300)
  }
  if (child) {
    assert.equal(Number(readFileSync(receipt, 'utf8')), child.pid)
    if (child.exitCode === null) await new Promise((done) => child.once('exit', done))
    assert.equal(child.exitCode, 0)
  }
  console.log('PASS personalization phase', n)
}
try {
  console.log('Temporary app', root)
  await mkdir(desktop, { recursive: true })
  await mkdir(join(root, 'shots'))
  await writeFile(join(desktop, '临时工作台丙'), '用户自己的文件', { flag: 'wx' })
  await copyFile(photo, join(root, 'photo' + extname(photo)))
  await copyFile(artwork, join(root, 'artwork' + extname(artwork)))
  await prepareFixtureCopy(appPath, copy, 'personalization')
  const host = join(root, 'dock-tile-host')
  execFileSync('/usr/bin/clang', [
    '-fobjc-arc',
    '-framework',
    'AppKit',
    join(import.meta.dirname, 'dock-tile-host.m'),
    '-o',
    host,
  ])
  for (let n = 1; n <= 6; n++) {
    if (n === 6) {
      assert.equal(alias(), join(desktop, 'CCLink Studio 开源版'))
      await rm(alias())
    }
    await run(n)
    if (n === 1 || n === 4) {
      execFileSync(host, [appPath, n === 1 ? 'custom' : 'default'], {
        env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: root },
        stdio: 'inherit',
        timeout: 20000,
      })
    }
  }
  assert.equal(appDigest(), digestBefore)
  for (const app of [copy, appPath])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  await cp(join(root, 'shots'), shots, { recursive: true })
} finally {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const pid of pids()) {
      try {
        process.kill(pid, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    for (let i = 0; i < 100 && pids().length; i++) await sleep(100)
    if (!pids().length) break
  }
  assert.deepEqual(pids(), [])
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
