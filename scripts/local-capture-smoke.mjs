// Run after pnpm build. Only capture the synthetic windows from a second Electron process.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { withDesktopSmoke } from './remote-desktop-smoke-fixture.mjs'
import { firstUse } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
await withDesktopSmoke(async ({ s, launch }) => {
  const page = await launch()
  const access = await page.evaluate(() => window.cclinkStudio.localCapture.access())
  await firstUse(s, {})
  const open = async (name) => {
    const path = join(s.home, name)
    await mkdir(path)
    await s.pickDirectory(path)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    const item = page.locator(`.project-strip-item[data-project-path="${path}"]`).first()
    await item.waitFor()
    return item
  }
  const a = await open('project-a')
  const b = await open('project-b')
  await a.click()
  const launcher = page.locator('.remote-desktop-launch.local')
  await launcher.waitFor()
  assert.equal(await launcher.count(), 1)
  assert.equal(
    await launcher.evaluate((el) => el.nextElementSibling.classList.contains('tab-more-button')),
    true,
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  if (access !== 'granted') {
    await launcher.click()
    await button('打开系统设置').waitFor()
    await button('重新检测').click()
    await page.getByText(/若已打开开关/).waitFor()
    await button('改连远程 VNC').click()
    await page.getByLabel('主机名或 IP').waitFor()
    console.log(
      'SKIP local capture: screen access =',
      access,
      '(permission guidance and VNC verified)',
    )
    return
  }
  const target = join(s.home, 'targets.cjs')
  const prefix = 'StudioSmoke-' + process.pid
  await writeFile(
    target,
    `
const {app,BrowserWindow}=require('electron')
app.setPath('userData',${JSON.stringify(join(s.home, 'target-profile'))})
const windows=[]
app.whenReady().then(async()=>{
 for(const n of [1,2]){
 const win=new BrowserWindow({width:440+n*20,height:300,x:50*n,y:60*n,show:false})
 windows.push(win)
 await win.loadURL('data:text/html,'+encodeURIComponent('<title>${prefix}-'+n+'</title><body style="background:'+(n===1?'navy':'green')+';color:white"><h1>Capture '+n+'</h1><output/><script>setInterval(()=>document.querySelector("output").textContent=Date.now(),100)</script>'))
 win.showInactive()
 }
})
`,
  )
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [target],
    env: { ...process.env, HOME: s.home, TMPDIR: s.home, ELECTRON_RUN_AS_NODE: '' },
  })
  try {
    await app.firstWindow()
    if (app.windows().length !== 2) await app.waitForEvent('window')
    await page.evaluate(() => {
      const media = navigator.mediaDevices
      const get = media.getDisplayMedia.bind(media)
      window.tracks = []
      media.getDisplayMedia = async (options) => {
        const stream = await get(options)
        window.tracks.push(...stream.getTracks())
        return stream
      }
    })
    const state = () => page.evaluate(() => window.tracks.map((t) => t.readyState))
    const ended = async () =>
      page.waitForFunction(() => window.tracks.every((t) => t.readyState === 'ended'))
    const source = (n) => page.locator(`.capture-source[title="${prefix}-${n}"]`)
    const video = page.locator('.capture-stage video:visible')
    const live = async (n) => {
      await page
        .locator('.remote-desktop-page-bar')
        .getByText(prefix + '-' + n, { exact: true })
        .waitFor()
      await video.waitFor()
      assert.ok(await video.evaluate((v) => v.videoWidth > 0 && v.currentTime > 0))
      await launcher.locator('.connected').waitFor()
    }
    await launcher.click()
    await source(1).waitFor()
    const studioIds = await s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId().split(':')[1]),
    )
    const summary = await page.evaluate(async (own) => {
      const result = await window.cclinkStudio.localCapture.listSources()
      if (!result.ok) return null
      return {
        display: result.sources.some((s) => s.kind === 'display' && s.primary),
        self: result.sources.some((s) => s.kind === 'window' && own.includes(s.id.split(':')[1])),
      }
    }, studioIds)
    assert.deepEqual(summary, { display: true, self: false })
    const search = page.getByRole('searchbox', { name: '搜索窗口名或应用' })
    await search.fill(prefix + '-1')
    assert.equal(await source(2).count(), 0)
    await search.fill('')
    await button('刷新列表').click()
    await source(1).click()
    await live(1)
    assert.deepEqual(await state(), ['live'])
    console.log('PASS local entry, list, search, refresh, live window and dot')
    await button('显示方式：适应窗口').click()
    await page.getByRole('menuitemradio', { name: '原始大小' }).click()
    await button('显示方式：原始大小').waitFor()
    assert.ok(
      await video.evaluate(
        (v) => parseFloat(v.style.width) === v.videoWidth / window.devicePixelRatio,
      ),
    )
    await button('显示方式：原始大小').click()
    await page.getByRole('menuitemradio', { name: '适应窗口' }).click()
    await button('显示方式：适应窗口').waitFor()
    if (process.platform === 'darwin') {
      await button('切到原窗口').click()
      await button('切到原窗口').waitFor()
      assert.ok(
        await app.evaluate(({ BrowserWindow }) => !!BrowserWindow.getFocusedWindow()),
        'target app should be in front',
      )
      console.log('PASS focus target application, actual size and fit')
    }
    await button('停止').click()
    await ended()
    await button('继续预览').click()
    await live(1)
    await b.click()
    await ended()
    await a.click()
    await launcher.click()
    await button('继续预览').waitFor()
    assert.deepEqual(await state(), ['ended', 'ended'])
    console.log('PASS stop, resume, project switch and no silent recapture')
    await button('继续预览').click()
    await live(1)
    await button('切换来源').click()
    await source(2).waitFor()
    assert.equal(await source(1).getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await state(), ['ended', 'ended', 'live'])
    await source(2).click()
    await live(2)
    assert.deepEqual(await state(), ['ended', 'ended', 'ended', 'live'])
    await app.evaluate(
      ({ BrowserWindow }, title) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.getTitle() === title)
          .close(),
      prefix + '-2',
    )
    await page.getByText('预览已暂停').waitFor({ timeout: 10000 })
    await ended()
    console.log('PASS switching sources and interruption after closing only the target window')
    await button('重新选择').click()
    await source(1).click()
    await live(1)
    await button('切换来源').click()
    await button('远程 VNC').click()
    await page.getByLabel('主机名或 IP').waitFor()
    await ended()
    await button('本机屏幕 / 窗口').click()
    await button('继续预览').click()
    await live(1)
    const tab = page.locator('.tab.remote-desktop-live')
    await tab.hover()
    await tab.locator('.tab-close').click()
    await ended()
    console.log('PASS VNC switch, back to local and tab close')
  } finally {
    await app.close()
  }
})
