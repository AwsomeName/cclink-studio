import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

declare const desktopTest: typeof import('./novnc-browser.fixture')

let browser: Browser
let bundle: string
let page: Page
let logs: string[]
let errors: string[]
beforeAll(async () => {
  const output = await build({
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    esbuild: { jsx: 'automatic', jsxDev: false },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      target: 'esnext',
      minify: false,
      lib: { entry: resolve(__dirname, 'novnc-browser.fixture.tsx'), formats: ['es'] },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })
  const result = Array.isArray(output) ? output[0] : output
  if (!('output' in result)) throw Error('Expected an in-memory bundle')
  const chunk = result.output.find((item) => item.type === 'chunk')
  if (!chunk) throw Error('Missing fixture entry')
  bundle = chunk.code
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  })
}, 30000)
afterAll(async () => browser?.close())
beforeEach(async () => {
  page = await browser.newPage()
  logs = []
  errors = []
  page.on('console', (message) => logs.push(message.text()))
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main></main><input>' }),
  )
  await page.goto('https://desktop.invalid/')
  await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }))
  await page.route('**/bundle.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: bundle }),
  )
  await page.evaluate("import('/bundle.js').then(module => { window.desktopTest = module })")
})
afterEach(async () => {
  await page?.close()
  expect(errors).toEqual([])
  expect(logs.join(' ')).not.toMatch(/SENTINEL|101f98a|🦊|MetaLeft|ShiftRight|KeyV|0xffeb/i)
})

async function connect() {
  await page.evaluate(() => desktopTest.show('active'))
  await page.waitForSelector('select')
  await page.evaluate(() => desktopTest.connect())
  await page.waitForSelector('canvas:focus', { state: 'attached' })
}
async function keys() {
  const { frames } = await page.evaluate(() => desktopTest.state())
  return frames
    .filter((bytes) => bytes[0] === 4)
    .map((bytes) => {
      expect(bytes).toHaveLength(8)
      return Buffer.from(bytes).readUInt32BE(4) * (bytes[1] ? 1 : -1)
    })
}

// Positive = down, negative = up. Exact sequences also catch duplicate releases.
const cmd = 0xffeb,
  shift = 0xffe1,
  v = 0x76
it.each(['Left', 'Right'])(
  'preserves %s Shift+1, Command+C and both Command+Shift orders',
  async (side) => {
    await connect()
    const m = side === 'Left' ? cmd : cmd + 1
    const s = side === 'Left' ? shift : shift + 1
    await page.keyboard.press(`Shift${side}+Digit1`)
    await page.keyboard.press(`Meta${side}+KeyC`)
    await page.keyboard.press(`Meta${side}+Shift${side}+KeyC`)
    await page.keyboard.press(`Shift${side}+Meta${side}+KeyC`)
    expect(await keys()).toEqual([
      ...[s, 33, -33, -s],
      ...[m, 99, -99, -m],
      ...[m, s, 67, -67, -s, -m],
      ...[s, m, 67, -67, -m, -s],
    ])
  },
)

it.each(['tab', 'project', 'outside', 'window', 'unmount'] as const)(
  'releases before %s and never replays',
  async (mode) => {
    await connect()
    await page.keyboard.down('MetaLeft')
    await page.keyboard.down('ShiftRight')
    if (mode === 'unmount') await page.evaluate(() => desktopTest.unmount())
    else if (mode === 'outside') await page.focus('input')
    else if (mode === 'window') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    else await page.evaluate((value) => desktopTest.show(value), mode)
    const released = [cmd, shift + 1, -cmd, -(shift + 1)]
    expect(await keys()).toEqual(released)
    await page.keyboard.up('ShiftRight')
    await page.keyboard.up('MetaLeft')
    if (mode === 'unmount') return
    await page.evaluate(() => desktopTest.show('active'))
    await page.focus('canvas')
    await page.keyboard.press('KeyA')
    expect(await keys()).toEqual([...released, 97, -97])
    expect(await page.evaluate(() => desktopTest.state().opens)).toBe(1)
  },
)

it.each(['sent-text', 'sent', 'sent-scaled', 'no-image'] as const)(
  'waits for %s, coalesces double paste and traces synthetic keys',
  async (outcome) => {
    await connect()
    await page.keyboard.down('MetaLeft')
    await page.keyboard.press('KeyV')
    await page.keyboard.press('KeyV')
    await page.keyboard.up('MetaLeft')
    expect(await keys()).toEqual([cmd, -cmd])
    expect(await page.evaluate(() => desktopTest.state().pending)).toBe(1)
    await page.evaluate((value) => desktopTest.result(value), outcome)
    expect(await keys()).toEqual([cmd, -cmd, cmd, v, -v, -cmd])
    expect(logs.filter((line) => line.includes(' sent '))).toHaveLength(6)
    expect(logs.join(' ')).toContain('received paste')
    expect(logs.join(' ')).toContain('cancelled paste busy')
    if (outcome !== 'no-image')
      expect(logs.join(' ')).toContain(
        outcome === 'sent-text' ? 'clipboard-written paste-text' : 'clipboard-written paste-image',
      )
  },
)

it.each(['sent-text', 'sent'] as const)(
  'cancels %s after focus leaves and returns',
  async (outcome) => {
    await connect()
    await page.keyboard.down('MetaLeft')
    await page.keyboard.press('KeyV')
    await page.focus('input')
    await page.keyboard.up('MetaLeft')
    await page.focus('canvas')
    await page.evaluate((value) => desktopTest.result(value), outcome)
    expect(await keys()).toEqual([cmd, -cmd])
    expect(logs.join(' ')).toMatch(
      /clipboard-written paste-(text|image).*cancelled paste-(text|image) stale/,
    )
  },
)

it('rejects text errors without falling back to a stale remote paste', async () => {
  await connect()
  for (const outcome of ['unsupported', 'invalid-text', 'too-large', 'failed'] as const) {
    await page.keyboard.press('MetaLeft+KeyV')
    await page.evaluate((value) => desktopTest.result(value), outcome)
  }
  await page.evaluate(() => desktopTest.rejectPaste())
  await page.keyboard.press('MetaLeft+KeyV')
  expect(await keys()).toEqual(Array(5).fill([cmd, -cmd]).flat())
  expect(logs.filter((line) => line.includes('rejected paste'))).toHaveLength(5)
})

it('cancels a pending paste across parking and a window blur', async () => {
  await connect()
  for (const mode of ['project', 'window']) {
    await page.keyboard.down('MetaLeft')
    await page.keyboard.press('KeyV')
    if (mode === 'project') {
      await page.evaluate(() => desktopTest.show('project'))
      await page.evaluate(() => desktopTest.show('active'))
    } else await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.keyboard.up('MetaLeft')
    await page.evaluate(() => desktopTest.result('sent-text'))
  }
  expect(await keys()).toEqual([cmd, -cmd, cmd, -cmd])
  expect(logs.filter((line) => line.includes('cancelled paste-text stale'))).toHaveLength(2)
})

it('does not carry a late paste or key release over a passive disconnect', async () => {
  await connect()
  await page.keyboard.down('MetaLeft')
  await page.keyboard.press('KeyV')
  await page.evaluate(() => desktopTest.drop())
  await page.waitForSelector('select')
  await page.keyboard.up('MetaLeft')
  await connect()
  await page.evaluate(() => desktopTest.result('sent-text'))
  await page.keyboard.press('KeyA')
  expect(await keys()).toEqual([cmd, 97, -97])
  expect(await page.evaluate(() => desktopTest.state().opens)).toBe(2)
})

it('redacts multi-unit DOM keys and high keysyms, and records only real sends', async () => {
  await page.evaluate(() => desktopTest.probe())
  expect(await keys()).toEqual([0x101f98a, -0x101f98a])
  expect(logs.filter((line) => line.includes(' sent '))).toHaveLength(2)
  expect(logs.join(' ')).toContain('blocked canvas view-only')
  expect(logs.join(' ')).toContain('blocked canvas no-frame')
  expect(logs.join(' ')).toContain('summary')
})

function subscriptions(frames: number[][]) {
  return frames.flatMap((frame) => {
    const bytes = frame[0] === 33 ? frame.slice(66) : frame
    return bytes[0] === 21 ? [bytes.slice(0, 8)] : []
  })
}

it.each([true, false])(
  'subscribes exactly once across Apple handshake and activation (parked=%s)',
  async (parked) => {
    if (parked) {
      await page.evaluate(() => desktopTest.show('active'))
      await page.waitForSelector('select')
      await page.evaluate(() => desktopTest.parkDuringConnect())
      await page.waitForSelector('[data-remote-desktop-screen]:not([hidden]) canvas', {
        state: 'attached',
      })
      const { frames } = await page.evaluate(() => desktopTest.state())
      expect(subscriptions(frames)).toEqual([])
      expect(logs.join(' ')).toContain('viewOnly=true')
      await page.evaluate(() => desktopTest.show('active'))
    } else await connect()
    const subscription = [21, 0, 0, 1, 0, 0, 0, 0]
    expect(subscriptions(await page.evaluate(() => desktopTest.state().frames))).toEqual([
      subscription,
    ])
    await page.keyboard.press('MetaLeft+KeyC')
    await page.evaluate(() => desktopTest.show('project'))
    await page.evaluate(() => desktopTest.show('active'))
    const { frames, opens, openedWorkspace } = await page.evaluate(() => desktopTest.state())
    expect(subscriptions(frames)).toEqual([subscription])
    expect(opens).toBe(1)
    expect(openedWorkspace).toBe('/first')
    expect(await keys()).toEqual([cmd, 99, -99, -cmd])
  },
)

it('keeps paste details and summary after key logs are exhausted', async () => {
  await connect()
  for (let index = 0; index < 22; index++) await page.keyboard.press('KeyA')
  expect(logs.join(' ')).toContain('input trail truncated')
  for (const outcome of ['sent', 'too-large', 'cancelled'] as const) {
    await page.keyboard.press('MetaLeft+KeyV')
    await page.evaluate((value) => desktopTest.result(value), outcome)
  }
  for (let index = 0; index < 18; index++) {
    await page.keyboard.press('MetaLeft+KeyV')
    await page.evaluate(() => desktopTest.result('sent-text'))
  }
  await page.evaluate(() => desktopTest.unmount())
  expect(logs.filter((line) => line.endsWith('received paste'))).toHaveLength(20)
  expect(logs.join(' ')).toContain('paste trail truncated')
  expect(logs.join(' ')).toContain('clipboard-written paste-image')
  expect(logs.join(' ')).toContain('rejected paste-text limit')
  expect(logs.join(' ')).toContain('cancelled paste stale')
  const summary = logs.find((line) => line.includes(' summary '))!
  expect(JSON.parse(summary.split(' summary ')[1]).paste).toEqual({
    'received paste': 21,
    'clipboard-written paste-text': 18,
    'clipboard-written paste-image': 1,
    'rejected paste-text limit': 1,
    'cancelled paste stale': 1,
  })
})

it.each(['Left', 'Right'])(
  'recovers a missing %s Shift release at Meta up or before the next key',
  async (side) => {
    await connect()
    const s = side === 'Left' ? shift : shift + 1
    for (const metaFirst of [false, true]) {
      await page.keyboard.down('MetaLeft')
      await page.keyboard.down(`Shift${side}`)
      await page.keyboard.press('KeyC')
      if (metaFirst) await page.keyboard.up('MetaLeft')
      await page.evaluate(() =>
        window.addEventListener('keyup', (event) => event.stopImmediatePropagation(), {
          capture: true,
          once: true,
        }),
      )
      await page.keyboard.up(`Shift${side}`)
      if (!metaFirst) await page.keyboard.up('MetaLeft')
      expect((await keys()).at(-1)).toBe(metaFirst ? -cmd : -s)
      await page.keyboard.press('KeyA')
    }
    expect(await keys()).toEqual(Array(2).fill([cmd, s, 67, -67, -cmd, -s, 97, -97]).flat())
  },
)

it.each(['stop', 'disconnect'])(
  'accounts for pending paste before %s summary and ignores late completion',
  async (mode) => {
    await connect()
    const completed = mode === 'disconnect' ? 20 : 0
    for (let i = 0; i < completed; i++) {
      await page.keyboard.press('MetaLeft+KeyV')
      await page.evaluate(() => desktopTest.result('sent-text'))
    }
    await page.keyboard.press('MetaLeft+KeyV')
    if (mode === 'disconnect') {
      await page.evaluate(() => desktopTest.drop())
      await page.waitForSelector('select')
      await connect()
    } else await page.evaluate(() => desktopTest.unmount())
    const summary = logs.find((line) => line.includes(' summary '))!
    const paste = JSON.parse(summary.split(' summary ')[1]).paste
    expect(paste['received paste']).toBe(completed + 1)
    expect(paste['cancelled paste disconnected']).toBe(1)
    if (!completed) {
      const cancellation = logs.findIndex((line) => line.endsWith('cancelled paste disconnected'))
      expect(cancellation).toBeGreaterThanOrEqual(0)
      expect(cancellation).toBeLessThan(logs.indexOf(summary))
    }
    const before = logs.length
    await page.evaluate(() => desktopTest.result('sent-text'))
    expect(logs.slice(before).filter((line) => line.includes('paste'))).toEqual([])
  },
)
