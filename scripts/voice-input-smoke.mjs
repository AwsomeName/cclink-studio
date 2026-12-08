#!/usr/bin/env node
// 语音输入真实 Electron 验收：用一段 16 kHz WAV 播放成 MediaStream 顶替 getUserMedia
// （Electron 43 的 --use-fake-device-for-media-stream 在 macOS 上 getUserMedia 永不返回），
// 其余全部是真实链路：AudioWorklet → IPC → utilityProcess → X-ASR。
// 走「点麦克风 → 提示下载 → 真实下载校验 → 录音 → 逐句插入 → 完成不发送」，
// 并确认内嵌网页拿不到麦克风。用法：
//   CCLINK_VOICE_FAKE_MIC_WAV=/abs/speech.wav node scripts/voice-input-smoke.mjs
// WAV 需含开头静音、若干句语音和足够长的结尾静音。
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

const wav = process.env.CCLINK_VOICE_FAKE_MIC_WAV
if (!wav || !existsSync(wav)) throw new Error('Set CCLINK_VOICE_FAKE_MIC_WAV to a 16 kHz WAV')
const expectTerms = (process.env.CCLINK_VOICE_EXPECT ?? 'pnpm,typecheck,ci,日志').split(',')
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= '/tmp/cclink-voice-input-acceptance'
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39893'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const workspace = join(rootDir, '.cache', 'voice-input-acceptance-workspace')
const userData = join(runDir, 'user-data')
for (const path of [runDir, workspace, userData]) await mkdir(path, { recursive: true })
if (!existsSync(join(workspace, '.git')))
  execFileSync('git', ['init', '--initial-branch=main', workspace], { stdio: 'ignore' })
await writeFile(
  join(userData, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      0: {
        workspaceKey: workspace,
        workspacePath: workspace,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  }),
)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 2,
  }),
)
const web = createServer((_req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end('<!doctype html><title>麦克风越权验收</title><p>embedded</p>')
})
await new Promise((r) => web.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${web.address().port}`
const checks = []
const errors = []
let child, browser, page
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, label, timeout = 45000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(200)
  }
  throw new Error(`Timeout ${label}`)
}
const check = (name) => {
  checks.push(name)
  console.log('PASS', name)
}
const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })
const status = () => page.evaluate(() => window.cclinkStudio.voiceInput.status())
const voiceState = () =>
  page.evaluate(async () => {
    const { useVoiceInputStore } =
      await import('/src/features/voice-input/voice-input-controller.ts')
    const s = useVoiceInputStore.getState()
    return { phase: s.phase, owner: s.owner, notice: s.notice, engineReady: s.engineReady }
  })
const squash = (text) => text.toLowerCase().replace(/\s+/g, '')
const inputValue = () => page.locator('textarea.agent-input:visible').first().inputValue()

try {
  const fd = openSync(logFile, 'w')
  child = spawn('bash', ['scripts/dev.sh'], {
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
      CCLINK_STUDIO_RENDERER_PORT: process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT,
    },
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  const port = await waitFor(
    async () => {
      const log = await readFile(logFile, 'utf8').catch(() => '')
      return (
        log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ||
        log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)?.[1]
      )
    },
    'CDP',
    90000,
  )
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  page = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().startsWith(rendererOrigin + '/')),
    'renderer',
  )
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.waitForSelector('.main-window')
  await waitFor(
    () =>
      page.evaluate(async () => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        const fs = useFsStore.getState()
        return !fs.loading && !fs.switchingPath && Boolean(fs.workspacePath)
      }),
    'initial workspace',
  )
  await sleep(1500)
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right')
  })
  const textarea = page.locator('textarea.agent-input:visible').first()
  await textarea.waitFor()
  const mic = page.locator('[data-agent-action="voice-input"]:visible').first()
  await textarea.fill('先说明：')
  check('local workbench and Agent composer usable without login')

  // 1. 首次使用：提示下载，不偷偷开麦。
  let s = await status()
  if (s.resource?.health !== 'healthy') {
    await mic.click()
    await page.getByRole('button', { name: '下载并安装', exact: true }).waitFor()
    assert.equal((await voiceState()).phase, 'idle')
    await shot('01-needs-model')
    check('first click explains the model download and does not open the mic')
    await page.getByRole('button', { name: '下载并安装', exact: true }).click()
    let last = ''
    await waitFor(
      async () => {
        s = await status()
        const r = s.resource
        if (r?.phase === 'failed') throw new Error(JSON.stringify(r.failure))
        const p = `${r?.phase}:${Math.round(r?.progress?.percent ?? 0)}`
        if (p !== last && (!p.startsWith('downloading') || p.endsWith('0')))
          console.log('RESOURCE', p)
        last = p
        return r?.health === 'healthy'
      },
      'real model download/hash/extract',
      900000,
    )
    await sleep(1500)
    assert.equal((await voiceState()).phase, 'idle')
    check('real 130 MiB download, SHA-256 and extraction; mic still closed afterwards')
  } else check('model already installed and verified')

  // 2. 录音 → 逐句插入。真实 gUM 权限只验证放行，音源换成 WAV。
  const wavBase64 = (await readFile(wav)).toString('base64')
  const granted = await page.evaluate(async (b64) => {
    const real = await navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((s) => (s.getTracks().forEach((t) => t.stop()), 'GRANTED'))
      .catch((e) => e.name)
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    window.__voiceSmokeGum = async () => {
      const ctx = new AudioContext({ sampleRate: 16000 })
      const buffer = await ctx.decodeAudioData(bytes.slice().buffer)
      const src = ctx.createBufferSource()
      src.buffer = buffer
      const dest = ctx.createMediaStreamDestination()
      src.connect(dest)
      src.start()
      return dest.stream
    }
    navigator.mediaDevices.getUserMedia = () => window.__voiceSmokeGum()
    return real
  }, wavBase64)
  console.log('MAIN WINDOW real getUserMedia →', granted)
  const before = await inputValue()
  await mic.click()
  await waitFor(async () => (await voiceState()).phase === 'listening', 'listening', 15000)
  await shot('02-listening')
  const started = Date.now()
  let firstAt = 0
  const value = await waitFor(
    async () => {
      const v = await inputValue()
      if (!firstAt && v !== before) {
        firstAt = Date.now()
        console.log('FIRST SENTENCE after', firstAt - started, 'ms:', v)
      }
      return expectTerms.every((t) => squash(v).includes(t)) && v
    },
    'recognised sentences inserted',
    60000,
  )
  console.log('TEXTAREA', JSON.stringify(value))
  assert(value.startsWith('先说明：'), 'existing text kept, insertion at caret')
  await shot('03-inserted')
  check('sentences recognised by the real worker and inserted while still listening')

  // 3. 完成不发送。
  await page.getByRole('button', { name: '完成 ↵', exact: true }).click()
  await waitFor(async () => (await voiceState()).phase === 'idle', 'finish', 60000)
  await sleep(1500)
  const after = await inputValue()
  assert(after.length >= value.length, 'finish must not clear or send the text')
  assert.equal((await status()).activeSessionId, null)
  check('完成 ends the session and leaves the text in the box unsent')

  // 4. 再录一次后取消：会话结束，已插入文字保留。
  await mic.click()
  await waitFor(async () => (await voiceState()).phase === 'listening', 'listening 2', 15000)
  await page.getByRole('button', { name: '取消 Esc', exact: true }).click()
  await waitFor(async () => (await voiceState()).phase === 'idle', 'cancel', 5000)
  assert.equal((await status()).activeSessionId, null)
  check('cancel stops the mic and the main-process session')

  // 5. 录音中收起 Agent 面板（输入框卸载）：立即关麦，主进程会话结束。
  await mic.click()
  await waitFor(async () => (await voiceState()).phase === 'listening', 'listening 3', 15000)
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
  })
  await waitFor(async () => (await voiceState()).phase === 'idle', 'release on unmount', 30000)
  assert.equal((await status()).activeSessionId, null)
  await shot('04-panel-closed')
  check('closing the composer while recording stops the mic and ends the session')

  // 6. 设置页：能找到「语音输入」分区，设备列表、麦克风测试、自动结束都在；改成 30 秒。
  await page.evaluate(async () => {
    const { useCommandStore } = await import('/src/stores/command-store.ts')
    await useCommandStore
      .getState()
      .executeCommand('voiceInput.openSettings', { source: 'palette' })
  })
  const silenceSelect = page.locator('#voice-input-silence')
  await silenceSelect.waitFor()
  const deviceOptions = await page.locator('#voice-input-device option').allTextContents()
  console.log('DEVICE OPTIONS', JSON.stringify(deviceOptions))
  assert.equal(deviceOptions[0], '跟随系统默认')
  await page.getByRole('button', { name: '开始测试', exact: true }).click()
  const testText = await waitFor(
    async () => {
      const t = await page.locator('.voice-settings [role=status]').first().textContent()
      return t && !t.startsWith('打开所选麦克风') && !t.startsWith('请说几句话') && t
    },
    'mic test result',
    15000,
  )
  console.log('MIC TEST →', testText)
  await silenceSelect.selectOption('30')
  await waitFor(
    () =>
      page.evaluate(
        async () =>
          (await window.cclinkStudio.settings.getAll()).voiceInputSilenceTimeoutSec === 30,
      ),
    'silence setting saved',
  )
  await shot('05-settings')
  check('voice settings section: device list, mic test result, silence timeout saved')
  await page.getByRole('button', { name: '返回工作台', exact: true }).click()

  // 6. 快捷键 ⌘⇧M：焦点不在输入框时也能给最近用过的 Agent 输入框开麦；
  //    之后一直不说话，60 秒静音自动结束。
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right')
  })
  await textarea.waitFor()
  await textarea.fill('')
  await page.locator('.status-bar').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+Shift+M')
  await waitFor(async () => (await voiceState()).phase === 'listening', 'shortcut listening', 15000)
  await waitFor(async () => squash(await inputValue()).includes('pnpm'), 'shortcut text', 60000)
  check('⌘⇧M starts recording into the Agent composer from anywhere in the workbench')
  const silentFrom = Date.now()
  const auto = await waitFor(
    async () => {
      const v = await voiceState()
      return v.phase === 'idle' && v
    },
    'silence auto-finish',
    120000,
  )
  console.log('AUTO FINISH after', Date.now() - silentFrom, 'ms:', auto.notice?.message)
  assert.match(auto.notice?.message ?? '', /30 秒没有听到说话/)
  assert.equal((await status()).activeSessionId, null)
  assert(squash(await inputValue()).includes('日志'), 'last sentence kept')
  await shot('06-silence-finish')
  check('silence timeout from settings (30 s) finishes automatically and keeps the text')

  // 7. 内嵌网页不能拿到麦克风。
  await page.evaluate(async (url) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore
      .getState()
      .openTab({ type: 'browser', title: '麦克风越权验收', icon: '🌐', initialUrl: url })
  }, url)
  const webPage = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().startsWith(url)),
    'embedded browser view',
  )
  await webPage.waitForSelector('p')
  const denied = await webPage.evaluate(() =>
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        stream.getTracks().forEach((t) => t.stop())
        return 'GRANTED'
      })
      .catch((e) => e.name),
  )
  console.log('EMBEDDED getUserMedia →', denied)
  assert.notEqual(denied, 'GRANTED')
  check('embedded web page is denied the microphone')

  const log = await readFile(logFile, 'utf8')
  const asr = log.split('\n').filter((l) => l.includes('[LocalASR]'))
  console.log(asr.slice(0, 12).join('\n'))
  assert(asr.length > 0, 'engine diagnostics logged')
  for (const term of expectTerms)
    assert(!squash(asr.join('\n')).includes(term), 'logs carry no transcript')
  check('[LocalASR] diagnostics present and contain no recognised text')
  assert.deepEqual(errors, [])
  console.log(`\nALL ${checks.length} CHECKS PASSED. Screenshots: ${runDir}`)
} catch (error) {
  if (page) await shot('failure').catch(() => undefined)
  console.error('FAILED', error)
  console.error('page errors', errors)
  process.exitCode = 1
} finally {
  await browser?.close()
  web.close()
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(700)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
}
