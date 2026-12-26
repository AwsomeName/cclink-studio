#!/usr/bin/env node
// Real Electron Chromium offline smoke verifying the built & Ed25519-signed single-file
// official adapter pack (pack.cjs + manifest.json + manifest.sig) loaded from memory bytes.
// Never touches real platforms or user profiles; always cleans up its temporary directory.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads bundled CJS fixtures. */
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

const ROOT_DIR = path.resolve(__dirname, '..')
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)

function loadEsbuild() {
  const viteEntry = require.resolve('vite', { paths: [ROOT_DIR] })
  return createRequire(viteEntry)('esbuild')
}

async function bundlePackLoader(outfile) {
  const esbuild = loadEsbuild()
  await esbuild.build({
    entryPoints: [path.resolve(ROOT_DIR, 'src/main/article-publishing/pack/pack-loader.ts')],
    outfile,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: true,
    keepNames: false,
    external: ['playwright-core', 'electron'],
  })
  return require(outfile)
}

function createNoopHost(isCurrent = () => true) {
  let followupUsed = false
  return {
    isCurrent,
    isReceiptCurrent: isCurrent,
    recordProgress: async () => undefined,
    authorizeFollowupDispatch: async (req) => {
      if (followupUsed) throw new Error('duplicate followup')
      followupUsed = true
      await req.revalidate()
      await req.recheck()
      await req.markAttempted()
      return () => {
        if (!isCurrent()) throw new Error('stale')
      }
    },
  }
}

async function runZhihuPackFixture(context, page, zhihuAdapter) {
  const imgHash = '0123456789abcdef0123456789abcdef'
  const privateImg = `https://pic-private.zhihu.com/v2-${imgHash}_720w.png`
  const cdnImg = `https://picx.zhimg.com/80/v2-${imgHash}~resize:720:q80.png`
  let savedDraftHtml = '<p>旧内容</p>'

  const handler = async (route) => {
    const url = route.request().url()
    if (url === 'https://www.zhihu.com/api/v4/me') {
      return route.fulfill({
        contentType: 'application/json',
        headers: {
          'Access-Control-Allow-Origin': 'https://zhuanlan.zhihu.com',
          'Access-Control-Allow-Credentials': 'true',
        },
        body: JSON.stringify({ url_token: 'alice-pack' }),
      })
    }
    if (url === 'https://zhuanlan.zhihu.com/api/articles/990022/draft') {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          id: 990022,
          title: '知乎外置包测试标题',
          content: savedDraftHtml,
          author: { url_token: 'alice-pack' },
        }),
      })
    }
    if (url === privateImg || url === cdnImg) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url === 'https://zhuanlan.zhihu.com/p/990022/edit') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><body>
          <textarea placeholder="请输入标题（最多 100 个字）">知乎外置包测试标题</textarea>
          <div class="public-DraftEditor-content" contenteditable="true" tabindex="0"><p>旧内容</p></div>
          <script>
            const editor = document.querySelector('.public-DraftEditor-content');
            editor.addEventListener('paste', (event) => {
              event.preventDefault();
              editor.innerHTML = event.clipboardData.getData('text/html');
            });
          </script>
        </body></html>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  try {
    await page.goto('https://zhuanlan.zhihu.com/p/990022/edit')
    const expectedHtml = `<p>外置单文件包验证正文</p><figure><img src="${cdnImg}" alt="图一"></figure>`
    const writeRes = await zhihuAdapter.writeBody(
      page,
      { selector: '.public-DraftEditor-content[contenteditable="true"]', text: expectedHtml },
      () => undefined,
    )
    assert.equal(writeRes.filled, '.public-DraftEditor-content[contenteditable="true"]')

    savedDraftHtml = `<p>外置单文件包验证正文</p><figure><img src="${privateImg}" alt="图一"></figure>`
    const probe = await zhihuAdapter.probe(page)
    assert.equal(probe.adapterId, 'zhihu')
    assert.equal(probe.platformAccountId, 'alice-pack')
    assert.equal(probe.saveState, 'saved')
    assert.equal(probe.editor.images.length, 1)
    assert.equal(probe.editor.images[0].loaded, true)

    const bodyCheck = await zhihuAdapter.verifyBody(page, expectedHtml)
    assert.equal(bodyCheck.matches, true)
    return { fixture: 'pack-zhihu-write-probe-verify', passed: true }
  } finally {
    await context.unroute('**/*', handler)
  }
}

async function runToutiaoPackFixture(context, page, toutiaoAdapter, tempDir) {
  const imgId = 'tos-cn-i-ezhpy3drpa/' + 'b'.repeat(32)
  const imgUrl = `https://p3-sign.toutiaoimg.com/${imgId}`
  const draftUrl = 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=777888'
  const fixtureImgPath = path.join(tempDir, 'toutiao-pack-fixture.png')
  await fs.writeFile(fixtureImgPath, TINY_PNG)

  const handler = async (route) => {
    const url = route.request().url()
    if (url.startsWith('https://p3-sign.toutiaoimg.com/')) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url.startsWith('https://mp.toutiao.com/mp/agw/draft/get_ugc_draft')) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          code: 0,
          draft: {
            gid: '777888',
            origin_draft: JSON.stringify({ content: '外置包头条正文', images: [imgUrl] }),
          },
        }),
      })
    }
    if (url === 'https://mp.toutiao.com/mp/agw/article/wtt') {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ code: 0, message: 'success', data: { id: '777888' } }),
      })
    }
    if (url === 'https://mp.toutiao.com/profile_v4/weitoutiao') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><body>
          <header><a href="https://www.toutiao.com/c/user/555666/">作者</a></header>
          <main>
            <div class="wtt-card">
              <a href="https://www.toutiao.com/w/777888/?enter_from=mp_group_management">外置包头条标题</a>
              <span>审核中</span>
              <img src="${imgUrl}" width="64" height="64" />
            </div>
            <div class="wtt-card-other">
              <span>其他历史微头条</span>
              <span>已发布</span>
            </div>
          </main>
        </body></html>`,
      })
    }
    if (url === draftUrl) {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><body>
          <header><a href="https://www.toutiao.com/c/user/555666/">作者</a></header>
          <main>
            <div class="composer">
              <div class="ProseMirror" contenteditable="true"></div>
              <div id="gallery-wrap">
                <div id="gallery-counter"></div>
                <div id="gallery-items"></div>
              </div>
              <button class="syl-toolbar-button">图片</button>
              <button class="save-draft">存草稿</button>
              <button class="publish-content">发布</button>
            </div>
            <output id="save-count">0</output>
          </main>
          <div class="byte-drawer">
            <button class="upload-btn"><input type="file" accept="image/*" /></button>
            <div id="drawer-status"></div>
            <div id="drawer-preview"></div>
            <button id="drawer-confirm" disabled>确定</button>
          </div>
          <script>
            fetch('/mp/agw/draft/get_ugc_draft?draft_id=777888');
            document.querySelector('button.save-draft').addEventListener('click', () => {
              const out = document.querySelector('#save-count');
              out.textContent = String(Number(out.textContent) + 1);
            });
            document.querySelector('input[type="file"]').addEventListener('change', () => {
              document.querySelector('#drawer-status').textContent = '已上传 1 张图片';
              document.querySelector('#drawer-preview').innerHTML = '<img src="${imgUrl}" width="64" height="64">';
              document.querySelector('#drawer-confirm').disabled = false;
            });
            document.querySelector('#drawer-confirm').addEventListener('click', () => {
              document.querySelector('#gallery-counter').textContent = '共 1 张，还能上传 17 张';
              const span = document.createElement('span');
              span.className = 'item';
              span.style.cssText = 'display:inline-block;width:64px;height:64px;background-image:url("${imgUrl}")';
              document.querySelector('#gallery-items').appendChild(span);
            });
            document.querySelector('button.publish-content').addEventListener('click', async () => {
              const res = await fetch('/mp/agw/article/wtt', { method: 'POST', body: '{}' });
              await res.text();
              setTimeout(() => { location.href = 'https://mp.toutiao.com/profile_v4/weitoutiao'; }, 100);
            });
          </script>
        </body></html>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  try {
    await page.goto(draftUrl)
    const writeRes = await toutiaoAdapter.writeBody(
      page,
      { selector: 'div.ProseMirror[contenteditable="true"]', text: '外置包头条正文' },
      () => undefined,
    )
    assert.equal(writeRes.filled, 'div.ProseMirror[contenteditable="true"]')
    assert.equal(Number(await page.locator('#save-count').textContent()), 1)

    const uploadRes = await toutiaoAdapter.uploadImage(
      page,
      {
        selector: '.byte-drawer button.upload-btn input[type="file"][accept="image/*"]',
        paths: [fixtureImgPath],
      },
      () => undefined,
    )
    assert.deepEqual(uploadRes.files, ['toutiao-pack-fixture.png'])
    assert(Number(await page.locator('#save-count').textContent()) >= 2)

    const session = await toutiaoAdapter.openPublicationSession(
      page,
      {
        uid: '555666',
        title: '外置包头条标题',
        text: '外置包头条正文',
        images: [imgUrl],
      },
      createNoopHost(),
    )
    try {
      session.arm()
      await page.click('button.publish-content')
      const settled = await session.settle('continue')
      assert.equal(settled.kind, 'accepted')
      assert.equal(settled.platformStatus, '审核中')
    } finally {
      await session.dispose()
    }
    return { fixture: 'pack-toutiao-write-upload-submit', passed: true }
  } finally {
    await context.unroute('**/*', handler)
  }
}

async function runBilibiliPackFixture(context, page, bilibiliAdapter) {
  const imgUrl = 'https://i0.hdslb.com/bfs/new_dyn/packfixture1234567890abcdef.png'
  const origRoute = page.route.bind(page)
  page.route = (url, handler, options) =>
    origRoute(
      url,
      (route, request) => {
        const proxy = new Proxy(route, {
          get(target, prop, receiver) {
            if (prop === 'continue') return () => target.fallback()
            const val = Reflect.get(target, prop, receiver)
            return typeof val === 'function' ? val.bind(target) : val
          },
        })
        return handler(proxy, request)
      },
      options,
    )

  const handler = async (route) => {
    const url = route.request().url()
    if (url === 'https://t.bilibili.com/h5/dynamic/specification') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<h1>哔哩哔哩动态使用规范（2019年6月）</h1>',
      })
    }
    if (url === imgUrl) {
      return route.fulfill({ contentType: 'image/png', body: TINY_PNG })
    }
    if (url === 'https://api.bilibili.com/x/dynamic/feed/create/dyn') {
      return route.fulfill({
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ code: 0, data: { dyn_id_str: '998877665544332211' } }),
      })
    }
    if (url === 'https://t.bilibili.com/') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8">
          <a class="header-entry-mini" href="https://space.bilibili.com/123456">Account</a>
          <main><section>
            <input placeholder="好的标题更容易获得支持，选填20字" value="B站外置包标题" />
            <div contenteditable="true" placeholder="有什么想和大家分享的？"></div>
            <div class="bili-pics-uploader"><img width="100" height="100" src="${imgUrl}" /></div>
            <div class="bili-cascader-options__item is-active"><span class="bili-cascader-options__item-label">所有用户可见</span></div>
            <div class="bili-cascader-options__item"><span class="bili-cascader-options__item-label">仅自己可见</span></div>
            <button id="publish">发布</button>
          </section></main>
          <section id="dialog" hidden>
            <div class="bili-dyn-specification-popup__content"><iframe></iframe></div>
            <button id="confirm">确认并发送</button>
            <button>取消</button>
          </section>
          <script>
            const editor = document.querySelector('div[placeholder="有什么想和大家分享的？"]');
            editor.addEventListener('paste', (e) => {
              e.preventDefault();
              editor.textContent = e.clipboardData.getData('text/plain');
            });
            document.querySelector('#publish').onclick = () => {
              document.querySelector('#publish').disabled = true;
              document.querySelector('#dialog').hidden = false;
              document.querySelector('iframe').src = 'https://t.bilibili.com/h5/dynamic/specification';
            };
            document.querySelector('#confirm').onclick = async () => {
              await fetch('https://api.bilibili.com/x/dynamic/feed/create/dyn', {
                method: 'POST',
                body: JSON.stringify({
                  dyn_req: {
                    content: { contents: [{ raw_text: editor.textContent }] },
                    pics: [{ img_src: ${JSON.stringify(imgUrl)} }],
                  },
                }),
              });
              document.querySelector('#dialog').hidden = true;
            };
          </script>`,
      })
    }
    return route.abort()
  }

  await context.route('**/*', handler)
  try {
    await page.goto('https://t.bilibili.com/')
    const bodyText = 'B站外置包第一段\n\nB站外置包第二段'
    const writeRes = await bilibiliAdapter.writeBody(
      page,
      { selector: 'div[placeholder="有什么想和大家分享的？"]', text: bodyText },
      () => undefined,
    )
    assert.equal(writeRes.filled, 'div[placeholder="有什么想和大家分享的？"]')

    const probe = await bilibiliAdapter.probe(page, undefined, undefined, [
      { sourcePath: '/tmp/a.png', platformUrl: imgUrl },
    ])
    assert.equal(probe.adapterId, 'bilibili')
    assert.equal(probe.platformAccountId, '123456')
    assert.equal(probe.editor.recognized, true)

    const session = await bilibiliAdapter.openPublicationSession(
      page,
      {
        uid: '123456',
        title: 'B站外置包标题',
        text: bodyText,
        images: [imgUrl],
      },
      createNoopHost(),
    )
    try {
      session.arm()
      await page.click('#publish')
      const settled = await session.settle('continue')
      assert.equal(settled.kind, 'receipt')
      assert.equal(settled.receipt.id, '998877665544332211')
    } finally {
      await session.dispose()
    }
    return { fixture: 'pack-bilibili-write-probe-confirm-submit', passed: true }
  } finally {
    page.route = origRoute
    await context.unroute('**/*', handler)
  }
}

async function main() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cclink-pack-smoke-'))
  let electronApp
  try {
    const packDir = path.join(tempDir, 'official-pack')
    const buildOut = execFileSync(
      process.execPath,
      [
        path.resolve(ROOT_DIR, 'scripts/build-article-publishing-pack.mjs'),
        '--out-dir',
        packDir,
        '--version',
        '0.1.0-smoke',
        '--ephemeral-dev-key',
      ],
      { encoding: 'utf8' },
    )
    const buildInfo = JSON.parse(buildOut)
    const publicKeyPem = await fs.readFile(buildInfo.publicKeyOut, 'utf8')

    // Load ONLY pack-loader (no static platforms/ bundle)
    const loader = await bundlePackLoader(path.join(tempDir, 'pack-loader.cjs'))
    const loaded = await loader.verifyAndLoadOfficialPackFromDir(packDir, {
      trustedPublicKeys: { [buildInfo.keyId]: publicKeyPem },
      hostVersion: '0.3.20',
    })
    assert.equal(loaded.ok, true, loaded.ok ? '' : loaded.message)
    assert.equal(Object.keys(loaded.pack.adapters).length, 7)

    // Verify tamper rejection
    const tamperedDir = path.join(tempDir, 'tampered-pack')
    await fs.cp(packDir, tamperedDir, { recursive: true })
    await fs.appendFile(path.join(tamperedDir, 'pack.cjs'), '\n/* tampered */\n')
    const tampered = await loader.verifyAndLoadOfficialPackFromDir(tamperedDir, {
      trustedPublicKeys: { [buildInfo.keyId]: publicKeyPem },
    })
    assert.equal(tampered.ok, false)
    assert.equal(tampered.code, 'hash-mismatch')

    // Launch isolated Electron Chromium with the in-memory loaded pack adapters
    const mainScript = path.join(tempDir, 'electron-main.cjs')
    await fs.writeFile(
      mainScript,
      `const { app, BrowserWindow } = require('electron');
       app.whenReady().then(() => {
         const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
         win.loadURL('about:blank');
       });`,
    )
    electronApp = await _electron.launch({
      args: [mainScript],
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
    })
    const page = await electronApp.firstWindow()
    const context = page.context()

    const results = [{ fixture: 'pack-ed25519-verify-and-tamper-reject', passed: true }]
    results.push(await runZhihuPackFixture(context, page, loaded.pack.adapters.zhihu))
    results.push(await runToutiaoPackFixture(context, page, loaded.pack.adapters.toutiao, tempDir))
    results.push(await runBilibiliPackFixture(context, page, loaded.pack.adapters.bilibili))

    console.log(
      JSON.stringify(
        {
          fixtureOnly: true,
          realPlatformAcceptance: false,
          verifiedPackMode: true,
          packBytes: buildInfo.entryBytes,
          platformsLoaded: Object.keys(loaded.pack.adapters).sort(),
          totalPassed: results.length,
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    if (electronApp) await electronApp.close().catch(() => {})
    await fs.rm(tempDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('[article-publishing-pack-smoke] failed:', error)
  process.exit(1)
})
